import type { LessonType, SubstitutionType, WeekParity } from '@prisma/client'

import {
	academicYearOf,
	entryVisibleOnDate,
	isoWeekday,
	semesterMatchesTerm,
	termOf,
	weekParityOf
} from '@/attendance/attendance.calendar'

import type {
	MyClassroomRefDto,
	MyLessonDto,
	MyLessonStateDto,
	MyScheduleDayDto,
	MyTeacherRefDto
} from './dto/schedule-me.dto'
import {
	mondayOf,
	toDateOnly,
	weekParityFrom,
	withinStoredPeriod
} from './schedule-period'
import { findBlockingPractice, type PracticeWindow } from './schedule-practice'
import { entryActiveOnDate } from './schedule-saturday'
import { bellForSlot } from './schedule.constants'

/**
 * «Мій розклад» на календарні дати (мобільний застосунок): розгортає тижневий
 * шаблон опублікованих розкладів у конкретні заняття й застосовує заміни.
 *
 * Чисті функції без БД. Правила видимості заняття на дату — ті самі, що й у
 * журналі (AttendanceScheduleService): збережений період розкладу, парність
 * від його початку (або від 1 вересня / 1 лютого), суботні межі дат,
 * семестр навчального року; заняття груп на практиці не показуються.
 */

const DAY_MS = 24 * 60 * 60 * 1000

export interface MeScheduleMeta {
	academicYear: string
	semesterNumber: number
	validFrom: Date | null
	validTo: Date | null
	groupId: string
	groupName: string
	shift: number
}

export interface MeEntry {
	id: string
	dayOfWeek: number
	slotNumber: number
	weekParity: WeekParity
	subgroupNumber: number | null
	dateFrom: Date | null
	dateTo: Date | null
	lessonType: LessonType
	curriculumComponentTermId: string
	subjectName: string
	componentCode: string | null
	teacher: MyTeacherRefDto | null
	classroom: MyClassroomRefDto | null
	onlineUrl: string | null
	schedule: MeScheduleMeta
}

export interface MeSubstitution {
	entryId: string
	/** `YYYY-MM-DD`. */
	date: string
	type: SubstitutionType
	newDayOfWeek: number | null
	newSlotNumber: number | null
	replacementTeacher: MyTeacherRefDto | null
	replacementClassroom: MyClassroomRefDto | null
	reason: string | null
}

export type MeViewer =
	| {
			kind: 'student'
			/** curriculumComponentTermId → номер підгрупи студента. */
			subgroupByTerm: ReadonlyMap<string, number>
	  }
	| { kind: 'teacher'; teacherId: string }

/** `Ткачук М. І.` */
export function teacherShortName(t: {
	lastName: string
	firstName: string
	middleName: string | null
}): string {
	const initials = [t.firstName, t.middleName]
		.filter((p): p is string => p !== null && p.trim().length > 0)
		.map(p => `${p.trim().charAt(0)}.`)
		.join(' ')
	return initials ? `${t.lastName} ${initials}` : t.lastName
}

/** Календарні дні [from, to] включно (UTC-північ). */
export function daysInRange(from: Date, to: Date): Date[] {
	const days: Date[] = []
	for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) {
		days.push(new Date(t))
	}
	return days
}

/** Чи відбувається заняття тижневого шаблону в цю дату (до замін). */
export function entryOccursOn(entry: MeEntry, date: Date): boolean {
	if (isoWeekday(date) !== entry.dayOfWeek) return false
	const s = entry.schedule
	if (academicYearOf(date) !== s.academicYear) return false
	const term = termOf(date)
	if (!semesterMatchesTerm(s.semesterNumber, term)) return false
	if (!withinStoredPeriod(date, s)) return false
	const parity = s.validFrom
		? weekParityFrom(date, s.validFrom)
		: weekParityOf(date, s.academicYear, term)
	if (!entryVisibleOnDate(entry.weekParity, parity)) return false
	return entryActiveOnDate(entry, date)
}

/**
 * Підгрупове заняття студент бачить, лише якщо він у цій підгрупі. Поки
 * поділу на підгрупи для дисципліни немає — показуємо всі підгрупи, щоб
 * заняття не «зникло».
 */
export function studentSeesEntry(
	entry: Pick<MeEntry, 'subgroupNumber' | 'curriculumComponentTermId'>,
	subgroupByTerm: ReadonlyMap<string, number>
): boolean {
	if (entry.subgroupNumber === null) return true
	const own = subgroupByTerm.get(entry.curriculumComponentTermId)
	return own === undefined || own === entry.subgroupNumber
}

/** MOVED: новий день — у тому ж тижні (Пн–Нд), що й дата заміни. */
export function movedTarget(
	sub: Pick<MeSubstitution, 'date' | 'newDayOfWeek' | 'newSlotNumber'>,
	originalSlot: number
): { date: string; slotNumber: number } {
	const base = new Date(`${sub.date}T00:00:00Z`)
	const date =
		sub.newDayOfWeek !== null
			? toDateOnly(
					new Date(
						mondayOf(base).getTime() +
							(sub.newDayOfWeek - 1) * DAY_MS
					)
				)
			: sub.date
	return { date, slotNumber: sub.newSlotNumber ?? originalSlot }
}

