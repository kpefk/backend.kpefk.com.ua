import {
	Body,
	Controller,
	HttpCode,
	HttpStatus,
	Post,
	Req
} from '@nestjs/common'
import {
	ApiOperation,
	ApiProperty,
	ApiPropertyOptional,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import { IsJWT, IsOptional, IsString, MaxLength } from 'class-validator'
import type { Request } from 'express'

import { UserEntity } from '@/user/entities/user.entity'

import { Public } from '../decorators/public.decorator'

import { GoogleMobileAuthService } from './google-mobile-auth.service'

export class GoogleMobileSignInDto {
	@ApiProperty({ description: 'Google ID token з нативного Google Sign-In' })
	@IsJWT()
	@MaxLength(8192)
	idToken!: string

	@ApiPropertyOptional({
		description:
			'Код 2FA (пошта або Authenticator) — після відповіді two_factor_required',
		example: '123456'
	})
	@IsOptional()
	@IsString()
	@MaxLength(16)
	code?: string
}

@ApiTags('OAuth')
@Controller('auth/oauth/google')
export class MobileOAuthController {
	public constructor(
		private readonly googleMobile: GoogleMobileAuthService
	) {}

	/**
	 * Вхід через Google з мобільного застосунку за ID-токеном.
	 * Сесію ще не видано — тому публічний; захист — підпис Google на токені
	 * і той самий ліміт запитів, що й на інших маршрутах входу.
	 */
	@ApiOperation({
		summary: 'Вхід через Google (мобільний застосунок, ID token)',
		description:
			'Правила як у веб-OAuth: акаунт має існувати і бути активним. ' +
			'Відмова — 401 з полем error: account_not_found | account_inactive | ' +
			'oauth_failed. Для акаунта з 2FA без code — 401 two_factor_required ' +
			'з полем method (EMAIL | TOTP); повторіть запит із тим самим idToken і code.'
	})
	@ApiResponse({ status: 200, type: UserEntity })
	@ApiResponse({ status: 401, description: 'Відмова (див. error)' })
	@Public()
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	@HttpCode(HttpStatus.OK)
	@Post('mobile')
	public signIn(
		@Req() req: Request,
		@Body() dto: GoogleMobileSignInDto
	): Promise<{ user: UserEntity }> {
		return this.googleMobile.signIn(req, dto.idToken, dto.code?.trim())
	}
}
