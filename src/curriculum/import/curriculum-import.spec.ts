/**
 * Unit tests for the curriculum import helpers: ОПП volume, elective block
 * selection rules and control-form mapping. Pure functions, no DB required.
 */
import { ComponentType, TermControlForm } from '@prisma/client'

import {
	computeOppVolumeEcts,
	controlFormFor,
	resolveBlockSelections
} from './curriculum-import.service'
import type {
	ParsedComponent,
	ParsedCurriculum,
	ParsedSection
} from './curriculum-import.types'
import { splitCreditCell } from './curriculum-xls.parser'

function comp(over: Partial<ParsedComponent>): ParsedComponent {
	return {
		code: null,
		name: 'Дисципліна',
		displayMarker: null,
		integratedWithCode: null,
		isElectivePlaceholder: false,
		isElective: false,
		electiveGroupCode: null,
		examSemesters: [],
		creditSemesters: [],
		courseWorkSemesters: [],
		rawExam: null,
		totalHours: null,
		ects: null,
		auditoryHours: null,
		lectureHours: null,
		practicalHours: null,
		seminarHours: null,
		labHours: null,
		selfStudyHours: null,
		otherHours: null,
		terms: [],
		sourceRow: 1,
		...over
	}
}

function section(
	components: ParsedComponent[],
	part: ParsedSection['part'] = 'PROFESSIONAL'
): ParsedSection {
	return { name: 'Розділ', part, components, subtotal: null, sourceRow: 1 }
}

function plan(
	sections: ParsedSection[],
	electiveBlocks?: ParsedCurriculum['electiveBlocks']
): ParsedCurriculum {
	return {
		meta: { sourceFile: 'x.xls', academicYear: null, specialtyName: null },
		semesters: [],
		sections,
		timeBudget: [],
		electiveBlocks,
		warnings: []
	}
}

const elective = (group: string, ects: number | null, placeholder = false) =>
	comp({
		isElective: true,
		electiveGroupCode: group,
		ects,
		isElectivePlaceholder: placeholder
	})

describe('computeOppVolumeEcts', () => {
	it('рахує блок обсягом вибору, а не сумою всіх альтернатив', () => {
		// 100 обовʼязкових + блок «обрати 5 з 10» по 4 ЄКТС = 120.
		const parsed = plan(
			[
				section([
					comp({ ects: 100 }),
					...Array.from({ length: 10 }, () => elective('ВК', 4))
				])
			],
			[{ groupCode: 'ВК', minSelections: 5, maxSelections: 5 }]
		)
		expect(
			computeOppVolumeEcts(parsed, resolveBlockSelections(parsed))
		).toBe(120)
	})

	it('план КПЕФК із заглушками «Дисципліна 2/3» дає той самий обсяг', () => {
		const parsed = plan([
			section([
				comp({ ects: 170 }),
				elective('ВК1', 5),
				elective('ВК1', null, true),
				elective('ВК4', 5),
				elective('ВК4', null, true)
			])
		])
		expect(
			computeOppVolumeEcts(parsed, resolveBlockSelections(parsed))
		).toBe(180)
	})

	it('не враховує частину ЗСО', () => {
		const parsed = plan([
			section([comp({ ects: 30 })], 'SECONDARY'),
			section([comp({ ects: 120 })])
		])
		expect(
			computeOppVolumeEcts(parsed, resolveBlockSelections(parsed))
		).toBe(120)
	})
})

describe('resolveBlockSelections', () => {
	it('без правила — «обрати 1»', () => {
		const parsed = plan([section([elective('ВК1', 4), elective('ВК1', 4)])])
		expect(resolveBlockSelections(parsed).get('ВК1')).toEqual({
			minSelections: 1,
			maxSelections: 1,
			selectionEcts: null,
			chosenBy: 'STUDENT'
		})
	})

	it('обрізає правило кількістю реальних альтернатив', () => {
		const parsed = plan(
			[
				section([
					elective('ВК', 4),
					elective('ВК', 4),
					elective('ВК', null, true)
				])
			],
			[{ groupCode: 'ВК', minSelections: 3, maxSelections: 5 }]
		)
		expect(resolveBlockSelections(parsed).get('ВК')).toMatchObject({
			minSelections: 2,
			maxSelections: 2
		})
	})

	it('передає обсяг вибору в кредитах і вибір закладу', () => {
		const parsed = plan(
			[
				section([
					elective('ВК', 4),
					elective('ВК', 6),
					elective('ВК', 8)
				])
			],
			[
				{
					groupCode: 'ВК',
					minSelections: 2,
					maxSelections: 2,
					selectionEcts: 10,
					chosenBy: 'INSTITUTION'
				}
			]
		)
		const selections = resolveBlockSelections(parsed)
		expect(selections.get('ВК')).toMatchObject({
			selectionEcts: 10,
			chosenBy: 'INSTITUTION'
		})
		// 10 кредитів вибору, а не 2 × середні 6.
		expect(computeOppVolumeEcts(parsed, selections)).toBe(10)
	})
})

describe('controlFormFor', () => {
	it('диф. залік → GRADED_CREDIT', () => {
		const c = comp({ gradedCreditSemesters: [3], creditSemesters: [2] })
		expect(controlFormFor(3, c, ComponentType.DISCIPLINE, true)).toBe(
			TermControlForm.GRADED_CREDIT
		)
		expect(controlFormFor(2, c, ComponentType.DISCIPLINE, false)).toBe(
			TermControlForm.CREDIT
		)
	})

	it('атестація без позначки — EXAM в останньому семестрі', () => {
		const c = comp({})
		expect(
			controlFormFor(8, c, ComponentType.QUALIFICATION_EXAM, true)
		).toBe(TermControlForm.EXAM)
		expect(
			controlFormFor(8, c, ComponentType.QUALIFICATION_WORK_DEFENSE, true)
		).toBe(TermControlForm.EXAM)
		expect(controlFormFor(8, c, ComponentType.DISCIPLINE, true)).toBeNull()
	})
})

describe('splitCreditCell', () => {
	it('відокремлює семестри з позначкою «д»', () => {
		expect(splitCreditCell('2, 4д')).toEqual({ credit: [2], graded: [4] })
		expect(splitCreditCell('3 диф')).toEqual({ credit: [], graded: [3] })
		expect(splitCreditCell('')).toEqual({ credit: [], graded: [] })
	})
})
