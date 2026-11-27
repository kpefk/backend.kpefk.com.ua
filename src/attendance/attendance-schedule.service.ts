import { Injectable } from '@nestjs/common'
import type { PracticeScheduleMode, Prisma, WeekParity } from '@prisma/client'

import {
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { PrismaService } from '@/prisma/prisma.service'
import { weekParityFrom, withinStoredPeriod } from '@/schedule/schedule-period'
import { findBlockingPractice } from '@/schedule/schedule-practice'
import { entryActiveOnDate, SATURDAY } from '@/schedule/schedule-saturday'

import {
	academicYearOf,
	entryVisibleOnDate,
	isoWeekday,
	semesterMatchesTerm,
	termOf,
	weekParityOf
} from './attendance.calendar'

/** Заняття, що фактично відбувається на конкретну дату (після парності/замін). */
export interface ResolvedLesson {
	scheduleEntryId: string
	groupId: string
	groupName: string
	/** Зміна навчання групи — визначає час пари (Фаза 6). */
	shift: number
	academicYear: string
	semesterNumber: number
	curriculumComponentTermId: string
	componentCode: string | null
	subjectName: string
	slotNumber: number
	weekParity: WeekParity
	subgroupNumber: number | null
	/** Фактичний викладач (із урахуванням заміни). */
	teacherId: string
	classroom: { id: string; number: string; name: string } | null
	onlineUrl: string | null
	/** true, якщо поточний викладач — заміняючий (TEACHER_CHANGE). */
	isSubstituteTeacher: boolean
}

/** Група на практиці в цю дату — замість занять у журналі показуємо позначку. */
export interface PracticeNotice {
	groupId: string
	groupName: string
	practiceName: string
	mode: PracticeScheduleMode
	dateFrom: Date
	dateTo: Date
	/** Для PARTIAL_DAY — пари практики; інакше null (увесь день). */
	slotFrom: number | null
	slotTo: number | null
}

const PRACTICE_SELECT = {
	groupId: true,
	dateFrom: true,
	dateTo: true,
	mode: true,
	daysOfWeek: true,
	slotFrom: true,
	slotTo: true,
	group: { select: { name: true } },
	curriculumComponentTerm: {
		select: {
			component: { select: { name: true } },
			workingTerms: WORKING_OVERRIDES_ARGS
		}
	}
} satisfies Prisma.GroupPracticePeriodSelect

type PracticeRow = Prisma.GroupPracticePeriodGetPayload<{
	select: typeof PRACTICE_SELECT
}>

const ENTRY_INCLUDE = {
	schedule: {
		select: {
			academicYear: true,
			semesterNumber: true,
			validFrom: true,
			validTo: true,
			groupId: true,
			group: { select: { name: true, shift: true } }
		}
	},
	curriculumComponentTerm: {
		select: {
			component: { select: { code: true, name: true } },
			workingTerms: WORKING_OVERRIDES_ARGS
		}
	},
	classroom: { select: { id: true, number: true, name: true } }
} satisfies Prisma.ScheduleEntryInclude

type EntryRow = Prisma.ScheduleEntryGetPayload<{
	include: typeof ENTRY_INCLUDE
}>
type SubRow = Prisma.ScheduleSubstitutionGetPayload<{
	include: {
		replacementClassroom: { select: { id: true; number: true; name: true } }
	}
}>

@Injectable()
export class AttendanceScheduleService {
	public constructor(private readonly prisma: PrismaService) {}

	/**
	 * Заняття викладача на дату: власні + ті, де він заміняючий. Заняття груп,
	 * що в цей день (пару) на практиці, не проводяться — їх відкидаємо.
	 */
	public async resolveForTeacher(
		teacherId: string,
		date: Date
	): Promise<ResolvedLesson[]> {
		const raw = await this.resolveRawForTeacher(teacherId, date)
		return (await this.splitByPractice(raw, date)).lessons
	}

	/** Групи викладача, чиї заняття цього дня скасовує практика. */
	public async practiceNoticesForTeacher(
		teacherId: string,
		date: Date
	): Promise<PracticeNotice[]> {
		const raw = await this.resolveRawForTeacher(teacherId, date)
		return (await this.splitByPractice(raw, date)).notices
	}

	/** Практика групи на дату — незалежно від того, чи були в неї пари. */
	public async practiceNoticesForGroup(
		groupId: string,
		date: Date
	): Promise<PracticeNotice[]> {
		const rows = await this.loadPractices([groupId], date)
		return rows
			.filter(p => findBlockingPractice([p], date, null))
			.map(p => this.toNotice(p))
	}

	private async resolveRawForTeacher(
		teacherId: string,
		date: Date
	): Promise<ResolvedLesson[]> {
		const ctx = this.dateContext(date)
		if (!ctx) return []

		const { weekday, academicYear, term, dateParity, dayStart, dayEnd } =
			ctx

		// Власні заняття цього дня тижня в опублікованих розкладах поточного року.
		const ownEntries = await this.prisma.scheduleEntry.findMany({
			where: {
				teacherId,
				dayOfWeek: weekday,
				schedule: { academicYear, status: 'PUBLISHED' }
			},
			include: ENTRY_INCLUDE
		})

		// Заміни на цю дату для відповідних занять.
		const ownSubs = await this.loadSubs(
			ownEntries.map(e => e.id),
			dayStart,
			dayEnd
		)
		const lessons: ResolvedLesson[] = []
		for (const entry of ownEntries) {
			const lesson = this.materialize(
				entry,
				ownSubs.get(entry.id),
				date,
				term,
				dateParity
			)
			// Власне заняття зникає зі списку, якщо його передали іншому викладачу.
			if (lesson && lesson.teacherId === teacherId) lessons.push(lesson)
		}

		// Заняття, де цей викладач — заміняючий на цю дату.
		const asReplacement = await this.prisma.scheduleSubstitution.findMany({
			where: {
				type: 'TEACHER_CHANGE',
				replacementTeacherId: teacherId,
				date: { gte: dayStart, lt: dayEnd }
			},
			include: {
				entry: { include: ENTRY_INCLUDE },
				replacementClassroom: {
					select: { id: true, number: true, name: true }
				}
			}
		})
		for (const sub of asReplacement) {
			const lesson = this.materialize(
				sub.entry,
				sub,
				date,
				term,
				dateParity
			)
			if (lesson) lessons.push(lesson)
		}

		return this.sortBySlot(lessons)
	}

	/** Усі заняття групи на дату (для куратора/керівництва), крім скасованих практикою. */
	public async resolveForGroup(
		groupId: string,
		date: Date
	): Promise<ResolvedLesson[]> {
		const raw = await this.resolveRawForGroup(groupId, date)
		return (await this.splitByPractice(raw, date)).lessons
	}

	private async resolveRawForGroup(
		groupId: string,
		date: Date
	): Promise<ResolvedLesson[]> {
		const ctx = this.dateContext(date)
		if (!ctx) return []
		const { weekday, academicYear, term, dateParity, dayStart, dayEnd } =
			ctx

		const entries = await this.prisma.scheduleEntry.findMany({
			where: {
				dayOfWeek: weekday,
				schedule: { groupId, academicYear, status: 'PUBLISHED' }
			},
			include: ENTRY_INCLUDE
		})
		const subs = await this.loadSubs(
			entries.map(e => e.id),
			dayStart,
			dayEnd
		)

		const lessons: ResolvedLesson[] = []
		for (const entry of entries) {
			const lesson = this.materialize(
				entry,
				subs.get(entry.id),
				date,
				term,
				dateParity
			)
			if (lesson) lessons.push(lesson)
		}
		return this.sortBySlot(lessons)
	}

	// ── Helpers ─────────────────────────────────────────────────────────────────

	/**
	 * Відокремлює заняття, що припадають на практику групи (Положення про
	 * практичну підготовку ФПО, пп. 2.3, 4.5): у такі дні / пари аудиторні
	 * заняття не проводяться, тож і сторінки журналу для них немає.
	 */
	private async splitByPractice(
		lessons: ResolvedLesson[],
		date: Date
	): Promise<{ lessons: ResolvedLesson[]; notices: PracticeNotice[] }> {
		if (lessons.length === 0) return { lessons, notices: [] }
		const practices = await this.loadPractices(
			[...new Set(lessons.map(l => l.groupId))],
			date
		)
		if (practices.length === 0) return { lessons, notices: [] }

		const kept: ResolvedLesson[] = []
		const notices = new Map<PracticeRow, PracticeNotice>()
		for (const lesson of lessons) {
			const practice = findBlockingPractice(
				practices.filter(p => p.groupId === lesson.groupId),
				date,
				lesson.slotNumber
			)
			if (!practice) {
				kept.push(lesson)
				continue
			}
			if (!notices.has(practice))
				notices.set(practice, this.toNotice(practice))
		}
		return { lessons: kept, notices: [...notices.values()] }
	}

	private loadPractices(
		groupIds: string[],
		date: Date
	): Promise<PracticeRow[]> {
		return this.prisma.groupPracticePeriod.findMany({
			where: {
				groupId: { in: groupIds },
				dateFrom: { lte: date },
				dateTo: { gte: date }
			},
			select: PRACTICE_SELECT
		})
	}

	private toNotice(p: PracticeRow): PracticeNotice {
		return {
			groupId: p.groupId,
			groupName: p.group.name,
			practiceName: effectiveSubjectName(
				p.curriculumComponentTerm.component.name,
				p.curriculumComponentTerm.workingTerms
			),
			mode: p.mode,
			dateFrom: p.dateFrom,
			dateTo: p.dateTo,
			slotFrom: p.mode === 'PARTIAL_DAY' ? p.slotFrom : null,
			slotTo: p.mode === 'PARTIAL_DAY' ? p.slotTo : null
		}
	}

	private dateContext(date: Date): {
		weekday: number
		academicYear: string
		term: 1 | 2
		dateParity: WeekParity
		dayStart: Date
		dayEnd: Date
	} | null {
		const weekday = isoWeekday(date)
		// Неділя — занять немає. Субота — додатковий день: там лише пари з
		// прив'язкою до дат (dateFrom/dateTo), їх відсіює materialize.
		if (weekday > SATURDAY) return null
		const academicYear = academicYearOf(date)
		const term = termOf(date)
		const dateParity = weekParityOf(date, academicYear, term)
		const dayStart = date
		const dayEnd = new Date(date.getTime() + 24 * 60 * 60 * 1000)
		return { weekday, academicYear, term, dateParity, dayStart, dayEnd }
	}

	private async loadSubs(
		entryIds: string[],
		dayStart: Date,
		dayEnd: Date
	): Promise<Map<string, SubRow>> {
		if (entryIds.length === 0) return new Map()
		const subs = await this.prisma.scheduleSubstitution.findMany({
			where: {
				entryId: { in: entryIds },
				date: { gte: dayStart, lt: dayEnd }
			},
			include: {
				replacementClassroom: {
					select: { id: true, number: true, name: true }
				}
			}
		})
		return new Map(subs.map(s => [s.entryId, s]))
	}

	/** Будує ResolvedLesson з урахуванням періоду/парності/семестру/заміни; null = не цей день. */
	private materialize(
		entry: EntryRow,
		sub: SubRow | undefined,
		date: Date,
		term: 1 | 2,
		dateParity: WeekParity
	): ResolvedLesson | null {
		if (!semesterMatchesTerm(entry.schedule.semesterNumber, term))
			return null
		// Заданий диспетчером період: поза ним занять немає, парність — від його
		// початку. Без нього — типова парність від 1 вересня / 1 лютого, без меж,
		// щоб журнал наявних розкладів не обрізався за орієнтовною кількістю тижнів.
		if (!withinStoredPeriod(date, entry.schedule)) return null
		const parity = entry.schedule.validFrom
			? weekParityFrom(date, entry.schedule.validFrom)
			: dateParity
		if (!entryVisibleOnDate(entry.weekParity, parity)) return null
		// Суботня пара діє лише у свої суботи (разова або «до кінця графіку»).
		if (!entryActiveOnDate(entry, date)) return null
		if (sub?.type === 'CANCELLED') return null

		const isTeacherChange =
			sub?.type === 'TEACHER_CHANGE' && !!sub.replacementTeacherId
		const teacherId = isTeacherChange
			? (sub.replacementTeacherId as string)
			: entry.teacherId
		if (!teacherId) return null // без призначеного викладача заняття не ведеться

		const classroom =
			sub?.type === 'ROOM_CHANGE' && sub.replacementClassroom
				? sub.replacementClassroom
				: entry.classroom

		const slotNumber =
			sub?.type === 'MOVED' && sub.newSlotNumber
				? sub.newSlotNumber
				: entry.slotNumber

		return {
			scheduleEntryId: entry.id,
			groupId: entry.schedule.groupId,
			groupName: entry.schedule.group.name,
			shift: entry.schedule.group.shift,
			academicYear: entry.schedule.academicYear,
			semesterNumber: entry.schedule.semesterNumber,
			curriculumComponentTermId: entry.curriculumComponentTermId,
			componentCode: entry.curriculumComponentTerm.component.code,
			subjectName: effectiveSubjectName(
				entry.curriculumComponentTerm.component.name,
				entry.curriculumComponentTerm.workingTerms
			),
			slotNumber,
			weekParity: entry.weekParity,
			subgroupNumber: entry.subgroupNumber,
			teacherId,
			classroom,
			onlineUrl: entry.onlineUrl,
			isSubstituteTeacher: isTeacherChange
		}
	}

	private sortBySlot(lessons: ResolvedLesson[]): ResolvedLesson[] {
		return lessons.sort(
			(a, b) =>
				a.slotNumber - b.slotNumber ||
				a.groupName.localeCompare(b.groupName, 'uk')
		)
	}
}
