import type { WeekParity } from '@prisma/client'

import { termStartMonday } from '@/attendance/attendance.calendar'

/**
 * Період дії розкладу — з якого по яке число діє тижнева сітка семестру.
 *
 * Збережений у Schedule (validFrom/validTo) має пріоритет; інакше типовий:
 * понеділок від 1 вересня / 1 лютого + тижні теоретичного навчання з графіка
 * навчального процесу. Тиждень, що містить validFrom, — перший (чисельник, ODD).
 *
 * Усі дати — UTC-північ (`@db.Date`), як і в календарі журналу.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS

export interface SchedulePeriod {
	validFrom: Date
	validTo: Date
	/** Скільки календарних тижнів (Пн–Нд) охоплює період. */
	weeks: number
	/** true — період задано вручну; false — типовий. */
	isCustom: boolean
}

export interface StoredPeriod {
	validFrom: Date | null
	validTo: Date | null
}

/** Семестр навчального року для наскрізного семестру групи: непарний = осінь. */
export function semesterTerm(semesterNumber: number): 1 | 2 {
	return semesterNumber % 2 === 1 ? 1 : 2
}

/** Понеділок тижня дати (UTC). */
export function mondayOf(date: Date): Date {
	const wd = date.getUTCDay() // 0=Нд..6=Сб
	const back = wd === 0 ? 6 : wd - 1
	return new Date(
		Date.UTC(
			date.getUTCFullYear(),
			date.getUTCMonth(),
			date.getUTCDate() - back
		)
	)
}

/** Типовий період: від понеділка початку семестру, до пʼятниці останнього тижня навчання. */
export function defaultSchedulePeriod(
	academicYear: string,
	semesterNumber: number,
	teachingWeeks: number
): { validFrom: Date; validTo: Date } {
	const validFrom = termStartMonday(
		academicYear,
		semesterTerm(semesterNumber)
	)
	const weeks = Math.max(1, teachingWeeks)
	const validTo = new Date(
		validFrom.getTime() + (weeks - 1) * WEEK_MS + 4 * DAY_MS
	)
	return { validFrom, validTo }
}

/** Кількість тижнів (Пн–Нд), яких торкається період. */
export function periodWeekCount(validFrom: Date, validTo: Date): number {
	const span = validTo.getTime() - mondayOf(validFrom).getTime()
	return Math.max(1, Math.floor(span / WEEK_MS) + 1)
}

export function resolveSchedulePeriod(
	stored: StoredPeriod,
	academicYear: string,
	semesterNumber: number,
	teachingWeeks: number
): SchedulePeriod {
	const fallback = defaultSchedulePeriod(
		academicYear,
		semesterNumber,
		teachingWeeks
	)
	const validFrom = stored.validFrom ?? fallback.validFrom
	const validTo = stored.validTo ?? fallback.validTo
	return {
		validFrom,
		validTo,
		weeks: periodWeekCount(validFrom, validTo),
		isCustom: stored.validFrom !== null || stored.validTo !== null
	}
}

/** Парність тижня дати відносно початку періоду: тиждень 1 = ODD, 2 = EVEN… */
export function weekParityFrom(date: Date, validFrom: Date): WeekParity {
	const weeks = Math.floor(
		(date.getTime() - mondayOf(validFrom).getTime()) / WEEK_MS
	)
	const idx = weeks < 0 ? 0 : weeks
	return idx % 2 === 0 ? 'ODD' : 'EVEN'
}

/** Чи потрапляє дата (UTC-північ) у збережені межі; незадана межа не обмежує. */
export function withinStoredPeriod(date: Date, stored: StoredPeriod): boolean {
	if (stored.validFrom && date < stored.validFrom) return false
	if (stored.validTo && date > stored.validTo) return false
	return true
}

/** Date (UTC-північ) → `YYYY-MM-DD`. */
export function toDateOnly(date: Date): string {
	return date.toISOString().slice(0, 10)
}
