import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	NotFoundException,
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
	ApiTags,
	type OpenAPIObject
} from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import { UserRole } from '@prisma/client'
import type { Request } from 'express'

import { Authorization } from '../decorators/auth.decorator'
import { Authorized } from '../decorators/authorized.decorator'
import { Public } from '../decorators/public.decorator'

import {
	ApiKeyCatalogService,
	type ApiKeyScopeInfo
} from './api-key-catalog.service'
import {
	ApiTokensService,
	type ApiTokenSummary,
	type CreatedApiKey
} from './api-tokens.service'
import {
	DeviceAuthorizationService,
	type DeviceCodeResponse,
	type DeviceRequestInfo,
	type DeviceTokenResponse
} from './device-authorization.service'
import { CreateApiKeyDto } from './dto/create-api-key.dto'
import {
	DeviceCodeRequestDto,
	DeviceTokenRequestDto
} from './dto/device-authorization.dto'

/**
 * Ролі, яким дозволено підключати застосунки. Такий токен діє з усіма правами
 * ролі, а кожен зайвий його власник — зайва ціль для фішингу кодом. Студентам
 * для власних програм призначені API-ключі з вибраними правами (нижче).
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
	public constructor(
		private readonly tokens: ApiTokensService,
		private readonly catalog: ApiKeyCatalogService,
		private readonly devices: DeviceAuthorizationService
	) {}

	@ApiOperation({
		summary: 'Права, які можна дати API-ключу, і маршрути за ними',
		description: 'Лише те, що доступне ролі поточного користувача.'
	})
	@Get('scopes')
	public scopes(@Authorized('role') role: UserRole): ApiKeyScopeInfo[] {
		return this.catalog.scopesForRole(role)
	}

	@ApiOperation({
		summary: 'OpenAPI-опис маршрутів, доступних API-ключам вашої ролі'
	})
	@Get('openapi')
	public openApi(@Authorized('role') role: UserRole): OpenAPIObject {
		const document = this.catalog.openApiForRole(role)
		if (!document) throw new NotFoundException('Опис API недоступний.')
		return document
	}

	@ApiOperation({ summary: 'Створити персональний API-ключ' })
	@ApiResponse({ status: 201, description: 'Ключ (показується один раз)' })
	@ApiResponse({
		status: 400,
		description: 'Право недоступне ролі або ліміт'
	})
	@ApiResponse({ status: 403, description: 'Запит не з браузерної сесії' })
	@Throttle({ default: { limit: 10, ttl: 60000 } })
	@Post()
	public create(
		@Req() req: Request,
		@Body() dto: CreateApiKeyDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<CreatedApiKey> {
		// Токен не може випускати нові ключі: інакше вкрадений жив би вічно.
		this.devices.assertBrowserSession(req.session.userId)
		return this.tokens.createKey(userId, role, dto)
	}

	@ApiOperation({
		summary: 'Чинні API-ключі й токени застосунків користувача'
	})
	@Get()
	public list(@Authorized('id') userId: string): Promise<ApiTokenSummary[]> {
		return this.tokens.listActive(userId)
	}

	@ApiOperation({ summary: 'Відкликати API-ключ або токен застосунку' })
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
