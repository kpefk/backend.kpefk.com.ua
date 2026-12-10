import {
	Injectable,
	InternalServerErrorException,
	Logger,
	UnauthorizedException
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import type { Request } from 'express'
import { OAuth2Client } from 'google-auth-library'

import { UserEntity } from '@/user/entities/user.entity'
import { UserService } from '@/user/user.service'

import { regenerateSession } from '../session.util'
import { SecondFactorService } from '../two-factor-auth/second-factor.service'

import { type OAuthLoginError, oauthLoginRefusal } from './oauth-login.util'

const REFUSAL_MESSAGES: Record<
	Exclude<OAuthLoginError, 'two_factor_required'>,
	string
> = {
	account_not_found:
		'Акаунт з цією поштою не знайдено. Зареєструйтесь через форму реєстрації.',
	account_inactive: 'Ваш акаунт деактивовано. Зверніться до адміністратора.'
}

/**
 * Вхід через Google у мобільному застосунку: клієнт отримує ID-токен
 * нативним Google Sign-In і надсилає його сюди (редирект-флоу вебу в
 * застосунку незручний і потребує deep-link callback).
 *
 * Токен перевіряється google-auth-library (підпис Google, `iss`, `exp`,
 * `aud`). Дозволені audience — веб-клієнт (`GOOGLE_CLIENT_ID`, його Android
 * передає як serverClientId) і мобільні клієнти з `GOOGLE_MOBILE_CLIENT_IDS`.
 * Далі — ті самі правила, що й у веб-callback (`oauthLoginRefusal`), і та
 * сама сесія (`regenerateSession`).
 *
 * Акаунт з 2FA: запит без `code` → 401 `two_factor_required` з полем
 * `method` (EMAIL — код уже надіслано на пошту); клієнт повторює запит із
 * тим самим ID-токеном і `code`.
 */
@Injectable()
export class GoogleMobileAuthService {
	private readonly logger = new Logger(GoogleMobileAuthService.name)
	private readonly client = new OAuth2Client()
	private readonly audiences: string[]

	public constructor(
		config: ConfigService,
		private readonly userService: UserService,
		private readonly secondFactor: SecondFactorService
	) {
		this.audiences = [
			config.getOrThrow<string>('GOOGLE_CLIENT_ID'),
			...(config.get<string>('GOOGLE_MOBILE_CLIENT_IDS') ?? '')
				.split(',')
				.map(id => id.trim())
				.filter(Boolean)
		]
	}

	public async signIn(
		req: Request,
		idToken: string,
		code?: string
	): Promise<{ user: UserEntity }> {
		const email = await this.verifiedEmail(idToken)

		const user = await this.userService.findByEmail(email).catch(() => null)
		const refusal = oauthLoginRefusal(user)
		if (refusal || !user) {
			const code = refusal ?? 'account_not_found'
			throw new UnauthorizedException({
				statusCode: 401,
				error: code,
				message: REFUSAL_MESSAGES[code]
			})
		}

		const method = this.secondFactor.methodFor(user)
		if (method) {
			if (!code) {
				throw new UnauthorizedException({
					statusCode: 401,
					error: 'two_factor_required',
					method,
					message: await this.secondFactor.challenge(user, method)
				})
			}
			await this.secondFactor.verify(user, method, code)
		}

		try {
			await regenerateSession(req, user.id)
		} catch {
			throw new InternalServerErrorException(
				'Не вдалося зберегти сесію. Спробуйте ще раз.'
			)
		}
		return {
			user: new UserEntity(await this.userService.markLoggedIn(user))
		}
	}

	/** Email з валідного ID-токена; лише підтверджена Google адреса. */
	private async verifiedEmail(idToken: string): Promise<string> {
		let email: string | undefined
		let emailVerified: boolean | undefined
		try {
			const ticket = await this.client.verifyIdToken({
				idToken,
				audience: this.audiences
			})
			const payload = ticket.getPayload()
			email = payload?.email
			emailVerified = payload?.email_verified
		} catch (error) {
			this.logger.warn(
				`Google ID-токен відхилено: ${error instanceof Error ? error.message : String(error)}`
			)
		}
		if (!email || emailVerified !== true) {
			throw new UnauthorizedException({
				statusCode: 401,
				error: 'oauth_failed',
				message: 'Не вдалося підтвердити вхід через Google.'
			})
		}
		return email
	}
}
