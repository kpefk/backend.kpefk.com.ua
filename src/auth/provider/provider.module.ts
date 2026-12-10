import { DynamicModule, Module } from '@nestjs/common'

import { MailService } from '@/libs/mail/mail.service'
import { UserModule } from '@/user/user.module'

import { SecondFactorService } from '../two-factor-auth/second-factor.service'
import { TotpService } from '../two-factor-auth/totp.service'
import { TwoFactorAuthService } from '../two-factor-auth/two-factor-auth.service'

import { GoogleMobileAuthService } from './google-mobile-auth.service'
import { MobileOAuthController } from './mobile-oauth.controller'
import { OAuthTwoFactorService } from './oauth-two-factor.service'
import { OAuthController } from './oauth.controller'
import {
	ProviderOptionsSymbol,
	TypeAsyncOptions,
	TypeOptions
} from './provider.constants'
import { ProviderService } from './provider.service'

/** Другий фактор для входу через Google акаунтів з 2FA. */
const SECOND_FACTOR_PROVIDERS = [
	MailService,
	TwoFactorAuthService,
	TotpService,
	SecondFactorService,
	OAuthTwoFactorService
]

/**
 * Module for managing OAuth providers.
 */
@Module({})
export class ProviderModule {
	public static register(options: TypeOptions): DynamicModule {
		return {
			module: ProviderModule,
			imports: [UserModule],
			controllers: [OAuthController, MobileOAuthController],
			providers: [
				{ useValue: options, provide: ProviderOptionsSymbol },
				ProviderService,
				GoogleMobileAuthService,
				...SECOND_FACTOR_PROVIDERS
			],
			exports: [ProviderService]
		}
	}

	public static registerAsync(options: TypeAsyncOptions): DynamicModule {
		return {
			module: ProviderModule,
			imports: [...(options.imports ?? []), UserModule],
			controllers: [OAuthController, MobileOAuthController],
			providers: [
				{
					useFactory: options.useFactory,
					provide: ProviderOptionsSymbol,
					inject: options.inject
				},
				ProviderService,
				GoogleMobileAuthService,
				...SECOND_FACTOR_PROVIDERS
			],
			exports: [ProviderService]
		}
	}
}
