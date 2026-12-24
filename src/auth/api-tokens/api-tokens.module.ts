import { Module } from '@nestjs/common'
import { DiscoveryModule } from '@nestjs/core'

import { UserModule } from '@/user/user.module'

import { ApiKeyCatalogService } from './api-key-catalog.service'
import {
	ApiTokensController,
	DeviceAuthorizationController
} from './api-tokens.controller'
import { ApiTokensService } from './api-tokens.service'
import { DeviceAuthorizationService } from './device-authorization.service'

/**
 * Персональні API-ключі з вибраними правами і токени застосунків (MCP), які
 * видаються через підтвердження в браузері.
 */
@Module({
	imports: [UserModule, DiscoveryModule],
	controllers: [DeviceAuthorizationController, ApiTokensController],
	providers: [
		ApiTokensService,
		ApiKeyCatalogService,
		DeviceAuthorizationService
	]
})
export class ApiTokensModule {}
