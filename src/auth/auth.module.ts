import { Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { GoogleRecaptchaModule } from '@nestlab/google-recaptcha'

import { getRecaptchaConfig } from '@/config/recaptcha.config'
import { EdboModule } from '@/edbo/core/edbo.module'
import { MailService } from '@/libs/mail/mail.service'
import { UserService } from '@/user/user.service'

import { ApiTokensModule } from './api-tokens/api-tokens.module'
import { AppCheckModule } from './app-check/app-check.module'
import { AppCheckVerifier } from './app-check/app-check.verifier'
import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'
import { PasswordRecoveryModule } from './password-recovery/password-recovery.module'
import { TotpService } from './two-factor-auth/totp.service'
import { TwoFactorAuthService } from './two-factor-auth/two-factor-auth.service'
import { TwoFactorSettingsService } from './two-factor-auth/two-factor-settings.service'
import { TwoFactorController } from './two-factor-auth/two-factor.controller'

@Module({
	imports: [
		GoogleRecaptchaModule.forRootAsync({
			imports: [ConfigModule, AppCheckModule],
			useFactory: getRecaptchaConfig,
			inject: [ConfigService, AppCheckVerifier]
		}),
		PasswordRecoveryModule,
		ApiTokensModule,
		EdboModule
	],
	controllers: [AuthController, TwoFactorController],
	providers: [
		AuthService,
		UserService,
		MailService,
		TwoFactorAuthService,
		TwoFactorSettingsService,
		TotpService
	],
	exports: [AuthService]
})
export class AuthModule {}
