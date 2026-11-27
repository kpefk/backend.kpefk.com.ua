import {
	allocatePlacedAcrossLessonTypes,
	lessonBudgetKey
} from './schedule.helpers'

// «Заплановано X з Y» без огляду на вид заняття (тип у конструкторі не обирається).

const T = 'term-1'
const key = (type: 'LECTURE' | 'PRACTICE' | 'SEMINAR') =>
	lessonBudgetKey(T, type)
const demands = [
	{ componentTermId: T, lessonType: 'LECTURE' as const, requiredPairs: 2 },
	{ componentTermId: T, lessonType: 'PRACTICE' as const, requiredPairs: 2 }
]

describe('allocatePlacedAcrossLessonTypes', () => {
	it('надлишок одного виду покриває недобір іншого', () => {
		const result = allocatePlacedAcrossLessonTypes(
			demands,
			new Map([[key('PRACTICE'), 4]])
		)
		expect(result.get(key('LECTURE'))).toBe(2)
		expect(result.get(key('PRACTICE'))).toBe(2)
	})

	it('пари виду поза нормою (семінар) теж зараховуються в дисципліну', () => {
		const result = allocatePlacedAcrossLessonTypes(
			demands,
			new Map([[key('SEMINAR'), 3]])
		)
		expect(
			(result.get(key('LECTURE')) ?? 0) +
				(result.get(key('PRACTICE')) ?? 0)
		).toBe(3)
	})

	it('недобір лишається недобором', () => {
		const result = allocatePlacedAcrossLessonTypes(
			demands,
			new Map([[key('LECTURE'), 1]])
		)
		expect(result.get(key('LECTURE'))).toBe(1)
		expect(result.get(key('PRACTICE'))).toBe(0)
	})

	it('перевиконання видно на першому виді', () => {
		const result = allocatePlacedAcrossLessonTypes(
			demands,
			new Map([[key('PRACTICE'), 6]])
		)
		expect(result.get(key('LECTURE'))).toBe(4)
		expect(result.get(key('PRACTICE'))).toBe(2)
	})

	it('пари іншої дисципліни не зараховуються', () => {
		const result = allocatePlacedAcrossLessonTypes(
			demands,
			new Map([[lessonBudgetKey('term-2', 'LECTURE'), 4]])
		)
		expect(result.get(key('LECTURE'))).toBe(0)
		expect(result.get(key('PRACTICE'))).toBe(0)
	})
})
