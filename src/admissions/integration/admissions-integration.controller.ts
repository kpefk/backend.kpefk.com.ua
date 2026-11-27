import {
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Query,
	Req,
	UseGuards
} from '@nestjs/common'
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import type { Request } from 'express'

import { Public } from '@/auth/decorators/public.decorator'

import { AdmissionYearQueryDto } from '../dto/admissions-request.dto'

import { AdmissionsIntegrationService } from './admissions-integration.service'
import {
	INTEGRATION_KEY_HEADER,
	IntegrationKeyGuard
} from './integration-key.guard'

/**
 * Інтеграція з десктопним «CRM Вступ.Офіс» (VSTUP): лише читання знімка заяв.
 *
 * @Public() знімає глобальний сесійний AuthGuard, натомість доступ закриває
 * IntegrationKeyGuard (ключ VSTUP_INTEGRATION_KEY). Без ключа в env маршрут — 404.
 * Жодних write-операцій тут бути не повинно.
 */
@ApiTags('Вступна кампанія — інтеграція VSTUP')
@ApiHeader({ name: INTEGRATION_KEY_HEADER, required: true })
@Controller('admissions/integration')
@Public()
@UseGuards(IntegrationKeyGuard)
export class AdmissionsIntegrationController {
	public constructor(
		private readonly service: AdmissionsIntegrationService
	) {}

	@ApiOperation({
		summary: 'КП та заяви року для імпорту у VSTUP (лише читання)'
	})
	@Throttle({ default: { limit: 30, ttl: 60000 } })
	@Get('applications')
	@HttpCode(HttpStatus.OK)
	public applications(
		@Query() query: AdmissionYearQueryDto,
		@Req() req: Request
	) {
		return this.service.getApplications(query.year, req.ip ?? null)
	}
}
