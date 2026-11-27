import {
	Controller,
	Get,
	Param,
	Query,
	Req,
	Res,
	UseGuards
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger'
import type { Request, Response } from 'express'

import { UserService } from '@/user/user.service'

import { Public } from '../decorators/public.decorator'
import { AuthProviderGuard } from '../guards/provider.guard'
import { regenerateSession } from '../session.util'
import { effectiveTwoFactorMethod } from '../two-factor-auth/two-factor-method.util'

import { createOAuthState, isValidOAuthState } from './oauth-state.util'
import { ProviderService } from './provider.service'

@ApiTags('OAuth')
@Controller('auth/oauth')
// Вхідна точка входу через провайдера — сесії тут ще немає за визначенням.
// Провайдера валідує AuthProviderGuard, а callback все одно вимагає валідний
// `code` від Google.
@Public()
export class OAuthController {
	public constructor(
		private readonly providerService: ProviderService,
		private readonly userService: UserService,
		private readonly configService: ConfigService
	) {}

	/**
	 * Перенаправляє на сторінку авторизації провайдера (Google тощо).
	 * Приклад: GET /auth/oauth/connect/google
	 *
	 * Генерує одноразовий `state`, зберігає його в сесії і передає провайдеру.
	 * Callback приймається лише з тим самим `state` — інакше зловмисник міг би
	 * підсунути жертві власний `code` і залогінити її у свій акаунт (login CSRF).
	 */
	@ApiOperation({ summary: 'Перенаправити на сторінку OAuth-авторизації' })
	@ApiParam({ name: 'provider', example: 'google' })
	@UseGuards(AuthProviderGuard)
	@Get('connect/:provider')
	public connect(
		@Param('provider') provider: string,
		@Req() req: Request,
		@Res() res: Response
	): void {
		const service = this.providerService.findByService(provider)!
		const state = createOAuthState()
		req.session.oauthState = state
		// Явне збереження до редіректу: інакше callback може прийти раніше,
		// ніж сесія зі `state` запишеться в Redis.
		req.session.save(error => {
			if (error) {
				const frontendUrl =
					this.configService.getOrThrow<string>('ALLOWED_ORIGIN')
				res.redirect(`${frontendUrl}/sign-in?error=oauth_failed`)
				return
			}
			res.redirect(service.getAuthUrl(state))
		})
	}

	/**
	 * Callback від провайдера після успішної авторизації.
	 * Обмінює code на профіль, знаходить юзера, зберігає сесію,
	 * перенаправляє на frontend.
	 */
	@ApiOperation({ summary: 'Обробити callback від OAuth-провайдера' })
	@ApiParam({ name: 'provider', example: 'google' })
	@UseGuards(AuthProviderGuard)
	@Get('callback/:provider')
	public async callback(
		@Param('provider') provider: string,
		@Query('code') code: string,
		@Query('state') state: string | undefined,
		@Req() req: Request,
		@Res() res: Response
	): Promise<void> {
		const frontendUrl =
			this.configService.getOrThrow<string>('ALLOWED_ORIGIN')

		// `state` одноразовий: прибираємо з сесії до будь-яких перевірок,
		// щоб його не можна було використати повторно.
		const expectedState = req.session.oauthState
		delete req.session.oauthState
		if (!isValidOAuthState(expectedState, state)) {
			return res.redirect(`${frontendUrl}/sign-in?error=oauth_failed`)
		}

		try {
			const service = this.providerService.findByService(provider)!
			const userInfo = await service.findUserByCode(code)

			const user = await this.userService
				.findByEmail(userInfo.email)
				.catch(() => null)

			if (!user) {
				// Акаунт з таким email не знайдено — реєстрація тільки через форму
				return res.redirect(
					`${frontendUrl}/sign-in?error=account_not_found`
				)
			}

			if (!user.isActive) {
				return res.redirect(
					`${frontendUrl}/sign-in?error=account_inactive`
				)
			}

			// Google підтверджує лише володіння поштою, а не другий фактор.
			// Сесію за OAuth для акаунтів з 2FA не видаємо — вхід за паролем
			// і кодом (AuthService.login), інакше 2FA обходився б цим маршрутом.
			if (effectiveTwoFactorMethod(user) !== 'NONE') {
				return res.redirect(
					`${frontendUrl}/sign-in?error=two_factor_required`
				)
			}

			await regenerateSession(req, user.id)

			res.redirect(`${frontendUrl}/dashboard`)
		} catch {
			res.redirect(`${frontendUrl}/sign-in?error=oauth_failed`)
		}
	}
}
