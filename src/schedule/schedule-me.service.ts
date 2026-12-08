import { BadRequestException, Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'

import { academicYearOf, parseDateOnly } from '@/attendance/attendance.calendar'
import {
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { PrismaService } from '@/prisma/prisma.service'

import type { MyScheduleDto } from './dto/schedule-me.dto'
import {
	buildMySchedule,
	daysInRange,
	type MeEntry,
	type MeSubstitution,
	type MeViewer,
	teacherShortName
} from './schedule-me'
import { toDateOnly } from './schedule-period'
import type { PracticeWindow } from './schedule-practice'

/** Найдовший діапазон одного запиту, днів. */
export const MY_SCHEDULE_MAX_DAYS = 31
const DAY_MS = 24 * 60 * 60 * 1000
/** Запас для пошуку перенесень (MOVED) у межах тижня. */
const SCAN_MARGIN_MS = 7 * DAY_MS

const TEACHER_REF_SELECT = {
	id: true,
	lastName: true,
	firstName: true,
	middleName: true
} satisfies Prisma.TeacherSelect

const CLASSROOM_REF_SELECT = {
	id: true,
	number: true,
	name: true
} satisfies Prisma.ClassroomSelect

const ENTRY_SELECT = {
	id: true,
	dayOfWeek: true,
	slotNumber: true,
	weekParity: true,
	subgroupNumber: true,
	dateFrom: true,
	dateTo: true,
	lessonType: true,
	curriculumComponentTermId: true,
	onlineUrl: true,
	teacher: { select: TEACHER_REF_SELECT },
	classroom: { select: CLASSROOM_REF_SELECT },
	curriculumComponentTerm: {
		select: {
			component: { select: { code: true, name: true } },
			workingTerms: WORKING_OVERRIDES_ARGS
		}
	},
	schedule: {
		select: {
			academicYear: true,
			semesterNumber: true,
			validFrom: true,
			validTo: true,
			groupId: true,
			group: { select: { name: true, shift: true } }
		}
	}
} satisfies Prisma.ScheduleEntrySelect

type EntryRow = Prisma.ScheduleEntryGetPayload<{ select: typeof ENTRY_SELECT }>

/**
 * GET /schedule/me — конкретні заняття поточного користувача по датах:
 * студент — своєї групи (з урахуванням підгрупи), викладач — свої плюс ті,
 * де він заміняючий, мінус передані іншому. Лише опубліковані розклади.
 */
@Injectable()
export class ScheduleMeService {
	public constructor(private readonly prisma: PrismaService) {}

	public async getMySchedule(
		userId: string,
		fromValue: string,
		toValue: string
	): Promise<MyScheduleDto> {
		const from = this.parseDay(fromValue, 'from')
		const to = this.parseDay(toValue, 'to')
		if (to < from) {
			throw new BadRequestException('to не може бути раніше за from.')
		}
		const days = daysInRange(from, to)
		if (days.length > MY_SCHEDULE_MAX_DAYS) {
			throw new BadRequestException(
				`Діапазон не може перевищувати ${MY_SCHEDULE_MAX_DAYS} днів.`
			)
		}

		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: {
				student: { select: { id: true, groupId: true } },
				teacher: { select: { id: true } }
			}
		})

		const scanFrom = new Date(from.getTime() - SCAN_MARGIN_MS)
		const scanTo = new Date(to.getTime() + SCAN_MARGIN_MS)
		const academicYears = [
			...new Set([academicYearOf(scanFrom), academicYearOf(scanTo)])
		]

		const result: MyScheduleDto = {
			from: toDateOnly(from),
			to: toDateOnly(to),
			days: days.map(d => ({
				date: toDateOnly(d),
				dayOfWeek: d.getUTCDay() === 0 ? 7 : d.getUTCDay(),
				lessons: []
			}))
		}

		// Користувач може бути і студентом, і викладачем — зводимо обидва.
		const parts: MyScheduleDto['days'][] = []
		if (user?.student?.groupId) {
			parts.push(
				await this.studentDays(
					user.student.id,
					user.student.groupId,
					days,
					academicYears,
					scanFrom,
					scanTo
				)
			)
		}
		if (user?.teacher) {
			parts.push(
				await this.teacherDays(
					user.teacher.id,
					days,
					academicYears,
					scanFrom,
					scanTo
				)
			)
		}
		for (const part of parts) {
			part.forEach((day, i) =>
				result.days[i].lessons.push(...day.lessons)
			)
		}
		if (parts.length > 1) {
			for (const day of result.days) {
				day.lessons.sort((a, b) => a.slotNumber - b.slotNumber)
			}
		}
		return result
	}

	private async studentDays(
		studentId: string,
		groupId: string,
		days: Date[],
		academicYears: string[],
		scanFrom: Date,
		scanTo: Date
	): Promise<MyScheduleDto['days']> {
		const [entries, subgroups] = await Promise.all([
			this.prisma.scheduleEntry.findMany({
				where: {
					schedule: {
						groupId,
						status: 'PUBLISHED',
						academicYear: { in: academicYears }
					}
				},
				select: ENTRY_SELECT
			}),
			this.prisma.studentSubgroup.findMany({
				where: { studentId },
				select: {
					curriculumComponentTermId: true,
					subgroupNumber: true
				}
			})
		])
		const viewer: MeViewer = {
			kind: 'student',
			subgroupByTerm: new Map(
				subgroups.map(s => [
					s.curriculumComponentTermId,
					s.subgroupNumber
				])
			)
		}
		return this.build(entries, days, viewer, scanFrom, scanTo)
	}

	private async teacherDays(
		teacherId: string,
		days: Date[],
		academicYears: string[],
		scanFrom: Date,
		scanTo: Date
	): Promise<MyScheduleDto['days']> {
		const published = {
			status: 'PUBLISHED',
			academicYear: { in: academicYears }
		} satisfies Prisma.ScheduleWhereInput
		const [own, replacing] = await Promise.all([
			this.prisma.scheduleEntry.findMany({
				where: { teacherId, schedule: published },
				select: ENTRY_SELECT
			}),
			this.prisma.scheduleEntry.findMany({
				where: {
					schedule: published,
					substitutions: {
						some: {
							type: 'TEACHER_CHANGE',
							replacementTeacherId: teacherId,
							date: {
								gte: scanFrom,
								lt: new Date(scanTo.getTime() + DAY_MS)
							}
						}
					}
				},
				select: ENTRY_SELECT
			})
		])
		const entries = new Map<string, EntryRow>()
		for (const e of [...own, ...replacing]) entries.set(e.id, e)
		return this.build(
			[...entries.values()],
			days,
			{ kind: 'teacher', teacherId },
			scanFrom,
			scanTo
		)
	}

	private async build(
		rows: EntryRow[],
		days: Date[],
		viewer: MeViewer,
		scanFrom: Date,
		scanTo: Date
	): Promise<MyScheduleDto['days']> {
		if (rows.length === 0) {
			return buildMySchedule({
				days,
				entries: [],
				substitutions: [],
				viewer
			})
		}
		const scanEnd = new Date(scanTo.getTime() + DAY_MS)
		const [subs, practices] = await Promise.all([
			this.prisma.scheduleSubstitution.findMany({
				where: {
					entryId: { in: rows.map(r => r.id) },
					date: { gte: scanFrom, lt: scanEnd }
				},
				select: {
					entryId: true,
					date: true,
					type: true,
					newDayOfWeek: true,
					newSlotNumber: true,
					reason: true,
					replacementTeacher: { select: TEACHER_REF_SELECT },
					replacementClassroom: { select: CLASSROOM_REF_SELECT }
				}
			}),
			this.prisma.groupPracticePeriod.findMany({
				where: {
					groupId: {
						in: [...new Set(rows.map(r => r.schedule.groupId))]
					},
					dateFrom: { lte: scanEnd },
					dateTo: { gte: scanFrom }
				},
				select: {
					groupId: true,
					dateFrom: true,
					dateTo: true,
					mode: true,
					daysOfWeek: true,
					slotFrom: true,
					slotTo: true
				}
			})
		])

		const practiceByGroup = new Map<string, PracticeWindow[]>()
		for (const { groupId, ...window } of practices) {
			const list = practiceByGroup.get(groupId) ?? []
			list.push(window)
			practiceByGroup.set(groupId, list)
		}

		const substitutions: MeSubstitution[] = subs.map(s => ({
			entryId: s.entryId,
			date: toDateOnly(s.date),
			type: s.type,
			newDayOfWeek: s.newDayOfWeek,
			newSlotNumber: s.newSlotNumber,
			reason: s.reason,
			replacementTeacher: s.replacementTeacher
				? {
						id: s.replacementTeacher.id,
						shortName: teacherShortName(s.replacementTeacher)
					}
				: null,
			replacementClassroom: s.replacementClassroom
		}))

		return buildMySchedule({
			days,
			entries: rows.map(toMeEntry),
			substitutions,
			viewer,
			practices: practiceByGroup
		})
	}

	private parseDay(value: string, field: string): Date {
		let date: Date
		try {
			date = parseDateOnly(value)
		} catch {
			throw new BadRequestException(`${field}: некоректна дата.`)
		}
		if (Number.isNaN(date.getTime()) || toDateOnly(date) !== value) {
			throw new BadRequestException(`${field}: некоректна дата.`)
		}
		return date
	}
}

function toMeEntry(e: EntryRow): MeEntry {
	return {
		id: e.id,
		dayOfWeek: e.dayOfWeek,
		slotNumber: e.slotNumber,
		weekParity: e.weekParity,
		subgroupNumber: e.subgroupNumber,
		dateFrom: e.dateFrom,
		dateTo: e.dateTo,
		lessonType: e.lessonType,
		curriculumComponentTermId: e.curriculumComponentTermId,
		subjectName: effectiveSubjectName(
			e.curriculumComponentTerm.component.name,
			e.curriculumComponentTerm.workingTerms
		),
		componentCode: e.curriculumComponentTerm.component.code,
		teacher: e.teacher
			? { id: e.teacher.id, shortName: teacherShortName(e.teacher) }
			: null,
		classroom: e.classroom,
		onlineUrl: e.onlineUrl,
		schedule: {
			academicYear: e.schedule.academicYear,
			semesterNumber: e.schedule.semesterNumber,
			validFrom: e.schedule.validFrom,
			validTo: e.schedule.validTo,
			groupId: e.schedule.groupId,
			groupName: e.schedule.group.name,
			shift: e.schedule.group.shift
		}
	}
}
