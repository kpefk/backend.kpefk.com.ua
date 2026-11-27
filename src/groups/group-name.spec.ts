import {
	parseGroupName,
	restoreSuffixFromKnownGroups,
	restoreSuffixFromPreviousGroup
} from './group-name'

describe('parseGroupName', () => {
	describe('новий формат (ГМ-11)', () => {
		it('перша цифра після дефіса — курс', () => {
			expect(parseGroupName('ГМ-11')).toEqual({
				format: 'new',
				course: 1,
				base: 'ГМ-1',
				suffix: null
			})
		})

		it('групи різних курсів мають спільну базу', () => {
			const first = parseGroupName('ГМ-11')
			const second = parseGroupName('ГМ-21')
			const third = parseGroupName('ГМ-31')

			expect(second?.course).toBe(2)
			expect(third?.course).toBe(3)
			expect(second?.base).toBe(first?.base)
			expect(third?.base).toBe(first?.base)
		})

		it('суфікса форми навчання в новому форматі немає', () => {
			expect(parseGroupName('ГМ-21')?.suffix).toBeNull()
		})
	})

	describe('старий формат (119-Д)', () => {
		it('перша цифра — курс, у кінці суфікс форми навчання', () => {
			expect(parseGroupName('119-Д')).toEqual({
				format: 'legacy',
				course: 1,
				base: '19',
				suffix: 'Д'
			})
		})

		it('групи різних курсів мають спільну базу', () => {
			expect(parseGroupName('219-Д')).toEqual({
				format: 'legacy',
				course: 2,
				base: '19',
				suffix: 'Д'
			})
			expect(parseGroupName('319-Д')).toEqual({
				format: 'legacy',
				course: 3,
				base: '19',
				suffix: 'Д'
			})
		})

		it('розпізнає заочну форму', () => {
			expect(parseGroupName('219-З')?.suffix).toBe('З')
		})

		it('назва з пропущеним суфіксом розбирається, suffix = null', () => {
			expect(parseGroupName('219')).toEqual({
				format: 'legacy',
				course: 2,
				base: '19',
				suffix: null
			})
		})
	})

	it('повертає null для назв поза обома форматами', () => {
		expect(parseGroupName('')).toBeNull()
		expect(parseGroupName('Слухачі')).toBeNull()
		expect(parseGroupName('2')).toBeNull()
	})
})

describe('restoreSuffixFromPreviousGroup', () => {
	it('відновлює суфікс при переведенні на наступний курс', () => {
		expect(restoreSuffixFromPreviousGroup('219', '119-Д')).toBe('219-Д')
	})

	it('відновлює суфікс заочної форми', () => {
		expect(restoreSuffixFromPreviousGroup('219', '119-З')).toBe('219-З')
	})

	it('працює і через кілька курсів', () => {
		expect(restoreSuffixFromPreviousGroup('319', '219-Д')).toBe('319-Д')
	})

	// ЄДЕБО віддає назву без літери на кожній синхронізації, не лише в рік переведення
	it('відновлює суфікс, коли курс не змінився', () => {
		expect(restoreSuffixFromPreviousGroup('219', '219-Д')).toBe('219-Д')
	})

	it('не чіпає назву, у якій суфікс уже є', () => {
		expect(restoreSuffixFromPreviousGroup('219-З', '119-Д')).toBe('219-З')
	})

	it('не чіпає новий формат', () => {
		expect(restoreSuffixFromPreviousGroup('ГМ-21', 'ГМ-11')).toBe('ГМ-21')
	})

	it('не бере суфікс з групи з іншою базою — це не переведення на курс', () => {
		expect(restoreSuffixFromPreviousGroup('219', '125-З')).toBe('219')
	})

	it('не бере суфікс з групи нового формату', () => {
		expect(restoreSuffixFromPreviousGroup('219', 'ГМ-11')).toBe('219')
	})

	it('лишає назву як є, якщо старої групи не було', () => {
		expect(restoreSuffixFromPreviousGroup('219', null)).toBe('219')
	})

	it('лишає назву як є, якщо у старій групі теж бракує суфікса', () => {
		expect(restoreSuffixFromPreviousGroup('219', '119')).toBe('219')
	})
})

describe('restoreSuffixFromKnownGroups', () => {
	it('відновлює суфікс за єдиним кандидатом серед наявних груп', () => {
		const known = new Set(['119-Д', '219-Д', 'ГМ-21'])
		expect(restoreSuffixFromKnownGroups('219', known)).toBe('219-Д')
	})

	it('відновлює суфікс заочної форми', () => {
		expect(restoreSuffixFromKnownGroups('219', new Set(['219-З']))).toBe(
			'219-З'
		)
	})

	it('лишає назву як є, коли кандидатів два — зіставлення неоднозначне', () => {
		const known = new Set(['219-Д', '219-З'])
		expect(restoreSuffixFromKnownGroups('219', known)).toBe('219')
	})

	it('лишає назву як є, коли кандидатів немає', () => {
		expect(restoreSuffixFromKnownGroups('219', new Set(['119-Д']))).toBe(
			'219'
		)
	})

	it('не чіпає назву, у якій суфікс уже є', () => {
		const known = new Set(['219-Д', '219-З'])
		expect(restoreSuffixFromKnownGroups('219-Д', known)).toBe('219-Д')
	})

	it('не чіпає новий формат', () => {
		expect(restoreSuffixFromKnownGroups('ГМ-21', new Set(['ГМ-21']))).toBe(
			'ГМ-21'
		)
	})
})
