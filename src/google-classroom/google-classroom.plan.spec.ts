/**
 * Планування курсів Google Classroom з навантаження: один курс на дисципліну
 * групи за рік, окремі курси підгруп лише за різних викладачів.
 *
 * Pure functions, no Prisma/DB required.
 * Run: bun run test -- google-classroom.plan.spec.ts
 */
import {
	courseAlias,
	courseKey,
	courseName,
	diffRoster,
	formatAcademicYear,
	parseCourseKey,
	pickSubgroupMembers,
	type PlanAssignment,
	planCourses
} from './google-classroom.plan'

function assignment(overrides: Partial<PlanAssignment> = {}): PlanAssignment {
	return {
		groupId: 'g1',
		groupName: 'ЕП-21',
		academicYear: '2026-2027',
		componentId: 'c1',
		componentCode: 'ОК5',
		componentName: 'Економіка підприємства',
		componentTermId: 't3',
		semesterNumber: 3,
		primaryTeacherId: 'T1',
		lessons: [{ subgroupNumber: null, overrideTeacherId: null }],
		...overrides
	}
}

describe('planCourses', () => {
	it('два семестри дисципліни — один курс на рік', () => {
		const plans = planCourses([
			assignment({ componentTermId: 't4', semesterNumber: 4 }),
			assignment({ componentTermId: 't3', semesterNumber: 3 })
		])
		expect(plans).toHaveLength(1)
		expect(plans[0]).toMatchObject({
			subgroupNumber: 0,
			ownerTeacherId: 'T1',
			semesterNumbers: [3, 4],
			componentTermIds: ['t3', 't4']
		})
	})

	it('власник — викладач найранішого семестру, інші — співвикладачі', () => {
		const [plan] = planCourses([
			assignment({
				componentTermId: 't4',
				semesterNumber: 4,
				primaryTeacherId: 'T2'
			}),
			assignment({
				componentTermId: 't3',
				semesterNumber: 3,
				primaryTeacherId: 'T1'
			})
		])
		expect(plan?.ownerTeacherId).toBe('T1')
		expect(plan?.teacherIds).toEqual(['T1', 'T2'])
	})

	it('різні групи та дисципліни — окремі курси', () => {
		const plans = planCourses([
			assignment(),
			assignment({ groupId: 'g2', groupName: 'ЕП-22' }),
			assignment({ componentId: 'c2', componentName: 'Маркетинг' })
		])
		expect(plans).toHaveLength(3)
	})

	it('підгрупи з тим самим викладачем — один спільний курс', () => {
		const [plan, ...rest] = planCourses([
			assignment({
				lessons: [
					{ subgroupNumber: null, overrideTeacherId: null },
					{ subgroupNumber: 1, overrideTeacherId: null },
					{ subgroupNumber: 2, overrideTeacherId: null }
				]
			})
		])
		expect(rest).toHaveLength(0)
		expect(plan?.subgroupNumber).toBe(0)
		expect(plan?.teacherIds).toEqual(['T1'])
	})

	it('підгрупи з різними викладачами — курс на кожну, лектор співвикладач', () => {
		const plans = planCourses([
			assignment({
				lessons: [
					{ subgroupNumber: null, overrideTeacherId: null },
					{ subgroupNumber: 1, overrideTeacherId: 'T2' },
					{ subgroupNumber: 2, overrideTeacherId: 'T3' }
				]
			})
		])
		expect(
			plans.map(p => [p.subgroupNumber, p.ownerTeacherId, p.teacherIds])
		).toEqual([
			[1, 'T2', ['T2', 'T1']],
			[2, 'T3', ['T3', 'T1']]
		])
		expect(new Set(plans.map(p => p.key)).size).toBe(2)
	})

	it('без жодного викладача курс не планується', () => {
		expect(
			planCourses([
				assignment({
					primaryTeacherId: null,
					lessons: [{ subgroupNumber: null, overrideTeacherId: null }]
				})
			])
		).toEqual([])
	})

	it('викладач лише в призначенні занять (без основного) стає власником', () => {
		const [plan] = planCourses([
			assignment({
				primaryTeacherId: null,
				lessons: [{ subgroupNumber: null, overrideTeacherId: 'T9' }]
			})
		])
		expect(plan?.ownerTeacherId).toBe('T9')
	})
})

describe('ключ і псевдонім курсу', () => {
	const parts = {
		groupId: 'g1',
		componentId: 'c1',
		academicYear: '2026-2027',
		subgroupNumber: 2
	}

	it('ключ розбирається назад без втрат', () => {
		expect(parseCourseKey(courseKey(parts))).toEqual(parts)
	})

	it('некоректний ключ — null', () => {
		expect(parseCourseKey('g1:c1:2026-2027')).toBeNull()
		expect(parseCourseKey('g1:c1:2026-2027:x')).toBeNull()
		expect(parseCourseKey(':c1:2026-2027:0')).toBeNull()
	})

	it('псевдонім стабільний для ключа і різний для різних ключів', () => {
		const key = courseKey(parts)
		expect(courseAlias(key)).toBe(courseAlias(key))
		expect(courseAlias(key)).not.toBe(
			courseAlias(courseKey({ ...parts, subgroupNumber: 1 }))
		)
		expect(courseAlias(key)).toMatch(/^mykpefk-[0-9a-f]{24}$/)
	})
})

describe('назва курсу', () => {
	it('без семестру: «Дисципліна · Група · 2026/27»', () => {
		expect(
			courseName({
				componentName: 'Економіка підприємства',
				groupName: 'ЕП-21',
				academicYear: '2026-2027',
				subgroupNumber: 0
			})
		).toBe('Економіка підприємства · ЕП-21 · 2026/27')
	})

	it('курс підгрупи позначається', () => {
		expect(
			courseName({
				componentName: 'Інформатика',
				groupName: 'ЕП-21',
				academicYear: '2026-2027',
				subgroupNumber: 2
			})
		).toBe('Інформатика · ЕП-21 · 2026/27 · підгр. 2')
	})

	it('нестандартний рік лишається як є', () => {
		expect(formatAcademicYear('2026')).toBe('2026')
	})
})

describe('pickSubgroupMembers', () => {
	const records = [
		{ semesterNumber: 3, subgroupNumber: 1, studentId: 'a' },
		{ semesterNumber: 3, subgroupNumber: 2, studentId: 'b' },
		{ semesterNumber: 4, subgroupNumber: 1, studentId: 'b' },
		{ semesterNumber: 4, subgroupNumber: 2, studentId: 'a' }
	]

	it('береться найпізніший семестр із розподілом', () => {
		expect([...pickSubgroupMembers(records, 1)]).toEqual(['b'])
		expect([...pickSubgroupMembers(records, 2)]).toEqual(['a'])
	})

	it('без розподілу — порожньо', () => {
		expect(pickSubgroupMembers([], 1).size).toBe(0)
	})
})

describe('diffRoster', () => {
	it('додає відсутніх і прибирає зайвих без урахування регістру', () => {
		expect(
			diffRoster(
				['A@kpefk.com.ua', 'b@kpefk.com.ua'],
				['a@kpefk.com.ua', 'c@kpefk.com.ua']
			)
		).toEqual({ toAdd: ['b@kpefk.com.ua'], toRemove: ['c@kpefk.com.ua'] })
	})
})
