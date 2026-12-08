import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'

import { Public } from '@/auth/decorators/public.decorator'

import { AppVersionDto } from './app-version.dto'
import { AppVersionService } from './app-version.service'

@ApiTags('Мобільний застосунок')
@Controller('app')
export class AppVersionController {
	public constructor(private readonly appVersion: AppVersionService) {}

	// Публічний свідомо: перевірка оновлення йде до входу в акаунт.
	@ApiOperation({
		summary: 'Версії мобільного застосунку (примусове оновлення)'
	})
	@ApiResponse({ status: 200, type: AppVersionDto })
	@Public()
	@Get('version')
	@HttpCode(HttpStatus.OK)
	public getVersion(): AppVersionDto {
		return this.appVersion.getVersions()
	}
}
