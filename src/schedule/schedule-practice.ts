import type { PracticeScheduleMode, WeekParity } from '@prisma/client'

import { isoWeekday } from '@/attendance/attendance.calendar'

import { weekParityFrom } from './schedule-period'
import { SATURDAY } from './schedule-saturday'

/**
 * Періоди практики групи в розкладі.
 *
 * Практика — не пари: це період за наказом (Положення про практичну підготовку
 * здобувачів ФПО, наказ МОН № 510 від 02.05.2023, п. 4.5), протягом якого
 * аудиторних занять у групи немає (FULL_TIME) або немає лише в обрані дні /
 * пари (WEEKDAYS / PARTIAL_DAY — навчальна практика паралельно з заняттями, п. 2.3).
 *
 * Усі дати — UTC-північ (`@db.Date`), як і в календарі журналу.
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** Мінімум полів періоду практики для розрахунків. */
export interface PracticeWindow {
	dateFrom: Date
	dateTo: Date
	mode: PracticeScheduleMode
	daysOfWeek: readonly number[]
	slotFrom: number | null
	slotTo: number | null
}

/**
 * Чи забирає практика цей день (і пару) у групи.
 * `slotNumber = null` — питаємо про день загалом: для PARTIAL_DAY день
 * вважається зайнятим практикою, якщо він серед обраних днів.
 */
export function practiceBlocks(
	practice: PracticeWindow,
	date: Date,
	slotNumber: number | null
): boolean {
	if (date < practice.dateFrom || date > practice.dateTo) return false
	const weekday = isoWeekday(date)
	switch (practice.mode) {
		case 'FULL_TIME':
			return weekday <= SATURDAY
		case 'WEEKDAYS':
			return practice.daysOfWeek.includes(weekday)
		case 'PARTIAL_DAY':
			if (!practice.daysOfWeek.includes(weekday)) return false
			if (slotNumber === null) return true
			return slotInRange(practice, slotNumber)
	}
}

/** Перший період практики, що забирає дату/пару; undefined — занять ніщо не блокує. */
export function findBlockingPractice<T extends PracticeWindow>(
	periods: readonly T[],
	date: Date,
	slotNumber: number | null
): T | undefined {
	return periods.find(p => practiceBlocks(p, date, slotNumber))
}

function slotInRange(practice: PracticeWindow, slotNumber: number): boolean {
	const from = practice.slotFrom ?? 1
	const to = practice.slotTo ?? Number.MAX_SAFE_INTEGER
	return slotNumber >= from && slotNumber <= to
}

/**
 * Скільки тижнів (Пн–Пт / 5) суцільної практики припадає на [from, to].
 * Дні, які покривають кілька періодів, рахуються один раз. Саме ці тижні
 * віднімаються від тижнів теоретичного навчання для норми пар (Типове
 * положення, п. 9.2: теорія, практика й контроль — окремі тижні року).
 */
export function fullTimePracticeWeeks(
	periods: readonly PracticeWindow[],
	from: Date,
	to: Date
): number {
	const days = new Set<number>()
	for (const p of periods) {
		if (p.mode !== 'FULL_TIME') continue
		const start = Math.max(p.dateFrom.getTime(), from.getTime())
		const end = Math.min(p.dateTo.getTime(), to.getTime())
		for (let t = start; t <= end; t += DAY_MS) {
			if (isoWeekday(new Date(t)) <= 5) days.add(t)
		}
	}
	return days.size / 5
}

/** Клітинка тижневої сітки, яку практика займає впродовж УСЬОГО періоду розкладу. */
export interface BlockedCell {
	dayOfWeek: number
	slotNumber: number
}

/**
 * Клітинки Пн–Пт, які генератор не має займати: практика WEEKDAYS / PARTIAL_DAY
 * покриває весь період розкладу, тож пара в цій клітинці не відбулася б жодного
 * разу. Практика, що покриває лише частину періоду, клітинок не блокує —
 * тижневий шаблон діє решту тижнів, а на дні практики заняття не проводяться
 * (журнал і перегляд їх ховають).
 */
export function weeklyBlockedCells(
	periods: readonly PracticeWindow[],
	validFrom: Date,
	validTo: Date,
	maxSlot: number
): BlockedCell[] {
	const cells = new Map<string, BlockedCell>()
	for (const p of periods) {
		if (p.mode === 'FULL_TIME') continue
		if (p.dateFrom > validFrom || p.dateTo < validTo) continue
		for (const day of p.daysOfWeek) {
			if (day < 1 || day > 5) continue
			for (let slot = 1; slot <= maxSlot; slot++) {
				if (p.mode === 'PARTIAL_DAY' && !slotInRange(p, slot)) continue
				cells.set(`${day}:${slot}`, {
					dayOfWeek: day,
					slotNumber: slot
				})
			}
		}
	}
	return [...cells.values()]
}

/**
 * Скільки разів тижнева пара (день/слот/парність) потрапить на практику
 * в межах періоду розкладу — для попередження генератора, коли практика
 * перекриває лише частину періоду. Рахує лише Пн–Пт.
 */
export function countPracticeHits(
	periods: readonly PracticeWindow[],
	cell: { dayOfWeek: number; slotNumber: number; weekParity: WeekParity },
	validFrom: Date,
	validTo: Date
): number {
	let hits = 0
	for (let t = validFrom.getTime(); t <= validTo.getTime(); t += DAY_MS) {
		const date = new Date(t)
		if (isoWeekday(date) !== cell.dayOfWeek) continue
		if (
			cell.weekParity !== 'EVERY' &&
			weekParityFrom(date, validFrom) !== cell.weekParity
		)
			continue
		if (findBlockingPractice(periods, date, cell.slotNumber)) hits++
	}
	return hits
}
