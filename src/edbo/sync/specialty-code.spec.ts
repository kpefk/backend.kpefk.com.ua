import { isSpecialtyCodeCompatible } from './specialty-code'

/**
 * Назви спеціальностей різних редакцій класифікатора збігаються
 * («122 Комп'ютерні науки» / «F3 Комп'ютерні науки») — розрізняє лише код.
 */
describe('isSpecialtyCodeCompatible', () => {
	it('122 з ЄДЕБО не збігається з локальною F3, хоча назви однакові', () => {
		expect(isSpecialtyCodeCompatible('F3', '122')).toBe(false)
		expect(isSpecialtyCodeCompatible('122', 'F3')).toBe(false)
	})

	it('однакові коди сумісні, зокрема з суфіксом колізії', () => {
		expect(isSpecialtyCodeCompatible('F3', 'F3')).toBe(true)
		expect(isSpecialtyCodeCompatible('122/2', '122')).toBe(true)
		expect(isSpecialtyCodeCompatible('g11', 'G11')).toBe(true)
	})

	it('без коду в назві ЄДЕБО або з плейсхолдером EDEBO-* — не відкидаємо', () => {
		expect(isSpecialtyCodeCompatible('F3', null)).toBe(true)
		expect(isSpecialtyCodeCompatible('EDEBO-2548', '122')).toBe(true)
	})
})
