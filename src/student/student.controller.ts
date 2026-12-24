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
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { Student, StudentEducationStatus, UserRole } from '@prisma/client'

import {
	ApiKeyAccess,
	ApiKeyDenied
} from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { ProvisionResult } from '@/libs/google-workspace/google-workspace.service'

import { BulkProvisionEmailsDto } from './dto/bulk-provision-emails.dto'
import { StudentListQueryDto } from './dto/student-list-query.dto'
import { StudentListItem } from './student.constants'
import { BulkProvisionResult, StudentService } from './student.service'

@ApiTags('Студенти')
@ApiBearerAuth('access-token')
@Controller('students')
// Список студентів містить ПДн (РНОКПП, паспорт) — доступ лише адмінському рівню.
@Authorization(
	UserRole.HEAD_OF_DEPARTMENT,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
)
@ApiKeyAccess('students')
export class StudentController {
	public constructor(private readonly studentService: StudentService) {}

	@ApiOperation({
		summary:
			'Отримати список студентів (без ПДн; фільтр за станом навчання)'
	})
	@ApiResponse({ status: 200, description: 'Список студентів' })
	@ApiResponse({ status: 401, description: 'Не авторизований' })
	@Get()
	@HttpCode(HttpStatus.OK)
	public async findAll(
		@Query() query: StudentListQueryDto
	): Promise<StudentListItem[]> {
		return this.studentService.findAll(query.status)
	}

	@ApiOperation({ summary: 'Отримати студента за ID' })
	@ApiParam({ name: 'id', description: 'UUID студента' })
	@ApiResponse({ status: 200, description: 'Знайдений студент' })
	@ApiResponse({ status: 404, description: 'Студента не знайдено' })
	@Get(':id')
	@HttpCode(HttpStatus.OK)
	public async findById(@Param('id') id: string): Promise<Student> {
		return this.studentService.findById(id)
	}

	@ApiOperation({
		summary: 'Історія статусів навчання студента з ЄДЕБО (від найновішого)'
	})
	@ApiParam({ name: 'id', description: 'UUID студента' })
	@ApiResponse({ status: 200, description: 'Записи історії статусів' })
	@ApiResponse({ status: 404, description: 'Студента не знайдено' })
	@Get(':id/status-history')
	@HttpCode(HttpStatus.OK)
	public async findStatusHistory(
		@Param('id') id: string
	): Promise<StudentEducationStatus[]> {
		return this.studentService.findStatusHistory(id)
	}

	@ApiOperation({
		summary: 'Переглянути згенерований email без створення акаунту'
	})
	@ApiParam({ name: 'id', description: 'UUID студента' })
	@ApiResponse({
		status: 200,
		schema: { example: { email: 'kovalenko.i1503.d1.25@kpefk.com.ua' } }
	})
	@ApiResponse({ status: 404, description: 'Студента не знайдено' })
	@Get(':id/email-preview')
	@HttpCode(HttpStatus.OK)
	public async previewEmail(
		@Param('id') id: string
	): Promise<{ email: string }> {
		return this.studentService.previewEmail(id)
	}

	@ApiOperation({
		summary: 'Створити корпоративний акаунт Google Workspace для студента'
	})
	@ApiParam({ name: 'id', description: 'UUID студента' })
	@ApiResponse({
		status: 200,
		description: 'Акаунт створено або вже існував',
		schema: {
			example: {
				email: 'kovalenko.i1503.d1.25@kpefk.com.ua',
				created: true
			}
		}
	})
	@ApiResponse({ status: 404, description: 'Студента не знайдено' })
	@Authorization(UserRole.ADMINISTRATOR)
	@Post(':id/provision-email')
	@HttpCode(HttpStatus.OK)
	// Створює акаунти Google Workspace — лише вручну з кабінету.
	@ApiKeyDenied()
	public async provisionEmail(
		@Param('id') id: string
	): Promise<ProvisionResult> {
		return this.studentService.provisionEmail(id)
	}

	@ApiOperation({
		summary:
			'Масово створити акаунти для відібраних студентів без корпоративної пошти'
	})
	@ApiResponse({
		status: 200,
		description: 'Результат масового provisioning',
		schema: {
			example: {
				provisioned: 45,
				skipped: 3,
				failed: 1,
				total: 49,
				credentials: [
					{
						personFIO: 'Іваненко Іван Іванович',
						email: 'ivanenko.i0109.g11.26@kpefk.com.ua',
						password: 'temporary-password'
					}
				],
				failures: [
					{
						studentId: 'uuid',
						personFIO: 'Іваненко Іван Іванович',
						message: 'Не вдалося створити Google Workspace акаунт'
					}
				]
			}
		}
	})
	@Authorization(UserRole.ADMINISTRATOR)
	@Post('provision-all-emails')
	@HttpCode(HttpStatus.OK)
	// Створює акаунти Google Workspace — лише вручну з кабінету.
	@ApiKeyDenied()
	public async provisionAllEmails(
		@Body() dto: BulkProvisionEmailsDto
	): Promise<BulkProvisionResult> {
		return this.studentService.provisionAllEmails(dto.studentIds)
	}
}
