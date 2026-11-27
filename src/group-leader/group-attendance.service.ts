import { Injectable, NotFoundException } from '@nestjs/common'
import { AttendanceStatus, LessonType, Prisma } from '@prisma/client'

import { academicYearOf, parseDateOnly } from '@/attendance/attendance.calendar'
import { PrismaService } from '@/prisma/prisma.service'

export interface AttendanceCounts {
	present: number
	late: number
	absent: number
	total: number
	/** Частка присутності (присутній + запізнився) / усі відмітки, 0..1; null — відміток немає. */
	rate: number | null
}

export interface GroupAttendanceSummary extends AttendanceCounts {
	sessions: number
}

export interface GroupAttendanceDto {
	groupId: string
	academicYear: string
	/** YYYY-MM, якщо статистику відфільтровано за місяцем; null — увесь н. р. */
	month: string | null
	sessions: number
	totals: AttendanceCounts
	students: (AttendanceCounts & { studentId: string })[]
	subjects: (AttendanceCounts & { subjectName: string; sessions: number })[]
	/** Помісячна динаміка, ключ — YYYY-MM. */
	months: (AttendanceCounts & { month: string })[]
}

export interface StudentAttendanceMissDto {
	date: string
	slotNumber: number
	subjectName: string
	lessonType: LessonType
	status: AttendanceStatus
	comment: string | null
}

export interface StudentAttendanceDto {
	studentId: string
	academicYear: string
	month: string | null
	totals: AttendanceCounts
	subjects: (AttendanceCounts & { subjectName: string })[]
	/** Пропуски й запізнення, найновіші першими. */
	misses: StudentAttendanceMissDto[]
}

/** Період статистики: увесь поточний н. р. або конкретний місяць. */
interface AttendancePeriod {
	academicYear: string
	month: string | null
	/** Умова на LessonSession (без groupId). */
	where: Prisma.LessonSessionWhereInput
}

interface MutableCounts {
	present: number
	late: number
	absent: number
}

function emptyCounts(): MutableCounts {
	return { present: 0, late: 0, absent: 0 }
}

function addStatus(c: MutableCounts, status: AttendanceStatus, n = 1): void {
	if (status === AttendanceStatus.PRESENT) c.present += n
	else if (status === AttendanceStatus.LATE) c.late += n
	else c.absent += n
}

function finalize(c: MutableCounts): AttendanceCounts {
	const total = c.present + c.late + c.absent
	return {
		...c,
		total,
		rate: total === 0 ? null : (c.present + c.late) / total
	}
}

function bucket<K>(map: Map<K, MutableCounts>, key: K): MutableCounts {
	let c = map.get(key)
	if (!c) {
		c = emptyCounts()
		map.set(key, c)
	}
	return c
}

/**
 * Статистика відвідуваності для «Моєї групи» — з початку поточного навчального
 * року (LessonSession.academicYear), лише не видалені заняття.
 * Доступ до групи перевіряє GroupLeaderGuard.
 */
@Injectable()
export class GroupAttendanceService {
	public constructor(private readonly prisma: PrismaService) {}

	public currentAcademicYear(): string {
		return academicYearOf(new Date())
	}

