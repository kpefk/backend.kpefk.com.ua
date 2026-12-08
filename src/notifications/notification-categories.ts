import type { NotificationPreference, NotificationType } from '@prisma/client'

/** Категорія сповіщень — фільтр стрічки в застосунку. */
export const NOTIFICATION_CATEGORIES = [
	'schedule',
	'grades',
	'attendance',
	'surveys',
	'electives',
	'journal',
	'security'
] as const
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]

/**
 * Тип → категорія. `Record` за enum не дасть забути новий тип: компіляція
 * впаде, щойно в схемі з'явиться NotificationType без категорії.
 */
export const CATEGORY_OF_TYPE: Record<NotificationType, NotificationCategory> =
	{
		SCHEDULE_CANCELLED: 'schedule',
		SCHEDULE_TEACHER_CHANGE: 'schedule',
		SCHEDULE_ROOM_CHANGE: 'schedule',
		SCHEDULE_MOVED: 'schedule',
		SCHEDULE_SUBSTITUTION_REMOVED: 'schedule',
		SCHEDULE_PUBLISHED: 'schedule',
		SUBSTITUTION_ASSIGNED: 'schedule',
		JOURNAL_REMINDER: 'journal',
		ATTENDANCE_RISK: 'attendance',
		SURVEY_NEW: 'surveys',
		SECURITY: 'security'
	}

export function typesOfCategory(
	category: NotificationCategory
): NotificationType[] {
	return (Object.keys(CATEGORY_OF_TYPE) as NotificationType[]).filter(
		type => CATEGORY_OF_TYPE[type] === category
	)
}

/** Налаштування без службових полів рядка. */
export type NotificationPrefs = Omit<
	NotificationPreference,
	'id' | 'userId' | 'createdAt' | 'updatedAt'
>

/** Значення за замовчуванням — дзеркало `@default` у schema.prisma. */
export const DEFAULT_NOTIFICATION_PREFS: Readonly<NotificationPrefs> = {
	schedule: true,
	grades: true,
	showGradeValue: false,
	attendance: true,
	surveys: true,
	electives: true,
	journalReminder: true,
	curatorAttendance: true,
	curatorGroupSchedule: false,
	quietHoursEnabled: true,
	quietFrom: '22:00',
	quietTo: '07:00',
	journalReminderTime: '18:00'
}

/**
 * Чи дозволяє користувач push цього типу. In-app запис створюється незалежно:
 * стрічка — історія змін, а налаштування керує лише тим, чи «дзвонити».
 * SECURITY не вимикається.
 */
export function pushAllowedByPrefs(
	type: NotificationType,
	prefs: NotificationPrefs
): boolean {
	switch (CATEGORY_OF_TYPE[type]) {
		case 'security':
			return true
		case 'schedule':
			return prefs.schedule
		case 'grades':
			return prefs.grades
		case 'attendance':
			return prefs.attendance
		case 'surveys':
			return prefs.surveys
		case 'electives':
			return prefs.electives
		case 'journal':
			return prefs.journalReminder
	}
}
