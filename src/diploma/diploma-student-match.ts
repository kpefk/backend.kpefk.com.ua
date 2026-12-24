import { kyivNow } from '@/notifications/kyiv-time'

/** Поля диплома, за якими його зіставляють із карткою здобувача. */
export interface DiplomaIdentity {
	id: string
	edeboPersonCode: string | null
	personEducationId: number | null
	lastNameUk: string
	firstNameUk: string
	birthday: Date | null
	/** Доданий вручну — свідомо «не із системи»: за ПІБ його не шукаємо. */
	isManual?: boolean
}

export interface StudentIdentity {
	educationId: number
	personCodeU: string
	personFIO: string
}

/** Як знайдено картку: за кодом ЄДЕБО чи за ПІБ і датою народження. */
export type StudentMatchKind = 'CODE' | 'NAME'

const HOUR_MS = 60 * 60 * 1000

/**
 * Календарна дата картки здобувача як опівніч UTC.
 *
 * Sync зберігає дату ЄДЕБО разом із зоною: «2024-09-01T00:00:00+03:00» лежить
 * у базі як 31.08 21:00 UTC і без цього друкувалась би попереднім днем.
 */
export function calendarDate(value: Date | null): Date | null {
	return value ? new Date(`${kyivNow(value).date}T00:00:00Z`) : null
}

/** Проміжок, у якому лежить ця дата народження за будь-якої зони запису. */
export function birthdayRange(birthday: Date): { gte: Date; lte: Date } {
	return {
		gte: new Date(birthday.getTime() - 4 * HOUR_MS),
		lte: birthday
	}
}

function normalizeFullName(name: string): string {
	return name
		.toLowerCase()
		.replace(/[`’ʼ‘"]/g, "'")
		.replace(/\s+/g, ' ')
		.trim()
}

/** За кодом: картка навчання точніша за особу — карток може бути кілька. */
export function matchByCode<S extends StudentIdentity>(
	diploma: DiplomaIdentity,
	students: readonly S[]
): S | null {
	const code = diploma.edeboPersonCode?.toLowerCase()
	return (
		students.find(s => s.educationId === diploma.personEducationId) ??
		latest(
			students.filter(
				s => code !== undefined && s.personCodeU.toLowerCase() === code
			)
		)
	)
}

/**
 * За прізвищем та іменем серед людей з тією самою датою народження. Дві різні
 * особи — збіг не однозначний: краще не знайти, ніж узяти чужі оцінки.
 */
export function matchByName<S extends StudentIdentity>(
	diploma: DiplomaIdentity,
	sameBirthday: readonly S[]
): S | null {
	const name = normalizeFullName(
		`${diploma.lastNameUk} ${diploma.firstNameUk}`
	)
	const found = sameBirthday.filter(s =>
		// У файлі дипломів немає по батькові, у картці воно є.
		`${normalizeFullName(s.personFIO)} `.startsWith(`${name} `)
	)
	const persons = new Set(found.map(s => s.personCodeU.toLowerCase()))
	return persons.size === 1 ? latest(found) : null
}

function latest<S extends StudentIdentity>(students: readonly S[]): S | null {
	return students.reduce<S | null>(
		(best, s) => (best && best.educationId > s.educationId ? best : s),
		null
	)
}
