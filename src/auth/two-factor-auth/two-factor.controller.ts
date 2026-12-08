import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Post
} from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { IsString, MinLength } from 'class-validator'

import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'

import { TwoFactorSettingsService } from './two-factor-settings.service'

// ─── DTOs ─────────────────────────────────────────────────────────────────────

class VerifyCodeDto {
	@IsString()
	code!: string
}

class DisableEmailDto {
	@IsString()
	@MinLength(6)
	code!: string
}

// ─── Controller ───────────────────────────────────────────────────────────────

@ApiTags('Двофакторна автентифікація')
@Controller('auth/2fa')
export class TwoFactorController {
	public constructor(private readonly twoFactor: TwoFactorSettingsService) {}

	// ── Status ────────────────────────────────────────────────────────────────

	@Authorization()
	@HttpCode(HttpStatus.OK)
	@Get('status')
	@ApiOperation({ summary: 'Статус двофакторної автентифікації' })
	public status(@Authorized('id') userId: string) {
		return this.twoFactor.status(userId)
	}

	// ── TOTP setup ────────────────────────────────────────────────────────────

	@Authorization()
	@HttpCode(HttpStatus.OK)
	@Post('totp/setup')
	@ApiOperation({ summary: 'Ініціювати налаштування TOTP Authenticator' })
	public totpSetup(@Authorized('id') userId: string) {
		return this.twoFactor.startTotpSetup(userId)
	}

	@Authorization()
	@HttpCode(HttpStatus.OK)
	@Post('totp/verify-setup')
	@ApiOperation({ summary: 'Підтвердити TOTP і активувати метод' })
	public totpVerifySetup(
		@Authorized('id') userId: string,
		@Body() dto: VerifyCodeDto
	) {
		return this.twoFactor.confirmTotpSetup(userId, dto.code)
	}

	@Authorization()
	@HttpCode(HttpStatus.OK)
	@Post('totp/disable')
	@ApiOperation({ summary: 'Вимкнути TOTP (потрібен поточний код)' })
	public totpDisable(
		@Authorized('id') userId: string,
		@Body() dto: VerifyCodeDto
	) {
		return this.twoFactor.disableTotp(userId, dto.code)
	}

	// ── Email 2FA ─────────────────────────────────────────────────────────────

	@Authorization()
	@HttpCode(HttpStatus.OK)
	@Post('email/enable')
	@ApiOperation({ summary: 'Увімкнути 2FA через email' })
	public emailEnable(@Authorized('id') userId: string) {
		return this.twoFactor.enableEmail(userId)
	}

	@Authorization()
	@HttpCode(HttpStatus.OK)
	@Post('email/disable')
	@ApiOperation({
		summary: 'Вимкнути email 2FA (потрібен поточний код з email)'
	})
	public emailDisable(
		@Authorized('id') userId: string,
		@Body() dto: DisableEmailDto
	) {
		return this.twoFactor.disableEmail(userId, dto.code)
	}
}
