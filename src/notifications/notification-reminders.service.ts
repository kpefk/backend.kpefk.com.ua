import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'

import {
	AttendanceScheduleService,
	type ResolvedLesson
} from '@/attendance/attendance-schedule.service'
import { AttendanceSummaryService } from '@/attendance/attendance-summary.service'
import {
	academicYearOf,
	parseDateOnly,
	semesterMatchesTerm,
	termOf
} from '@/attendance/attendance.calendar'
import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'
import { bellForSlot } from '@/schedule/schedule.constants'

import { KYIV_TIME_ZONE, kyivNow, parseClock } from './kyiv-time'
import { attendanceRiskText, journalReminderText } from './notification-texts'
import { NotificationsService, type NotifyInput } from './notifications.service'

/** Крок cron нагадування про журнал, хв. */
const JOURNAL_TICK_MIN = 15
/** Поріг відвідуваності за семестр, %. */
export const ATTENDANCE_RISK_THRESHOLD = 75
/**
 * Мінімум проведених занять, після якого відсоток щось означає: на початку
 * семестру одна пропущена пара з трьох дала б «ризик» 66%.
 */
export const ATTENDANCE_RISK_MIN_LESSONS = 10

/**
 * Чи потрапляє час нагадування в поточний 15-хвилинний тік:
 * (tick − 15, tick], де tick — початок поточного кварталу години.
 */
export function inReminderTick(reminderMinutes: number, nowMinutes: number) {
	const tick = Math.floor(nowMinutes / JOURNAL_TICK_MIN) * JOURNAL_TICK_MIN
	return reminderMinutes > tick - JOURNAL_TICK_MIN && reminderMinutes <= tick
}

/** Відсоток присутності (PRESENT + LATE) з підсумку по дисциплінах. */
export function semesterAttendance(
	disciplines: readonly {
		totalLessons: number
		attended: number
		late: number
	}[]
): { total: number; percent: number } {
	let total = 0
	let present = 0
	for (const d of disciplines) {
		total += d.totalLessons
		present += d.attended + d.late
	}
	return {
		total,
		percent: total > 0 ? Math.round((present / total) * 100) : 100
	}
}

/**
 * Нагадування за розкладом (cron, час — Europe/Kyiv):
 * - журнал: кожні 15 хв викладачам, чий `journalReminderTime` настав, якщо
 *   сьогоднішні завершені пари (свої або заміни) без відміток — не частіше
 *   разу на день (маркер — collapseKey `journal:{teacherId}:{date}`);
 * - відвідуваність: щодня, студенту і куратору — раз на семестр
 *   (маркер — collapseKey `attendance-risk:{studentId}:{рік}:{семестр}`).
 */
@Injectable()
export class NotificationRemindersService {
	private readonly logger = new Logger(NotificationRemindersService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly notifications: NotificationsService,
		private readonly attendanceSchedule: AttendanceScheduleService,
		private readonly attendanceSummary: AttendanceSummaryService
	) {}

	@Cron('*/15 * * * *', {
		name: 'notifications-journal-reminder',
		timeZone: KYIV_TIME_ZONE
	})
	public async scheduledJournalReminders(): Promise<void> {
		try {
			await this.sendJournalReminders(new Date())
		} catch (error) {
			this.logger.error(
				`Нагадування про журнал впало: ${error instanceof Error ? error.message : String(error)}`
			)
		}
	}

	@Cron('0 4 * * *', {
		name: 'notifications-attendance-risk',
		timeZone: KYIV_TIME_ZONE
	})
	public async scheduledAttendanceRisk(): Promise<void> {
		try {
			await this.checkAttendanceRisk(new Date())
		} catch (error) {
			this.logger.error(
				`Перевірка ризику відвідуваності впала: ${error instanceof Error ? error.message : String(error)}`
			)
		}
	}

	/** @returns скільки викладачів отримали нагадування. */
	public async sendJournalReminders(now: Date): Promise<number> {
		const kyiv = kyivNow(now)
		const teachers = await this.prisma.teacher.findMany({
			where: { userId: { not: null }, user: { isActive: true } },
			select: { id: true, userId: true }
		})
		const withUser = teachers.filter(
			(t): t is { id: string; userId: string } => t.userId !== null
		)
		const prefs = await this.notifications.getPrefsMap(
			withUser.map(t => t.userId)
		)

		let sent = 0
		for (const teacher of withUser) {
			const p = prefs.get(teacher.userId)
			if (!p?.journalReminder) continue
			const at = parseClock(p.journalReminderTime)
			if (at === null || !inReminderTick(at, kyiv.minutes)) continue

			const collapseKey = `journal:${teacher.id}:${kyiv.date}`
			if (await this.notifications.existsWithCollapseKey(collapseKey)) {
				continue
			}

			const missing = await this.countUnfilledLessons(
				teacher.id,
				kyiv.date,
				kyiv.minutes
			)
			if (missing === 0) continue

			await this.notifications.notify(
				[
					{
						userId: teacher.userId,
						type: 'JOURNAL_REMINDER',
						...journalReminderText(missing),
						data: { route: '/journal', date: kyiv.date },
						collapseKey,
						eventDate: kyiv.date
					}
				],
				now
			)
			sent++
		}
		return sent
	}

