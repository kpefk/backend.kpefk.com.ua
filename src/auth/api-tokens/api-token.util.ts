import { createHash, randomBytes, randomInt } from 'crypto'

/** Префікс токена: видно в логах і конфігах, що це токен MyKPEFK, а не cookie. */
export const API_TOKEN_PREFIX = 'mkp_'

/** Строк дії токена застосунку. Після нього застосунок знову просить доступ. */
export const API_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** Скільки живе запит на доступ, поки користувач його не підтвердив. */
export const DEVICE_CODE_TTL_MS = 10 * 60 * 1000

/** Мінімальна пауза між опитуваннями POST /auth/device/token (RFC 8628 interval). */
export const DEVICE_POLL_INTERVAL_S = 5

/**
 * Без голосних (не складаються слова) і без схожих символів (0/O, 1/I) —
 * як радить RFC 8628 §6.1 для коду, який людина звіряє очима.
 */
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'

/** SHA-256 у hex: у БД лежить лише хеш, сирі токен і device_code — у застосунку. */
export function hashSecret(secret: string): string {
	return createHash('sha256').update(secret, 'utf8').digest('hex')
}

export function generateApiToken(): string {
	return API_TOKEN_PREFIX + randomBytes(32).toString('base64url')
}

export function generateDeviceCode(): string {
	return randomBytes(32).toString('base64url')
}

/** Код для людини: `XXXX-XXXX` (20^8 ≈ 2,6·10¹⁰ варіантів). */
export function generateUserCode(): string {
	let raw = ''
	for (let i = 0; i < 8; i++) {
		raw += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)]
	}
	return `${raw.slice(0, 4)}-${raw.slice(4)}`
}

/**
 * Нормалізує введений користувачем код: регістр, пробіли, пропущений дефіс.
 * Повертає null, якщо це точно не код — щоб не ходити з ним у БД.
 */
export function normalizeUserCode(input: string): string | null {
	const raw = input.toUpperCase().replace(/[^A-Z]/g, '')
	if (raw.length !== 8) return null
	for (const ch of raw) if (!USER_CODE_ALPHABET.includes(ch)) return null
	return `${raw.slice(0, 4)}-${raw.slice(4)}`
}

/** `Authorization: Bearer mkp_…` → токен або null (інші схеми не наші). */
export function extractBearerToken(header: string | undefined): string | null {
	if (!header) return null
	const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
	const token = match?.[1]
	return token?.startsWith(API_TOKEN_PREFIX) ? token : null
}
