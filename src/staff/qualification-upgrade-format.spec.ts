import {
	appendCoursesInfoLine,
	creditsWord,
	formatQualificationUpgradeLine,
	stripCoursesInfoLines
} from './qualification-upgrade-format'

const sample = {
	organizationName: 'ТОВ «Академія цифрового розвитку»',
	documentType: 'Сертифікат',
	certificateNumber: 'AIAFEC3-7406',
	courseName: 'Академія ШІ для освітян 3.0 від Google',
	endDate: new Date('2026-11-16'),
	hours: 45,
	ectsCredits: 1.5
}

describe('formatQualificationUpgradeLine', () => {
	it('формує рядок як у відомостях', () => {
		expect(formatQualificationUpgradeLine(sample)).toBe(
			'ТОВ «Академія цифрового розвитку» - Сертифікат №AIAFEC3-7406 - ' +
				'«Академія ШІ для освітян 3.0 від Google» - 16.11.2026 · 45 год./1,5 кредиту (ЄКТС)'
		)
	})

	it('без номера, кредитів і з лапками в темі', () => {
		expect(
			formatQualificationUpgradeLine({
				...sample,
				certificateNumber: null,
				ectsCredits: null,
				courseName: '«Медіаграмотність»'
			})
		).toBe(
			'ТОВ «Академія цифрового розвитку» - Сертифікат - «Медіаграмотність» - 16.11.2026 · 45 год.'
		)
	})
})

describe('creditsWord', () => {
	it.each([
		[1, 'кредит'],
		[2, 'кредити'],
		[4, 'кредити'],
		[5, 'кредитів'],
		[11, 'кредитів'],
		[12, 'кредитів'],
		[21, 'кредит'],
		[22, 'кредити'],
		[0.5, 'кредиту'],
		[1.5, 'кредиту']
	])('%d → %s', (n, word) => {
		expect(creditsWord(n)).toBe(word)
	})
})

describe('appendCoursesInfoLine / stripCoursesInfoLines', () => {
	const line = formatQualificationUpgradeLine(sample)

	it('дописує новий рядок і не дублює наявний', () => {
		expect(appendCoursesInfoLine(null, line)).toBe(line)
		const appended = appendCoursesInfoLine('Старий запис 30 год.', line)
		expect(appended).toBe(`Старий запис 30 год.\n${line}`)
		expect(appendCoursesInfoLine(appended, line)).toBe(appended)
	})

	it('вирізає дописаний рядок перед парсингом', () => {
		const text = `Старий запис 30 год.\n${line}`
		expect(stripCoursesInfoLines(text, [line])).toBe('Старий запис 30 год.')
		expect(stripCoursesInfoLines(line, [line])).toBeNull()
	})
})