	/**
	 * Завершені сьогодні пари викладача (свої й заміни; скасовані й ті, що
	 * забрала практика, сюди не потрапляють), для яких немає сторінки журналу
	 * з відмітками.
	 */
	private async countUnfilledLessons(
		teacherId: string,
		date: string,
		nowMinutes: number
	): Promise<number> {
		const day = parseDateOnly(date)
		const lessons = await this.attendanceSchedule.resolveForTeacher(
			teacherId,
			day
		)
		const ended = lessons.filter(l => lessonEnded(l, nowMinutes))
		if (ended.length === 0) return 0

		const sessions = await this.prisma.lessonSession.findMany({
			where: {
				date: day,
				deletedAt: null,
				groupId: { in: [...new Set(ended.map(l => l.groupId))] },
				records: { some: {} }
			},
			select: { groupId: true, slotNumber: true, subgroupNumber: true }
		})
		return ended.filter(
			l =>
				!sessions.some(
					s =>
						s.groupId === l.groupId &&
						s.slotNumber === l.slotNumber &&
						(s.subgroupNumber === 0 ||
							s.subgroupNumber === (l.subgroupNumber ?? 0))
				)
		).length
	}

	/**
	 * Студенти, чия відвідуваність за поточний семестр уперше впала нижче 75%.
	 * Відсоток рахує наявний AttendanceSummaryService — тут лише агрегація.
	 * @returns скільки студентів позначено як «ризик».
	 */
	public async checkAttendanceRisk(now: Date): Promise<number> {
		const day = parseDateOnly(kyivNow(now).date)
		const academicYear = academicYearOf(day)
		const term = termOf(day)

		const periods = await this.prisma.lessonSession.groupBy({
			by: ['groupId', 'semesterNumber'],
			where: { academicYear, deletedAt: null }
		})

		let flagged = 0
		for (const { groupId, semesterNumber } of periods) {
			if (!semesterMatchesTerm(semesterNumber, term)) continue
			flagged += await this.checkGroupAttendance(
				groupId,
				academicYear,
				semesterNumber,
				now
			)
		}
		return flagged
	}

	private async checkGroupAttendance(
		groupId: string,
		academicYear: string,
		semesterNumber: number,
		now: Date
	): Promise<number> {
		const group = await this.prisma.group.findUnique({
			where: { id: groupId },
			select: {
				curator: {
					select: {
						userId: true,
						user: { select: { isActive: true } }
					}
				}
			}
		})
		const curatorUserId =
			group?.curator?.userId && group.curator.user?.isActive
				? group.curator.userId
				: null

		const students = await this.prisma.student.findMany({
			where: { groupId, ...activeStudentWhere() },
			select: {
				id: true,
				personFIO: true,
				userId: true,
				user: { select: { isActive: true } }
			}
		})
		const studentUserIds = students
			.filter(s => s.userId !== null && s.user?.isActive)
			.map(s => s.userId as string)
		const prefs = await this.notifications.getPrefsMap(
			curatorUserId ? [...studentUserIds, curatorUserId] : studentUserIds
		)
		const curatorWants =
			curatorUserId !== null &&
			prefs.get(curatorUserId)?.curatorAttendance === true

		let flagged = 0
		for (const student of students) {
			const studentUserId =
				student.userId !== null && student.user?.isActive
					? student.userId
					: null
			const studentWants =
				studentUserId !== null &&
				prefs.get(studentUserId)?.attendance === true
			// Нікому сповіщати — не рахуємо зайвий раз.
			if (!studentWants && !curatorWants) continue

			const collapseKey = `attendance-risk:${student.id}:${academicYear}:${semesterNumber}`
			if (await this.notifications.existsWithCollapseKey(collapseKey)) {
				continue
			}

			const summary =
				await this.attendanceSummary.getStudentSemesterSummary(
					student.id,
					academicYear,
					semesterNumber
				)
			const { total, percent } = semesterAttendance(summary.disciplines)
			if (
				total < ATTENDANCE_RISK_MIN_LESSONS ||
				percent >= ATTENDANCE_RISK_THRESHOLD
			) {
				continue
			}

			const inputs: NotifyInput[] = []
			if (studentWants && studentUserId) {
				inputs.push({
					userId: studentUserId,
					type: 'ATTENDANCE_RISK',
					...attendanceRiskText({
						percent,
						audience: 'student',
						studentName: student.personFIO
					}),
					data: { route: '/attendance', studentId: student.id },
					collapseKey,
					eventDate: null
				})
			}
			if (curatorWants && curatorUserId) {
				inputs.push({
					userId: curatorUserId,
					type: 'ATTENDANCE_RISK',
					...attendanceRiskText({
						percent,
						audience: 'curator',
						studentName: student.personFIO
					}),
					data: {
						route: '/group/attendance',
						studentId: student.id,
						groupId
					},
					collapseKey,
					eventDate: null
				})
			}
			await this.notifications.notify(inputs, now)
			flagged++
		}
		return flagged
	}
}

function lessonEnded(lesson: ResolvedLesson, nowMinutes: number): boolean {
	const bell = bellForSlot(lesson.shift, lesson.slotNumber)
	if (!bell) return true
	const end = parseClock(bell.end)
	return end === null || end <= nowMinutes
}
