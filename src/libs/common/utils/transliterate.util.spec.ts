import { slugifyUk, transliterateUk } from './transliterate.util'

describe('transliterateUk (КМУ № 55)', () => {
	it.each([
		['Хорунжий', 'khorunzhyi'],
		['Олександр', 'oleksandr'],
		['Володимирович', 'volodymyrovych'],
		['Згурський', 'zghurskyi'],
		['Юрій', 'yurii'],
		['Наталія', 'nataliia'],
		['Євген', 'yevhen'],
		['Ївга', 'yivha'],
		['Йосип', 'yosyp'],
		['Яна', 'yana'],
		["Мар'яна", 'mariana'],
		['Щербак', 'shcherbak'],
		['Ґудзь', 'gudz'],
		['Стрийко', 'stryiko']
	])('%s → %s', (input, expected) => {
		expect(transliterateUk(input)).toBe(expected)
	})
})

describe('slugifyUk', () => {
	it('joins full name with hyphens', () => {
		expect(slugifyUk('Хорунжий', 'Олександр', 'Володимирович')).toBe(
			'khorunzhyi-oleksandr-volodymyrovych'
		)
	})

	it('keeps double surnames and drops empty parts and punctuation', () => {
		expect(slugifyUk('Коваль-Рибак', ' Ірина ', null)).toBe(
			'koval-rybak-iryna'
		)
		expect(slugifyUk("О'Ніл", 'Анна.', undefined)).toBe('onil-anna')
	})
})
