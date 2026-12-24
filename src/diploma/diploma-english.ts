import type { AdmissionBasis } from '@prisma/client'

import { transliterateUk } from '@/libs/common/utils/transliterate.util'

import type { CurriculumFacts } from './diploma-context'

/** Англійські відповідники полів двомовного додатка до диплома. */

function count(n: number, unit: string): string {
	return `${n} ${unit}${n === 1 ? '' : 's'}`
}

/** 41 → «3 years 5 months». */
export function durationEn(months: number): string {
	const years = Math.floor(months / 12)
	const rest = months % 12
	return [
		years > 0 ? count(years, 'year') : '',
		rest > 0 ? count(rest, 'month') : ''
	]
		.filter(Boolean)
		.join(' ')
}

/** П. 3.2: «150 ECTS credits, 3 years 5 months». */
export function programLengthEn(curriculum: CurriculumFacts | null): string {
	if (!curriculum?.totalEcts) return ''
	return [
		`${curriculum.totalEcts} ECTS credits`,
		durationEn(curriculum.studyDurationMonths)
	]
		.filter(Boolean)
		.join(', ')
}

const ADMISSION_EN: Record<AdmissionBasis, string> = {
	AFTER_9TH_GRADE: 'Basic secondary education',
	AFTER_11TH_GRADE: 'Complete general (field-specific) secondary education',
	QUALIFIED_WORKER: 'Vocational (vocational-technical) education',
	JUNIOR_BACHELOR: 'Professional pre-higher education',
	HIGHER_EDUCATION: 'Higher education'
}

/** П. 3.3 — рівень освіти, з яким приймали на програму. */
export function admissionRequirementsEn(basis: AdmissionBasis | null): string {
	return basis
		? `${ADMISSION_EN[basis]}. Admission on a competitive basis`
		: ''
}

/** П. 4.1; невідома форма → порожньо, щоб пропуск було видно. */
export function educationFormEn(name: string | null | undefined): string {
	const form = name?.trim() ?? ''
	if (/заочн/i.test(form)) return 'Part-time'
	if (/денн/i.test(form)) return 'Full-time'
	if (/дуальн/i.test(form)) return 'Dual'
	if (/дистанц/i.test(form)) return 'Distance'
	return ''
}

/** Документи про освіту, що бувають підставою для вступу. */
const DOCUMENT_TYPES: readonly (readonly [RegExp, string])[] = [
	[
		/базов\p{L}*(?: загальн\p{L}*)? середн/iu,
		'Certificate of Basic Secondary Education'
	],
	[
		/повн\p{L}* (?:загальн\p{L}* )?середн/iu,
		'Certificate of Complete General Secondary Education'
	],
	[
		/професійн\p{L}*[ -]*\(?(?:професійно-)?технічн/iu,
		'Diploma of Vocational Education'
	],
	[/кваліфікован\p{L}* робітник/iu, 'Diploma of Qualified Worker'],
	[/фахов\p{L}* молодш/iu, 'Diploma of Professional Junior Bachelor'],
	[/молодш\p{L}* спеціаліст/iu, 'Diploma of Junior Specialist'],
	[/бакалавр/iu, "Bachelor's Diploma"]
]

/** Тип документа англійською; невідомий → порожньо, щоб пропуск було видно. */
export function documentTypeEn(typeUk: string): string {
	return DOCUMENT_TYPES.find(([match]) => match.test(typeUk))?.[1] ?? ''
}

/**
 * П. 6.2.2, внесений вручну одним рядком: «тип, серія номер, заклад, країна,
 * дата». Якщо номер написано разом із типом, повертає порожньо: інакше він
 * мовчки зник би з англійського тексту.
 */
export function entryDocumentEn(textUk: string): string {
	const [type = '', ...rest] = textUk.split(',').map(part => part.trim())
	const typeEn = /\d/.test(type) ? '' : documentTypeEn(type)
	if (!typeEn) return ''
	const [number = '', ...details] = rest
	return [
		typeEn,
		/\d/.test(number) ? `No. ${latinize(number)}` : latinize(number),
		...details.map(latinize)
	]
		.filter(Boolean)
		.join(', ')
}

/** Сталі слова з назв закладів освіти; решта транслітерується. */
const INSTITUTION_WORDS: readonly (readonly [RegExp, string])[] = [
	[/(?<!\p{L})ліцей(?!\p{L})/giu, 'Lyceum'],
	[/(?<!\p{L})гімназія(?!\p{L})/giu, 'Gymnasium'],
	[/(?<!\p{L})школа(?!\p{L})/giu, 'School'],
	[/(?<!\p{L})(?:коледж)(?!\p{L})/giu, 'College'],
	[/(?<!\p{L})україна(?!\p{L})/giu, 'Ukraine']
]

/**
 * Латиниця замість кирилиці в англійській колонці (серії документів, назви
 * шкіл): ЄДЕБО англійських назв не віддає. Латинський текст не змінюється.
 */
export function latinize(text: string): string {
	return INSTITUTION_WORDS.reduce(
		(result, [pattern, en]) =>
			result.replace(pattern, word =>
				word === word.toUpperCase() ? en.toUpperCase() : en
			),
		text
	).replace(
		/[\p{Script=Cyrillic}]+(?:['’ʼ`]\p{Script=Cyrillic}+)*/gu,
		word => {
			const latin = transliterateUk(word)
			if (word.length > 1 && word === word.toUpperCase()) {
				return latin.toUpperCase()
			}
			return word[0] === word[0].toUpperCase()
				? latin.charAt(0).toUpperCase() + latin.slice(1)
				: latin
		}
	)
}
