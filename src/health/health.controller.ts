import { Controller, Get } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
	HealthCheck,
	HealthCheckService,
	PrismaHealthIndicator
} from '@nestjs/terminus'
import { SkipThrottle } from '@nestjs/throttler'

import { Public } from '@/auth/decorators/public.decorator'
import { PrismaService } from '@/prisma/prisma.service'

import { RedisHealthIndicator } from './redis.health'

/** Таймаут перевірки БД у readiness-пробі. */
const READINESS_TIMEOUT_MS = 1500

@ApiTags('Health')
@Controller('health')
export class HealthController {
	public constructor(
		private readonly health: HealthCheckService,
		private readonly prismaIndicator: PrismaHealthIndicator,
		private readonly redisIndicator: RedisHealthIndicator,
		private readonly prisma: PrismaService
	) {}

	/**
	 * Liveness: процес живий і event loop відповідає. Залежності НЕ перевіряються
	 * свідомо — тимчасово недоступна БД не має призводити до перезапуску
	 * контейнера оркестратором (це лише погіршило б відновлення). Саме цей шлях
	 * викликає `HEALTHCHECK` у Dockerfile.
	 */
	@ApiOperation({ summary: 'Liveness: процес працює' })
	@ApiResponse({ status: 200, description: 'Процес працює' })
	// Публічний свідомо: пробу виконує оркестратор/uptime-монітор без сесії.
	@Public()
	// Проби ходять кожні кілька секунд і не мають ловити 429.
	@SkipThrottle()
	@Get()
	public live(): { status: 'ok' } {
		return { status: 'ok' }
	}

	/**
	 * Readiness: доступність БД (Prisma `SELECT 1`) і Redis, кожна з таймаутом.
	 *
	 * 200 — усе піднято, 503 — хоч одна залежність лежить: це читає
	 * балансувальник/моніторинг, вирішуючи, чи слати трафік на інстанс.
	 * Відповідь містить лише статуси залежностей, без даних.
	 */
	@ApiOperation({ summary: 'Readiness: стан залежностей (БД, Redis)' })
	@ApiResponse({ status: 200, description: 'Усі залежності доступні' })
	@ApiResponse({ status: 503, description: 'Одна із залежностей недоступна' })
	@Public()
	@SkipThrottle()
	@Get('ready')
	@HealthCheck()
	public ready() {
		return this.health.check([
			() =>
				this.prismaIndicator.pingCheck('database', this.prisma, {
					timeout: READINESS_TIMEOUT_MS
				}),
			() => this.redisIndicator.check('redis')
		])
	}
}
