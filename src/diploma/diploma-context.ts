import type { AdmissionBasis } from '@prisma/client'

/**
 * Дані диплома, яких немає в XML-замовленні ЄДЕБО, але які вже є в системі:
 * картка здобувача, ОПП з акредитацією, навчальний план, заклад, мобільність.
 */
export interface DiplomaContext {
	/** Здобувача знайдено серед карток ЄДЕБО. */
	studentFound: boolean
	/** Навчальний план, за яким навчався здобувач. */
	curriculum: CurriculumFacts | null
	/** План знайдено, але його рік вступу не збігається з роком у картці. */
	curriculumYearMismatch: boolean
	specialityCode: string | null
	specializationUk: string | null
	professionalQualificationUk: string | null
	studyProgramNameUk: string | null
	studyProgramNameEn: string | null
	learningOutcomesUk: string | null
	accreditation: AccreditationFacts | null
	institution: InstitutionFacts | null
	/** Заклади-партнери, де здобувач навчався за програмами мобільності. */
	mobility: readonly MobilityFacts[]
}

export interface CurriculumFacts {
	totalEcts: number
	studyDurationMonths: number
	admissionBasis: AdmissionBasis
}

export interface AccreditationFacts {
	series: string | null
	number: string | null
	certDate: string | null
	endDate: string | null
	protocol: string | null
	decisionDate: string | null
	institution: string | null
	institutionEn: string | null
}

export interface InstitutionFacts {
	name: string | null
	statusUk: string | null
	contactsUk: string | null
}

export interface MobilityFacts {
	name: string
	from: Date
	to: Date
}

export const EMPTY_CONTEXT: DiplomaContext = {
	studentFound: false,
	curriculum: null,
	curriculumYearMismatch: false,
	specialityCode: null,
	specializationUk: null,
	professionalQualificationUk: null,
	studyProgramNameUk: null,
	studyProgramNameEn: null,
	learningOutcomesUk: null,
	accreditation: null,
	institution: null,
	mobility: []
}

/** Код спеціальності з назви ЄДЕБО: «122 Комп'ютерні науки» → «122», «F3 …» → «F3». */
export function splitSpeciality(raw: string | null | undefined): {
	code: string | null
	name: string
} {
	const text = raw?.trim() ?? ''
	const match = text.match(/^([A-ZА-ЯІЇЄ]{0,2}\d+(?:\.\d+)?)\s+(.+)$/iu)
	return match
		? { code: match[1].toUpperCase(), name: match[2].trim() }
		: { code: null, name: text }
}

function plural(n: number, one: string, few: string, many: string): string {
	const tens = n % 100
	const units = n % 10
	if (tens >= 11 && tens <= 14) return `${n} ${many}`
	if (units === 1) return `${n} ${one}`
	if (units >= 2 && units <= 4) return `${n} ${few}`
	return `${n} ${many}`
}

/** 41 → «3 роки 5 місяців». */
export function durationUk(months: number): string {
	const years = Math.floor(months / 12)
	const rest = months % 12
	return [
		years > 0 ? plural(years, 'рік', 'роки', 'років') : '',
		rest > 0 ? plural(rest, 'місяць', 'місяці', 'місяців') : ''
	]
		.filter(Boolean)
		.join(' ')
}

/** П. 3.2 додатка: «180 кредитів ЄКТС, 3 роки 10 місяців». */
export function programLengthUk(curriculum: CurriculumFacts | null): string {
	if (!curriculum) return ''
	const credits = Number.isInteger(curriculum.totalEcts)
		? plural(curriculum.totalEcts, 'кредит', 'кредити', 'кредитів')
		: `${String(curriculum.totalEcts).replace('.', ',')} кредиту`
	return [`${credits} ЄКТС`, durationUk(curriculum.studyDurationMonths)]
		.filter(Boolean)
		.join(', ')
}

/** П. 3.3 додатка — рівень освіти, з яким приймали на програму. */
const ADMISSION_UK: Record<AdmissionBasis, string> = {
	AFTER_9TH_GRADE: 'Базова середня освіта',
	AFTER_11TH_GRADE: 'Повна загальна (профільна) середня освіта',
	QUALIFIED_WORKER: 'Професійна (професійно-технічна) освіта',
	JUNIOR_BACHELOR: 'Фахова передвища освіта',
	HIGHER_EDUCATION: 'Вища освіта'
}

export function admissionRequirementsUk(basis: AdmissionBasis | null): string {
	return basis ? `${ADMISSION_UK[basis]}. Вступ на конкурсній основі` : ''
}

/**
 * Орган акредитації в орудному відмінку («акредитована ким», «виданий ким»).
 * ЄДЕБО віддає назву в називному; невідомі назви лишаються як є.
 */
export function institutionInstrumental(
	name: string | null | undefined
): string {
	return (name?.trim() ?? '')
		.replace(/^Державна служба/i, 'Державною службою')
		.replace(/^Міністерство/i, 'Міністерством')
		.replace(/^Акредитаційна комісія/i, 'Акредитаційною комісією')
		.replace(/^Національне агентство/i, 'Національним агентством')
}
