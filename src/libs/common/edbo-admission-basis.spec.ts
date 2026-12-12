import { admissionBasisFromEdbo } from './edbo-admission-basis'

describe('admissionBasisFromEdbo', () => {
	it.each([
		['Базова загальна середня освіта', 'AFTER_9TH_GRADE'],
		['Повна загальна середня освіта', 'AFTER_11TH_GRADE'],
		['Профільна середня освіта', 'AFTER_11TH_GRADE'],
		['Кваліфікований робітник', 'QUALIFIED_WORKER'],
		['Молодший спеціаліст', 'JUNIOR_BACHELOR'],
		['Фаховий молодший бакалавр', 'JUNIOR_BACHELOR'],
		['Бакалавр', 'HIGHER_EDUCATION'],
		['Магістр', 'HIGHER_EDUCATION']
	])('%s → %s', (name, expected) => {
		expect(admissionBasisFromEdbo(name)).toBe(expected)
	})

	it('порожня або невідома назва → null', () => {
		expect(admissionBasisFromEdbo(null)).toBeNull()
		expect(admissionBasisFromEdbo('')).toBeNull()
		expect(admissionBasisFromEdbo('Інше')).toBeNull()
	})
})
