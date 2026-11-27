import { AttendanceStatus, GradeScale } from '@prisma/client'

import { suggestThematic, thematicRange, topicBounds } from './thematic'

const P = AttendanceStatus.PRESENT
const A = AttendanceStatus.ABSENT
const E = AttendanceStatus.EXCUSED

function mark(status: AttendanceStatus, grade: number | null, madeUp = false) {
	return { status, grade, madeUp }
}

describe('thematic', () => {
	it('шкала атестації: ОПП 2..5, ЗСО 1..12', () => {
		expect(thematicRange(GradeScale.FIVE_POINT)).toEqual({ min: 2, max: 5 })
		expect(thematicRange(GradeScale.TWELVE_POINT)).toEqual({
			min: 1,
			max: 12
		})
	})

	it('пропонує середнє поточних з округленням', () => {
		const s = suggestThematic(
			[mark(P, 10), mark(P, 11), mark(P, null)],
			GradeScale.TWELVE_POINT
		)
		expect(s).toMatchObject({
			value: 11,
			notAttested: false,
			gradesCount: 2,
			insufficient: false
		})
	})

	it('позначає нестачу оцінок (менше двох)', () => {
		const s = suggestThematic([mark(P, 4)], GradeScale.FIVE_POINT)
		expect(s).toMatchObject({ value: 4, insufficient: true })
	})

	it('не опускає 4-бальну шкалу нижче 2', () => {
		const s = suggestThematic(
			[mark(P, 1), mark(P, 1)],
			GradeScale.FIVE_POINT
		)
		expect(s.value).toBe(2)
	})

	it('без оцінок і з пропусками без поважної причини — н/а', () => {
		const s = suggestThematic(
			[mark(A, null), mark(P, null)],
			GradeScale.FIVE_POINT
		)
		expect(s).toMatchObject({
			value: null,
			notAttested: true,
			unexcusedAbsences: 1
		})
	})

	it('поважні та відпрацьовані пропуски не ведуть до н/а', () => {
		const s = suggestThematic(
			[mark(E, null), mark(A, null, true)],
			GradeScale.FIVE_POINT
		)
		expect(s).toMatchObject({
			value: null,
			notAttested: false,
			unexcusedAbsences: 0
		})
	})

	it('межі теми — від попередньої колонки до поточної', () => {
		const d1 = new Date('2026-10-01')
		const d2 = new Date('2026-11-01')
		expect(topicBounds([d1, d2], 0)).toEqual({ from: null, to: d1 })
		expect(topicBounds([d1, d2], 1)).toEqual({ from: d1, to: d2 })
	})
})
