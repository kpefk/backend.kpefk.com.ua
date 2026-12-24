import {
	Body,
	Controller,
	FileTypeValidator,
	HttpCode,
	HttpStatus,
	MaxFileSizeValidator,
	ParseFilePipe,
	Post,
	UploadedFile,
	UseInterceptors
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import {
	ApiBearerAuth,
	ApiConsumes,
	ApiOperation,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import { UserRole } from '@prisma/client'

import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { UPLOAD_LIMITS } from '@/libs/common/upload-limits'

import { CurriculumImportService } from './curriculum-import.service'
import { ImportCommitDto } from './dto/import-commit.dto'

const IMPORT_ROLES = [
	UserRole.DIRECTOR,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

@ApiTags('Навчальний план — Імпорт з Excel')
@ApiBearerAuth('access-token')
@Controller('curricula/import')
@Authorization(...IMPORT_ROLES)
@ApiKeyAccess('curriculum')
export class CurriculumImportController {
	public constructor(private readonly service: CurriculumImportService) {}

	@ApiOperation({ summary: 'Предперегляд: парсинг .xls без запису в БД' })
	@ApiConsumes('multipart/form-data')
	@ApiResponse({ status: 200, description: 'Розпарсена структура плану' })
	// Завантаження файлу: multipart тримається в памʼяті до ліміту розміру,
	// тому обмежуємо ще й частоту, а не лише розмір.
	@Throttle({ default: { ttl: 60_000, limit: 20 } })
	@Post('preview')
	@HttpCode(HttpStatus.OK)
	@UseInterceptors(
		FileInterceptor('file', {
			limits: { fileSize: UPLOAD_LIMITS.curriculumImport, files: 1 }
		})
	)
	public preview(
		@UploadedFile(
			new ParseFilePipe({
				validators: [
					new MaxFileSizeValidator({
						maxSize: UPLOAD_LIMITS.curriculumImport
					}),
					// Лише Excel (.xls/.xlsx) — блокує підкидання довільних файлів у парсер.
					new FileTypeValidator({
						fileType:
							/application\/vnd\.(ms-excel|openxmlformats-officedocument\.spreadsheetml\.sheet)/
					})
				]
			})
		)
		file: Express.Multer.File
	) {
		return this.service.preview(file)
	}

	@ApiOperation({
		summary:
			'Фіксація: запис розпарсеного плану в БД (нова чернеткова версія)'
	})
	@ApiResponse({
		status: 201,
		description: 'Створено версію навчального плану'
	})
	@ApiResponse({ status: 404, description: 'ОПП не знайдено' })
	@Post('commit')
	@HttpCode(HttpStatus.CREATED)
	public commit(@Body() dto: ImportCommitDto) {
		return this.service.commit(dto)
	}
}