export interface BuildMyScheduleInput {
	/** Дні, що повертаються клієнту. */
	days: Date[]
	entries: readonly MeEntry[]
	substitutions: readonly MeSubstitution[]
	viewer: MeViewer
	/** groupId → періоди практики (заняття в ці дні/пари не проводяться). */
	practices?: ReadonlyMap<string, readonly PracticeWindow[]>
}

/**
 * Розгортає заняття по днях. Перенесення (MOVED) може вивести заняття за
 * межі тижня дати заміни лише в межах того самого тижня, тому для пошуку
 * джерел перенесень діапазон розширюється на 6 днів у кожен бік.
 */
export function buildMySchedule(
	input: BuildMyScheduleInput
): MyScheduleDayDto[] {
	const { days, entries, viewer } = input
	const result = new Map<string, MyLessonDto[]>(
		days.map(d => [toDateOnly(d), []])
	)
	if (days.length === 0) return []

	const subs = new Map(
		input.substitutions.map(s => [`${s.entryId}|${s.date}`, s])
	)
	const scan = daysInRange(
		new Date(days[0].getTime() - 6 * DAY_MS),
		new Date(days[days.length - 1].getTime() + 6 * DAY_MS)
	)

	const push = (lesson: MyLessonDto): void => {
		result.get(lesson.date)?.push(lesson)
	}

	for (const day of scan) {
		const date = toDateOnly(day)
		for (const entry of entries) {
			if (!entryOccursOn(entry, day)) continue
			if (
				viewer.kind === 'student' &&
				!studentSeesEntry(entry, viewer.subgroupByTerm)
			) {
				continue
			}
			const practice = input.practices?.get(entry.schedule.groupId)
			if (
				practice &&
				findBlockingPractice(practice, day, entry.slotNumber)
			) {
				continue
			}
			for (const lesson of materialize(
				entry,
				date,
				subs.get(`${entry.id}|${date}`),
				viewer
			)) {
				push(lesson)
			}
		}
	}

	return days.map(d => {
		const date = toDateOnly(d)
		const lessons = (result.get(date) ?? []).sort(
			(a, b) =>
				a.slotNumber - b.slotNumber ||
				a.groupName.localeCompare(b.groupName, 'uk')
		)
		return { date, dayOfWeek: isoWeekday(d), lessons }
	})
}

/** Заняття на дату з урахуванням заміни; [] — для глядача його немає. */
function materialize(
	entry: MeEntry,
	date: string,
	sub: MeSubstitution | undefined,
	viewer: MeViewer
): MyLessonDto[] {
	let isSubstitute = false
	if (viewer.kind === 'teacher') {
		const isOwn = entry.teacher?.id === viewer.teacherId
		const replacedBy =
			sub?.type === 'TEACHER_CHANGE'
				? (sub.replacementTeacher?.id ?? null)
				: null
		isSubstitute = replacedBy === viewer.teacherId
		// Свою пару, передану іншому, викладач не веде — не показуємо.
		if (isOwn && replacedBy !== null && !isSubstitute) return []
		if (!isOwn && !isSubstitute) return []
	}

	const before: MyLessonStateDto = {
		date,
		slotNumber: entry.slotNumber,
		teacher: entry.teacher,
		classroom: entry.classroom
	}
	const base = toLesson(entry, before, isSubstitute)
	if (!sub) return [base]

	const reason = sub.reason
	switch (sub.type) {
		case 'CANCELLED':
			return [
				{
					...base,
					status: 'CANCELLED',
					change: { type: sub.type, before, after: null, reason }
				}
			]
		case 'TEACHER_CHANGE': {
			const after = { ...before, teacher: sub.replacementTeacher }
			return [
				{
					...toLesson(entry, after, isSubstitute),
					change: { type: sub.type, before, after, reason }
				}
			]
		}
		case 'ROOM_CHANGE': {
			const after = { ...before, classroom: sub.replacementClassroom }
			return [
				{
					...toLesson(entry, after, isSubstitute),
					change: { type: sub.type, before, after, reason }
				}
			]
		}
		case 'MOVED': {
			const target = movedTarget(sub, entry.slotNumber)
			const after = { ...before, ...target }
			const change = { type: sub.type, before, after, reason }
			const moved: MyLessonDto = {
				...toLesson(entry, after, isSubstitute),
				change
			}
			if (target.date === date) return [moved]
			return [{ ...base, status: 'MOVED', change }, moved]
		}
	}
}

function toLesson(
	entry: MeEntry,
	state: MyLessonStateDto,
	isSubstitute: boolean
): MyLessonDto {
	const bell = bellForSlot(entry.schedule.shift, state.slotNumber)
	return {
		entryId: entry.id,
		date: state.date,
		slotNumber: state.slotNumber,
		startsAt: bell?.start ?? null,
		endsAt: bell?.end ?? null,
		subjectName: entry.subjectName,
		componentCode: entry.componentCode,
		lessonType: entry.lessonType,
		groupId: entry.schedule.groupId,
		groupName: entry.schedule.groupName,
		subgroupNumber: entry.subgroupNumber,
		teacher: state.teacher,
		classroom: state.classroom,
		onlineUrl: entry.onlineUrl,
		status: 'SCHEDULED',
		change: null,
		isSubstitute
	}
}
