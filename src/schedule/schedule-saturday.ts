import { BadRequestException } from '@nestjs/common'

/**
 * Субота — додатковий день розкладу. На відміну від Пн–Пт (тижневий шаблон
 * з парністю) суботня пара прив'язана до конкретних дат: разова
 * (dateFrom = dateTo) або з обраної суботи «до кінця графіку» (dateTo = null —
 * до кінця періоду дії розкладу).
 *
 * Усі дати — UTC-північ (`@db.Date`), як і в календарі журналу.
 */

export const SATURDAY = 6

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS

/** Межі дії заняття в датах. null у межі = без обмеження з цього боку. */
export interface EntryDateRange {
	dateFrom: Date | null
	dateTo: Date | null
}

/** Чи є дата (UTC-північ) суботою. */
export function isSaturdayDate(date: Date): boolean {
	return date.getUTCDay() === SATURDAY
}

/** Чи діє заняття на цю дату (для Пн–Пт без меж — завжди). */
export function entryActiveOnDate(range: EntryDateRange, date: Date): boolean {
	if (range.dateFrom && date < range.dateFrom) return false
	if (range.dateTo && date > range.dateTo) return false
	return true
}

/**
 * Чи перетинаються межі двох занять у датах. Заняття Пн–Пт (обидві межі null)
 * перетинаються з будь-чим — для них конфлікт визначає лише день/слот/парність.
 * Суботнє «до кінця графіку» трактуємо як необмежене: конфлікт виявиться
 * навіть якщо періоди груп різні, а це безпечніше, ніж пропустити його.
 */
export function dateRangesIntersect(
	a: EntryDateRange,
	b: EntryDateRange
): boolean {
	if (a.dateFrom && b.dateTo && a.dateFrom > b.dateTo) return false
	if (b.dateFrom && a.dateTo && b.dateFrom > a.dateTo) return false
	return true
}

/** Скільки субот у межах [from, to] включно (from — субота). */
export function countSaturdays(from: Date, to: Date): number {
	if (to < from) return 0
	return Math.floor((to.getTime() - from.getTime()) / WEEK_MS) + 1
}

/** Остання субота не пізніше дати. */
export function lastSaturdayOnOrBefore(date: Date): Date {
	const back = (date.getUTCDay() - SATURDAY + 7) % 7
	return new Date(date.getTime() - back * DAY_MS)
}

/**
 * Фактичні суботи заняття в межах періоду розкладу: dateTo = null означає
 * «до кінця періоду». Для Пн–Пт повертає null.
 */
export function saturdaySpan(
	range: EntryDateRange,
	periodValidTo: Date
): { from: Date; to: Date } | null {
	if (!range.dateFrom) return null
	const end = range.dateTo ?? periodValidTo
	return { from: range.dateFrom, to: lastSaturdayOnOrBefore(end) }
}

/** `YYYY-MM-DD` → Date (UTC-північ) або 400. */
function parseDay(value: string, field: string): Date {
	const date = new Date(`${value}T00:00:00.000Z`)
	if (
		Number.isNaN(date.getTime()) ||
		date.toISOString().slice(0, 10) !== value
	) {
		throw new BadRequestException(`${field}: некоректна дата.`)
	}
	return date
}

/**
 * Нормалізує межі дат заняття під його день тижня.
 *
 * Субота: dateFrom обов'язковий і має бути суботою в межах періоду розкладу;
 * dateTo — субота не раніше dateFrom або null («до кінця графіку»).
 * Пн–Пт: межі завжди null — ці заняття діють увесь період за парністю.
 */
export function normalizeEntryDates(
	dayOfWeek: number,
	dateFrom: string | null | undefined,
	dateTo: string | null | undefined,
	period: { validFrom: Date; validTo: Date }
): EntryDateRange {
	if (dayOfWeek !== SATURDAY) return { dateFrom: null, dateTo: null }

	if (!dateFrom) {
		throw new BadRequestException(
			'Для суботньої пари вкажіть дату суботи (dateFrom).'
		)
	}
	const from = parseDay(dateFrom, 'dateFrom')
	if (!isSaturdayDate(from)) {
		throw new BadRequestException('dateFrom має бути суботою.')
	}
	if (from < period.validFrom || from > period.validTo) {
		throw new BadRequestException('Субота поза періодом дії розкладу.')
	}

	if (!dateTo) return { dateFrom: from, dateTo: null }
	const to = parseDay(dateTo, 'dateTo')
	if (!isSaturdayDate(to)) {
		throw new BadRequestException('dateTo має бути суботою.')
	}
	if (to < from) {
		throw new BadRequestException('dateTo не може бути раніше за dateFrom.')
	}
	return { dateFrom: from, dateTo: to }
}
