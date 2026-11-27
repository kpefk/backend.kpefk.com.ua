import { Reflector } from '@nestjs/core'
import type {
	HealthCheckService,
	PrismaHealthIndicator
} from '@nestjs/terminus'

import { IS_PUBLIC_KEY } from '@/auth/decorators/public.decorator'
import type { PrismaService } from '@/prisma/prisma.service'

import { HealthController } from './health.controller'
import type { RedisHealthIndicator } from './redis.health'

describe('HealthController', () => {
	const healthCheck = jest.fn()
	const pingCheck = jest.fn()
	const redisCheck = jest.fn()
	const controller = new HealthController(
		{ check: healthCheck } as unknown as HealthCheckService,
		{ pingCheck } as unknown as PrismaHealthIndicator,
		{ check: redisCheck } as unknown as RedisHealthIndicator,
		{} as PrismaService
	)

	beforeEach(() => jest.clearAllMocks())

	it('liveness не звертається до залежностей', () => {
		expect(controller.live()).toEqual({ status: 'ok' })
		expect(healthCheck).not.toHaveBeenCalled()
		expect(pingCheck).not.toHaveBeenCalled()
		expect(redisCheck).not.toHaveBeenCalled()
	})

	it('readiness перевіряє БД з таймаутом і Redis', async () => {
		healthCheck.mockImplementation(async (checks: Array<() => unknown>) => {
			for (const check of checks) await check()
			return { status: 'ok' }
		})

		await controller.ready()

		expect(pingCheck).toHaveBeenCalledWith(
			'database',
			expect.anything(),
			expect.objectContaining({ timeout: expect.any(Number) })
		)
		expect(redisCheck).toHaveBeenCalledWith('redis')
	})

	it('обидва маршрути публічні', () => {
		const reflector = new Reflector()
		for (const name of ['live', 'ready'] as const) {
			// Метадані декораторів живуть на самій функції-обробнику прототипу.
			const handler: unknown = Object.getOwnPropertyDescriptor(
				HealthController.prototype,
				name
			)?.value
			expect(typeof handler).toBe('function')
			expect(
				reflector.get<boolean>(IS_PUBLIC_KEY, handler as () => unknown)
			).toBe(true)
		}
	})
})
