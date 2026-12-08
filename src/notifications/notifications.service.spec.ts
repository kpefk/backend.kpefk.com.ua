import { EventEmitter2 } from '@nestjs/event-emitter'

import type { PrismaService } from '@/prisma/prisma.service'

import { NotificationEvents } from './notification.events'
import { NotificationsService, type NotifyInput } from './notifications.service'
import type { PushDispatcher, PushJob } from './push/push-dispatcher.service'

/** 12:00 за Києвом 8 грудня 2026 (UTC+2). */
const NOW = new Date('2026-12-08T10:00:00Z')

function input(o: Partial<NotifyInput> = {}): NotifyInput {
	return {
		userId: 'u1',
		type: 'SCHEDULE_ROOM_CHANGE',
		title: 'Інша аудиторія · завтра, 2 пара',
		body: 'Програмування: ауд. 214 → ауд. 305',
		data: { route: '/schedule', date: '2026-12-09' },
		collapseKey: 'schedule:g1:2026-12-09',
		eventDate: '2026-12-09',
		...o
	}
}

function make(existing: Record<string, unknown> | null = null) {
	const prisma = {
		notification: {
			findFirst: jest.fn().mockResolvedValue(existing),
			create: jest
				.fn()
				.mockImplementation(({ data }) =>
					Promise.resolve({ id: 'n-new', ...data })
				),
			update: jest
				.fn()
				.mockImplementation(({ data }) =>
					Promise.resolve({ id: 'n-old', ...data })
				)
		},
		notificationPreference: { findMany: jest.fn().mockResolvedValue([]) },
		deviceToken: {
			findUnique: jest.fn(),
			count: jest.fn(),
			upsert: jest.fn().mockResolvedValue({ id: 'd1' })
		}
	}
	const jobs: PushJob[][] = []
	const dispatcher = {
		dispatch: jest.fn((j: PushJob[]) => jobs.push(j))
	} as unknown as PushDispatcher
	const events = new EventEmitter2()
	const service = new NotificationsService(
		prisma as unknown as PrismaService,
		dispatcher,
		events
	)
	return { service, prisma, jobs, events }
}

describe('NotificationsService.notify', () => {
	it('створює in-app і ставить push із пріоритетом high на завтра', async () => {
		const { service, prisma, jobs } = make()
		await service.notify([input()], NOW)

		expect(prisma.notification.create).toHaveBeenCalledTimes(1)
		expect(jobs[0]).toHaveLength(1)
		expect(jobs[0][0]).toMatchObject({
			userId: 'u1',
			priority: 'high',
			collapseKey: 'schedule:g1:2026-12-09',
			data: { notificationId: 'n-new', type: 'SCHEDULE_ROOM_CHANGE' }
		})
	})

	it('шукає згортання лише серед непрочитаних за останні 3 хв', async () => {
		const { service, prisma } = make()
		await service.notify([input()], NOW)
		const [{ where }] = prisma.notification.findFirst.mock.calls[0] as [
			{ where: { createdAt: { gte: Date } } }
		]
		expect(where).toMatchObject({
			userId: 'u1',
			collapseKey: 'schedule:g1:2026-12-09',
			readAt: null
		})
		expect(where.createdAt.gte).toEqual(
			new Date(NOW.getTime() - 3 * 60 * 1000)
		)
	})

	it('у межах вікна оновлює наявне сповіщення і НЕ надсилає повторний push', async () => {
		const { service, prisma, jobs } = make({
			id: 'n-old',
			data: { changes: '1' }
		})
		await service.notify([input({ type: 'SCHEDULE_CANCELLED' })], NOW)

		expect(prisma.notification.create).not.toHaveBeenCalled()
		const [update] = prisma.notification.update.mock.calls[0] as [
			{
				where: { id: string }
				data: { type: string; title: string; data: { changes: string } }
			}
		]
		expect(update.where).toEqual({ id: 'n-old' })
		expect(update.data.type).toBe('SCHEDULE_CANCELLED')
		expect(update.data.title).toBe('Зміни в розкладі · завтра (2)')
		expect(update.data.data.changes).toBe('2')
		expect(jobs[0]).toHaveLength(0)
	})

	it('зміна далі ніж за 14 днів — лише in-app', async () => {
		const { service, prisma, jobs } = make()
		await service.notify(
			[input({ eventDate: '2026-12-30', collapseKey: null })],
			NOW
		)
		expect(prisma.notification.create).toHaveBeenCalled()
		expect(jobs[0]).toHaveLength(0)
	})
})

describe('NotificationsService.registerDevice', () => {
	it('новий пристрій при наявних інших — подія безпеки', async () => {
		const { service, prisma, events } = make()
		prisma.deviceToken.findUnique.mockResolvedValue(null)
		prisma.deviceToken.count.mockResolvedValue(1)
		const emitted = jest.fn()
		events.on(NotificationEvents.SECURITY, emitted)

		await service.registerDevice('u1', {
			token: 'token-123456',
			platform: 'ANDROID'
		})
		expect(emitted).toHaveBeenCalledWith({
			userId: 'u1',
			kind: 'NEW_DEVICE'
		})
	})

	it('перший пристрій або повторна реєстрація того самого — без події', async () => {
		const { service, prisma, events } = make()
		const emitted = jest.fn()
		events.on(NotificationEvents.SECURITY, emitted)

		prisma.deviceToken.findUnique.mockResolvedValue(null)
		prisma.deviceToken.count.mockResolvedValue(0)
		await service.registerDevice('u1', {
			token: 'token-123456',
			platform: 'IOS'
		})

		prisma.deviceToken.findUnique.mockResolvedValue({ userId: 'u1' })
		prisma.deviceToken.count.mockResolvedValue(2)
		await service.registerDevice('u1', {
			token: 'token-123456',
			platform: 'IOS'
		})
		expect(emitted).not.toHaveBeenCalled()
	})
})
