import { Injectable, Logger } from '@nestjs/common'

import { PrismaService } from '@/prisma/prisma.service'

import type { PushPriority } from '../notification-rules'

import { PushService } from './push.service'

/** Одне push-повідомлення одному користувачу (на всі його пристрої). */
export interface PushJob {
	userId: string
	title: string
	body: string
	data: Record<string, string>
	priority: PushPriority
	collapseKey: string | null
}

const MAX_ATTEMPTS = 3
/** Затримка перед повтором: 2 с, 8 с. */
const BACKOFF_MS = [2_000, 8_000] as const

/**
 * Асинхронна доставка push після того, як in-app записи вже збережено.
 *
 * Черги (BullMQ) свідомо немає: обсяг — сотні push на зміну розкладу, а
 * in-app запис у БД уже є «джерелом правди» (клієнт підтягне стрічку при
 * відкритті). Тому достатньо fire-and-forget з кількома повторами в пам'яті;
 * якщо процес перезапуститься посеред повторів — загубиться лише push,
 * не сповіщення. Див. README, «Mobile API & notifications».
 */
@Injectable()
export class PushDispatcher {
	private readonly logger = new Logger(PushDispatcher.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly push: PushService
	) {}

	/** Не чекає доставки й ніколи не кидає. */
	public dispatch(jobs: PushJob[]): void {
		if (jobs.length === 0 || !this.push.enabled) return
		void this.deliverAll(jobs).catch((error: unknown) =>
			this.logger.error(`Push не доставлено: ${describe(error)}`)
		)
	}

	private async deliverAll(jobs: PushJob[]): Promise<void> {
		const devices = await this.prisma.deviceToken.findMany({
			where: { userId: { in: [...new Set(jobs.map(j => j.userId))] } },
			select: { userId: true, token: true }
		})
		const tokensOf = new Map<string, string[]>()
		for (const d of devices) {
			const list = tokensOf.get(d.userId) ?? []
			list.push(d.token)
			tokensOf.set(d.userId, list)
		}

		for (const job of jobs) {
			const tokens = tokensOf.get(job.userId)
			if (!tokens || tokens.length === 0) continue
			await this.deliver(job, tokens, 1)
		}
	}

	private async deliver(
		job: PushJob,
		tokens: string[],
		attempt: number
	): Promise<void> {
		let retry: string[] = []
		try {
			const result = await this.push.send({
				tokens,
				title: job.title,
				body: job.body,
				data: job.data,
				priority: job.priority,
				collapseKey: job.collapseKey
			})
			if (result.invalidTokens.length > 0) {
				await this.prisma.deviceToken.deleteMany({
					where: { token: { in: result.invalidTokens } }
				})
			}
			retry = result.retryableTokens
		} catch (error) {
			this.logger.warn(
				`Push (спроба ${attempt}/${MAX_ATTEMPTS}) завершився помилкою: ${describe(error)}`
			)
			retry = tokens
		}

		if (retry.length === 0) return
		if (attempt >= MAX_ATTEMPTS) {
			this.logger.warn(
				`Push не доставлено на ${retry.length} пристр. після ${MAX_ATTEMPTS} спроб`
			)
			return
		}
		const delay =
			BACKOFF_MS[attempt - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]
		setTimeout(() => {
			void this.deliver(job, retry, attempt + 1).catch((error: unknown) =>
				this.logger.error(`Повтор push впав: ${describe(error)}`)
			)
		}, delay).unref()
	}
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}
