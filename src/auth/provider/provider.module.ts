import { DynamicModule, Module } from '@nestjs/common'

import { UserModule } from '@/user/user.module'

import { GoogleMobileAuthService } from './google-mobile-auth.service'
import { MobileOAuthController } from './mobile-oauth.controller'
import { OAuthController } from './oauth.controller'
import {
	ProviderOptionsSymbol,
	TypeAsyncOptions,
	TypeOptions
} from './provider.constants'
import { ProviderService } from './provider.service'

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
				GoogleMobileAuthService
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
				GoogleMobileAuthService
			],
			exports: [ProviderService]
		}
	}
}
