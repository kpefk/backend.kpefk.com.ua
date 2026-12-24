import type { NationalGrade } from '@prisma/client'

import {
	deriveComponents,
	type PlanComponent,
	type PlanTerm,
	type StudentRecord
} from './diploma-plan-components'

const term = (
	id: string,
	semesterNumber: number,
	over: Partial<PlanTerm> = {}
): PlanTerm => ({
	id,
	semesterNumber,
	ects: 3,
	name: 'Менеджмент',
	controlForm: 'EXAM',
	hasCourseWork: false,
	hasCourseProject: false,
	...over
})

const component = (over: Partial<PlanComponent> = {}): PlanComponent => ({
	id: 'c1',
	code: 'ОК1',
	name: 'Менеджмент',
	totalEcts: 6,
	sectionType: 'PROFESSIONAL_COMPETENCY',
	componentType: 'DISCIPLINE',
	componentKind: 'REGULAR',
	isElectiveOption: false,
	hasAlternatives: false,
	isRecognizedAtPlanLevel: false,
	courseWorkCount: 0,
	courseProjectCount: 0,
	terms: [term('t1', 5), term('t2', 6)],
	...over
})

const record = (
	grades: Record<string, NationalGrade> = {},
	over: Partial<StudentRecord> = {}
): StudentRecord => ({
	chosenComponentIds: new Set(),
	semesterGrades: new Map(Object.entries(grades)),
	annualGrades: new Map(),
	...over
})

describe('deriveComponents', () => {
	it('бере оцінку останнього семестру й позначає розбіжність', () => {
		const [row] = deriveComponents(
			[component()],
			record({ t1: 'GOOD', t2: 'EXCELLENT' })
		)
		expect(row).toMatchObject({ ects: 6, grade: 'EXCELLENT' })
		expect(row.review).toContain('добре, відмінно')
	})

	it('без оцінки останнього семестру не підставляє попередню', () => {
		const [row] = deriveComponents([component()], record({ t1: 'GOOD' }))
		expect(row.grade).toBeNull()
	})

	it('незадовільну оцінку в додаток не переносить', () => {
		const [row] = deriveComponents(
			[component()],
			record({ t1: 'GOOD', t2: 'UNSATISFACTORY' })
		)
		expect(row.grade).toBeNull()
	})

	it('пропускає предмети профільної середньої освіти', () => {
		expect(
			deriveComponents(
				[component({ sectionType: 'BASIC_OPP' })],
				record()
			)
		).toEqual([])
	})

	it('з вибіркових бере лише обрані або оцінені', () => {
		const option = (id: string, termId: string): PlanComponent =>
			component({
				id,
				name: id,
				sectionType: 'ELECTIVE',
				isElectiveOption: true,
				terms: [term(termId, 5, { name: id })]
			})
		const rows = deriveComponents(
			[
				option('обраний', 'a'),
				option('оцінений', 'b'),
				option('інший', 'c')
			],
			record({ b: 'GOOD' }, { chosenComponentIds: new Set(['обраний']) })
		)
		expect(rows.map(r => [r.nameUk, r.type])).toEqual([
			['обраний', 'ELECTIVE'],
			['оцінений', 'ELECTIVE']
		])
	})

	it('курсову виносить окремим рядком без кредитів', () => {
		const rows = deriveComponents(
			[component({ terms: [term('t1', 7, { hasCourseWork: true })] })],
			record({ t1: 'GOOD' })
		)
		expect(rows[1]).toMatchObject({
			nameUk: 'Курсова робота з дисципліни «Менеджмент»',
			ects: null,
			type: 'COURSE_WORK',
			grade: null
		})
	})

	it('перезараховану з ЗСО дисципліну оцінює за річною оцінкою', () => {
		const rows = deriveComponents(
			[
				component({
					id: 'zso',
					name: 'Інформатика',
					sectionType: 'BASIC_OPP'
				}),
				component({
					id: 'ok3',
					name: 'Інформатика',
					isRecognizedAtPlanLevel: true,
					totalEcts: 3,
					terms: []
				})
			],
			record({}, { annualGrades: new Map([['zso', 9]]) })
		)
		expect(rows).toHaveLength(1)
		expect(rows[0]).toMatchObject({ ects: 3, grade: 'GOOD' })
		expect(rows[0].review).toContain('9 балів')
	})
})
