import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { createPublicKey, verify, type webcrypto } from 'node:crypto'

/** Заголовок, у якому мобільний клієнт надсилає токен Firebase App Check. */
export const APP_CHECK_HEADER = 'x-firebase-appcheck'

const JWKS_URL = 'https://firebaseappcheck.googleapis.com/v1/jwks'
/** Google радить кешувати JWKS не довше ніж на 6 годин. */
const DEFAULT_JWKS_TTL_MS = 6 * 60 * 60 * 1000
/** Не частіше одного позапланового перезавантаження JWKS (невідомий kid). */
const JWKS_REFRESH_COOLDOWN_MS = 60 * 1000
const CLOCK_SKEW_S = 30
const MAX_TOKEN_LENGTH = 8192

interface Jwk extends webcrypto.JsonWebKey {
	kid?: string
}

interface JwtHeader {
	alg?: string
	typ?: string
	kid?: string
}

interface AppCheckClaims {
	iss?: string
	aud?: string | string[]
	sub?: string
	exp?: number
	iat?: number
}

/**
 * Перевіряє, що запит прийшов від справжнього збірного застосунку MyKPEFK
 * (Firebase App Check: Play Integrity на Android, App Attest/DeviceCheck на iOS).
 *
 * Навіщо: публічні форми (`/auth/login`, відновлення пароля) захищені
 * reCAPTCHA, якої в мобільному застосунку немає. Валідний App Check токен —
 * це мобільна заміна reCAPTCHA; без токена (або з невалідним) запит іде
 * звичайною reCAPTCHA-перевіркою, тож веб не змінюється, а підробка заголовка
 * нічого не дає.
 *
 * Токен — JWT RS256, перевіряється за документацією Firebase
 * («Verify App Check tokens using a JWT library»): підпис ключем із JWKS,
 * `iss`/`aud` прив'язані до номера проєкту, `sub` — дозволений App ID.
 * Без firebase-admin: лише `node:crypto` і публічний JWKS.
 *
 * Не задані `FIREBASE_PROJECT_NUMBER`/`FIREBASE_APP_CHECK_APP_IDS` → перевірка
 * вимкнена, будь-який токен відхиляється.
 *
 * Обмеження: токени не одноразові (replay в межах їх TTL, типово 1 год)
 * — ризик обмежений throttler'ом на цих маршрутах.
 */
@Injectable()
export class AppCheckVerifier {
	private readonly logger = new Logger(AppCheckVerifier.name)
	private readonly projectNumber: string | undefined
	private readonly appIds: ReadonlySet<string>

	private jwks = new Map<string, Jwk>()
	private jwksExpiresAt = 0
	private lastForcedRefreshAt = 0
	private jwksInFlight: Promise<void> | null = null

	public constructor(config: ConfigService) {
		this.projectNumber = config.get<string>('FIREBASE_PROJECT_NUMBER')
		this.appIds = new Set(
			(config.get<string>('FIREBASE_APP_CHECK_APP_IDS') ?? '')
				.split(',')
				.map(id => id.trim())
				.filter(Boolean)
		)
	}

	public get enabled(): boolean {
		return Boolean(this.projectNumber) && this.appIds.size > 0
	}

	/**
	 * `true`, якщо запит містить валідний App Check токен.
	 * Приймає `unknown`, бо так типізовано `skipIf` у @nestlab/google-recaptcha.
	 */
	public async isAttested(request: unknown): Promise<boolean> {
		const token = readAppCheckHeader(request)
		if (!token || !this.enabled) return false
		return this.verifyToken(token)
	}

	public async verifyToken(token: string): Promise<boolean> {
		try {
			return await this.verifyOrThrow(token)
		} catch (error) {
			this.logger.warn(
				`App Check токен відхилено: ${error instanceof Error ? error.message : String(error)}`
			)
			return false
		}
	}

