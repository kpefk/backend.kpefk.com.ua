import PizZip from 'pizzip'

import type { TemplateFileKind } from './diploma-template.service'

/**
 * Обов'язкові плейсхолдери для .docx-шаблонів диплома та додатка.
 * Використовуються для валідації при завантаженні файлу шаблону.
 */

/** Плейсхолдер або кілька рівноцінних (досить одного з них). */
type Requirement = string | readonly string[]

/** Диплом — мапиться 1:1 на дані ЄДЕБО (ПІБ, документ, спеціальність, підпис, дата). */
export const DIPLOMA_REQUIRED_PLACEHOLDERS: readonly Requirement[] = [
	'{lastNameUk}',
	'{firstNameUk}',
	'{documentSeries}',
	'{documentNumber}',
	'{graduateYear}',
	['{specialityNameUk}', '{specialityFullUk}'],
	'{issueDateUk}',
	'{bossFio}'
]

/**
 * Додаток (diploma supplement) з циклом зведеної відомості §4.3. Англійські
 * поля не вимагаються: додаток може бути лише державною мовою (наказ МОН
 * № 466, п. III.1 Вимог).
 */
export const ADDENDUM_REQUIRED_PLACEHOLDERS: readonly Requirement[] = [
	// Особа
	'{lastNameUk}',
	'{firstNameUk}',
	// Документ
	'{documentSeries}',
	'{documentNumber}',
	'{supplementId}',
	// §6.2.2 — документ про освіту, підстава для вступу
	'{entryDocumentUk}',
	// §7.1 — період навчання
	['{studyPeriod}', '{period}'],
	// Цикл зведеної відомості §4.3
	'{#components}',
	'{code}',
	'{nameUk}',
	'{ects}',
	'{gradeUk}',
	'{/components}',
	'{totalEcts}'
]

export function requiredPlaceholders(
	kind: TemplateFileKind
): readonly Requirement[] {
	return kind === 'diploma'
		? DIPLOMA_REQUIRED_PLACEHOLDERS
		: ADDENDUM_REQUIRED_PLACEHOLDERS
}

/**
 * Зчитує текст із .docx (word/document.xml), знімаючи XML-теги, щоб плейсхолдери,
 * розбиті на кілька `<w:r>` runs, склеювались у суцільний рядок для пошуку.
 */
export function extractDocxText(buffer: Buffer): string {
	const zip = new PizZip(buffer)
	const file = zip.file('word/document.xml')
	if (!file) return ''
	const xml = file.asText()
	return xml.replace(/<[^>]+>/g, '')
}

/** Повертає список відсутніх обов'язкових плейсхолдерів (порожній = все гаразд). */
export function findMissingPlaceholders(
	buffer: Buffer,
	kind: TemplateFileKind
): string[] {
	const text = extractDocxText(buffer)
	return requiredPlaceholders(kind)
		.map(required => (typeof required === 'string' ? [required] : required))
		.filter(variants => !variants.some(p => text.includes(p)))
		.map(variants => variants.join(' або '))
}
