import { Injectable } from '@nestjs/common'
import type { NotificationType, Prisma, SubstitutionType } from '@prisma/client'

import {
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'
import { movedTarget, teacherShortName } from '@/schedule/schedule-me'

import { kyivNow } from './kyiv-time'
import { isRelevantEventDate } from './notification-rules'
import {
	type LessonChangeText,
	type NotificationText,
	schedulePublishedText,
	substitutionAssignedText,
	substitutionRemovedText,
	substitutionText
} from './notification-texts'
import type {
	SubstitutionRemovedEvent,
	SubstitutionSnapshot,
	SubstitutionUpsertedEvent
} from './notification.events'
import { NotificationsService, type NotifyInput } from './notifications.service'

const TYPE_OF_SUBSTITUTION: Record<SubstitutionType, NotificationType> = {
	CANCELLED: 'SCHEDULE_CANCELLED',
	TEACHER_CHANGE: 'SCHEDULE_TEACHER_CHANGE',
	ROOM_CHANGE: 'SCHEDULE_ROOM_CHANGE',
	MOVED: 'SCHEDULE_MOVED'
}

const TEACHER_SELECT = {
	lastName: true,
	firstName: true,
	middleName: true,
	userId: true,
	user: { select: { isActive: true } }
} satisfies Prisma.TeacherSelect

const ENTRY_SELECT = {
	id: true,
	slotNumber: true,
	subgroupNumber: true,
	curriculumComponentTermId: true,
	teacher: { select: TEACHER_SELECT },
	classroom: { select: { number: true } },
	curriculumComponentTerm: {
		select: {
			component: { select: { name: true } },
			workingTerms: WORKING_OVERRIDES_ARGS
		}
	},
	schedule: {
		select: {
			status: true,
			groupId: true,
			group: {
				select: {
					name: true,
					curator: { select: { userId: true } }
				}
			}
		}
	}
} satisfies Prisma.ScheduleEntrySelect

type EntryContext = Prisma.ScheduleEntryGetPayload<{
	select: typeof ENTRY_SELECT
}>
type TeacherRow = Prisma.TeacherGetPayload<{ select: typeof TEACHER_SELECT }>

/** Отримувач і роль, від якої залежить текст. */
type Audience = 'general' | 'assigned' | 'replacement-removed'

/**
 * Визначає отримувачів і тексти сповіщень про розклад. Викликається з
 * NotificationsListener — сервіси розкладу про сповіщення нічого не знають.
 *
 * Хто отримує зміну заняття E на дату D:
 * - студенти групи E (з урахуванням підгрупи через StudentSubgroup);
 * - основний викладач E;
 * - для TEACHER_CHANGE — заміняючий викладач (SUBSTITUTION_ASSIGNED);
 * - куратор групи — лише з увімкненим `curatorGroupSchedule`.
 * Лише користувачі з активним акаунтом (Student.userId / Teacher.userId).
 */
@Injectable()
export class ScheduleNotificationsService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly notifications: NotificationsService
	) {}

	public async onSubstitutionUpserted(
		event: SubstitutionUpsertedEvent
	): Promise<void> {
		const { current, previous } = event
		const ctx = await this.loadContext(current)
		if (!ctx) return

		const text = await this.buildChangeText(ctx.entry, current, ctx.today)
		const recipients = await this.baseRecipients(ctx.entry)
		const audiences = new Map<string, Audience>(
			recipients.map(id => [id, 'general'])
		)

		// Попередній заміняючий, якого зняли (заміну змінили на іншу), має знати,
		// що йти на пару вже не треба.
		const prevReplacement =
			previous?.type === 'TEACHER_CHANGE'
				? previous.replacementTeacherId
				: null
		const newReplacement =
			current.type === 'TEACHER_CHANGE'
				? current.replacementTeacherId
				: null
		if (prevReplacement && prevReplacement !== newReplacement) {
			const userId = await this.activeTeacherUserId(prevReplacement)
			if (userId) audiences.set(userId, 'replacement-removed')
		}
		if (newReplacement) {
			const userId = await this.activeTeacherUserId(newReplacement)
			if (userId) audiences.set(userId, 'assigned')
		}

		await this.notifications.notify(
			[...audiences].map(([userId, audience]) =>
				this.toInput(userId, audience, ctx.entry, current, text, {
					general: TYPE_OF_SUBSTITUTION[current.type],
					generalText: substitutionText(text)
				})
			)
		)
	}

	public async onSubstitutionRemoved(
		event: SubstitutionRemovedEvent
	): Promise<void> {
		const { removed } = event
		const ctx = await this.loadContext(removed)
		if (!ctx) return

		const text = await this.buildChangeText(ctx.entry, removed, ctx.today)
		const recipients = await this.baseRecipients(ctx.entry)
		const audiences = new Map<string, Audience>(
			recipients.map(id => [id, 'general'])
		)
		if (removed.type === 'TEACHER_CHANGE' && removed.replacementTeacherId) {
			const userId = await this.activeTeacherUserId(
				removed.replacementTeacherId
			)
			if (userId) audiences.set(userId, 'replacement-removed')
		}

		await this.notifications.notify(
			[...audiences].map(([userId, audience]) =>
				this.toInput(userId, audience, ctx.entry, removed, text, {
					general: 'SCHEDULE_SUBSTITUTION_REMOVED',
					generalText: substitutionRemovedText(text, 'general')
				})
			)
		)
	}

	/** SCHEDULE_PUBLISHED: студентам групи та викладачам занять розкладу. */
	public async onSchedulesPublished(scheduleIds: string[]): Promise<void> {
		for (const scheduleId of [...new Set(scheduleIds)]) {
			const schedule = await this.prisma.schedule.findUnique({
				where: { id: scheduleId },
				select: {
					status: true,
					groupId: true,
					academicYear: true,
					semesterNumber: true,
					group: { select: { name: true } },
					entries: {
						select: { teacher: { select: TEACHER_SELECT } }
					}
				}
			})
			if (!schedule || schedule.status !== 'PUBLISHED') continue

			const meta = {
				groupName: schedule.group.name,
				semesterNumber: schedule.semesterNumber,
				academicYear: schedule.academicYear
			}
			const data = {
				route: '/schedule',
				scheduleId,
				groupId: schedule.groupId
			}
			const collapseKey = `published:${scheduleId}`

			const students = await this.studentUserIds(schedule.groupId, null)
			const teachers = new Set(
				schedule.entries
					.map(e => activeUserId(e.teacher))
					.filter((id): id is string => id !== null)
			)
			const inputs: NotifyInput[] = []
			for (const userId of students) {
				const text = schedulePublishedText({
					...meta,
					audience: 'student'
				})
				inputs.push({
					userId,
					type: 'SCHEDULE_PUBLISHED',
					...text,
					data,
					collapseKey,
					eventDate: null
				})
			}
			for (const userId of teachers) {
				if (students.includes(userId)) continue
				const text = schedulePublishedText({
					...meta,
					audience: 'teacher'
				})
				inputs.push({
					userId,
					type: 'SCHEDULE_PUBLISHED',
					...text,
					data,
					collapseKey,
					eventDate: null
				})
			}
			await this.notifications.notify(inputs)
		}
	}

	// ── Helpers ─────────────────────────────────────────────────────────────

	/** Контекст заняття; null — сповіщати не треба (минуле, чернетка, немає заняття). */
	private async loadContext(
		snapshot: SubstitutionSnapshot
	): Promise<{ entry: EntryContext; today: string } | null> {
		const now = kyivNow()
		const today = now.date
		if (!isRelevantEventDate(snapshot.date, now)) return null
		const entry = await this.prisma.scheduleEntry.findUnique({
			where: { id: snapshot.entryId },
			select: ENTRY_SELECT
		})
		// Чернетку студенти не бачать — і зміни в ній їм нічого не кажуть.
		if (!entry || entry.schedule.status !== 'PUBLISHED') return null
		return { entry, today }
	}

	private async buildChangeText(
		entry: EntryContext,
		snapshot: SubstitutionSnapshot,
		today: string
	): Promise<LessonChangeText> {
		const [replacementTeacher, replacementRoom] = await Promise.all([
			snapshot.replacementTeacherId
				? this.prisma.teacher.findUnique({
						where: { id: snapshot.replacementTeacherId },
						select: {
							lastName: true,
							firstName: true,
							middleName: true
						}
					})
				: null,
			snapshot.replacementClassroomId
				? this.prisma.classroom.findUnique({
						where: { id: snapshot.replacementClassroomId },
						select: { number: true }
					})
				: null
		])

		return {
			type: snapshot.type,
			date: snapshot.date,
			today,
			subjectName: effectiveSubjectName(
				entry.curriculumComponentTerm.component.name,
				entry.curriculumComponentTerm.workingTerms
			),
			slotNumber: entry.slotNumber,
			groupName: entry.schedule.group.name,
			originalTeacher: entry.teacher
				? teacherShortName(entry.teacher)
				: null,
			replacementTeacher: replacementTeacher
				? teacherShortName(replacementTeacher)
				: null,
			originalRoom: entry.classroom?.number ?? null,
			replacementRoom: replacementRoom?.number ?? null,
			movedTo:
				snapshot.type === 'MOVED'
					? movedTarget(snapshot, entry.slotNumber)
					: null,
			reason: snapshot.reason
		}
	}

	/** Студенти (з підгрупою), основний викладач і — за налаштуванням — куратор. */
	private async baseRecipients(entry: EntryContext): Promise<string[]> {
		const recipients = new Set(
			await this.studentUserIds(entry.schedule.groupId, {
				curriculumComponentTermId: entry.curriculumComponentTermId,
				subgroupNumber: entry.subgroupNumber
			})
		)
		const teacherUserId = activeUserId(entry.teacher)
		if (teacherUserId) recipients.add(teacherUserId)

		const curatorUserId = entry.schedule.group.curator?.userId ?? null
		if (curatorUserId && !recipients.has(curatorUserId)) {
			const prefs = await this.notifications.getPrefsMap([curatorUserId])
			const active = await this.prisma.user.findFirst({
				where: { id: curatorUserId, isActive: true },
				select: { id: true }
			})
			if (active && prefs.get(curatorUserId)?.curatorGroupSchedule) {
				recipients.add(curatorUserId)
			}
		}
		return [...recipients]
	}

	/** userId активних студентів групи; для підгрупового заняття — лише цієї підгрупи. */
	private async studentUserIds(
		groupId: string,
		subgroup: {
			curriculumComponentTermId: string
			subgroupNumber: number | null
		} | null
	): Promise<string[]> {
		const subgroupFilter: Prisma.StudentWhereInput =
			subgroup && subgroup.subgroupNumber !== null
				? {
						subgroups: {
							some: {
								curriculumComponentTermId:
									subgroup.curriculumComponentTermId,
								subgroupNumber: subgroup.subgroupNumber
							}
						}
					}
				: {}
		const students = await this.prisma.student.findMany({
			where: {
				AND: [
					{ groupId },
					activeStudentWhere(),
					subgroupFilter,
					{ user: { isActive: true } }
				]
			},
			select: { userId: true }
		})
		return students
			.map(s => s.userId)
			.filter((id): id is string => id !== null)
	}

	private async activeTeacherUserId(
		teacherId: string
	): Promise<string | null> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id: teacherId },
			select: TEACHER_SELECT
		})
		return activeUserId(teacher)
	}

	private toInput(
		userId: string,
		audience: Audience,
		entry: EntryContext,
		snapshot: SubstitutionSnapshot,
		text: LessonChangeText,
		general: { general: NotificationType; generalText: NotificationText }
	): NotifyInput {
		const data = {
			route: '/schedule',
			date: snapshot.date,
			entryId: entry.id,
			groupId: entry.schedule.groupId,
			substitutionType: snapshot.type
		}
		const groupKey = `schedule:${entry.schedule.groupId}:${snapshot.date}`
		const assignedKey = `assigned:${entry.id}:${snapshot.date}`
		switch (audience) {
			case 'assigned':
				return {
					userId,
					type: 'SUBSTITUTION_ASSIGNED',
					...substitutionAssignedText(text),
					data,
					collapseKey: assignedKey,
					eventDate: snapshot.date
				}
			case 'replacement-removed':
				return {
					userId,
					type: 'SCHEDULE_SUBSTITUTION_REMOVED',
					...substitutionRemovedText(text, 'replacement'),
					data,
					collapseKey: assignedKey,
					eventDate: snapshot.date
				}
			case 'general':
				return {
					userId,
					type: general.general,
					...general.generalText,
					data,
					collapseKey: groupKey,
					eventDate: snapshot.date
				}
		}
	}
}

function activeUserId(teacher: TeacherRow | null): string | null {
	if (!teacher?.userId || !teacher.user?.isActive) return null
	return teacher.userId
}
