import {
	defaultSchedulePeriod,
	mondayOf,
	periodWeekCount,
	resolveSchedulePeriod,
	toDateOnly,
	weekParityFrom,
	withinStoredPeriod
} from './schedule-period'

const d = (value: string): Date => new Date(`${value}T00:00:00Z`)

describe('schedule-period', () => {
	it('mondayOf: будь-який день тижня → його понеділок', () => {
		expect(toDateOnly(mondayOf(d('2026-09-03')))).toBe('2026-08-31')
		expect(toDateOnly(mondayOf(d('2026-09-06')))).toBe('2026-08-31') // неділя
		expect(toDateOnly(mondayOf(d('2026-08-31')))).toBe('2026-08-31')
	})

	it('типовий період осені: від понеділка після 1 вересня до пʼятниці N-го тижня', () => {
		// 1 вересня 2026 — вівторок → перший понеділок 7 вересня.
		const p = defaultSchedulePeriod('2026-2027', 1, 16)
		expect(toDateOnly(p.validFrom)).toBe('2026-09-07')
		expect(toDateOnly(p.validTo)).toBe('2026-12-25')
		expect(periodWeekCount(p.validFrom, p.validTo)).toBe(16)
	})

	it('типовий період весни починається від 1 лютого наступного року', () => {
		const p = defaultSchedulePeriod('2026-2027', 2, 1)
		expect(toDateOnly(p.validFrom)).toBe('2027-02-01')
		expect(toDateOnly(p.validTo)).toBe('2027-02-05')
	})

	it('збережений період має пріоритет над типовим', () => {
		const p = resolveSchedulePeriod(
			{ validFrom: d('2026-09-01'), validTo: d('2026-12-20') },
			'2026-2027',
			1,
			16
		)
		expect(p.isCustom).toBe(true)
		expect(toDateOnly(p.validFrom)).toBe('2026-09-01')
		// 31.08–06.09 … 14.12–20.12 → 16 тижнів.
		expect(p.weeks).toBe(16)
	})

	it('без збереженого періоду — типовий, isCustom = false', () => {
		const p = resolveSchedulePeriod(
			{ validFrom: null, validTo: null },
			'2026-2027',
			1,
			18
		)
		expect(p.isCustom).toBe(false)
		expect(p.weeks).toBe(18)
	})

	it('weekParityFrom: тиждень, що містить validFrom, — непарний', () => {
		const from = d('2026-09-02') // середа
		expect(weekParityFrom(d('2026-08-31'), from)).toBe('ODD')
		expect(weekParityFrom(d('2026-09-04'), from)).toBe('ODD')
		expect(weekParityFrom(d('2026-09-07'), from)).toBe('EVEN')
		expect(weekParityFrom(d('2026-09-14'), from)).toBe('ODD')
	})

	it('withinStoredPeriod: межі включно, незадана межа не обмежує', () => {
		const stored = { validFrom: d('2026-09-07'), validTo: d('2026-12-25') }
		expect(withinStoredPeriod(d('2026-09-07'), stored)).toBe(true)
		expect(withinStoredPeriod(d('2026-12-25'), stored)).toBe(true)
		expect(withinStoredPeriod(d('2026-09-04'), stored)).toBe(false)
		expect(withinStoredPeriod(d('2026-12-28'), stored)).toBe(false)
		expect(
			withinStoredPeriod(d('2030-01-01'), {
				validFrom: null,
				validTo: null
			})
		).toBe(true)
	})
})
