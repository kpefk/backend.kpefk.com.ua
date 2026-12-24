import {
	Body,
	Controller,
	FileTypeValidator,
	HttpCode,
	HttpStatus,
	MaxFileSizeValidator,
	ParseFilePipe,
	Post,
	Query,
	UploadedFile,
	UseInterceptors
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import {
	ApiBearerAuth,
	ApiConsumes,
	ApiOperation,
	ApiQuery,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import { UserRole } from '@prisma/client'

import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'
import { UPLOAD_LIMITS } from '@/libs/common/upload-limits'

import { CommitTeacherLoadImportDto } from './dto/teacher-load-import.dto'
import { TeacherLoadImportService } from './teacher-load-import.service'

const MANAGER_ROLES = [
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

@ApiTags('Навчальний план — Імпорт тарифікації')
@ApiBearerAuth('access-token')
@Controller('teacher-load/import')
@Authorization(...MANAGER_ROLES)
@ApiKeyAccess('teacher-load')
export class TeacherLoadImportController {
	public constructor(private readonly service: TeacherLoadImportService) {}

	@ApiOperation({
		summary:
			'Предперегляд: парсинг тарифікаційного .xlsx і зіставлення з DRAFT subject assignments',
		description:
			'НЕ імпортує години — лише визначає «хто яку дисципліну/групу веде» ' +
			'і зіставляє з уже обчисленими (за нормами Наказу МОН №686) DRAFT-записами. ' +
			'За потреби автоматично генерує відсутні DRAFT-записи для робочих планів року.'
	})
	@ApiConsumes('multipart/form-data')
	@ApiQuery({
		name: 'academicYear',
		required: false,
		example: '2026-2027',
		description:
			'Перевизначає навчальний рік, якщо не вдалось розпізнати із заголовка файлу'
	})
	@ApiResponse({ status: 200, description: 'TeacherLoadImportPreview' })
	// Завантаження файлу тримається в памʼяті до ліміту розміру — тому обмежуємо й частоту.
	@Throttle({ default: { ttl: 60_000, limit: 20 } })
	@Post('preview')
	@HttpCode(HttpStatus.OK)
	@UseInterceptors(
		FileInterceptor('file', {
			limits: { fileSize: UPLOAD_LIMITS.teacherLoadImport, files: 1 }
		})
	)
	public preview(
		@UploadedFile(
			new ParseFilePipe({
				validators: [
					new MaxFileSizeValidator({
						maxSize: UPLOAD_LIMITS.teacherLoadImport
					}),
					new FileTypeValidator({
						fileType:
							/application\/vnd\.(ms-excel|openxmlformats-officedocument\.spreadsheetml\.sheet)/
					})
				]
			})
		)
		file: Express.Multer.File,
		@Authorized('id') userId: string,
		@Query('academicYear') academicYear?: string
	) {
		return this.service.preview(file, userId, academicYear)
	}

	@ApiOperation({
		summary: 'Фіксація: застосувати підтверджені зіставлення',
		description:
			'Для кожного зіставлення оновлює primaryTeacherId відповідного subject ' +
			'assignment (той самий шлях, що й ручне редагування в UI). ' +
			'Записи, які не вдалось оновити (напр. вже CONFIRMED), повертаються в skipped.'
	})
	@ApiResponse({
		status: 201,
		description: 'CommitTeacherLoadImportResultDto'
	})
	@Post('commit')
	@HttpCode(HttpStatus.CREATED)
	public commit(
		@Body() dto: CommitTeacherLoadImportDto,
		@Authorized('id') userId: string
	) {
		return this.service.commit(dto, userId)
	}
}
