import {
	BadRequestException,
	ForbiddenException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { DeviceAuthorizationStatus, Prisma } from '@prisma/client'

import {
	NotificationEvents,
	type SecurityEvent
} from '@/notifications/notification.events'
import { PrismaService } from '@/prisma/prisma.service'

import {
	API_TOKEN_TTL_MS,
	DEVICE_CODE_TTL_MS,
	DEVICE_POLL_INTERVAL_S,
	generateApiToken,
	generateDeviceCode,
	generateUserCode,
	hashSecret,
	normalizeUserCode
} from './api-token.util'

export interface DeviceCodeResponse {
	deviceCode: string
	userCode: string
	verificationUri: string
	verificationUriComplete: string
	expiresIn: number
	interval: number
}

export interface DeviceTokenResponse {
	accessToken: string
	tokenType: 'Bearer'
	expiresAt: Date
}

export interface DeviceRequestInfo {
	userCode: string
	clientName: string
	status: DeviceAuthorizationStatus
	createdAt: Date
	expiresAt: Date
}

/** Коди помилок обміну — з RFC 8628 §3.5, щоб клієнт розрізняв «чекати» і «здатися». */
type DeviceTokenError =
	| 'authorization_pending'
	| 'access_denied'
	| 'expired_token'
	| 'invalid_grant'

const DEVICE_TOKEN_ERRORS: Record<DeviceTokenError, string> = {
	authorization_pending: 'Запит ще не підтверджено в браузері.',
	access_denied: 'Користувач відхилив запит на доступ.',
	expired_token: 'Строк запиту на доступ минув. Почніть знову.',
	invalid_grant: 'Невідомий або вже використаний запит на доступ.'
}

/**
 * Вхід застосунку без копіювання cookie (device authorization grant, RFC 8628).
 *
 * 1. Застосунок: POST /auth/device/code → device_code (секрет застосунку) і
 *    user_code (бачить людина), посилання на my.kpefk.com.ua/device.
 * 2. Користувач у браузері (своєю сесією, з 2FA) підтверджує user_code.
 * 3. Застосунок опитує POST /auth/device/token і отримує ApiToken.
 *
 * Підтвердити запит можна лише сесією браузера, не токеном: інакше вкрадений
 * токен міг би сам себе продовжувати, випускаючи нові.
 */
@Injectable()
export class DeviceAuthorizationService {
	private readonly logger = new Logger(DeviceAuthorizationService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly config: ConfigService,
		private readonly events: EventEmitter2
	) {}

	public async requestCode(clientName: string): Promise<DeviceCodeResponse> {
		const now = Date.now()
		// Прострочені запити більше нічого не дають — прибираємо принагідно,
		// без окремого cron (запитів одиниці на день).
		await this.prisma.deviceAuthorization.deleteMany({
			where: { expiresAt: { lt: new Date(now - 24 * 60 * 60 * 1000) } }
		})

		const deviceCode = generateDeviceCode()
		const expiresAt = new Date(now + DEVICE_CODE_TTL_MS)
		const userCode = await this.createWithUniqueUserCode(
			hashSecret(deviceCode),
			clientName.trim(),
			expiresAt
		)

		const verificationUri = `${this.config.getOrThrow<string>('ALLOWED_ORIGIN').replace(/\/+$/, '')}/device`
		return {
			deviceCode,
			userCode,
			verificationUri,
			verificationUriComplete: `${verificationUri}?code=${userCode}`,
			expiresIn: Math.floor(DEVICE_CODE_TTL_MS / 1000),
			interval: DEVICE_POLL_INTERVAL_S
		}
	}

	/** Обмін підтвердженого device_code на токен. Токен видається рівно один раз. */
	public async exchange(deviceCode: string): Promise<DeviceTokenResponse> {
		const request = await this.prisma.deviceAuthorization.findUnique({
			where: { deviceCodeHash: hashSecret(deviceCode) }
		})
		if (!request) this.fail('invalid_grant')

		if (request.status === DeviceAuthorizationStatus.DENIED)
			this.fail('access_denied')
		if (request.status === DeviceAuthorizationStatus.CONSUMED)
			this.fail('invalid_grant')
		if (request.expiresAt <= new Date()) this.fail('expired_token')
		if (
			request.status === DeviceAuthorizationStatus.PENDING ||
			request.userId === null
		)
			this.fail('authorization_pending')

		const userId = request.userId
		const accessToken = generateApiToken()
		const expiresAt = new Date(Date.now() + API_TOKEN_TTL_MS)

		await this.prisma.$transaction(async tx => {
			// Умовне оновлення: два паралельні опитування не отримають двох токенів.
			const { count } = await tx.deviceAuthorization.updateMany({
				where: {
					id: request.id,
					status: DeviceAuthorizationStatus.APPROVED
				},
				data: { status: DeviceAuthorizationStatus.CONSUMED }
			})
			if (count === 0) this.fail('invalid_grant')

			await tx.apiToken.create({
				data: {
					userId,
					name: request.clientName,
					tokenHash: hashSecret(accessToken),
					expiresAt
				}
			})
		})

		this.logger.log(
			`Видано токен застосунку «${request.clientName}» користувачу ${userId}`
		)
		return { accessToken, tokenType: 'Bearer', expiresAt }
	}

	public async describe(userCodeInput: string): Promise<DeviceRequestInfo> {
		const request = await this.findActive(userCodeInput)
		return {
			userCode: request.userCode,
			clientName: request.clientName,
			status: request.status,
			createdAt: request.createdAt,
			expiresAt: request.expiresAt
		}
	}

	public async decide(
		userCodeInput: string,
		userId: string,
		approve: boolean
	): Promise<DeviceRequestInfo> {
		const request = await this.findActive(userCodeInput)
		if (request.status !== DeviceAuthorizationStatus.PENDING) {
			throw new BadRequestException('Цей запит уже розглянуто.')
		}

		const { count } = await this.prisma.deviceAuthorization.updateMany({
			where: {
				id: request.id,
				status: DeviceAuthorizationStatus.PENDING
			},
			data: {
				status: approve
					? DeviceAuthorizationStatus.APPROVED
					: DeviceAuthorizationStatus.DENIED,
				userId,
				decidedAt: new Date()
			}
		})
		if (count === 0)
			throw new BadRequestException('Цей запит уже розглянуто.')

		if (approve) {
			this.events.emit(NotificationEvents.SECURITY, {
				userId,
				kind: 'APP_ACCESS_GRANTED'
			} satisfies SecurityEvent)
		}

		return this.describe(request.userCode)
	}

	/** Лише сесія браузера може підтверджувати доступ — див. JSDoc класу. */
	public assertBrowserSession(sessionUserId: string | undefined): void {
		if (!sessionUserId) {
			throw new ForbiddenException(
				'Підтвердити доступ застосунку можна лише з браузера, увійшовши в MyKPEFK.'
			)
		}
	}

	private async findActive(userCodeInput: string) {
		const userCode = normalizeUserCode(userCodeInput)
		const request = userCode
			? await this.prisma.deviceAuthorization.findUnique({
					where: { userCode }
				})
			: null
		if (!request || request.expiresAt <= new Date()) {
			throw new NotFoundException(
				'Запит на доступ не знайдено або його строк минув. Запустіть вхід у застосунку ще раз.'
			)
		}
		return request
	}

	private async createWithUniqueUserCode(
		deviceCodeHash: string,
		clientName: string,
		expiresAt: Date
	): Promise<string> {
		for (let attempt = 0; ; attempt++) {
			const userCode = generateUserCode()
			try {
				await this.prisma.deviceAuthorization.create({
					data: { deviceCodeHash, userCode, clientName, expiresAt }
				})
				return userCode
			} catch (error) {
				// Збіг user_code (P2002) — рідкість; пробуємо інший код.
				const isCollision =
					error instanceof Prisma.PrismaClientKnownRequestError &&
					error.code === 'P2002'
				if (!isCollision || attempt >= 4) throw error
			}
		}
	}

	private fail(error: DeviceTokenError): never {
		throw new BadRequestException({
			statusCode: 400,
			error,
			message: DEVICE_TOKEN_ERRORS[error]
		})
	}
}