	private async verifyOrThrow(token: string): Promise<true> {
		if (token.length > MAX_TOKEN_LENGTH) throw new Error('завеликий токен')

		const parts = token.split('.')
		if (parts.length !== 3) throw new Error('некоректний формат JWT')
		const [encodedHeader, encodedPayload, encodedSignature] = parts

		const header = decodeJson<JwtHeader>(encodedHeader)
		if (header.alg !== 'RS256') throw new Error(`alg ${header.alg}`)
		if (header.typ !== 'JWT') throw new Error(`typ ${header.typ}`)
		if (!header.kid) throw new Error('немає kid')

		const jwk = await this.getKey(header.kid)
		if (!jwk) throw new Error(`невідомий kid ${header.kid}`)

		const signatureValid = verify(
			'RSA-SHA256',
			Buffer.from(`${encodedHeader}.${encodedPayload}`),
			createPublicKey({ key: jwk, format: 'jwk' }),
			Buffer.from(encodedSignature, 'base64url')
		)
		if (!signatureValid) throw new Error('невалідний підпис')

		const claims = decodeJson<AppCheckClaims>(encodedPayload)
		const now = Math.floor(Date.now() / 1000)
		const issuer = `https://firebaseappcheck.googleapis.com/${this.projectNumber}`
		const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]

		if (claims.iss !== issuer) throw new Error('чужий iss')
		if (!audience.includes(`projects/${this.projectNumber}`)) {
			throw new Error('чужий aud')
		}
		if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S < now) {
			throw new Error('прострочений')
		}
		if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_S > now) {
			throw new Error('iat у майбутньому')
		}
		if (!claims.sub || !this.appIds.has(claims.sub)) {
			throw new Error(`недозволений App ID ${claims.sub}`)
		}
		return true
	}

	private async getKey(kid: string): Promise<Jwk | undefined> {
		if (Date.now() >= this.jwksExpiresAt) await this.refreshJwks()

		let key = this.jwks.get(kid)
		// Ротація ключів: невідомий kid → одне позапланове оновлення.
		if (
			!key &&
			Date.now() - this.lastForcedRefreshAt > JWKS_REFRESH_COOLDOWN_MS
		) {
			this.lastForcedRefreshAt = Date.now()
			await this.refreshJwks()
			key = this.jwks.get(kid)
		}
		return key
	}

	private refreshJwks(): Promise<void> {
		this.jwksInFlight ??= this.loadJwks().finally(() => {
			this.jwksInFlight = null
		})
		return this.jwksInFlight
	}

	private async loadJwks(): Promise<void> {
		const { keys, maxAgeMs } = await this.fetchJwks()
		const entries: Array<[string, Jwk]> = []
		for (const key of keys) {
			if (key.kty === 'RSA' && typeof key.kid === 'string') {
				entries.push([key.kid, key])
			}
		}
		this.jwks = new Map(entries)
		this.jwksExpiresAt =
			Date.now() + Math.min(maxAgeMs, DEFAULT_JWKS_TTL_MS)
	}

	/** Окремий метод — щоб у тестах підставити JWKS без мережі. */
	protected async fetchJwks(): Promise<{ keys: Jwk[]; maxAgeMs: number }> {
		const response = await fetch(JWKS_URL, {
			signal: AbortSignal.timeout(5000)
		})
		if (!response.ok) throw new Error(`JWKS HTTP ${response.status}`)
		const body = (await response.json()) as { keys?: Jwk[] }
		const maxAge = /max-age=(\d+)/.exec(
			response.headers.get('cache-control') ?? ''
		)
		return {
			keys: body.keys ?? [],
			maxAgeMs: maxAge ? Number(maxAge[1]) * 1000 : DEFAULT_JWKS_TTL_MS
		}
	}
}

function readAppCheckHeader(request: unknown): string | undefined {
	if (typeof request !== 'object' || request === null) return undefined
	const headers: unknown = Reflect.get(request, 'headers')
	if (typeof headers !== 'object' || headers === null) return undefined
	const raw: unknown = Reflect.get(headers, APP_CHECK_HEADER)
	const value: unknown = Array.isArray(raw) ? raw[0] : raw
	return typeof value === 'string' && value.length > 0 ? value : undefined
}

function decodeJson<T>(segment: string): T {
	const value: unknown = JSON.parse(
		Buffer.from(segment, 'base64url').toString('utf8')
	)
	if (typeof value !== 'object' || value === null) {
		throw new Error('некоректний JSON у JWT')
	}
	return value as T
}
