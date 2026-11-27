import { BadRequestException } from '@nestjs/common'

import {
	countSaturdays,
	dateRangesIntersect,
	entryActiveOnDate,
	lastSaturdayOnOrBefore,
	normalizeEntryDates,
	saturdaySpan
} from './schedule-saturday'
import { buildConflictIndex, type EntryRow, mapEntry } from './schedule.helpers'
import { countSaturdayCyclePairs } from './schedule.service'

/**
 * Субота — додатковий день розкладу з прив'язкою до дат: разова пара або
 * «до кінця графіку». Перевіряємо межі дат, конфлікти лише в спільні суботи
 * та облік у прогресі РНП.
 */

const d = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`)

// Осінь 2026: 1.09 — вівторок, тож період від понеділка 7.09 до п'ятниці 25.12.
const PERIOD = { validFrom: d('2026-09-07'), validTo: d('2026-12-25') }

function satEntry(
	id: string,
	dateFrom: string,
	dateTo: string | null,
	o: Partial<{
		scheduleId: string
		teacherId: string
		slotNumber: number
	}> = {}
): EntryRow & { scheduleId: string } {
	return {
		id,
		scheduleId: o.scheduleId ?? 's1',
		dayOfWeek: 6,
		slotNumber: o.slotNumber ?? 1,
		weekParity: 'EVERY',
		dateFrom: d(dateFrom),
		dateTo: dateTo ? d(dateTo) : null,
		lessonType: 'LECTURE',
		subgroupNumber: null,
		curriculumComponentTermId: 'ct1',
		teacherId: o.teacherId ?? null,
		classroomId: null,
		onlineUrl: null,
		isLocked: true,
		teacher: null,
		classroom: null,
		curriculumComponentTerm: {
			component: { code: 'ОК1', name: 'Математика' }
		},
		substitutions: [],
		createdAt: d('2026-01-01'),
		updatedAt: d('2026-01-01')
	} as unknown as EntryRow & { scheduleId: string }
}

describe('normalizeEntryDates', () => {
	it('Пн–Пт завжди без дат, навіть якщо їх передали', () => {
		expect(
			normalizeEntryDates(2, '2026-11-14', '2026-11-21', PERIOD)
		).toEqual({ dateFrom: null, dateTo: null })
	})

	it('разова субота: dateFrom = dateTo', () => {
		expect(
			normalizeEntryDates(6, '2026-11-14', '2026-11-14', PERIOD)
		).toEqual({ dateFrom: d('2026-11-14'), dateTo: d('2026-11-14') })
	})

	it('«до кінця графіку» — dateTo = null', () => {
		expect(normalizeEntryDates(6, '2026-11-14', null, PERIOD)).toEqual({
			dateFrom: d('2026-11-14'),
			dateTo: null
		})
	})

	it.each([
		['без дати', undefined, undefined],
		['не субота', '2026-11-13', null],
		['поза періодом', '2027-01-09', null],
		['dateTo раніше dateFrom', '2026-11-21', '2026-11-14'],
		['dateTo не субота', '2026-11-14', '2026-11-20'],
		['неіснуюча дата', '2026-02-30', null]
	])('400: %s', (_label, from, to) => {
		expect(() => normalizeEntryDates(6, from, to, PERIOD)).toThrow(
			BadRequestException
		)
	})
})

describe('дати суботньої пари', () => {
	it('entryActiveOnDate: межі включно, Пн–Пт без меж — завжди', () => {
		const range = { dateFrom: d('2026-11-14'), dateTo: d('2026-11-28') }
		expect(entryActiveOnDate(range, d('2026-11-07'))).toBe(false)
		expect(entryActiveOnDate(range, d('2026-11-14'))).toBe(true)
		expect(entryActiveOnDate(range, d('2026-11-28'))).toBe(true)
		expect(entryActiveOnDate(range, d('2026-12-05'))).toBe(false)
		expect(
			entryActiveOnDate({ dateFrom: null, dateTo: null }, d('2026-12-05'))
		).toBe(true)
	})

	it('dateRangesIntersect: відкритий кінець перетинає все пізніше', () => {
		const open = { dateFrom: d('2026-11-14'), dateTo: null }
		const before = { dateFrom: d('2026-11-07'), dateTo: d('2026-11-07') }
		const after = { dateFrom: d('2026-12-19'), dateTo: d('2026-12-19') }
		expect(dateRangesIntersect(open, before)).toBe(false)
		expect(dateRangesIntersect(open, after)).toBe(true)
	})

	it('до кінця графіку = до останньої суботи періоду', () => {
		expect(lastSaturdayOnOrBefore(d('2026-12-25'))).toEqual(d('2026-12-19'))
		const span = saturdaySpan(
			{ dateFrom: d('2026-11-14'), dateTo: null },
			PERIOD.validTo
		)
		expect(span).toEqual({ from: d('2026-11-14'), to: d('2026-12-19') })
		expect(countSaturdays(d('2026-11-14'), d('2026-12-19'))).toBe(6)
	})
})

describe('конфлікти суботніх пар', () => {
	it('той самий викладач у різні суботи — не конфлікт', () => {
		const a = satEntry('a', '2026-11-14', '2026-11-14', { teacherId: 't1' })
		const b = satEntry('b', '2026-11-21', '2026-11-21', {
			scheduleId: 's2',
			teacherId: 't1'
		})
		const index = buildConflictIndex([a, b])
		expect(index.overlapping(a)).toEqual([])
		expect(mapEntry(a, 's1', index).conflicts).toEqual([])
	})

	it('«до кінця графіку» конфліктує з пізнішою разовою суботою', () => {
		const a = satEntry('a', '2026-11-14', null, { teacherId: 't1' })
		const b = satEntry('b', '2026-12-05', '2026-12-05', {
			scheduleId: 's2',
			teacherId: 't1'
		})
		const dto = mapEntry(a, 's1', buildConflictIndex([a, b]))
		expect(dto.hasBlockingConflict).toBe(true)
		expect(dto.dateFrom).toBe('2026-11-14')
		expect(dto.dateTo).toBeNull()
	})

	it('ліміт пар на день не складає разові пари різних субот', () => {
		const sats = ['2026-11-14', '2026-11-21', '2026-11-28'].map((iso, i) =>
			satEntry(`s${i}`, iso, iso, { slotNumber: i + 1 })
		)
		const dto = mapEntry(sats[2], 's1', buildConflictIndex(sats), {
			maxPairsPerDay: 1
		})
		expect(dto.conflicts).toEqual([])
	})
})

describe('countSaturdayCyclePairs — прогрес РНП', () => {
	it('кожна субота важить 2/тижні пари циклу; підгрупи — один раз', () => {
		const once = satEntry('a', '2026-11-14', '2026-11-14')
		const parallel = satEntry('b', '2026-11-14', '2026-11-14')
		const toEnd = satEntry('c', '2026-11-14', null, { slotNumber: 2 })
		const result = countSaturdayCyclePairs(
			[once, parallel, toEnd],
			PERIOD.validTo,
			16
		)
		// 1 субота + 6 субот до 19.12 = 7 пар семестру → 7 × 2 / 16 = 0.875 → 0.88
		expect(result.get('ct1:LECTURE')).toBe(0.88)
	})
})
