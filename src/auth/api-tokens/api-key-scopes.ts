import { UserRole } from '@prisma/client'

/**
 * Каталог прав персональних API-ключів. Право = розділ + дія (`schedule:read`).
 *
 * Тут лише назви для людини. Які права доступні якій ролі, ніде окремо не
 * записано: ApiKeyCatalogService виводить це з реальних маршрутів
 * (`@ApiKeyAccess` + `@Authorization(...roles)`), тож каталог не може
 * розійтися з тим, що перевіряють guard'и.
 */
export const API_KEY_RESOURCES = {
	profile: 'Мій профіль',
	notifications: 'Мої сповіщення',
	schedule: 'Розклад',
	grades: 'Оцінки',
	attendance: 'Журнал і відвідуваність',
	electives: 'Вибіркові компоненти',
	surveys: 'Опитування',
	groups: 'Академічні групи',
	'my-group': 'Моя група (куратор, завідувач)',
	students: 'Студенти',
	staff: 'Викладачі',
	classrooms: 'Кабінети',
	curriculum: 'Навчальні плани',
	'individual-plans': 'Індивідуальні навчальні плани',
	'teacher-load': 'Навантаження викладачів',
	subgroups: 'Підгрупи',
	'google-classroom': 'Google Classroom',
	rating: 'Рейтинг успішності',
	'academic-certificates': 'Академічні довідки',
	'credit-recognition': 'Перезарахування кредитів',
	'academic-mobility': 'Академічна мобільність',
	diplomas: 'Дипломи',
	admissions: 'Вступ'
} as const satisfies Record<string, string>

export type ApiKeyResource = keyof typeof API_KEY_RESOURCES
export type ApiKeyAction = 'read' | 'write'
export type ApiKeyScope = `${ApiKeyResource}:${ApiKeyAction}`

/** Усі ролі, крім студента: для маршрутів, де доступ студента відсікає сервіс. */
export const NON_STUDENT_ROLES: readonly UserRole[] = Object.values(
	UserRole
).filter(role => role !== UserRole.STUDENT)

/** GET нічого не змінює; решта методів потребує права на зміни. */
export function actionForMethod(method: string): ApiKeyAction {
	return method === 'GET' || method === 'HEAD' ? 'read' : 'write'
}

export function scopeFor(
	resource: ApiKeyResource,
	method: string
): ApiKeyScope {
	return `${resource}:${actionForMethod(method)}`
}
