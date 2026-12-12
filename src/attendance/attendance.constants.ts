import { GradeScale, UserRole } from '@prisma/client'

/**
 * Ролі, що мають доступ до журналу (викладач — лише власні заняття; завідувач
 * відділення — власні заняття як викладач + перегляд журналу груп своїх
 * спеціальностей; куратор (TEACHER) — перегляд журналу своєї групи).
 */
export const ATTENDANCE_ROLES = [
	UserRole.TEACHER,
	UserRole.HEAD_OF_DEPARTMENT,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

/** Підвищені ролі: можуть редагувати в межах усього семестру + аудит. */
export const ELEVATED_ROLES: readonly UserRole[] = [
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
]

export function isElevated(role: UserRole): boolean {
	return ELEVATED_ROLES.includes(role)
}

/**
 * Ролі, що переглядають журнал за будь-який період (минулі семестри й роки).
 * Викладач бачить лише поточний семестр; редагування поза поточним семестром —
 * окреме правило (isSystemAdmin).
 */
export const JOURNAL_HISTORY_ROLES: readonly UserRole[] = [
	UserRole.HEAD_OF_DEPARTMENT,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
]

export function canViewJournalHistory(role: UserRole): boolean {
	return JOURNAL_HISTORY_ROLES.includes(role)
}

/**
 * Адміністратор системи може змінити будь-яку відмітку/оцінку в будь-який
 * момент (поза вікном 30 днів, поза поточним семестром) — завжди з аудитом.
 */
export function isSystemAdmin(role: UserRole): boolean {
	return role === UserRole.ADMINISTRATOR
}

/**
 * Межі поточної оцінки на рівні DTO. Фактичний максимум залежить від шкали
 * дисципліни (Положення про оцінювання КПЕФК п.2.4: «5 (12)» — ЗСО 12-бальна,
 * ОПП 5-бальна) і перевіряється в сервісі — див. gradeMaxForScale.
 */
export const GRADE_MIN = 1
export const GRADE_MAX = 12

/** Скільки днів у минуле викладач може заповнювати журнал. */
export const TEACHER_BACKFILL_DAYS = 30

/** Максимальна поточна оцінка для шкали дисципліни. */
export function gradeMaxForScale(scale: GradeScale): number {
	return scale === GradeScale.FIVE_POINT ? 5 : 12
}
