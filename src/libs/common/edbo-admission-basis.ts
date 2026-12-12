import type { AdmissionBasis } from '@prisma/client'

/**
 * Основа вступу навчального плану за назвою «Вступ на основі»
 * (`baseQualificationName`) з картки здобувача ЄДЕБО.
 *
 * ЄДЕБО віддає лише назву (код є тільки в історії картки), тому
 * розпізнаємо за ключовими словами. Порядок перевірок важливий:
 * «фаховий молодший бакалавр» містить «бакалавр», а «повна загальна
 * середня» — «середня».
 *
 * @returns основа вступу або null, якщо назву не розпізнано
 */
export function admissionBasisFromEdbo(
	baseQualificationName: string | null | undefined
): AdmissionBasis | null {
	if (!baseQualificationName) return null
	const name = baseQualificationName.toLowerCase()

	if (name.includes('кваліфікован') && name.includes('робітник')) {
		return 'QUALIFIED_WORKER'
	}
	if (
		name.includes('молодш') &&
		(name.includes('спеціаліст') || name.includes('бакалавр'))
	) {
		return 'JUNIOR_BACHELOR'
	}
	if (
		name.includes('бакалавр') ||
		name.includes('магістр') ||
		name.includes('спеціаліст') ||
		name.includes('вищ')
	) {
		return 'HIGHER_EDUCATION'
	}
	if (
		name.includes('повна загальна') ||
		name.includes('профільна') ||
		/\b11\b/.test(name)
	) {
		return 'AFTER_11TH_GRADE'
	}
	if (name.includes('базова') || /\b9\b/.test(name)) {
		return 'AFTER_9TH_GRADE'
	}
	return null
}
