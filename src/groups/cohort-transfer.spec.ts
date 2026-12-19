import {
	decideCohortTarget,
	dominantEntryYear,
	promotionAcademicYear
} from './cohort-transfer'

const moved = (entries: Record<string, number>) =>
	new Map(Object.entries(entries))

describe('decideCohortTarget', () => {
	it('вся когорта перейшла в одну групу', () => {
		expect(decideCohortTarget(0, moved({ pi21: 14 }))).toBe('pi21')
	})

	it('перейшла більшість, кілька лишилось (повтор курсу, відраховані без оновлення)', () => {
		expect(decideCohortTarget(3, moved({ pi21: 20 }))).toBe('pi21')
	})

	it('перейшла менша частина — ще чекаємо (ЄДЕБО переводить вибірками)', () => {
		expect(decideCohortTarget(15, moved({ pi21: 10 }))).toBeNull()
	})

	it('когорта розділилась навпіл — не вгадуємо', () => {
		expect(decideCohortTarget(0, moved({ pi21: 12, pi22: 12 }))).toBeNull()
	})

	it('ніхто не переходив', () => {
		expect(decideCohortTarget(25, moved({}))).toBeNull()
		expect(decideCohortTarget(0, moved({}))).toBeNull()
	})
})

describe('promotionAcademicYear', () => {
	it('з липня — наступний навчальний рік', () => {
		expect(promotionAcademicYear(new Date('2026-08-25T00:00:00Z'))).toBe(
			'2026-2027'
		)
		expect(promotionAcademicYear(new Date('2026-09-02T00:00:00Z'))).toBe(
			'2026-2027'
		)
		expect(promotionAcademicYear(new Date('2026-03-01T00:00:00Z'))).toBe(
			'2025-2026'
		)
	})
})

describe('dominantEntryYear', () => {
	const d = (iso: string) => new Date(iso)

	it('кілька студентів додаткового набору не змінюють рік групи', () => {
		expect(
			dominantEntryYear([
				d('2025-09-01'),
				d('2025-09-01'),
				d('2025-09-01'),
				d('2026-09-01'),
				null
			])
		).toBe(2025)
	})

	it('нічия — раніший рік', () => {
		expect(dominantEntryYear([d('2026-09-01'), d('2025-09-01')])).toBe(2025)
	})

	it('без дат — null', () => {
		expect(dominantEntryYear([null])).toBeNull()
		expect(dominantEntryYear([])).toBeNull()
	})
})
