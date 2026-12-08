import type { NotificationType } from '@prisma/client'

import { daysBetween, type KyivNow, parseClock } from './kyiv-time'
import type { NotificationPrefs } from './notification-categories'
import { pushAllowedByPrefs } from './notification-categories'

/** Push про зміни розкладу — лише на найближчі 14 днів; далі — тільки in-app. */
export const PUSH_HORIZON_DAYS = 14

/** Вікно згортання: непрочитане з тим самим collapseKey за 3 хв оновлюється. */
export const COLLAPSE_WINDOW_MS = 3 * 60 * 1000

export type PushPriority = 'high' | 'normal'

/** Типи, що будять і в тихі години: оперативне призначення та безпека. */
const QUIET_HOURS_BYPASS: ReadonlySet<NotificationType> = new Set([
	'SUBSTITUTION_ASSIGNED',
	'SECURITY'
])

/** Чи зараз тихі години (вікно може переходити через північ: 22:00–07:00). */
export function isQuietHours(
	prefs: Pick<
		NotificationPrefs,
		'quietHoursEnabled' | 'quietFrom' | 'quietTo'
	>,
	nowMinutes: number
): boolean {
	if (!prefs.quietHoursEnabled) return false
	const from = parseClock(prefs.quietFrom)
	const to = parseClock(prefs.quietTo)
	if (from === null || to === null || from === to) return false
	return from < to
		? nowMinutes >= from && nowMinutes < to
		: nowMinutes >= from || nowMinutes < to
}

/**
 * Чи взагалі створювати сповіщення про зміну на дату `eventDate`:
 * зміни в минулому нікому не цікаві.
 */
export function isRelevantEventDate(eventDate: string, now: KyivNow): boolean {
	return daysBetween(now.date, eventDate) >= 0
}

/** Пріоритет: сьогодні/завтра — high, інакше normal; без дати — normal. */
export function pushPriority(
	type: NotificationType,
	eventDate: string | null,
	now: KyivNow
): PushPriority {
	if (type === 'SECURITY') return 'high'
	if (eventDate === null) return 'normal'
	const days = daysBetween(now.date, eventDate)
	return days >= 0 && days <= 1 ? 'high' : 'normal'
}

export interface PushDecisionInput {
	type: NotificationType
	/** Дата події `YYYY-MM-DD` (для розкладу); null — подія без дати. */
	eventDate: string | null
	prefs: NotificationPrefs
	now: KyivNow
}

/**
 * Чи надсилати push (in-app створюється завжди):
 * - категорія вимкнена в налаштуваннях → ні;
 * - подія з датою далі ніж 14 днів → ні;
 * - тихі години → ні, крім змін на сьогодні та SUBSTITUTION_ASSIGNED/SECURITY.
 */
export function shouldSendPush(input: PushDecisionInput): boolean {
	const { type, eventDate, prefs, now } = input
	if (!pushAllowedByPrefs(type, prefs)) return false

	let isToday = false
	if (eventDate !== null) {
		const days = daysBetween(now.date, eventDate)
		if (days < 0 || days > PUSH_HORIZON_DAYS) return false
		isToday = days === 0
	}

	if (
		isQuietHours(prefs, now.minutes) &&
		!isToday &&
		!QUIET_HOURS_BYPASS.has(type)
	) {
		return false
	}
	return true
}
