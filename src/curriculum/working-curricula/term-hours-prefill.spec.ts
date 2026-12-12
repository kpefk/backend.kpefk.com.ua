import {
	ComponentType,
	CurriculumComponentType,
	CurriculumSectionType
} from '@prisma/client'

import {
	type PrefillComponent,
	prefillComponentTerms,
	splitProportionally
} from './term-hours-prefill'

const discipline = (
	over: Partial<PrefillComponent> = {}
): PrefillComponent => ({
	componentType: ComponentType.DISCIPLINE,
	componentKind: CurriculumComponentType.REGULAR,
	isRecognizedAtPlanLevel: false,
	lectureHours: 32,
	practicalHours: 16,
	seminarHours: null,
	labHours: 16,
	selfStudyHours: 56,
	section: { sectionType: CurriculumSectionType.PROFESSIONAL_COMPETENCY },
	...over
})

describe('splitProportionally', () => {
	it('ділить пропорційно і зберігає суму', () => {
		expect(splitProportionally(32, [60, 60])).toEqual([16, 16])
		const parts = splitProportionally(10, [1, 1, 1])
		expect(parts.reduce((a, b) => a + b, 0)).toBe(10)
		expect(parts).toEqual([4, 3, 3])
	})

	it('нульові ваги всюди → порівну', () => {
		expect(splitProportionally(5, [0, 0])).toEqual([3, 2])
	})

	it('семестр з нульовою вагою не отримує залишку', () => {
		expect(splitProportionally(7, [0, 90, 30])).toEqual([0, 5, 2])
	})

	it('нуль годин → нулі', () => {
		expect(splitProportionally(0, [1, 2])).toEqual([0, 0])
	})
})

describe('prefillComponentTerms', () => {
	it('один семестр отримує всю розбивку', () => {
		const map = prefillComponentTerms(discipline(), [
			{ id: 't1', semesterNumber: 1, hours: 120 }
		])
		expect(map.get('t1')).toEqual({
			lectureHours: 32,
			practicalHours: 16,
			seminarHours: 0,
			labHours: 16,
			independentHours: 56
		})
	})

	it('два семестри — пропорційно годинам, у сумі як у плані', () => {
		const map = prefillComponentTerms(discipline({ lectureHours: 33 }), [
			{ id: 't2', semesterNumber: 2, hours: 60 },
			{ id: 't1', semesterNumber: 1, hours: 60 }
		])
		const t1 = map.get('t1')
		const t2 = map.get('t2')
		expect(t1?.lectureHours).toBe(17)
		expect(t2?.lectureHours).toBe(16)
		expect((t1?.independentHours ?? 0) + (t2?.independentHours ?? 0)).toBe(
			56
		)
	})

	it.each([
		['практика', { componentType: ComponentType.PRACTICE }],
		['атестація', { componentKind: CurriculumComponentType.ATTESTATION }],
		[
			'розділ атестації',
			{ section: { sectionType: CurriculumSectionType.ATTESTATION } }
		],
		['перезарахований на рівні плану', { isRecognizedAtPlanLevel: true }]
	])('%s → нулі', (_label, over) => {
		const map = prefillComponentTerms(discipline(over), [
			{ id: 't1', semesterNumber: 1, hours: 90 }
		])
		expect(map.get('t1')).toEqual({
			lectureHours: 0,
			practicalHours: 0,
			seminarHours: 0,
			labHours: 0,
			independentHours: 0
		})
	})
})
