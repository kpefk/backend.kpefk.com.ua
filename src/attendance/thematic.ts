import { AttendanceStatus, GradeScale } from '@prisma/client'

/**
 * Тематичні оцінки / проміжні атестації (Положення про оцінювання КПЕФК):
 *  - п.2.5: тематична = середнє арифметичне поточних оцінок за тему;
 *  - п.3.5: мінімум дві поточні оцінки, інакше — контрольний зріз;
 *  - п.3.6, 3.13: відсутній на заняттях теми без поважних причин і без
 *    оцінок — «не атестований» (н/а);
 *  - п.3.12: ЗСО — 12-бальна, ОПП — 4-бальна («незадовільно» … «відмінно» = 2..5).
 */

/** Мінімум поточних оцінок для атестації (п.3.5). */
export const MIN_GRADES_FOR_ATTESTATION = 2

export function thematicRange(scale: GradeScale): { min: number; max: number } {
	return scale === GradeScale.FIVE_POINT
		? { min: 2, max: 5 }
		: { min: 1, max: 12 }
}

/** Відмітка студента на занятті теми. */
export interface TopicMark {
	status: AttendanceStatus
	grade: number | null
	madeUp: boolean
}

export interface ThematicSuggestion {
	/** Пропонована оцінка; null — запропонувати нічого (або н/а). */
	value: number | null
	/** Пропонується «н/а». */
	notAttested: boolean
	gradesCount: number
	/** Пропуски без поважної причини, не відпрацьовані. */
	unexcusedAbsences: number
	/** Менше ніж MIN_GRADES_FOR_ATTESTATION оцінок — потрібен контрольний зріз. */
	insufficient: boolean
}

/**
 * Пропозиція тематичної оцінки з поточних оцінок теми. Середнє округлюється
 * до цілого (half-up) і обмежується шкалою атестації.
 */
export function suggestThematic(
	marks: readonly TopicMark[],
	scale: GradeScale
): ThematicSuggestion {
	const grades = marks.flatMap(m => (m.grade === null ? [] : [m.grade]))
	const unexcusedAbsences = marks.filter(
		m => m.status === AttendanceStatus.ABSENT && !m.madeUp
	).length
	const insufficient = grades.length < MIN_GRADES_FOR_ATTESTATION

	if (grades.length === 0) {
		return {
			value: null,
			notAttested: unexcusedAbsences > 0,
			gradesCount: 0,
			unexcusedAbsences,
			insufficient
		}
	}

	const { min, max } = thematicRange(scale)
	const avg = grades.reduce((a, b) => a + b, 0) / grades.length
	return {
		value: Math.min(max, Math.max(min, Math.round(avg))),
		notAttested: false,
		gradesCount: grades.length,
		unexcusedAbsences,
		insufficient
	}
}

/**
 * Межі теми для колонки: заняття з датою в (попередня колонка; ця колонка].
 * Колонки мають бути відсортовані за датою (і часом створення).
 */
export function topicBounds(
	columnDates: readonly Date[],
	index: number
): { from: Date | null; to: Date } {
	const to = columnDates[index]
	if (to === undefined) throw new RangeError('Немає колонки з таким індексом')
	const prev = index > 0 ? columnDates[index - 1] : undefined
	return { from: prev ?? null, to }
}
