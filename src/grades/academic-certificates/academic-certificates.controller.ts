import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Query
} from '@nestjs/common'
import {
	ApiBearerAuth,
	ApiOperation,
	ApiParam,
	ApiQuery,
	ApiTags
} from '@nestjs/swagger'
import { UserRole } from '@prisma/client'

import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'

import type { AcademicCertificateDto } from './academic-certificate.types'
import { AcademicCertificatesService } from './academic-certificates.service'
import { IssueAcademicCertificateDto } from './dto/issue-academic-certificate.dto'

const VIEW_ROLES = [
	UserRole.HEAD_OF_DEPARTMENT,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

const ISSUE_ROLES = [
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

@ApiTags('Академічні довідки')
@ApiBearerAuth('access-token')
@Controller('academic-certificates')
@ApiKeyAccess('academic-certificates')
export class AcademicCertificatesController {
	public constructor(private readonly service: AcademicCertificatesService) {}

	@ApiOperation({ summary: 'Академічні довідки здобувача' })
	@ApiQuery({ name: 'studentId', required: true })
	@Authorization(...VIEW_ROLES)
	@Get()
	@HttpCode(HttpStatus.OK)
	public listByStudent(
		@Query('studentId') studentId: string
	): Promise<AcademicCertificateDto[]> {
		return this.service.listByStudent(studentId)
	}

	@ApiOperation({ summary: 'Академічна довідка (для друку)' })
	@ApiParam({ name: 'id' })
	@Authorization(...VIEW_ROLES)
	@Get(':id')
	@HttpCode(HttpStatus.OK)
	public get(@Param('id') id: string): Promise<AcademicCertificateDto> {
		return this.service.get(id)
	}

	@ApiOperation({
		summary: 'Видати академічну довідку (Наказ МОН № 510, п. 10.2)'
	})
	@Authorization(...ISSUE_ROLES)
	@Post()
	@HttpCode(HttpStatus.CREATED)
	public issue(
		@Body() dto: IssueAcademicCertificateDto,
		@Authorized('id') userId: string
	): Promise<AcademicCertificateDto> {
		return this.service.issue(dto, userId)
	}
}
