import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { type App, cert, deleteApp, initializeApp } from 'firebase-admin/app'
import {
	getMessaging,
	type Messaging,
	type TokenMessage
} from 'firebase-admin/messaging'

import {
	type PushMessage,
	type PushSendResult,
	PushService
} from './push.service'

/** Окремий іменований App, щоб не конфліктувати з можливим default-App. */
const FIREBASE_APP_NAME = 'mykpefk-push'

/** Токен більше не належить застосунку — видаляємо. */
const INVALID_TOKEN_CODES: ReadonlySet<string> = new Set([
	'messaging/registration-token-not-registered',
	'messaging/invalid-registration-token'
])

/** Тимчасові збої FCM — варто повторити пізніше. */
const RETRYABLE_CODES: ReadonlySet<string> = new Set([
	'messaging/internal-error',
	'messaging/server-unavailable',
	'messaging/unavailable',
	'messaging/message-rate-exceeded',
	'messaging/device-message-rate-exceeded'
])

/** FCM приймає до 500 повідомлень у sendEach. */
const FCM_BATCH_LIMIT = 500

/**
 * Push через Firebase Cloud Messaging (firebase-admin, HTTP v1).
 *
 * Облікові дані — сервісний акаунт Firebase-проєкту з env
 * (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`).
 * Не задано — сервіс вимкнений: один раз пише попередження і далі мовчки
 * нічого не надсилає. In-app сповіщення працюють і без push.
 */
@Injectable()
export class FcmPushService extends PushService implements OnModuleDestroy {
	private readonly logger = new Logger(FcmPushService.name)
	private app: App | null = null
	private messaging: Messaging | null = null
	private initialized = false

	public constructor(private readonly config: ConfigService) {
		super()
	}

	public get enabled(): boolean {
		return this.getMessaging() !== null
	}

	public async send(message: PushMessage): Promise<PushSendResult> {
		const messaging = this.getMessaging()
		const result: PushSendResult = {
			invalidTokens: [],
			retryableTokens: []
		}
		if (!messaging || message.tokens.length === 0) return result

		for (let i = 0; i < message.tokens.length; i += FCM_BATCH_LIMIT) {
			const tokens = message.tokens.slice(i, i + FCM_BATCH_LIMIT)
			const response = await messaging.sendEach(
				tokens.map(token => this.buildMessage(token, message))
			)
			response.responses.forEach((r, idx) => {
				if (r.success || !r.error) return
				const token = tokens[idx]
				if (INVALID_TOKEN_CODES.has(r.error.code)) {
					result.invalidTokens.push(token)
				} else if (RETRYABLE_CODES.has(r.error.code)) {
					result.retryableTokens.push(token)
				} else {
					this.logger.warn(`FCM відхилив push: ${r.error.code}`)
				}
			})
		}
		return result
	}

	public async onModuleDestroy(): Promise<void> {
		if (this.app) await deleteApp(this.app)
	}

	private buildMessage(token: string, m: PushMessage): TokenMessage {
		const collapseKey = m.collapseKey ?? undefined
		return {
			token,
			notification: { title: m.title, body: m.body },
			data: m.data,
			android: {
				priority: m.priority === 'high' ? 'high' : 'normal',
				collapseKey,
				notification: { tag: collapseKey }
			},
			apns: {
				headers: {
					'apns-priority': m.priority === 'high' ? '10' : '5',
					...(collapseKey
						? { 'apns-collapse-id': collapseKey.slice(0, 64) }
						: {})
				},
				payload: { aps: { sound: 'default' } }
			}
		}
	}

	/** Лінива ініціалізація: помилка конфігурації не валить застосунок. */
	private getMessaging(): Messaging | null {
		if (this.initialized) return this.messaging
		this.initialized = true

		const projectId = this.config.get<string>('FIREBASE_PROJECT_ID')
		const clientEmail = this.config.get<string>('FIREBASE_CLIENT_EMAIL')
		const privateKey = this.config.get<string>('FIREBASE_PRIVATE_KEY')
		if (!projectId || !clientEmail || !privateKey) {
			this.logger.warn(
				'FCM не налаштовано (FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY) — push вимкнено, працюють лише in-app сповіщення'
			)
			return null
		}

		try {
			this.app = initializeApp(
				{
					credential: cert({
						projectId,
						clientEmail,
						// У .env ключ зберігається в один рядок з літеральними \n.
						privateKey: privateKey.replace(/\\n/g, '\n')
					}),
					projectId
				},
				FIREBASE_APP_NAME
			)
			this.messaging = getMessaging(this.app)
		} catch (error) {
			this.logger.error(
				`Не вдалося ініціалізувати FCM — push вимкнено: ${error instanceof Error ? error.message : String(error)}`
			)
			this.messaging = null
		}
		return this.messaging
	}
}
