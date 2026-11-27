import { Prisma } from '@prisma/client'

import {
	buildLessonDemand,
	pairsPerCycle,
	type WorkloadTerm
} from './schedule-workload'

/**
 * Фаза 5 — спільне ядро норми РНП. Формули не змінювались при виносі
 * з генератора, тож тести фіксують саме наявну поведінку.
 */

function term(o: Partial<WorkloadTerm> = {}): WorkloadTerm {
	return {
		componentTermId: 'ct-1',
		componentCode: 'ОК 1',
		subjectName: 'Математика',
		subgroupCount: 1,
		lectureHours: 0,
		practicalHours: 0,
		labHours: 0,
		seminarHours: 0,
		consultationHours: 0,
		weeklyLectureHours: null,
		weeklyPracticalHours: null,
		...o
	}
}

describe('pairsPerCycle', () => {
	it('тижневі години мають перевагу над семестровими', () => {
		expect(pairsPerCycle(3, 999, 16)).toBe(3)
	})

	it('тижневі години округлюються', () => {
		expect(pairsPerCycle(2.4, 0, 16)).toBe(2)
		expect(pairsPerCycle(2.6, 0, 16)).toBe(3)
	})

	it('тижневі години ніколи не дають 0, якщо вони задані', () => {
		expect(pairsPerCycle(0.2, 0, 16)).toBe(1)
	})

	it('без тижневих — розкидає семестрові по тижнях циклу', () => {
		// 64 год = 32 пари за 16 тижнів = 2 пари/тиждень = 4 пари на цикл.
		expect(pairsPerCycle(null, 64, 16)).toBe(4)
	})

	it('нуль годин → нуль пар', () => {
		expect(pairsPerCycle(null, 0, 16)).toBe(0)
		expect(pairsPerCycle(0, 0, 16)).toBe(0)
	})

	it('мізерні години все одно дають щонайменше одну пару', () => {
		expect(pairsPerCycle(null, 2, 16)).toBe(1)
	})

	it('нуль тижнів не ділить на нуль', () => {
		expect(Number.isFinite(pairsPerCycle(null, 64, 0))).toBe(true)
	})
})

describe('buildLessonDemand', () => {
	it('види занять із нульовими годинами пропускаються', () => {
		const demand = buildLessonDemand([term({ lectureHours: 32 })], 16)
		expect(demand).toHaveLength(1)
		expect(demand[0].lessonType).toBe('LECTURE')
	})

	it('кілька видів занять однієї дисципліни — окремі позиції', () => {
		const demand = buildLessonDemand(
			[term({ lectureHours: 32, practicalHours: 32, labHours: 16 })],
			16
		)
		expect(demand.map(d => d.lessonType).sort()).toEqual([
			'LAB',
			'LECTURE',
			'PRACTICE'
		])
	})

	it('тижневі години лекцій застосовуються саме до лекцій', () => {
		const demand = buildLessonDemand(
			[
				term({
					lectureHours: 999,
					practicalHours: 32,
					weeklyLectureHours: new Prisma.Decimal('2')
				})
			],
			16
		)
		// Лекції беруть тижневі години (2), ігноруючи роздуті семестрові.
		// Практичні тижневих не мають → 32 год ÷ 2 = 16 пар ÷ 16 тижнів × 2 = 2.
		expect(
			demand.find(d => d.lessonType === 'LECTURE')?.requiredPairs
		).toBe(2)
		expect(
			demand.find(d => d.lessonType === 'PRACTICE')?.requiredPairs
		).toBe(2)
	})

	it('subgroupCount < 2 нормалізується до 1', () => {
		const demand = buildLessonDemand(
			[term({ lectureHours: 32, subgroupCount: 0 })],
			16
		)
		expect(demand[0].subgroupCount).toBe(1)
	})

	it('subgroupCount ≥ 2 зберігається', () => {
		const demand = buildLessonDemand(
			[term({ labHours: 32, subgroupCount: 3 })],
			16
		)
		expect(demand[0].subgroupCount).toBe(3)
	})

	it('назва й код дисципліни переносяться в норму', () => {
		const demand = buildLessonDemand(
			[
				term({
					lectureHours: 32,
					subjectName: 'Фізика',
					componentCode: 'ОК 7'
				})
			],
			16
		)
		expect(demand[0].subjectName).toBe('Фізика')
		expect(demand[0].componentCode).toBe('ОК 7')
	})

	it('порожній список дисциплін → порожня норма', () => {
		expect(buildLessonDemand([], 16)).toEqual([])
	})

	it('дисципліна без жодних годин не потрапляє в норму', () => {
		expect(buildLessonDemand([term()], 16)).toEqual([])
	})

	it('більше тижнів навчання → менше пар на цикл', () => {
		const short = buildLessonDemand([term({ lectureHours: 64 })], 8)
		const long = buildLessonDemand([term({ lectureHours: 64 })], 32)
		expect(short[0].requiredPairs).toBeGreaterThan(long[0].requiredPairs)
	})
})
