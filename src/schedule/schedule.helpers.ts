import type { LessonType, Prisma, WeekParity } from '@prisma/client'

import {
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'

import type {
	ScheduleClassroomRefDto,
	ScheduleEntryDto,
	ScheduleSubstitutionDto,
	ScheduleTeacherRefDto
} from './dto/schedule.dto'
import { dateRangesIntersect, type EntryDateRange } from './schedule-saturday'
import {
	DAY_SHORT_LABELS,
	LESSON_CLASSROOM_TYPES,
	LESSON_TYPE_LABELS
} from './schedule.constants'

// ─── Teacher resolution (з педагогічного навантаження) ────────────────────────

export const TEACHER_MINI = {
	id: true,
	lastName: true,
	firstName: true,
	middleName: true
} satisfies Prisma.TeacherSelect

export const SUBJECT_TEACHER_INCLUDE = {
	primaryTeacher: { select: TEACHER_MINI },
	lessonAssignments: {
		include: { overrideTeacher: { select: TEACHER_MINI } }
	}
} satisfies Prisma.TeacherLoadSubjectAssignmentInclude

export type SubjectTeacherRow = Prisma.TeacherLoadSubjectAssignmentGetPayload<{
	include: typeof SUBJECT_TEACHER_INCLUDE
}>

export type TeacherMini = Prisma.TeacherGetPayload<{
	select: typeof TEACHER_MINI
}>

/**
 * Резолвить фактичного викладача для (компонент-семестр × тип заняття × підгрупа)
 * з призначень педагогічного навантаження:
 *   effectiveTeacher = lessonOverride ?? subject.primaryTeacher.
 * Перевага subject-у з groupId === groupId, fallback на потоковий (groupId = null).
 */
export function resolveTeacher(
	subjects: SubjectTeacherRow[],
	componentTermId: string,
	groupId: string,
	lessonType: LessonType,
	subgroupNumber: number | null
): TeacherMini | null {
	const matches = subjects.filter(
		s =>
			s.curriculumComponentTermId === componentTermId &&
			(s.groupId === groupId || s.groupId === null)
	)
	if (matches.length === 0) return null
	// Перевага конкретній групі над потоковим записом.
	const subject = matches.find(s => s.groupId === groupId) ?? matches[0]

	const lesson =
		subject.lessonAssignments.find(
			l =>
				l.lessonType === lessonType &&
				l.subgroupNumber === subgroupNumber
		) ?? subject.lessonAssignments.find(l => l.lessonType === lessonType)

	return lesson?.overrideTeacher ?? subject.primaryTeacher ?? null
}

export function teacherMiniRef(
	t: TeacherMini | null
): ScheduleTeacherRefDto | null {
	if (!t) return null
	return {
		id: t.id,
		lastName: t.lastName,
		firstName: t.firstName,
		middleName: t.middleName,
		shortName: teacherShort(t)
	}
}

// ─── Prisma include для рендеру записів ───────────────────────────────────────

export const ENTRY_INCLUDE = {
	teacher: {
		select: { id: true, lastName: true, firstName: true, middleName: true }
	},
	classroom: {
		select: {
			id: true,
			number: true,
			name: true,
			capacity: true,
			type: true
		}
	},
	curriculumComponentTerm: {
		include: {
			component: { select: { code: true, name: true } },
			workingTerms: WORKING_OVERRIDES_ARGS
		}
	},
	substitutions: {
		include: {
			replacementTeacher: { select: TEACHER_MINI },
			replacementClassroom: {
				select: { id: true, number: true, name: true }
			}
		},
		orderBy: { date: 'asc' }
	}
} satisfies Prisma.ScheduleEntryInclude

export type EntryRow = Prisma.ScheduleEntryGetPayload<{
	include: typeof ENTRY_INCLUDE
}>

// ─── Refs ─────────────────────────────────────────────────────────────────────

export function teacherShort(t: {
	lastName: string
	firstName: string
	middleName: string | null
}): string {
	const i = t.firstName[0] ?? ''
	const p = t.middleName?.[0] ?? ''
	return `${t.lastName} ${i}.${p ? `${p}.` : ''}`.trim()
}

export function toTeacherRef(
	t: EntryRow['teacher']
): ScheduleTeacherRefDto | null {
	if (!t) return null
	return {
		id: t.id,
		lastName: t.lastName,
		firstName: t.firstName,
		middleName: t.middleName,
		shortName: teacherShort(t)
	}
}

export function toClassroomRef(
	c: EntryRow['classroom']
): ScheduleClassroomRefDto | null {
	if (!c) return null
	return { id: c.id, number: c.number, name: c.name }
}

// ─── Parity / time overlap ────────────────────────────────────────────────────

/** Розгортає тип тижня у конкретні тижні циклу: EVERY → обидва. */
export function expandParity(p: WeekParity): ('ODD' | 'EVEN')[] {
	if (p === 'ODD') return ['ODD']
	if (p === 'EVEN') return ['EVEN']
	return ['ODD', 'EVEN']
}

/** Межі дат заняття; у старих/тестових рядках полів може не бути — це Пн–Пт. */
function rangeOf(e: Partial<EntryDateRange>): EntryDateRange {
	return { dateFrom: e.dateFrom ?? null, dateTo: e.dateTo ?? null }
}

/**
 * Чи перетинаються два заняття в часі (день + слот + тиждень + дати).
 * Дати мають значення лише для суботи: суботні пари в різні суботи не конфліктують.
 */
export function timeOverlaps(
	a: {
		dayOfWeek: number
		slotNumber: number
		weekParity: WeekParity
	} & Partial<EntryDateRange>,
	b: {
		dayOfWeek: number
		slotNumber: number
		weekParity: WeekParity
	} & Partial<EntryDateRange>
): boolean {
	if (a.dayOfWeek !== b.dayOfWeek || a.slotNumber !== b.slotNumber)
		return false
	const wa = expandParity(a.weekParity)
	const wb = expandParity(b.weekParity)
	return (
		wa.some(w => wb.includes(w)) &&
		dateRangesIntersect(rangeOf(a), rangeOf(b))
	)
}

/** Позиція семестру в навчальному році за наскрізним номером: непарні — осінь. */
export function termOfSemester(semesterNumber: number): 1 | 2 {
	return semesterNumber % 2 === 1 ? 1 : 2
}

/** Максимальний наскрізний номер семестру (6 років × 2). */
const MAX_SEMESTER_NUMBER = 12

/**
 * Усі наскрізні номери семестрів, що припадають на цю позицію в навчальному році.
 *
 * Ключове для конфліктів: восени 1-й курс має семестр 1, 2-й — 3, 3-й — 5, і всі
 * вони навчаються ОДНОЧАСНО. Якби «період» визначався точним номером семестру,
 * викладач у 1-го та 2-го курсу в один слот не рахувався б конфліктом.
 */
export function semesterNumbersForTerm(term: 1 | 2): number[] {
	const result: number[] = []
	for (let n = term; n <= MAX_SEMESTER_NUMBER; n += 2) result.push(n)
	return result
}

/** Наскрізні семестри, одночасні з даним (той самий сезон навчального року). */
export function concurrentSemesterNumbers(semesterNumber: number): number[] {
	return semesterNumbersForTerm(termOfSemester(semesterNumber))
}

/** Наскрізний семестр групи для позиції семестру в навчальному році. */
export function resolveSemesterForTerm(
	semesterNumbers: readonly number[],
	term: 1 | 2
): number | null {
	// Осінній семестр року — непарний наскрізний номер, весняний — парний.
	// Та сама конвенція, що в журналі (`semesterMatchesTerm`); тут вона задана
	// явно, щоб результат не залежав від порядку елементів у semesterNumbers.
	const wantOdd = term === 1
	const matches = semesterNumbers.filter(n => (n % 2 === 1) === wantOdd)
	if (matches.length === 0) return null
	return Math.min(...matches)
}

// ─── Відбір груп для масової генерації (Фаза 3) ──────────────────────────────

/** Фільтр набору груп: явний список АБО курси. Обидва порожні = всі групи. */
export interface GroupSelectionFilter {
	groupIds?: string[] | null
	courses?: number[] | null
}

export interface GroupSelection<T> {
	selected: T[]
	/** Явно замовлені групи, яких немає серед доступних для генерації. */
	missingGroupIds: string[]
}

/**
 * Відбирає групи для масової генерації.
 *
 * Пріоритету між фільтрами немає навмисно: одночасне задання обох відхиляє
 * викликач (`generateAll`), щоб не вгадувати намір диспетчера.
 */
export function selectGroupsForGeneration<
	T extends { groupId: string; course: number | null }
>(eligible: readonly T[], filter: GroupSelectionFilter): GroupSelection<T> {
	const { groupIds, courses } = filter

	if (groupIds && groupIds.length > 0) {
		const wanted = new Set(groupIds)
		const selected = eligible.filter(g => wanted.has(g.groupId))
		const found = new Set(selected.map(g => g.groupId))
		return {
			selected,
			missingGroupIds: groupIds.filter(id => !found.has(id))
		}
	}

	if (courses && courses.length > 0) {
		const wanted = new Set(courses)
		return {
			selected: eligible.filter(
				g => g.course !== null && wanted.has(g.course)
			),
			missingGroupIds: []
		}
	}

	return { selected: [...eligible], missingGroupIds: [] }
}

// ─── Бюджет закріплених занять (Фаза 1) ──────────────────────────────────────

/** Мінімум, потрібний для обліку закріпленого заняття в бюджеті РНП. */
export interface PlacementCell {
	curriculumComponentTermId: string
	lessonType: LessonType
	dayOfWeek: number
	slotNumber: number
	weekParity: WeekParity
}

/** Ключ бюджету: дисципліна + вид заняття. */
export function lessonBudgetKey(
	componentTermId: string,
	lessonType: LessonType
): string {
	return `${componentTermId}:${lessonType}`
}

/**
 * Скільки пар 2-тижневого циклу вже «з'їли» закріплені заняття по кожній
 * (дисципліна × вид заняття). Генератор віднімає це від `pairsPerCycle`, щоб
 * не догенерувати дисципліну понад норму РНП.
 *
 * Рахуємо РІЗНІ клітинки (день+слот+парність), а не записи: паралельні підгрупи
 * стоять в одному слоті й займають один бюджетний слот, а не кілька.
 * Вага: `EVERY` = 2 (обидва тижні циклу), `ODD`/`EVEN` = 1.
 */
export function countCyclePairs(
	locked: readonly PlacementCell[]
): Map<string, number> {
	const cells = new Map<string, Set<string>>()

	for (const entry of locked) {
		const key = lessonBudgetKey(
			entry.curriculumComponentTermId,
			entry.lessonType
		)
		const cell = `${entry.dayOfWeek}:${entry.slotNumber}:${entry.weekParity}`
		const set = cells.get(key)
		if (set) set.add(cell)
		else cells.set(key, new Set([cell]))
	}

	const result = new Map<string, number>()
	for (const [key, set] of cells) {
		let pairs = 0
		for (const cell of set) {
			pairs += cell.endsWith(':EVERY') ? 2 : 1
		}
		result.set(key, pairs)
	}
	return result
}

/**
 * Зараховує розставлені пари дисципліни без огляду на вид заняття.
 *
 * Конструктор розкладу тип заняття не показує (його визначатиме робоча
 * програма), тож пара, поставлена «понад норму» одного виду, покриває недобір
 * іншого виду тієї ж дисципліни. Інакше дисципліна з 1 парою лекцій і 1 парою
 * практичних, що стоїть у сітці двічі, виглядала б наполовину нерозставленою.
 *
 * Спершу кожен вид отримує свої пари (до норми), потім надлишок розподіляється
 * в недобір інших видів у порядку `demands`; залишок понад усю норму дисципліни
 * лишається на першому виді — щоб перевиконання було видно.
 *
 * @returns lessonBudgetKey → зараховані пари для кожного елемента `demands`.
 */
export function allocatePlacedAcrossLessonTypes(
	demands: readonly {
		componentTermId: string
		lessonType: LessonType
		requiredPairs: number
	}[],
	placed: ReadonlyMap<string, number>
): Map<string, number> {
	const result = new Map<string, number>()
	const byTerm = new Map<string, (typeof demands)[number][]>()
	for (const d of demands) {
		const list = byTerm.get(d.componentTermId)
		if (list) list.push(d)
		else byTerm.set(d.componentTermId, [d])
	}

	for (const [termId, termDemands] of byTerm) {
		const demandKeys = new Set(
			termDemands.map(d => lessonBudgetKey(termId, d.lessonType))
		)
		// Пари видів, яких немає в нормі (напр. поставлені як «семінар»), — теж надлишок.
		let surplus = 0
		for (const [key, pairs] of placed) {
			if (key.startsWith(`${termId}:`) && !demandKeys.has(key))
				surplus += pairs
		}
		for (const d of termDemands) {
			const key = lessonBudgetKey(termId, d.lessonType)
			const own = placed.get(key) ?? 0
			result.set(key, Math.min(own, d.requiredPairs))
			surplus += Math.max(0, own - d.requiredPairs)
		}
		for (const d of termDemands) {
			if (surplus === 0) break
			const key = lessonBudgetKey(termId, d.lessonType)
			const current = result.get(key) ?? 0
			const add = Math.min(d.requiredPairs - current, surplus)
			result.set(key, current + add)
			surplus -= add
		}
		const first = termDemands[0]
		if (surplus > 0 && first) {
			const key = lessonBudgetKey(termId, first.lessonType)
			result.set(key, (result.get(key) ?? 0) + surplus)
		}
	}
	return result
}

// ─── Індекс періоду для розрахунку конфліктів ────────────────────────────────

type PeriodEntry = EntryRow & { scheduleId: string }

/**
 * Попередньо згрупований зріз занять періоду. Без нього `mapEntry` сканував би
 * увесь період на КОЖЕН запис — O(n²) на розклад. З індексом кожен запис дивиться
 * лише у свій часовий бакет.
 */
export class PeriodConflictIndex {
	/** `${day}:${slot}:${ODD|EVEN}` → заняття, що займають цю клітинку. */
	private readonly byTime = new Map<string, PeriodEntry[]>()
	/** `${scheduleId}:${day}` → заняття цього розкладу того дня (для ліміту пар). */
	private readonly entriesByScheduleDay = new Map<string, PeriodEntry[]>()
	/** scheduleId → зміна групи. Невідомі трактуємо як 1-шу (Фаза 6). */
	private readonly shiftBySchedule: ReadonlyMap<string, number>
	/** scheduleId → назва групи — щоб у конфлікті писати, КИМ зайнятий ресурс. */
	private readonly groupNameBySchedule: ReadonlyMap<string, string>

	public constructor(
		entries: readonly PeriodEntry[],
		shiftBySchedule: ReadonlyMap<string, number> = new Map(),
		groupNameBySchedule: ReadonlyMap<string, string> = new Map()
	) {
		this.shiftBySchedule = shiftBySchedule
		this.groupNameBySchedule = groupNameBySchedule
		for (const entry of entries) {
			for (const week of expandParity(entry.weekParity)) {
				const key = `${entry.dayOfWeek}:${entry.slotNumber}:${week}`
				const bucket = this.byTime.get(key)
				if (bucket) bucket.push(entry)
				else this.byTime.set(key, [entry])
			}

			const dayKey = `${entry.scheduleId}:${entry.dayOfWeek}`
			const sameDay = this.entriesByScheduleDay.get(dayKey)
			if (sameDay) sameDay.push(entry)
			else this.entriesByScheduleDay.set(dayKey, [entry])
		}
	}

	/**
	 * Заняття, що перетинаються з `row` у часі, крім нього самого.
	 * Запис `EVERY` лежить у двох бакетах — дедуплікуємо за id. Суботні пари
	 * додатково мають перетинатися датами.
	 */
	public overlapping(row: EntryRow): PeriodEntry[] {
		const range = rangeOf(row)
		const weeks = expandParity(row.weekParity)
		if (weeks.length === 1) {
			const bucket =
				this.byTime.get(
					`${row.dayOfWeek}:${row.slotNumber}:${weeks[0]}`
				) ?? []
			return bucket.filter(
				other =>
					other.id !== row.id &&
					dateRangesIntersect(range, rangeOf(other))
			)
		}

		const seen = new Set<string>()
		const result: PeriodEntry[] = []
		for (const week of weeks) {
			const bucket =
				this.byTime.get(`${row.dayOfWeek}:${row.slotNumber}:${week}`) ??
				[]
			for (const other of bucket) {
				if (other.id === row.id || seen.has(other.id)) continue
				seen.add(other.id)
				if (!dateRangesIntersect(range, rangeOf(other))) continue
				result.push(other)
			}
		}
		return result
	}

	/**
	 * Номери слотів, зайняті цим розкладом у цей день (для ліміту пар).
	 * Для суботи — лише пари, що перетинаються датами з `range`: разові пари
	 * різних субот не складаються в один «день».
	 */
	public slotsOfDay(
		scheduleId: string,
		dayOfWeek: number,
		range: EntryDateRange = { dateFrom: null, dateTo: null }
	): ReadonlySet<number> {
		const entries =
			this.entriesByScheduleDay.get(`${scheduleId}:${dayOfWeek}`) ?? []
		return new Set(
			entries
				.filter(e => dateRangesIntersect(range, rangeOf(e)))
				.map(e => e.slotNumber)
		)
	}

	/** Зміна навчання групи цього розкладу. */
	public shiftOf(scheduleId: string): number {
		return this.shiftBySchedule.get(scheduleId) ?? 1
	}

	/** Назва групи розкладу або null, якщо її не передали в індекс. */
	public groupNameOf(scheduleId: string): string | null {
		return this.groupNameBySchedule.get(scheduleId) ?? null
	}
}

/** Джерело конфліктів: сирий масив занять періоду або готовий індекс. */
export type ConflictSource = readonly PeriodEntry[] | PeriodConflictIndex

export function buildConflictIndex(
	entries: readonly PeriodEntry[],
	shiftBySchedule?: ReadonlyMap<string, number>,
	groupNameBySchedule?: ReadonlyMap<string, string>
): PeriodConflictIndex {
	return new PeriodConflictIndex(
		entries,
		shiftBySchedule,
		groupNameBySchedule
	)
}

function toIndex(source: ConflictSource): PeriodConflictIndex {
	return source instanceof PeriodConflictIndex
		? source
		: new PeriodConflictIndex(source)
}

// ─── Mapping + conflicts ──────────────────────────────────────────────────────

export function toSubstitutionDto(
	s: EntryRow['substitutions'][number]
): ScheduleSubstitutionDto {
	return {
		id: s.id,
		entryId: s.entryId,
		date: s.date.toISOString(),
		type: s.type,
		newDayOfWeek: s.newDayOfWeek,
		newSlotNumber: s.newSlotNumber,
		replacementTeacher: teacherMiniRef(s.replacementTeacher),
		replacementClassroom: s.replacementClassroom
			? {
					id: s.replacementClassroom.id,
					number: s.replacementClassroom.number,
					name: s.replacementClassroom.name
				}
			: null,
		reason: s.reason,
		createdAt: s.createdAt.toISOString()
	}
}

/** Контекст для розрахунку конфліктів місткості/типу аудиторії (ТЗ §3.7, §3.4). */
export interface MapEntryContext {
	/** Кількість студентів у групі цього розкладу (для перевірки місткості). */
	groupSize?: number
	/**
	 * Ліміт пар на день для форми навчання групи (ТЗ §3.4). Якщо група має більше
	 * за цей ліміт пар в один день — «зайві» пари позначаються конфліктом.
	 */
	maxPairsPerDay?: number
}

/**
 * Види конфліктів (Фаза 4). Публікацію блокують лише ті, що роблять розклад
 * фізично нездійсненним: людина не може бути у двох місцях, а в аудиторії не
 * можуть одночасно сидіти дві групи. Решта — попередження для диспетчера.
 */
export type ScheduleConflictKind =
	| 'TEACHER_BUSY'
	| 'CLASSROOM_BUSY'
	| 'GROUP_OVERLAP'
	| 'CLASSROOM_CAPACITY'
	| 'CLASSROOM_TYPE'
	| 'DAILY_LIMIT'

export interface ScheduleConflict {
	kind: ScheduleConflictKind
	message: string
}

/** Конфлікти, що не дають опублікувати розклад. */
export const BLOCKING_CONFLICT_KINDS: readonly ScheduleConflictKind[] = [
	'TEACHER_BUSY',
	'CLASSROOM_BUSY'
]

export function isBlockingConflict(kind: ScheduleConflictKind): boolean {
	return BLOCKING_CONFLICT_KINDS.includes(kind)
}

/**
 * Усі конфлікти запису з машинними типами.
 *
 * Єдине джерело правди: `mapEntry` бере звідси повідомлення для UI, а перевірка
 * публікації — типи. Інакше блокуючі конфлікти довелося б упізнавати за
 * префіксом рядка.
 */
export function detectConflicts(
	row: EntryRow,
	scheduleId: string,
	source: ConflictSource,
	ctx: MapEntryContext = {}
): ScheduleConflict[] {
	const conflicts: ScheduleConflict[] = []
	const index = toIndex(source)
	const ownShift = index.shiftOf(scheduleId)
	const teacherBusyBy: PeriodEntry[] = []
	const classroomBusyBy: PeriodEntry[] = []

	for (const other of index.overlapping(row)) {
		// Пари різних змін не перетинаються в часі (дзвінки 2-ї зміни
		// починаються після завершення 1-ї), тож ні викладач, ні аудиторія
		// між змінами не конфліктують (Фаза 6).
		const sameShift = index.shiftOf(other.scheduleId) === ownShift

		if (sameShift && row.teacherId && other.teacherId === row.teacherId) {
			teacherBusyBy.push(other)
		}
		if (
			sameShift &&
			row.classroomId &&
			other.classroomId === row.classroomId
		) {
			classroomBusyBy.push(other)
		}
		// Конфлікт групи: ті самі заняття в одній групі, що не є паралельними підгрупами.
		if (other.scheduleId === scheduleId) {
			const parallelSubgroups =
				row.subgroupNumber !== null &&
				other.subgroupNumber !== null &&
				row.subgroupNumber !== other.subgroupNumber
			if (!parallelSubgroups) {
				conflicts.push({
					kind: 'GROUP_OVERLAP',
					message: 'Накладання занять у групі'
				})
			}
		}
	}

	// Один рядок на вид із переліком усіх занять, що тримають ресурс, — щоб
	// диспетчер бачив, КИМ зайнятий викладач/аудиторія, а не лише сам факт.
	if (teacherBusyBy.length > 0) {
		const who = row.teacher ? ` (${teacherShort(row.teacher)})` : ''
		conflicts.push({
			kind: 'TEACHER_BUSY',
			message: `Викладач зайнятий${who}: ${describeOccupants(withGroupNames(teacherBusyBy, index))}`
		})
	}
	if (classroomBusyBy.length > 0) {
		const which = row.classroom ? ` (${row.classroom.number})` : ''
		conflicts.push({
			kind: 'CLASSROOM_BUSY',
			message: `Аудиторія зайнята${which}: ${describeOccupants(withGroupNames(classroomBusyBy, index), true)}`
		})
	}

	// ── Місткість аудиторії vs розмір групи (ТЗ §3.7) ───────────────────────────
	// Лише для занять усієї групи (підгрупи мають менший фактичний розмір).
	if (
		row.classroom?.capacity != null &&
		ctx.groupSize != null &&
		row.subgroupNumber === null &&
		row.classroom.capacity < ctx.groupSize
	) {
		conflicts.push({
			kind: 'CLASSROOM_CAPACITY',
			message:
				`Місткість аудиторії ${row.classroom.number} (${row.classroom.capacity}) ` +
				`менша за розмір групи (${ctx.groupSize})`
		})
	}

	// ── Тип аудиторії vs вид заняття (ТЗ §3.7) ──────────────────────────────────
	if (row.classroom?.type) {
		const allowed = LESSON_CLASSROOM_TYPES[row.lessonType] ?? []
		if (allowed.length > 0 && !allowed.includes(row.classroom.type)) {
			conflicts.push({
				kind: 'CLASSROOM_TYPE',
				message: `Тип аудиторії ${row.classroom.number} не відповідає виду заняття`
			})
		}
	}

	// ── Ліміт пар на день (ТЗ §3.4) ─────────────────────────────────────────────
	// Рахуємо різні слоти (пари), зайняті ЦІЄЮ групою в цей день; пари понад ліміт
	// (за номером слота) позначаються попередженням — публікацію воно не блокує.
	if (ctx.maxPairsPerDay != null) {
		const sameDaySlots = new Set<number>([
			row.slotNumber,
			...index.slotsOfDay(scheduleId, row.dayOfWeek, rangeOf(row))
		])
		const sorted = [...sameDaySlots].sort((a, b) => a - b)
		const rank = sorted.indexOf(row.slotNumber) + 1
		if (rank > ctx.maxPairsPerDay) {
			conflicts.push({
				kind: 'DAILY_LIMIT',
				message: `Перевищено ліміт пар на день (${ctx.maxPairsPerDay})`
			})
		}
	}

	// Дедуплікація: один викладач може перетинатися з кількома заняттями,
	// але диспетчеру достатньо одного рядка про це.
	const seen = new Set<string>()
	return conflicts.filter(c => {
		const key = `${c.kind}|${c.message}`
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
}

function withGroupNames(
	entries: readonly PeriodEntry[],
	index: PeriodConflictIndex
): (PeriodEntry & { groupName: string | null })[] {
	return entries.map(e => ({
		...e,
		groupName: index.groupNameOf(e.scheduleId)
	}))
}

/** Мінімум про заняття, що тримає ресурс, — щоб сказати, де шукати конфлікт. */
export interface OccupantRow {
	lessonType: LessonType
	subgroupNumber: number | null
	teacher: Parameters<typeof teacherShort>[0] | null
	curriculumComponentTerm: {
		component: { name: string }
		workingTerms?: readonly { displayName: string | null }[]
	}
}

/**
 * «КН-21 — Вища математика (Лекція), 1 підгр.; КН-22 — Фізика (Практичне)».
 * Для аудиторії додаємо викладача — часто саме з ним домовляються про обмін.
 */
export function describeOccupants(
	occupants: readonly (OccupantRow & { groupName: string | null })[],
	withTeacher = false
): string {
	const parts = occupants.map(o => {
		const subject = effectiveSubjectName(
			o.curriculumComponentTerm.component.name,
			o.curriculumComponentTerm.workingTerms
		)
		const lesson = LESSON_TYPE_LABELS[o.lessonType] ?? String(o.lessonType)
		const subgroup =
			o.subgroupNumber !== null ? `, ${o.subgroupNumber} підгр.` : ''
		const teacher =
			withTeacher && o.teacher ? `, ${teacherShort(o.teacher)}` : ''
		const prefix = o.groupName ? `${o.groupName} — ` : ''
		return `${prefix}${subject} (${lesson})${subgroup}${teacher}`
	})
	return [...new Set(parts)].join('; ')
}

/**
 * Опис блокуючого конфлікту з прив'язкою до місця в сітці — щоб диспетчер
 * знайшов проблемне заняття, не гадаючи, про яке саме йдеться.
 *
 * Приклад: «Вища математика (Лекція), Пн 2 пара (чисельник): Викладач зайнятий: П—ко І.П.»
 */
export function describeBlockingConflict(
	row: Pick<
		EntryRow,
		| 'dayOfWeek'
		| 'slotNumber'
		| 'weekParity'
		| 'lessonType'
		| 'subgroupNumber'
	> &
		Partial<EntryDateRange> & {
			curriculumComponentTerm: {
				component: { name: string }
				workingTerms?: readonly { displayName: string | null }[]
			}
		},
	conflict: ScheduleConflict
): string {
	const dayLabel = DAY_SHORT_LABELS[row.dayOfWeek] ?? `День ${row.dayOfWeek}`
	const day = row.dateFrom
		? `${dayLabel} ${describeDateRange(rangeOf(row))}`
		: dayLabel
	const lesson = LESSON_TYPE_LABELS[row.lessonType] ?? String(row.lessonType)
	const parity =
		row.weekParity === 'ODD'
			? ' (чисельник)'
			: row.weekParity === 'EVEN'
				? ' (знаменник)'
				: ''
	const subgroup =
		row.subgroupNumber !== null ? `, ${row.subgroupNumber} підгр.` : ''

	return (
		`${effectiveSubjectName(row.curriculumComponentTerm.component.name, row.curriculumComponentTerm.workingTerms)} (${lesson})${subgroup}, ` +
		`${day} ${row.slotNumber} пара${parity}: ${conflict.message}`
	)
}

/**
 * Будує ScheduleEntryDto з конфліктами. `source` — усі записи розкладів цього
 * (academicYear + semester) по ВСІХ групах (для конфліктів викладача/аудиторії),
 * або вже побудований `PeriodConflictIndex`. Для кількох записів поспіль вигідніше
 * побудувати індекс один раз через `buildConflictIndex`.
 */
export function mapEntry(
	row: EntryRow,
	scheduleId: string,
	source: ConflictSource,
	ctx: MapEntryContext = {}
): ScheduleEntryDto {
	const detected = detectConflicts(row, scheduleId, source, ctx)

	return {
		id: row.id,
		dayOfWeek: row.dayOfWeek,
		slotNumber: row.slotNumber,
		weekParity: row.weekParity,
		dateFrom: row.dateFrom ? row.dateFrom.toISOString().slice(0, 10) : null,
		dateTo: row.dateTo ? row.dateTo.toISOString().slice(0, 10) : null,
		lessonType: row.lessonType,
		subgroupNumber: row.subgroupNumber,
		curriculumComponentTermId: row.curriculumComponentTermId,
		componentCode: row.curriculumComponentTerm.component.code,
		subjectName: effectiveSubjectName(
			row.curriculumComponentTerm.component.name,
			row.curriculumComponentTerm.workingTerms
		),
		teacher: toTeacherRef(row.teacher),
		classroom: toClassroomRef(row.classroom),
		onlineUrl: row.onlineUrl,
		isLocked: row.isLocked,
		substitutions: row.substitutions.map(toSubstitutionDto),
		conflicts: detected.map(c => c.message),
		hasBlockingConflict: detected.some(c => isBlockingConflict(c.kind)),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	}
}

/** «14.11» для разової суботи, «з 14.11» — до кінця графіку, «14.11–19.12» — діапазон. */
export function describeDateRange(range: EntryDateRange): string {
	const fmt = (d: Date): string =>
		`${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`
	if (!range.dateFrom) return ''
	if (!range.dateTo) return `з ${fmt(range.dateFrom)}`
	if (range.dateTo.getTime() === range.dateFrom.getTime())
		return fmt(range.dateFrom)
	return `${fmt(range.dateFrom)}–${fmt(range.dateTo)}`
}
