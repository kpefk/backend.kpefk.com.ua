import { Injectable, NotFoundException } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import type { Notification, NotificationType, Prisma } from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

import type {
	DeviceDto,
	ListNotificationsQueryDto,
	MarkAllReadResultDto,
	NotificationDto,
	NotificationPageDto,
	NotificationPreferencesDto,
	RegisterDeviceDto,
	UpdateNotificationPreferencesDto
} from './dto/notifications.dto'
import { kyivNow, type KyivNow } from './kyiv-time'
import {
	CATEGORY_OF_TYPE,
	DEFAULT_NOTIFICATION_PREFS,
	type NotificationPrefs,
	typesOfCategory
} from './notification-categories'
import {
	COLLAPSE_WINDOW_MS,
	pushPriority,
	shouldSendPush
} from './notification-rules'
import { collapsedTitle } from './notification-texts'
import { NotificationEvents, type SecurityEvent } from './notification.events'
import { PushDispatcher, type PushJob } from './push/push-dispatcher.service'

const DEFAULT_PAGE_SIZE = 20

/** Що створити одному користувачу. */
export interface NotifyInput {
	userId: string
	type: NotificationType
	title: string
	body: string
	/** Deep-link; лише рядки — так само піде в FCM data. */
	data: Record<string, string>
	collapseKey: string | null
	/** Дата події `YYYY-MM-DD` (розклад) — для 14-денного горизонту й тихих годин. */
	eventDate: string | null
}

const PREFS_SELECT = {
	schedule: true,
	grades: true,
	showGradeValue: true,
	attendance: true,
	surveys: true,
	electives: true,
	journalReminder: true,
	curatorAttendance: true,
	curatorGroupSchedule: true,
	quietHoursEnabled: true,
	quietFrom: true,
	quietTo: true,
	journalReminderTime: true
} satisfies Prisma.NotificationPreferenceSelect

