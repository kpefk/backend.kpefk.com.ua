import {
	Body,
	Controller,
	Delete,
	FileTypeValidator,
	Get,
	HttpCode,
	HttpStatus,
	MaxFileSizeValidator,
	Param,
	ParseFilePipe,
	Patch,
	Post,
	Put,
	Res,
	UploadedFile,
	UseInterceptors
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import {
	ApiBearerAuth,
	ApiConsumes,
	ApiOperation,
	ApiTags
} from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import { UserRole } from '@prisma/client'
import type { Response } from 'express'

import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { UPLOAD_LIMITS } from '@/libs/common/upload-limits'

import { DOCX_MIME, sendFile } from './diploma-response'
import {
	DiplomaTemplateService,
	type TemplateFileKind
} from './diploma-template.service'
import {
	CreateTemplateDto,
	SetTemplateComponentsDto,
	UpdateTemplateDto
} from './dto/diploma.dto'

const DIPLOMA_ROLES = [
	UserRole.DIRECTOR,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

@ApiTags('Дипломи — шаблони')
@ApiBearerAuth('access-token')
@Controller('diploma-templates')
@Authorization(...DIPLOMA_ROLES)
@ApiKeyAccess('diplomas')
export class DiplomaTemplateController {
	public constructor(private readonly service: DiplomaTemplateService) {}

	@ApiOperation({ summary: 'Список шаблонів' })
	@Get()
	@HttpCode(HttpStatus.OK)
	public list() {
		return this.service.list()
	}

	@ApiOperation({
		summary:
			'Вбудований .docx за формою наказу МОН № 466 — зразок для власного шаблону (kind: diploma | addendum)'
	})
	@Get('official/:kind')
	public async official(
		@Param('kind') kind: TemplateFileKind,
		@Res() res: Response
	) {
		const { buffer, filename } = await this.service.officialFile(
			kind === 'diploma' ? 'diploma' : 'addendum'
		)
		sendFile(res, buffer, filename, DOCX_MIME)
	}

	@ApiOperation({ summary: 'Шаблон + структура ОК' })
	@Get(':id')
	@HttpCode(HttpStatus.OK)
	public get(@Param('id') id: string) {
		return this.service.get(id)
	}

	@ApiOperation({ summary: 'Створити шаблон' })
	@Post()
	@HttpCode(HttpStatus.CREATED)
	public create(@Body() dto: CreateTemplateDto) {
		return this.service.create(dto)
	}

	@ApiOperation({ summary: 'Оновити шаблон' })
	@Patch(':id')
	@HttpCode(HttpStatus.OK)
	public update(@Param('id') id: string, @Body() dto: UpdateTemplateDto) {
		return this.service.update(id, dto)
	}

	@ApiOperation({ summary: 'Видалити шаблон' })
	@Delete(':id')
	@HttpCode(HttpStatus.OK)
	public remove(@Param('id') id: string) {
		return this.service.remove(id)
	}

	@ApiOperation({ summary: 'Замінити структуру ОК шаблону' })
	@Put(':id/components')
	@HttpCode(HttpStatus.OK)
	public setComponents(
		@Param('id') id: string,
		@Body() dto: SetTemplateComponentsDto
	) {
		return this.service.setComponents(id, dto)
	}

	@ApiOperation({
		summary: 'Завантажити .docx шаблон (kind: diploma | addendum)'
	})
	@ApiConsumes('multipart/form-data')
	// Завантаження файлу: multipart тримається в памʼяті до ліміту розміру,
	// тому обмежуємо ще й частоту, а не лише розмір.
	@Throttle({ default: { ttl: 60_000, limit: 20 } })
	@Post(':id/files/:kind')
	@HttpCode(HttpStatus.OK)
	@UseInterceptors(
		FileInterceptor('file', {
			limits: { fileSize: UPLOAD_LIMITS.diplomaTemplate, files: 1 }
		})
	)
	public async uploadFile(
		@Param('id') id: string,
		@Param('kind') kind: TemplateFileKind,
		@UploadedFile(
			new ParseFilePipe({
				validators: [
					new MaxFileSizeValidator({
						maxSize: UPLOAD_LIMITS.diplomaTemplate
					}),
					// Лише .docx — шаблон іде напряму в docxtemplater.
					new FileTypeValidator({
						fileType:
							/application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/
					})
				]
			})
		)
		file: Express.Multer.File
	) {
		await this.service.uploadFile(
			id,
			kind === 'diploma' ? 'diploma' : 'addendum',
			file.buffer
		)
		return this.service.get(id)
	}
}
