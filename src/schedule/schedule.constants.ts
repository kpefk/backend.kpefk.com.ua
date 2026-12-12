/**
 * Константи розкладу занять КПЕФК.
 *
 * Розклад дзвінків та робочі дні є сталими для закладу. Якщо в майбутньому
 * знадобиться редагування — їх можна винести в окрему таблицю налаштувань.
 */

/** Один акад. слот ("пара") триває 2 академічні години. */
export const HOURS_PER_LESSON = 2

/**
 * Робочі дні тижневого шаблону: 1 = Понеділок ... 5 = П'ятниця. Генератор
 * розставляє лише їх; субота (6) — додатковий день із прив'язкою до дат,
 * див. `schedule-saturday.ts`.
 */
export const WORKING_DAYS = [1, 2, 3, 4, 5] as const

/** Скорочені назви днів для повідомлень про конфлікти. */
export const DAY_SHORT_LABELS: Record<number, string> = {
	1: 'Пн',
	2: 'Вт',
	3: 'Ср',
	4: 'Чт',
	5: 'Пт',
	6: 'Сб'
}

/**
 * Кількість навчальних пар у дні за замовчуванням (без виховної години).
 * Використовується ЛИШЕ як значення за замовчуванням для ScheduleSettings
 * (ТЗ §3.4) при першому створенні рядка налаштувань.
 */
export const SLOTS_PER_DAY = 4

/**
 * Формат навчального року у query-параметрах: "2025-2026".
 * Перевірку «другий рік = перший + 1» робить `isValidAcademicYear`.
 */
export const ACADEMIC_YEAR_REGEX = /^\d{4}-\d{4}$/

/** Чи є рядок валідним навчальним роком ("2025-2026", але не "2025-2030"). */
export function isValidAcademicYear(value: string): boolean {
	const match = ACADEMIC_YEAR_REGEX.exec(value)
	if (!match) return false
	const [start, end] = value.split('-').map(Number)
	return end === start + 1
}

/**
 * Сумісність типу аудиторії з видом заняття (ТЗ §3.7).
 * Якщо тип аудиторії заданий і його немає у списку дозволених для виду
 * заняття — це колізія «невідповідність типу аудиторії типу заняття».
 * Порожній масив = підходить будь-яка аудиторія (CONSULTATION, SPRS).
 */
export const LESSON_CLASSROOM_TYPES: Record<string, readonly string[]> = {
	LECTURE: ['LECTURE', 'OTHER'],
	PRACTICE: ['PRACTICE', 'LECTURE', 'OTHER'],
	SEMINAR: ['PRACTICE', 'LECTURE', 'OTHER'],
	LAB: ['LAB', 'COMPUTER'],
	CONSULTATION: [],
	SPRS: []
}

/** Розклад дзвінків: номер пари → час початку/кінця. */
export interface BellTime {
	slot: number
	start: string
	end: string
}

export const BELL_TIMES: readonly BellTime[] = [
	{ slot: 1, start: '08:30', end: '09:50' },
	{ slot: 2, start: '10:00', end: '11:20' },
	{ slot: 3, start: '11:50', end: '13:10' },
	{ slot: 4, start: '13:20', end: '14:40' }
]

/**
 * Дзвінки 2-ї зміни. Починаються після завершення 1-ї (14:40), тож пари
 * двох змін НЕ перетинаються в часі — саме на цьому будується перевірка
 * конфліктів: та сама аудиторія «на 2-й парі» в різних змінах не конфліктує.
 */
export const BELL_TIMES_SHIFT_2: readonly BellTime[] = [
	{ slot: 1, start: '14:50', end: '16:10' },
	{ slot: 2, start: '16:20', end: '17:40' },
	{ slot: 3, start: '18:10', end: '19:30' },
	{ slot: 4, start: '19:40', end: '21:00' }
]

/** Зміна навчання: 1 = ранкова, 2 = післяобідня. */
export const SHIFTS = [1, 2] as const
export type Shift = (typeof SHIFTS)[number]

/** Нормалізує довільне число до валідної зміни (усе, крім 2, = 1-ша). */
export function toShift(value: number | null | undefined): Shift {
	return value === 2 ? 2 : 1
}

/** Розклад дзвінків для зміни. */
export function bellsForShift(shift: number): readonly BellTime[] {
	return toShift(shift) === 2 ? BELL_TIMES_SHIFT_2 : BELL_TIMES
}

/**
 * Фізична межа сітки: скільки навчальних пар узагалі можна поставити в день.
 * Це НЕ ліміт із налаштувань — це кількість визначених дзвінків. Навіть коли
 * ScheduleSettings каже «без обмеження» (maxPairsPartTime = null), поставити
 * пару в слот, для якого немає дзвінка, неможливо.
 */
export const MAX_SLOTS_PER_DAY = BELL_TIMES.length

/** Виховна година 1-ї зміни (5-й слот, раз на тиждень). */
export const HOMEROOM_BELL: BellTime = { slot: 5, start: '14:50', end: '15:30' }

/**
 * Виховна година 2-ї зміни — за тим самим правилом, що й у 1-й: через 10 хв
 * після останньої пари, тривалість 40 хв.
 *
 * ⚠️ Значення виведене механічно з дзвінків 2-ї зміни, а не задане закладом.
 * Якщо в реальності виховна година 2-ї зміни стоїть в інший час — правити тут.
 */
export const HOMEROOM_BELL_SHIFT_2: BellTime = {
	slot: 5,
	start: '21:10',
	end: '21:50'
}

/** Виховна година для зміни. */
export function homeroomBellForShift(shift: number): BellTime {
	return toShift(shift) === 2 ? HOMEROOM_BELL_SHIFT_2 : HOMEROOM_BELL
}

/** Дзвінок для (зміна × номер слота), включно з виховною годиною. */
export function bellForSlot(shift: number, slot: number): BellTime | null {
	const homeroom = homeroomBellForShift(shift)
	return (
		bellsForShift(shift).find(b => b.slot === slot) ??
		(slot === homeroom.slot ? homeroom : null)
	)
}

/**
 * Орієнтовна кількість тижнів теоретичного навчання в семестрі.
 * Використовується як fallback, якщо для версії плану немає записів
 * AcademicCalendarEntry (тижнів типу INSTRUCTION).
 */
export const DEFAULT_TEACHING_WEEKS = 16

/** Назви видів занять (для попереджень/логів). */
export const LESSON_TYPE_LABELS: Record<string, string> = {
	LECTURE: 'Лекція',
	PRACTICE: 'Практичне',
	LAB: 'Лабораторна',
	SEMINAR: 'Семінар',
	CONSULTATION: 'Консультація',
	SPRS: 'СПРС'
}

/** Розклад говорить про семестр навчального року, а не наскрізний (3, 4…). */
export const SEMESTER_OF_YEAR_MESSAGE =
	'semesterNumber у розкладі — семестр навчального року: 1 (осінній) або 2 (весняний).'
