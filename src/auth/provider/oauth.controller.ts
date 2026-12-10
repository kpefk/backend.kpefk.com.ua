import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Query,
	Req,
	Res,
	UseGuards
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
	ApiOperation,
	ApiParam,
	ApiProperty,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import { IsNotEmpty, IsString, MaxLength } from 'class-validator'
import type { Request, Response } from 'express'

import { UserEntity } from '@/user/entities/user.entity'
import { UserService } from '@/user/user.service'

import { Public } from '../decorators/public.decorator'
import { AuthProviderGuard } from '../guards/provider.guard'
import { regenerateSession } from '../session.util'
import { SecondFactorService } from '../two-factor-auth/second-factor.service'

import { oauthLoginRefusal } from './oauth-login.util'
import { createOAuthState, isValidOAuthState } from './oauth-state.util'
import { OAuthTwoFactorService } from './oauth-two-factor.service'
import { ProviderService } from './provider.service'

export class OAuthTwoFactorDto {
	@ApiProperty({
		description: 'Код з пошти або Authenticator',
		example: '123456'
	})
	@IsString()
	@IsNotEmpty({ message: 'Введіть код підтвердження.' })
	@MaxLength(16)
	code!: string
}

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
		private readonly configService: ConfigService,
		private readonly secondFactor: SecondFactorService,
		private readonly oauthTwoFactor: OAuthTwoFactorService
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

			// Правила спільні з мобільним входом (POST /auth/oauth/google/mobile):
			// акаунт має існувати і бути активним.
			const refusal = oauthLoginRefusal(user)
			if (refusal || !user) {
				return res.redirect(
					`${frontendUrl}/sign-in?error=${refusal ?? 'account_not_found'}`
				)
			}

			// Google — лише перший фактор: для акаунта з 2FA сесію видає
			// POST /auth/oauth/two-factor після вірного коду.
			const method = this.secondFactor.methodFor(user)
			if (method) {
				await this.oauthTwoFactor.start(req, user, method)
				return res.redirect(
					`${frontendUrl}/sign-in?two_factor=${method.toLowerCase()}`
				)
			}

			await regenerateSession(req, user.id)
			await this.userService.markLoggedIn(user)

			res.redirect(`${frontendUrl}/dashboard`)
		} catch {
			res.redirect(`${frontendUrl}/sign-in?error=oauth_failed`)
		}
	}

	/**
	 * Завершує вхід через Google для акаунта з 2FA кодом другого фактора.
	 * Працює лише в тій сесії, де щойно пройшов callback.
	 */
	@ApiOperation({ summary: 'Підтвердити вхід через Google кодом 2FA' })
	@ApiResponse({ status: 200, type: UserEntity })
	@ApiResponse({
		status: 401,
		description:
			'Хибний код або незавершений вхід прострочено (error: oauth_session_expired)'
	})
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	@HttpCode(HttpStatus.OK)
	@Post('two-factor')
	public completeTwoFactor(
		@Req() req: Request,
		@Body() dto: OAuthTwoFactorDto
	): Promise<{ user: UserEntity }> {
		return this.oauthTwoFactor.complete(req, dto.code.trim())
	}
}
