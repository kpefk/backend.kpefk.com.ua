import { selectGroupsForGeneration } from './schedule.helpers'

/**
 * Фаза 3 — відбір груп для масової генерації:
 * явний список / курси (паралель) / без фільтра = всі.
 */

interface Row {
	groupId: string
	groupName: string
	course: number | null
}

const GROUPS: Row[] = [
	{ groupId: 'g1', groupName: '119-Д', course: 1 },
	{ groupId: 'g2', groupName: '219-Д', course: 2 },
	{ groupId: 'g3', groupName: '229-Д', course: 2 },
	{ groupId: 'g4', groupName: 'ГМ-31', course: 3 },
	{ groupId: 'g5', groupName: 'Без курсу', course: null }
]

const names = (rows: Row[]): string[] => rows.map(r => r.groupName)

describe('selectGroupsForGeneration — без фільтрів', () => {
	it('порожній фільтр → усі групи', () => {
		const r = selectGroupsForGeneration(GROUPS, {})
		expect(r.selected).toHaveLength(5)
		expect(r.missingGroupIds).toEqual([])
	})

	it('порожні масиви трактуються як відсутність фільтра', () => {
		const r = selectGroupsForGeneration(GROUPS, {
			groupIds: [],
			courses: []
		})
		expect(r.selected).toHaveLength(5)
	})

	it('null-фільтри трактуються як відсутність фільтра', () => {
		const r = selectGroupsForGeneration(GROUPS, {
			groupIds: null,
			courses: null
		})
		expect(r.selected).toHaveLength(5)
	})

	it('повертає копію, а не вхідний масив', () => {
		const r = selectGroupsForGeneration(GROUPS, {})
		expect(r.selected).not.toBe(GROUPS)
	})

	it('порожній перелік доступних груп → порожній результат', () => {
		const r = selectGroupsForGeneration([], { courses: [1] })
		expect(r.selected).toEqual([])
	})
})

describe('selectGroupsForGeneration — явний список груп', () => {
	it('відбирає саме замовлені групи', () => {
		const r = selectGroupsForGeneration(GROUPS, {
			groupIds: ['g1', 'g4']
		})
		expect(names(r.selected)).toEqual(['119-Д', 'ГМ-31'])
		expect(r.missingGroupIds).toEqual([])
	})

	it('недоступна група потрапляє в missingGroupIds, а не зникає', () => {
		const r = selectGroupsForGeneration(GROUPS, {
			groupIds: ['g1', 'архівна', 'g2']
		})
		expect(names(r.selected)).toEqual(['119-Д', '219-Д'])
		expect(r.missingGroupIds).toEqual(['архівна'])
	})

	it('жодної доступної → усі в missingGroupIds', () => {
		const r = selectGroupsForGeneration(GROUPS, {
			groupIds: ['x', 'y']
		})
		expect(r.selected).toEqual([])
		expect(r.missingGroupIds).toEqual(['x', 'y'])
	})

	it('порядок результату — як у переліку доступних, не як у запиті', () => {
		// Генерація послідовна, і порядок впливає на зайнятість аудиторій,
		// тож він має бути стабільним, а не залежати від порядку кліків у UI.
		const r = selectGroupsForGeneration(GROUPS, {
			groupIds: ['g4', 'g1']
		})
		expect(names(r.selected)).toEqual(['119-Д', 'ГМ-31'])
	})

	it('дублікати в запиті не дублюють групу в результаті', () => {
		const r = selectGroupsForGeneration(GROUPS, {
			groupIds: ['g1', 'g1']
		})
		expect(r.selected).toHaveLength(1)
	})
})

describe('selectGroupsForGeneration — курси (паралель)', () => {
	it('один курс → усі його групи', () => {
		const r = selectGroupsForGeneration(GROUPS, { courses: [2] })
		expect(names(r.selected)).toEqual(['219-Д', '229-Д'])
	})

	it('кілька курсів', () => {
		const r = selectGroupsForGeneration(GROUPS, { courses: [1, 3] })
		expect(names(r.selected)).toEqual(['119-Д', 'ГМ-31'])
	})

	it('група без визначеного курсу не потрапляє в жодну паралель', () => {
		const r = selectGroupsForGeneration(GROUPS, {
			courses: [1, 2, 3, 4, 5, 6]
		})
		expect(names(r.selected)).not.toContain('Без курсу')
	})

	it('курс, якого немає → порожній результат без missing', () => {
		const r = selectGroupsForGeneration(GROUPS, { courses: [6] })
		expect(r.selected).toEqual([])
		expect(r.missingGroupIds).toEqual([])
	})
})

describe('selectGroupsForGeneration — пріоритет фільтрів', () => {
	it('явний список має перевагу (одночасність відхиляє викликач)', () => {
		// generateAll кидає 400 на обидва фільтри; хелпер лишається детермінованим.
		const r = selectGroupsForGeneration(GROUPS, {
			groupIds: ['g1'],
			courses: [2]
		})
		expect(names(r.selected)).toEqual(['119-Д'])
	})
})
