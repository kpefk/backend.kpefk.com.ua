import {
	GradeScale,
	GradeSheetOutcome,
	NationalGrade,
	TermControlForm
} from '@prisma/client'

import {
	isDebt,
	sheetMode,
	suggestAdmission,
	suggestAnnual,
	suggestCurrent,
	suggestFinal,
	validateEntry
} from './grade-sheet.logic'

const FIVE = GradeScale.FIVE_POINT
const TWELVE = GradeScale.TWELVE_POINT
const G = GradeSheetOutcome.GRADED

describe('grade-sheet.logic', () => {
	it('режим за формою контролю; без форми — числова оцінка', () => {
		expect(sheetMode(TermControlForm.EXAM)).toBe('EXAM')
		expect(sheetMode(TermControlForm.CREDIT)).toBe('CREDIT')
		expect(sheetMode(TermControlForm.GRADED_CREDIT)).toBe('GRADED')
		expect(sheetMode(null)).toBe('GRADED')
	})

	it('семестрова = середнє атестацій; н/а позначає неповноту', () => {
		expect(
			suggestCurrent(
				[
					{ value: 4, notAttested: false },
					{ value: 5, notAttested: false }
				],
				FIVE
			)
		).toEqual({ value: 5, incomplete: false })
		expect(
			suggestCurrent(
				[
					{ value: 4, notAttested: false },
					{ value: null, notAttested: true }
				],
				FIVE
			)
		).toEqual({ value: 4, incomplete: true })
		expect(suggestCurrent([], TWELVE)).toEqual({
			value: null,
			incomplete: false
		})
	})

	it('допуск: н/а або незадовільна атестація — не допущений', () => {
		expect(suggestAdmission([{ value: 3, notAttested: false }], FIVE)).toBe(
			true
		)
		expect(suggestAdmission([{ value: 2, notAttested: false }], FIVE)).toBe(
			false
		)
		expect(
			suggestAdmission([{ value: null, notAttested: true }], TWELVE)
		).toBe(false)
		expect(
			suggestAdmission([{ value: 3, notAttested: false }], TWELVE)
		).toBe(false)
	})

	it('пропозиція підсумкової за режимом', () => {
		expect(suggestFinal('EXAM', 5, FIVE)).toEqual({
			finalGrade: null,
			nationalGrade: null
		})
		expect(suggestFinal('CREDIT', 3, FIVE).nationalGrade).toBe(
			NationalGrade.PASSED
		)
		expect(suggestFinal('CREDIT', 3, TWELVE).nationalGrade).toBe(
			NationalGrade.NOT_PASSED
		)
		expect(suggestFinal('GRADED', 10, TWELVE)).toEqual({
			finalGrade: 10,
			nationalGrade: NationalGrade.EXCELLENT
		})
	})

	it('валідація рядка відомості', () => {
		const base = {
			admitted: true,
			outcome: G,
			finalGrade: 4,
			nationalGrade: null
		}
		expect(validateEntry(base, 'EXAM', FIVE)).toBeNull()
		expect(validateEntry({ ...base, finalGrade: 1 }, 'EXAM', FIVE)).toMatch(
			/від 2 до 5/
		)
		expect(
			validateEntry({ ...base, admitted: false }, 'EXAM', FIVE)
		).toMatch(/Недопущеному/)
		expect(validateEntry(base, 'CREDIT', FIVE)).toMatch(/числової/)
		expect(
			validateEntry(
				{
					...base,
					finalGrade: null,
					nationalGrade: NationalGrade.PASSED
				},
				'CREDIT',
				FIVE
			)
		).toBeNull()
		expect(
			validateEntry(
				{
					admitted: true,
					outcome: GradeSheetOutcome.ABSENT,
					finalGrade: 3,
					nationalGrade: null
				},
				'EXAM',
				FIVE
			)
		).toMatch(/лише з результатом/)
	})

	it('заборгованість: недопуск, неявка, незадовільно, не зараховано', () => {
		const ok = {
			admitted: true,
			outcome: G,
			finalGrade: 3,
			nationalGrade: null
		}
		expect(isDebt(ok, FIVE)).toBe(false)
		expect(isDebt({ ...ok, finalGrade: 2 }, FIVE)).toBe(true)
		expect(isDebt({ ...ok, admitted: false, outcome: null }, FIVE)).toBe(
			true
		)
		expect(
			isDebt({ ...ok, outcome: GradeSheetOutcome.ABSENT_EXCUSED }, FIVE)
		).toBe(true)
		expect(
			isDebt(
				{
					...ok,
					finalGrade: null,
					nationalGrade: NationalGrade.NOT_PASSED
				},
				FIVE
			)
		).toBe(true)
	})

	it('річна — середнє семестрових', () => {
		expect(suggestAnnual([9, 10])).toBe(10)
		expect(suggestAnnual([])).toBeNull()
	})
})
