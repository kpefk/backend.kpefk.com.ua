import {
	BadRequestException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { ApiTokenKind, type Prisma, UserRole } from '@prisma/client'

import {
	NotificationEvents,
	type SecurityEvent
} from '@/notifications/notification.events'
import { PrismaService } from '@/prisma/prisma.service'

import { ApiKeyCatalogService } from './api-key-catalog.service'
import { generateApiToken, hashSecret } from './api-token.util'
import type { CreateApiKeyDto } from './dto/create-api-key.dto'

export interface ApiTokenSummary {
	id: string
	kind: ApiTokenKind
	name: string
	scopes: string[]
	createdAt: Date
	expiresAt: Date
	lastUsedAt: Date | null
}

export interface CreatedApiKey extends ApiTokenSummary {
	/** Сирий ключ. Повертається рівно один раз — у БД лише його хеш. */
	key: string
}

/** Скільки чинних персональних ключів може мати користувач. */
export const MAX_ACTIVE_API_KEYS = 10

const DAY_MS = 24 * 60 * 60 * 1000

const SUMMARY_SELECT = {
	id: true,
	kind: true,
	name: true,
	scopes: true,
	createdAt: true,
	expiresAt: true,
	lastUsedAt: true
} satisfies Prisma.ApiTokenSelect

/**
 * Персональні API-ключі користувача, а також перегляд і відкликання токенів
 * застосунків (їх видає DeviceAuthorizationService).
 */
@Injectable()
export class ApiTokensService {
	private readonly logger = new Logger(ApiTokensService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly catalog: ApiKeyCatalogService,
		private readonly events: EventEmitter2
	) {}

	/** Лише чинні: відкликані й прострочені в кабінеті нічого не означають. */
	public listActive(userId: string): Promise<ApiTokenSummary[]> {
		return this.prisma.apiToken.findMany({
			where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
			orderBy: { createdAt: 'desc' },
			select: SUMMARY_SELECT
		})
	}

	/**
	 * Створює персональний ключ. Права — лише з доступних ролі; за кожного
	 * запиту роль перевіряється знову, тож зміна ролі діє і на старі ключі.
	 */
	public async createKey(
		userId: string,
		role: UserRole,
		dto: CreateApiKeyDto
	): Promise<CreatedApiKey> {
		const available = new Set<string>(
			this.catalog.scopesForRole(role).map(info => info.scope)
		)
		const unavailable = dto.scopes.filter(scope => !available.has(scope))
		if (unavailable.length > 0) {
			throw new BadRequestException(
				`Ці права недоступні для вашої ролі: ${unavailable.join(', ')}.`
			)
		}

		const now = new Date()
		const active = await this.prisma.apiToken.count({
			where: {
				userId,
				kind: ApiTokenKind.PERSONAL,
				revokedAt: null,
				expiresAt: { gt: now }
			}
		})
		if (active >= MAX_ACTIVE_API_KEYS) {
			throw new BadRequestException(
				`Можна мати не більше ${MAX_ACTIVE_API_KEYS} чинних ключів. Відкличте ті, якими не користуєтесь.`
			)
		}

		const key = generateApiToken()
		const created = await this.prisma.apiToken.create({
			data: {
				userId,
				kind: ApiTokenKind.PERSONAL,
				name: dto.name,
				scopes: dto.scopes,
				tokenHash: hashSecret(key),
				expiresAt: new Date(now.getTime() + dto.expiresInDays * DAY_MS)
			},
			select: SUMMARY_SELECT
		})

		this.events.emit(NotificationEvents.SECURITY, {
			userId,
			kind: 'API_KEY_CREATED'
		} satisfies SecurityEvent)
		this.logger.log(
			`Створено API-ключ ${created.id} користувача ${userId}: ${dto.scopes.join(', ')}`
		)
		return { ...created, key }
	}

	public async revoke(userId: string, id: string): Promise<void> {
		const { count } = await this.prisma.apiToken.updateMany({
			where: { id, userId, revokedAt: null },
			data: { revokedAt: new Date() }
		})
		if (count === 0) throw new NotFoundException('Токен не знайдено.')
	}
}