@Injectable()
export class NotificationsService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly pushDispatcher: PushDispatcher,
		private readonly events: EventEmitter2
	) {}

	// ── Створення й доставка ────────────────────────────────────────────────

	/**
	 * Створює in-app сповіщення (або оновлює згорнуте) і ставить push у
	 * фонову доставку. Push іде лише для нових записів: оновлення в межах
	 * вікна згортання не «дзвонить» удруге.
	 */
	public async notify(
		inputs: NotifyInput[],
		now: Date = new Date()
	): Promise<void> {
		if (inputs.length === 0) return
		const kyiv = kyivNow(now)
		const prefs = await this.getPrefsMap(inputs.map(i => i.userId))

		const jobs: PushJob[] = []
		for (const input of inputs) {
			const { notification, isNew } = await this.createOrCollapse(
				input,
				now,
				kyiv
			)
			if (!isNew) continue
			const userPrefs =
				prefs.get(input.userId) ?? DEFAULT_NOTIFICATION_PREFS
			if (
				!shouldSendPush({
					type: input.type,
					eventDate: input.eventDate,
					prefs: userPrefs,
					now: kyiv
				})
			) {
				continue
			}
			jobs.push({
				userId: input.userId,
				title: notification.title,
				body: notification.body,
				data: {
					...input.data,
					notificationId: notification.id,
					type: input.type
				},
				priority: pushPriority(input.type, input.eventDate, kyiv),
				collapseKey: input.collapseKey
			})
		}
		this.pushDispatcher.dispatch(jobs)
	}

	/** Чи вже є сповіщення з таким ключем (будь-кому) — маркер «вже сповіщено». */
	public async existsWithCollapseKey(
		collapseKey: string,
		userId?: string
	): Promise<boolean> {
		const found = await this.prisma.notification.findFirst({
			where: { collapseKey, ...(userId ? { userId } : {}) },
			select: { id: true }
		})
		return found !== null
	}

	private async createOrCollapse(
		input: NotifyInput,
		now: Date,
		kyiv: KyivNow
	): Promise<{ notification: Notification; isNew: boolean }> {
		if (input.collapseKey) {
			const existing = await this.prisma.notification.findFirst({
				where: {
					userId: input.userId,
					collapseKey: input.collapseKey,
					readAt: null,
					createdAt: {
						gte: new Date(now.getTime() - COLLAPSE_WINDOW_MS)
					}
				},
				orderBy: { createdAt: 'desc' }
			})
			if (existing) {
				const changes = changesCount(existing.data) + 1
				const notification = await this.prisma.notification.update({
					where: { id: existing.id },
					data: {
						type: input.type,
						title: input.eventDate
							? collapsedTitle(
									input.eventDate,
									kyiv.date,
									changes
								)
							: input.title,
						body: input.body,
						data: { ...input.data, changes: String(changes) }
					}
				})
				return { notification, isNew: false }
			}
		}
		const notification = await this.prisma.notification.create({
			data: {
				userId: input.userId,
				type: input.type,
				title: input.title,
				body: input.body,
				data: input.data,
				collapseKey: input.collapseKey
			}
		})
		return { notification, isNew: true }
	}

	// ── Стрічка ─────────────────────────────────────────────────────────────

	public async list(
		userId: string,
		query: ListNotificationsQueryDto
	): Promise<NotificationPageDto> {
		const limit = query.limit ?? DEFAULT_PAGE_SIZE
		const where: Prisma.NotificationWhereInput = {
			userId,
			...(query.category
				? { type: { in: typesOfCategory(query.category) } }
				: {})
		}
		const [rows, unreadCount] = await Promise.all([
			this.prisma.notification.findMany({
				where,
				orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
				take: limit + 1,
				...(query.cursor
					? { cursor: { id: query.cursor }, skip: 1 }
					: {})
			}),
			this.unreadCount(userId)
		])
		const hasMore = rows.length > limit
		const items = hasMore ? rows.slice(0, limit) : rows
		return {
			items: items.map(toNotificationDto),
			nextCursor: hasMore ? items[items.length - 1].id : null,
			unreadCount
		}
	}

	public unreadCount(userId: string): Promise<number> {
		return this.prisma.notification.count({
			where: { userId, readAt: null }
		})
	}

	public async markRead(
		userId: string,
		id: string
	): Promise<NotificationDto> {
		const existing = await this.prisma.notification.findFirst({
			where: { id, userId }
		})
		// Чуже сповіщення — так само 404, щоб не розкривати чужі id.
		if (!existing) throw new NotFoundException('Сповіщення не знайдено.')
		if (existing.readAt) return toNotificationDto(existing)
		const updated = await this.prisma.notification.update({
			where: { id },
			data: { readAt: new Date() }
		})
		return toNotificationDto(updated)
	}

	public async markAllRead(userId: string): Promise<MarkAllReadResultDto> {
		const { count } = await this.prisma.notification.updateMany({
			where: { userId, readAt: null },
			data: { readAt: new Date() }
		})
		return { updated: count }
	}

	// ── Налаштування ────────────────────────────────────────────────────────

	public async getPreferences(
		userId: string
	): Promise<NotificationPreferencesDto> {
		const row = await this.prisma.notificationPreference.findUnique({
			where: { userId },
			select: PREFS_SELECT
		})
		return { ...(row ?? DEFAULT_NOTIFICATION_PREFS) }
	}

	public async updatePreferences(
		userId: string,
		dto: UpdateNotificationPreferencesDto
	): Promise<NotificationPreferencesDto> {
		return this.prisma.notificationPreference.upsert({
			where: { userId },
			create: { userId, ...dto },
			update: dto,
			select: PREFS_SELECT
		})
	}

	/** Налаштування групи користувачів; відсутні рядки — значення за замовчуванням. */
	public async getPrefsMap(
		userIds: string[]
	): Promise<Map<string, NotificationPrefs>> {
		const unique = [...new Set(userIds)]
		const rows = await this.prisma.notificationPreference.findMany({
			where: { userId: { in: unique } },
			select: { userId: true, ...PREFS_SELECT }
		})
		const map = new Map<string, NotificationPrefs>()
		for (const { userId, ...prefs } of rows) map.set(userId, prefs)
		for (const id of unique) {
			if (!map.has(id)) map.set(id, { ...DEFAULT_NOTIFICATION_PREFS })
		}
		return map
	}

	// ── Пристрої ────────────────────────────────────────────────────────────

	/**
	 * Реєструє FCM-токен за поточним користувачем. Токен, що належав іншому
	 * акаунту (інший вхід на тому ж телефоні), перепризначається — інакше
	 * попередній власник отримував би чужі push.
	 */
	public async registerDevice(
		userId: string,
		dto: RegisterDeviceDto
	): Promise<DeviceDto> {
		const [existing, otherDevices] = await Promise.all([
			this.prisma.deviceToken.findUnique({
				where: { token: dto.token },
				select: { userId: true }
			}),
			this.prisma.deviceToken.count({
				where: { userId, token: { not: dto.token } }
			})
		])

		const device = await this.prisma.deviceToken.upsert({
			where: { token: dto.token },
			create: {
				userId,
				token: dto.token,
				platform: dto.platform,
				appVersion: dto.appVersion ?? null
			},
			update: {
				userId,
				platform: dto.platform,
				appVersion: dto.appVersion ?? null,
				lastSeenAt: new Date()
			},
			select: {
				id: true,
				platform: true,
				appVersion: true,
				lastSeenAt: true
			}
		})

		// Новий для цього акаунта пристрій при вже наявних — сигнал безпеки.
		const isNewForUser = existing === null || existing.userId !== userId
		if (isNewForUser && otherDevices > 0) {
			this.events.emit(NotificationEvents.SECURITY, {
				userId,
				kind: 'NEW_DEVICE'
			} satisfies SecurityEvent)
		}
		return device
	}

	/** Видаляє токен лише поточного користувача (вихід із застосунку). */
	public async removeDevice(userId: string, token: string): Promise<void> {
		await this.prisma.deviceToken.deleteMany({ where: { userId, token } })
	}
}

function changesCount(data: Prisma.JsonValue): number {
	if (data && typeof data === 'object' && !Array.isArray(data)) {
		const raw = data['changes']
		const parsed = typeof raw === 'string' ? Number(raw) : NaN
		if (Number.isInteger(parsed) && parsed > 0) return parsed
	}
	return 1
}

function toStringRecord(data: Prisma.JsonValue): Record<string, string> {
	const result: Record<string, string> = {}
	if (data && typeof data === 'object' && !Array.isArray(data)) {
		for (const [key, value] of Object.entries(data)) {
			if (typeof value === 'string') result[key] = value
			else if (typeof value === 'number' || typeof value === 'boolean')
				result[key] = String(value)
		}
	}
	return result
}

export function toNotificationDto(n: Notification): NotificationDto {
	return {
		id: n.id,
		type: n.type,
		category: CATEGORY_OF_TYPE[n.type],
		title: n.title,
		body: n.body,
		data: toStringRecord(n.data),
		readAt: n.readAt,
		createdAt: n.createdAt,
		updatedAt: n.updatedAt
	}
}
