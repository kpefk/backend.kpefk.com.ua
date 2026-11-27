import {
	countPracticeHits,
	findBlockingPractice,
	fullTimePracticeWeeks,
	practiceBlocks,
	type PracticeWindow,
	weeklyBlockedCells
} from './schedule-practice'
import { practiceWarnings } from './schedule-practice.service'
import { buildLessonDemand, type WorkloadTerm } from './schedule-workload'

/**
 * Практика в розкладі — період, а не пари: суцільна практика забирає дні
 * повністю, навчальна паралельна — лише обрані дні/пари. Тижні суцільної
 * практики віднімаються від тижнів навчання для норми пар.
 */

const d = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`)

// Осінь 2026: період розкладу Пн 7.09 — Пт 25.12 (16 тижнів).
const FROM = d('2026-09-07')
const TO = d('2026-12-25')

function practice(o: Partial<PracticeWindow> = {}): PracticeWindow {
	return {
		dateFrom: d('2026-11-02'),
		dateTo: d('2026-11-27'),
		mode: 'FULL_TIME',
		daysOfWeek: [],
		slotFrom: null,
		slotTo: null,
		...o
	}
}

describe('practiceBlocks', () => {
	it('суцільна практика забирає Пн–Сб у межах дат, але не неділю й дні поза межами', () => {
		const p = practice()
		expect(practiceBlocks(p, d('2026-11-02'), 1)).toBe(true) // Пн
		expect(practiceBlocks(p, d('2026-11-07'), 3)).toBe(true) // Сб
		expect(practiceBlocks(p, d('2026-11-08'), null)).toBe(false) // Нд
		expect(practiceBlocks(p, d('2026-10-30'), 1)).toBe(false)
		expect(practiceBlocks(p, d('2026-11-30'), 1)).toBe(false)
	})

	it('обрані дні — лише ці дні тижня', () => {
		const p = practice({ mode: 'WEEKDAYS', daysOfWeek: [3] })
		expect(practiceBlocks(p, d('2026-11-04'), 2)).toBe(true) // Ср
		expect(practiceBlocks(p, d('2026-11-05'), 2)).toBe(false) // Чт
	})

	it('частина дня — лише пари з діапазону; запит про день загалом = зайнятий', () => {
		const p = practice({
			mode: 'PARTIAL_DAY',
			daysOfWeek: [3],
			slotFrom: 3,
			slotTo: 4
		})
		expect(practiceBlocks(p, d('2026-11-04'), 2)).toBe(false)
		expect(practiceBlocks(p, d('2026-11-04'), 3)).toBe(true)
		expect(practiceBlocks(p, d('2026-11-04'), 4)).toBe(true)
		expect(practiceBlocks(p, d('2026-11-04'), null)).toBe(true)
	})

	it('findBlockingPractice повертає перший відповідний період', () => {
		const a = practice({ mode: 'WEEKDAYS', daysOfWeek: [1] })
		const b = practice({ mode: 'WEEKDAYS', daysOfWeek: [2] })
		expect(findBlockingPractice([a, b], d('2026-11-03'), 1)).toBe(b)
		expect(findBlockingPractice([a, b], d('2026-11-05'), 1)).toBeUndefined()
	})
})

describe('fullTimePracticeWeeks', () => {
	it('рахує робочі дні суцільної практики в межах періоду як тижні', () => {
		expect(fullTimePracticeWeeks([practice()], FROM, TO)).toBe(4)
	})

	it('обрізає практику межами періоду й не двічі рахує перекриття', () => {
		const tail = practice({
			dateFrom: d('2026-12-21'),
			dateTo: d('2027-01-08')
		})
		const overlap = practice({
			dateFrom: d('2026-11-16'),
			dateTo: d('2026-12-04')
		})
		expect(fullTimePracticeWeeks([tail], FROM, TO)).toBe(1)
		expect(fullTimePracticeWeeks([practice(), overlap], FROM, TO)).toBe(5)
	})

	it('паралельна практика тижнів не забирає', () => {
		const p = practice({ mode: 'WEEKDAYS', daysOfWeek: [1, 2] })
		expect(fullTimePracticeWeeks([p], FROM, TO)).toBe(0)
	})
})

describe('weeklyBlockedCells', () => {
	it('блокує клітинки лише коли паралельна практика покриває весь період', () => {
		const whole = practice({
			mode: 'PARTIAL_DAY',
			dateFrom: FROM,
			dateTo: TO,
			daysOfWeek: [3],
			slotFrom: 4,
			slotTo: 5
		})
		expect(weeklyBlockedCells([whole], FROM, TO, 5)).toEqual([
			{ dayOfWeek: 3, slotNumber: 4 },
			{ dayOfWeek: 3, slotNumber: 5 }
		])
		const part = { ...whole, dateFrom: d('2026-10-05') }
		expect(weeklyBlockedCells([part], FROM, TO, 5)).toEqual([])
	})

	it('обрані дні блокують усі пари дня в межах ліміту', () => {
		const p = practice({
			mode: 'WEEKDAYS',
			dateFrom: FROM,
			dateTo: TO,
			daysOfWeek: [5]
		})
		expect(weeklyBlockedCells([p], FROM, TO, 3)).toHaveLength(3)
	})
})

describe('countPracticeHits', () => {
	it('враховує парність тижня відносно початку періоду', () => {
		// 4 понеділки практики: 2.11 (тиждень 9, непарний), 9.11, 16.11, 23.11.
		const p = practice()
		const cell = { dayOfWeek: 1, slotNumber: 1 }
		expect(
			countPracticeHits([p], { ...cell, weekParity: 'EVERY' }, FROM, TO)
		).toBe(4)
		expect(
			countPracticeHits([p], { ...cell, weekParity: 'ODD' }, FROM, TO)
		).toBe(2)
		expect(
			countPracticeHits([p], { ...cell, weekParity: 'EVEN' }, FROM, TO)
		).toBe(2)
	})
})

describe('buildLessonDemand і тижні без практики', () => {
	const term: WorkloadTerm = {
		componentTermId: 't1',
		componentCode: 'ОК1',
		subjectName: 'Математика',
		subgroupCount: 1,
		lectureHours: 64,
		practicalHours: 0,
		labHours: 0,
		seminarHours: 0,
		consultationHours: 0,
		weeklyLectureHours: null,
		weeklyPracticalHours: null
	}

	it('менше тижнів навчання (16 − 4 практики) → більше пар у циклі', () => {
		const [full] = buildLessonDemand([term], 16)
		const [reduced] = buildLessonDemand(
			[term],
			16 - fullTimePracticeWeeks([practice()], FROM, TO)
		)
		expect(full.requiredPairs).toBe(4)
		expect(reduced.requiredPairs).toBe(5)
	})
})

describe('practiceWarnings', () => {
	const base = {
		dateFrom: d('2026-11-02'),
		dateTo: d('2026-11-27'),
		curriculumComponentTerm: {
			component: { practiceType: 'TECHNOLOGICAL' }
		}
	}

	it('паралельна виробнича практика — зауваження за п. 2.3', () => {
		expect(
			practiceWarnings({ ...base, mode: 'WEEKDAYS' }, null)
		).toHaveLength(1)
		expect(
			practiceWarnings(
				{
					...base,
					mode: 'WEEKDAYS',
					curriculumComponentTerm: {
						component: { practiceType: 'EDUCATIONAL' }
					}
				},
				null
			)
		).toEqual([])
	})

	it('тривалість суцільної практики звіряється з РНП', () => {
		expect(practiceWarnings({ ...base, mode: 'FULL_TIME' }, 4)).toEqual([])
		expect(
			practiceWarnings({ ...base, mode: 'FULL_TIME' }, 6)[0]
		).toContain('4 тиж.')
	})
})
