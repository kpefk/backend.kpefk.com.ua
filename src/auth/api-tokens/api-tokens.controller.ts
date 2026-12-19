import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	ParseUUIDPipe,
	Post,
	Req
} from '@nestjs/common'
import {
	ApiBearerAuth,
	ApiOperation,
	ApiParam,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import { UserRole } from '@prisma/client'
import type { Request } from 'express'

import { Authorization } from '../decorators/auth.decorator'
import { Authorized } from '../decorators/authorized.decorator'
import { Public } from '../decorators/public.decorator'

import { ApiTokensService, type ApiTokenSummary } from './api-tokens.service'
import {
	DeviceAuthorizationService,
	type DeviceCodeResponse,
	type DeviceRequestInfo,
	type DeviceTokenResponse
} from './device-authorization.service'
import {
	DeviceCodeRequestDto,
	DeviceTokenRequestDto
} from './dto/device-authorization.dto'

/**
 * Ролі, яким дозволено підключати застосунки. Студентам MCP-інструменти
 * не потрібні, а кожен зайвий власник токена — зайва ціль для фішингу кодом.
 */
const APP_ACCESS_ROLES: UserRole[] = [
	UserRole.TEACHER,
	UserRole.SCHEDULE_DISPATCHER,
	UserRole.HEAD_OF_DEPARTMENT,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
]

@ApiTags('Доступ застосунків')
@Controller('auth/device')
export class DeviceAuthorizationController {
	public constructor(private readonly devices: DeviceAuthorizationService) {}

	// Публічний свідомо: застосунок ще не має ні сесії, ні токена — саме їх він
	// і просить. Секрету тут не видаємо: токен з'явиться лише після підтвердження
	// користувачем у браузері.
	@ApiOperation({ summary: 'Запит застосунку на доступ (RFC 8628)' })
	@ApiResponse({
		status: 201,
		description: 'device_code, user_code і посилання'
	})
	@Public()
	@Throttle({ default: { limit: 10, ttl: 60000 } })
	@Post('code')
	public requestCode(
		@Body() dto: DeviceCodeRequestDto
	): Promise<DeviceCodeResponse> {
		return this.devices.requestCode(dto.clientName)
	}

	// Публічний свідомо: застосунок опитує цей маршрут, доки користувач не
	// підтвердить запит. Доступ дає лише секретний device_code (256 біт).
	@ApiOperation({ summary: 'Обмін підтвердженого device_code на токен' })
	@ApiResponse({
		status: 200,
		description: 'Токен доступу (показується один раз)'
	})
	@ApiResponse({
		status: 400,
		description:
			'error: authorization_pending | access_denied | expired_token | invalid_grant'
	})
	@Public()
	@HttpCode(HttpStatus.OK)
	@Post('token')
	public exchange(
		@Body() dto: DeviceTokenRequestDto
	): Promise<DeviceTokenResponse> {
		return this.devices.exchange(dto.deviceCode)
	}

	@ApiOperation({
		summary: 'Що за застосунок просить доступ (для сторінки підтвердження)'
	})
	@ApiParam({ name: 'userCode', example: 'BCDF-GHJK' })
	@ApiBearerAuth('access-token')
	@Authorization(...APP_ACCESS_ROLES)
	@Get('requests/:userCode')
	public describe(
		@Param('userCode') userCode: string
	): Promise<DeviceRequestInfo> {
		return this.devices.describe(userCode)
	}

	@ApiOperation({ summary: 'Дозволити застосунку доступ від свого імені' })
	@ApiParam({ name: 'userCode', example: 'BCDF-GHJK' })
	@ApiBearerAuth('access-token')
	@Authorization(...APP_ACCESS_ROLES)
	@HttpCode(HttpStatus.OK)
	@Post('requests/:userCode/approve')
	public approve(
		@Req() req: Request,
		@Param('userCode') userCode: string,
		@Authorized('id') userId: string
	): Promise<DeviceRequestInfo> {
		this.devices.assertBrowserSession(req.session.userId)
		return this.devices.decide(userCode, userId, true)
	}

	@ApiOperation({ summary: 'Відхилити запит застосунку' })
	@ApiParam({ name: 'userCode', example: 'BCDF-GHJK' })
	@ApiBearerAuth('access-token')
	@Authorization(...APP_ACCESS_ROLES)
	@HttpCode(HttpStatus.OK)
	@Post('requests/:userCode/deny')
	public deny(
		@Req() req: Request,
		@Param('userCode') userCode: string,
		@Authorized('id') userId: string
	): Promise<DeviceRequestInfo> {
		this.devices.assertBrowserSession(req.session.userId)
		return this.devices.decide(userCode, userId, false)
	}
}

@ApiTags('Доступ застосунків')
@ApiBearerAuth('access-token')
@Controller('auth/api-tokens')
@Authorization()
export class ApiTokensController {
	public constructor(private readonly tokens: ApiTokensService) {}

	@ApiOperation({ summary: 'Чинні токени застосунків поточного користувача' })
	@Get()
	public list(@Authorized('id') userId: string): Promise<ApiTokenSummary[]> {
		return this.tokens.listActive(userId)
	}

	@ApiOperation({ summary: 'Відкликати токен застосунку' })
	@ApiParam({ name: 'id', description: 'UUID токена' })
	@ApiResponse({ status: 204, description: 'Відкликано' })
	@ApiResponse({ status: 404, description: 'Токен не знайдено' })
	@HttpCode(HttpStatus.NO_CONTENT)
	@Delete(':id')
	public revoke(
		@Authorized('id') userId: string,
		@Param('id', ParseUUIDPipe) id: string
	): Promise<void> {
		return this.tokens.revoke(userId, id)
	}
}
