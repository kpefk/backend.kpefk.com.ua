import type { PushPriority } from '../notification-rules'

export interface PushMessage {
	tokens: string[]
	title: string
	body: string
	/** FCM data-payload: лише рядкові значення. */
	data: Record<string, string>
	priority: PushPriority
	/** Однаковий ключ — новий push замінює попередній у шторці. */
	collapseKey: string | null
}

export interface PushSendResult {
	/** Токени, які провайдер визнав недійсними — їх треба видалити. */
	invalidTokens: string[]
	/** Тимчасові збої — варто повторити. */
	retryableTokens: string[]
}

/**
 * Абстракція доставки push. Реалізація за замовчуванням — FCM
 * (`FcmPushService`); у тестах підміняється фейком.
 */
export abstract class PushService {
	/** false — провайдер не налаштований, надсилання — no-op. */
	public abstract get enabled(): boolean

	public abstract send(message: PushMessage): Promise<PushSendResult>
}