	/**
	 * `month` (YYYY-MM, вже провалідований DTO) → діапазон дат місяця;
	 * без нього — увесь поточний навчальний рік.
	 */
	private period(month?: string): AttendancePeriod {
		if (!month) {
			const academicYear = this.currentAcademicYear()
			return {
				academicYear,
				month: null,
				where: { academicYear, deletedAt: null }
			}
		}
		const from = parseDateOnly(`${month}-01`)
		const to = new Date(
			Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1)
		)
		return {
			academicYear: academicYearOf(from),
			month,
			where: { date: { gte: from, lt: to }, deletedAt: null }
		}
	}

	/** Підсумок по кожній групі — для списку груп завідувача. */
	public async groupSummaries(
		groupIds: string[],
		month?: string
	): Promise<Map<string, GroupAttendanceSummary>> {
		const result = new Map<string, GroupAttendanceSummary>()
		if (groupIds.length === 0) return result

		const { where } = this.period(month)

		const [sessionCounts, perGroup] = await Promise.all([
			this.prisma.lessonSession.groupBy({
				by: ['groupId'],
				where: { ...where, groupId: { in: groupIds } },
				_count: { _all: true }
			}),
			// Окремий groupBy на групу: AttendanceRecord не має groupId, а
			// фільтр за звʼязком дешевший за IN-список із тисяч id занять.
			Promise.all(
				groupIds.map(groupId =>
					this.prisma.attendanceRecord
						.groupBy({
							by: ['status'],
							where: {
								lessonSession: { ...where, groupId }
							},
							_count: { _all: true }
						})
						.then(rows => ({ groupId, rows }))
				)
			)
		])

		const sessionsByGroup = new Map(
			sessionCounts.map(s => [s.groupId, s._count._all])
		)

		for (const { groupId, rows } of perGroup) {
			const c = emptyCounts()
			for (const row of rows) addStatus(c, row.status, row._count._all)
			result.set(groupId, {
				...finalize(c),
				sessions: sessionsByGroup.get(groupId) ?? 0
			})
		}
		return result
	}

	/** Детальна статистика групи: по студентах, дисциплінах і місяцях. */
	public async groupAttendance(
		groupId: string,
		month?: string
	): Promise<GroupAttendanceDto> {
		const { academicYear, month: periodMonth, where } = this.period(month)
		const sessionWhere: Prisma.LessonSessionWhereInput = {
			...where,
			groupId
		}

		const [sessions, bySession, byStudent] = await Promise.all([
			this.prisma.lessonSession.findMany({
				where: sessionWhere,
				select: { id: true, subjectName: true, date: true }
			}),
			this.prisma.attendanceRecord.groupBy({
				by: ['lessonSessionId', 'status'],
				where: { lessonSession: sessionWhere },
				_count: { _all: true }
			}),
			this.prisma.attendanceRecord.groupBy({
				by: ['studentId', 'status'],
				where: { lessonSession: sessionWhere },
				_count: { _all: true }
			})
		])

		const sessionById = new Map(sessions.map(s => [s.id, s]))
		const totals = emptyCounts()
		const subjects = new Map<string, MutableCounts>()
		const subjectSessions = new Map<string, number>()
		const months = new Map<string, MutableCounts>()

		for (const s of sessions) {
			subjectSessions.set(
				s.subjectName,
				(subjectSessions.get(s.subjectName) ?? 0) + 1
			)
		}

		for (const row of bySession) {
			const session = sessionById.get(row.lessonSessionId)
			if (!session) continue
			const n = row._count._all
			addStatus(totals, row.status, n)
			addStatus(bucket(subjects, session.subjectName), row.status, n)
			addStatus(
				bucket(months, session.date.toISOString().slice(0, 7)),
				row.status,
				n
			)
		}

		const students = new Map<string, MutableCounts>()
		for (const row of byStudent) {
			addStatus(
				bucket(students, row.studentId),
				row.status,
				row._count._all
			)
		}

		return {
			groupId,
			academicYear,
			month: periodMonth,
			sessions: sessions.length,
			totals: finalize(totals),
			students: [...students].map(([studentId, c]) => ({
				studentId,
				...finalize(c)
			})),
			subjects: [...subjects]
				.map(([subjectName, c]) => ({
					subjectName,
					sessions: subjectSessions.get(subjectName) ?? 0,
					...finalize(c)
				}))
				.sort((a, b) =>
					a.subjectName.localeCompare(b.subjectName, 'uk')
				),
			months: [...months]
				.map(([month, c]) => ({ month, ...finalize(c) }))
				.sort((a, b) => a.month.localeCompare(b.month))
		}
	}

	/**
	 * Відвідуваність студента за навчальний рік — усі його відмітки, зокрема
	 * з попередньої групи, якщо його переведено протягом року.
	 */
	public async studentAttendance(
		groupId: string,
		studentId: string,
		month?: string
	): Promise<StudentAttendanceDto> {
		const student = await this.prisma.student.findFirst({
			where: { id: studentId, groupId },
			select: { id: true }
		})
		if (!student)
			throw new NotFoundException('Студента не знайдено в цій групі.')

		const { academicYear, month: periodMonth, where } = this.period(month)
		const records = await this.prisma.attendanceRecord.findMany({
			where: { studentId, lessonSession: where },
			select: {
				status: true,
				comment: true,
				lessonSession: {
					select: {
						date: true,
						slotNumber: true,
						subjectName: true,
						lessonType: true
					}
				}
			}
		})

		const totals = emptyCounts()
		const subjects = new Map<string, MutableCounts>()
		const misses: StudentAttendanceMissDto[] = []

		for (const r of records) {
			const s = r.lessonSession
			addStatus(totals, r.status)
			addStatus(bucket(subjects, s.subjectName), r.status)
			if (r.status !== AttendanceStatus.PRESENT) {
				misses.push({
					date: s.date.toISOString().slice(0, 10),
					slotNumber: s.slotNumber,
					subjectName: s.subjectName,
					lessonType: s.lessonType,
					status: r.status,
					comment: r.comment
				})
			}
		}

		misses.sort(
			(a, b) =>
				b.date.localeCompare(a.date) || b.slotNumber - a.slotNumber
		)

		return {
			studentId,
			academicYear,
			month: periodMonth,
			totals: finalize(totals),
			subjects: [...subjects]
				.map(([subjectName, c]) => ({ subjectName, ...finalize(c) }))
				.sort((a, b) =>
					a.subjectName.localeCompare(b.subjectName, 'uk')
				),
			misses
		}
	}
}
