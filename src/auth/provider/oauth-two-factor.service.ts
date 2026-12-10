import { Injectable, UnauthorizedException } from '@nestjs/common'
import type { User } from '@prisma/client'
import type { Request } from 'express'

import { UserEntity } from '@/user/entities/user.entity'
import { UserService } from '@/user/user.service'

import { regenerateSession } from '../session.util'
import {
	type SecondFactorMethod,
	SecondFactorService
} from '../two-factor-auth/second-factor.service'

import {
	oauthLoginRefusal,
	PENDING_OAUTH_LOGIN_MAX_ATTEMPTS,
	PENDING_OAUTH_LOGIN_TTL_MS
} from './oauth-login.util'

const PENDING_EXPIRED_MESSAGE =
	'Час на підтвердження входу минув. Увійдіть через Google ще раз.'

function saveSession(req: Request): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		req.session.save(error => {
			if (error) {
				reject(
					error instanceof Error ? error : new Error(String(error))
				)
				return
			}
			resolve()
		})
	})
}

/**
 * Вхід через Google для акаунтів з 2FA (веб-редирект-флоу).
 *
 * Callback не видає сесію, а запам'ятовує в ще не автентифікованій сесії
 * `pendingOAuthLogin`; сесію з `userId` видає лише `complete` після вірного
 * коду — з regenerate, тож проміжний ідентифікатор сесії не переживає вхід.
 */
@Injectable()
export class OAuthTwoFactorService {
	public constructor(
		private readonly userService: UserService,
		private readonly secondFactor: SecondFactorService
	) {}

	/** Надсилає/запитує код і зберігає незавершений вхід у сесії. */
	public async start(
		req: Request,
		user: User,
		method: SecondFactorMethod
	): Promise<void> {
		await this.secondFactor.challenge(user, method)
		req.session.pendingOAuthLogin = {
			userId: user.id,
			method,
			expiresAt: Date.now() + PENDING_OAUTH_LOGIN_TTL_MS,
			failedAttempts: 0
		}
		await saveSession(req)
	}

	/**
	 * Завершує вхід кодом другого фактора.
	 * @throws UnauthorizedException (`error: oauth_session_expired`), якщо
	 *         незавершеного входу немає, він прострочений або вичерпано спроби.
	 */
	public async complete(
		req: Request,
		code: string
	): Promise<{ user: UserEntity }> {
		const pending = req.session.pendingOAuthLogin
		if (!pending || pending.expiresAt < Date.now()) {
			await this.cancel(req)
			throw this.expired()
		}

		const user = await this.userService
			.findById(pending.userId)
			.catch(() => null)
		if (!user || oauthLoginRefusal(user)) {
			await this.cancel(req)
			throw this.expired()
		}

		// 2FA могли вимкнути, поки чекали на код: тоді вистачає Google.
		const method = this.secondFactor.methodFor(user)
		if (method) {
			try {
				await this.secondFactor.verify(user, method, code)
			} catch (error) {
				pending.failedAttempts += 1
				if (
					pending.failedAttempts >= PENDING_OAUTH_LOGIN_MAX_ATTEMPTS
				) {
					await this.cancel(req)
					throw new UnauthorizedException({
						statusCode: 401,
						error: 'oauth_session_expired',
						message:
							'Забагато невдалих спроб. Увійдіть через Google ще раз.'
					})
				}
				await saveSession(req)
				throw error
			}
		}

		await regenerateSession(req, user.id)
		return {
			user: new UserEntity(await this.userService.markLoggedIn(user))
		}
	}

	private async cancel(req: Request): Promise<void> {
		if (!req.session.pendingOAuthLogin) return
		delete req.session.pendingOAuthLogin
		await saveSession(req)
	}

	private expired(): UnauthorizedException {
		return new UnauthorizedException({
			statusCode: 401,
			error: 'oauth_session_expired',
			message: PENDING_EXPIRED_MESSAGE
		})
	}
}
