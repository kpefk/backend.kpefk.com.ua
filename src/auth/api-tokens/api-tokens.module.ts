import { Module } from '@nestjs/common'

import { UserModule } from '@/user/user.module'

import {
	ApiTokensController,
	DeviceAuthorizationController
} from './api-tokens.controller'
import { ApiTokensService } from './api-tokens.service'
import { DeviceAuthorizationService } from './device-authorization.service'

/** Токени застосунків (MCP) і їх видача через підтвердження в браузері. */
@Module({
	imports: [UserModule],
	controllers: [DeviceAuthorizationController, ApiTokensController],
	providers: [ApiTokensService, DeviceAuthorizationService]
})
export class ApiTokensModule {}
