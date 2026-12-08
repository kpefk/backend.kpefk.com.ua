import type { SubstitutionType } from '@prisma/client'

import type { SecurityEventKind } from './notification-texts'

/**
 * Доменні події, на які реагує модуль сповіщень. Сервіси-джерела лише
 * емітять подію (EventEmitter2) — хто й що отримає, вирішує
 * NotificationsListener. Так розклад/авторизація не залежать від сповіщень.
 */
export const NotificationEvents = {
	SUBSTITUTION_UPSERTED: 'schedule.substitution.upserted',
	SUBSTITUTION_REMOVED: 'schedule.substitution.removed',
	SCHEDULES_PUBLISHED: 'schedule.published',
	SECURITY: 'user.security',
	SURVEY_OPENED: 'survey.opened'
} as const

/** Знімок заміни — для видалення це єдине джерело даних (рядка вже немає). */
export interface SubstitutionSnapshot {
	entryId: string
	/** `YYYY-MM-DD`. */
	date: string
	type: SubstitutionType
	newDayOfWeek: number | null
	newSlotNumber: number | null
	replacementTeacherId: string | null
	replacementClassroomId: string | null
	reason: string | null
}

export interface SubstitutionUpsertedEvent {
	current: SubstitutionSnapshot
	/** Попередня заміна на ту саму дату (оновлення), якщо була. */
	previous: SubstitutionSnapshot | null
	actorUserId: string | null
}

export interface SubstitutionRemovedEvent {
	removed: SubstitutionSnapshot
	actorUserId: string | null
}

export interface SchedulesPublishedEvent {
	scheduleIds: string[]
}

export interface SecurityEvent {
	userId: string
	kind: SecurityEventKind
}

export interface SurveyOpenedEvent {
	surveyId: string
}
