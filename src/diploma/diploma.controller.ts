import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	ParseEnumPipe,
	Patch,
	Post,
	Put,
	Query,
	Res,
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
import type { Response } from 'express'

import {
	ApiKeyAccess,
	ApiKeyDenied
} from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'
import { UPLOAD_LIMITS } from '@/libs/common/upload-limits'

import { DiplomaAutofillService } from './diploma-autofill.service'
import { DiplomaEdboService } from './diploma-edbo.service'
import {
	type DiplomaDocKind,
	DiplomaGeneratorService
} from './diploma-generator.service'
import { DiplomaImportService } from './diploma-import.service'
import {
	DiplomaManualService,
	type SheetSourceKind
} from './diploma-manual.service'
import { DiplomaReadinessService } from './diploma-readiness.service'
import { DOCX_MIME, sendFile } from './diploma-response'
import { DiplomaService } from './diploma.service'
import {
	ApplyBatchTemplateDto,
	AssignTemplateDto,
	CreateDiplomaDto,
	ImportCommitDto,
	SetComponentNamesDto,
	SetGradesDto,
	SetSheetDto,
	UpdateDiplomaDto
} from './dto/diploma.dto'

const DIPLOMA_ROLES = [
	UserRole.DIRECTOR,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

const SHEET_SOURCE_KINDS: Record<SheetSourceKind, SheetSourceKind> = {
	plan: 'plan',
	template: 'template',
	diploma: 'diploma'
}

@ApiTags('Дипломи')
@ApiBearerAuth('access-token')
@Controller('diplomas')
@Authorization(...DIPLOMA_ROLES)
@ApiKeyAccess('diplomas')
export class DiplomaController {
	public constructor(
		private readonly importService: DiplomaImportService,
		private readonly diplomaService: DiplomaService,
		private readonly generatorService: DiplomaGeneratorService,
		private readonly edboEntryService: DiplomaEdboService,
		private readonly autofillService: DiplomaAutofillService,
		private readonly readinessService: DiplomaReadinessService,
		private readonly manualService: DiplomaManualService
	) {}

	// ── Import ─────────────────────────────────────────────────────────────────

	@ApiOperation({ summary: 'Предперегляд XML ЄДЕБО (без запису)' })
	@ApiConsumes('multipart/form-data')
	// Завантаження файлу: multipart тримається в памʼяті до ліміту розміру,
	// тому обмежуємо ще й частоту, а не лише розмір.
	@Throttle({ default: { ttl: 60_000, limit: 20 } })
	@Post('import/preview')
	@HttpCode(HttpStatus.OK)
	@UseInterceptors(
		FileInterceptor('file', {
			limits: { fileSize: UPLOAD_LIMITS.diplomaImportXml, files: 1 }
		})
	)
	public preview(@UploadedFile() file: Express.Multer.File) {
		return this.importService.preview(file)
	}

	@ApiOperation({ summary: 'Імпорт XML ЄДЕБО: створення партії + дипломів' })
	@ApiConsumes('multipart/form-data')
	// Завантаження файлу: multipart тримається в памʼяті до ліміту розміру,
	// тому обмежуємо ще й частоту, а не лише розмір.
	@Throttle({ default: { ttl: 60_000, limit: 20 } })
	@Post('import/commit')
	@HttpCode(HttpStatus.CREATED)
	@UseInterceptors(
		FileInterceptor('file', {
			limits: { fileSize: UPLOAD_LIMITS.diplomaImportXml, files: 1 }
		})
	)
	public commit(
		@UploadedFile() file: Express.Multer.File,
		@Body() dto: ImportCommitDto,
		@Authorized('id') userId: string
	) {
		return this.importService.commit(file, dto, userId)
	}

	// ── Batches ────────────────────────────────────────────────────────────────

	@ApiOperation({ summary: 'Список партій імпорту' })
	@Get('batches')
	@HttpCode(HttpStatus.OK)
	public listBatches() {
		return this.diplomaService.listBatches()
	}

	@ApiOperation({
		summary:
			'Призначити шаблон усім дипломам партії та застосувати знімок компонентів'
	})
	@Post('batches/:id/template')
	@HttpCode(HttpStatus.OK)
	public applyTemplateToBatch(
		@Param('id') id: string,
		@Body() dto: ApplyBatchTemplateDto
	) {
		return this.diplomaService.applyTemplateToBatch(
			id,
			dto.templateId ?? null,
			dto.groupName
		)
	}

	@ApiOperation({
		summary: "Видалити партію дипломів (і всі пов'язані дипломи)"
	})
	@Delete('batches/:id')
	@HttpCode(HttpStatus.NO_CONTENT)
	public async deleteBatch(@Param('id') id: string) {
		await this.diplomaService.deleteBatch(id)
	}

	@ApiOperation({
		summary:
			'Підтягнути з ЄДЕБО документи про освіту (підстава для вступу) для партії'
	})
	@ApiQuery({
		name: 'onlyMissing',
		required: false,
		description: 'true — лише для дипломів, де документа ще немає'
	})
	@Post('batches/:id/sync-entry-documents')
	@HttpCode(HttpStatus.OK)
	// Запити до ЄДЕБО — лише вручну з кабінету.
	@ApiKeyDenied()
	public syncEntryDocuments(
		@Param('id') id: string,
		@Query('onlyMissing') onlyMissing?: string
	) {
		return this.edboEntryService.syncEntryDocuments(
			id,
			onlyMissing === 'true'
		)
	}

	@ApiOperation({
		summary:
			'Заповнити порожні дані партії з навчального плану, журналу оцінок і ЄДЕБО (внесене вручну не змінюється)'
	})
	@Throttle({ default: { ttl: 60_000, limit: 10 } })
	@Post('batches/:id/autofill')
	@HttpCode(HttpStatus.OK)
	public autofill(@Param('id') id: string) {
		return this.autofillService.autofillBatch(id)
	}

	@ApiOperation({
		summary: 'Чого бракує дипломам партії для друку (незаповнені поля)'
	})
	@Get('batches/:id/readiness')
	@HttpCode(HttpStatus.OK)
	public readiness(@Param('id') id: string) {
		return this.readinessService.checkBatch(id)
	}

	@ApiOperation({
		summary: 'Освітні компоненти партії з англійськими назвами'
	})
	@Get('batches/:id/component-names')
	@HttpCode(HttpStatus.OK)
	public componentNames(@Param('id') id: string) {
		return this.diplomaService.componentNames(id)
	}

	@ApiOperation({
		summary:
			'Зберегти англійські назви компонентів для всіх дипломів партії'
	})
	@Patch('batches/:id/component-names')
	@HttpCode(HttpStatus.OK)
	public setComponentNames(
		@Param('id') id: string,
		@Body() dto: SetComponentNamesDto
	) {
		return this.diplomaService.setComponentNames(id, dto)
	}

	// ── Grade sheet ────────────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Зведена відомість партії: всі студенти × ОК + оцінки'
	})
	@ApiQuery({ name: 'batchId', required: true })
	@Get('grade-sheet')
	@HttpCode(HttpStatus.OK)
	public getGradeSheet(@Query('batchId') batchId: string) {
		return this.diplomaService.getGradeSheet(batchId)
	}

	// ── ЄДЕБО accreditation lookup ─────────────────────────────────────────────

	@ApiOperation({
		summary: 'Акредитація ЄДЕБО для спеціальності (пошук за кодом/назвою)'
	})
	@ApiQuery({ name: 'search', required: false })
	@Get('edbo/accreditation')
	@HttpCode(HttpStatus.OK)
	// Запити до ЄДЕБО — лише вручну з кабінету.
	@ApiKeyDenied()
	public getEdboAccreditation(@Query('search') search?: string) {
		return this.edboEntryService.lookupAccreditation(search)
	}

	@ApiOperation({
		summary:
			'Синхронізувати дані акредитації з ЄДЕБО для всіх шаблонів дипломів'
	})
	@Post('edbo/accreditation/sync')
	@HttpCode(HttpStatus.OK)
	// Запити до ЄДЕБО — лише вручну з кабінету.
	@ApiKeyDenied()
	public syncAccreditation() {
		return this.edboEntryService.syncAccreditationData()
	}

	// ── Diplomas ───────────────────────────────────────────────────────────────

	@ApiOperation({ summary: 'Список дипломів (опційно по партії)' })
	@ApiQuery({ name: 'batchId', required: false })
	@Get()
	@HttpCode(HttpStatus.OK)
	public listDiplomas(@Query('batchId') batchId?: string) {
		return this.diplomaService.listDiplomas(batchId)
	}

	// ── Випускник, якого немає в системі ──────────────────────────────────────

	@ApiOperation({
		summary: 'ОПП і спільні реквізити для форми ручного диплома'
	})
	@ApiQuery({ name: 'batchId', required: false })
	@Get('form-options')
	@HttpCode(HttpStatus.OK)
	public formOptions(@Query('batchId') batchId?: string) {
		return this.manualService.formOptions(batchId)
	}

	@ApiOperation({ summary: 'Додати диплом вручну, без XML ЄДЕБО' })
	@Post()
	@HttpCode(HttpStatus.CREATED)
	public create(
		@Body() dto: CreateDiplomaDto,
		@Authorized('id') userId: string
	) {
		return this.manualService.create(dto, userId)
	}

	@ApiOperation({ summary: 'Видалити диплом, доданий вручну' })
	@Delete(':id')
	@HttpCode(HttpStatus.NO_CONTENT)
	public async remove(@Param('id') id: string) {
		await this.manualService.remove(id)
	}

	@ApiOperation({
		summary: 'Звідки взяти перелік компонентів: плани, шаблони, дипломи'
	})
	@Get(':id/sheet-sources')
	@HttpCode(HttpStatus.OK)
	public sheetSources(@Param('id') id: string) {
		return this.manualService.sheetSources(id)
	}

	@ApiOperation({ summary: 'Компоненти обраного джерела (без оцінок)' })
	@Get('sheet-sources/:kind/:sourceId')
	@HttpCode(HttpStatus.OK)
	public sheetSourceRows(
		@Param('kind', new ParseEnumPipe(SHEET_SOURCE_KINDS))
		kind: SheetSourceKind,
		@Param('sourceId') sourceId: string
	) {
		return this.manualService.sourceRows(kind, sourceId)
	}

	@ApiOperation({ summary: 'Зберегти відомість диплома цілком' })
	@Put(':id/sheet')
	@HttpCode(HttpStatus.OK)
	public async saveSheet(@Param('id') id: string, @Body() dto: SetSheetDto) {
		await this.manualService.saveSheet(id, dto)
		return this.diplomaService.getDiploma(id)
	}

	// ── Generate ───────────────────────────────────────────────────────────────

	@ApiOperation({ summary: 'Згенерувати всі дипломи/додатки партії (zip)' })
	@ApiQuery({ name: 'batchId', required: true })
	@ApiQuery({ name: 'doc', required: true, enum: ['diploma', 'addendum'] })
	@Post('generate-bulk')
	public async generateBulk(
		@Query('batchId') batchId: string,
		@Query('doc') doc: DiplomaDocKind,
		@Res() res: Response
	) {
		const { buffer, filename } = await this.generatorService.generateBulk(
			batchId,
			doc
		)
		sendFile(res, buffer, filename, 'application/zip')
	}

	@ApiOperation({
		summary: 'Один диплом (повна картка зі зведеною відомістю)'
	})
	@Get(':id')
	@HttpCode(HttpStatus.OK)
	public getDiploma(@Param('id') id: string) {
		return this.diplomaService.getDiploma(id)
	}

	@ApiOperation({
		summary: 'Оновити диплом (шаблон, тема роботи, відзнака, статус)'
	})
	@Patch(':id')
	@HttpCode(HttpStatus.OK)
	public update(@Param('id') id: string, @Body() dto: UpdateDiplomaDto) {
		return this.diplomaService.update(id, dto)
	}

	@ApiOperation({ summary: 'Призначити шаблон (опційно на всю групу)' })
	@Post(':id/template')
	@HttpCode(HttpStatus.OK)
	public assignTemplate(
		@Param('id') id: string,
		@Body() dto: AssignTemplateDto
	) {
		return this.diplomaService.assignTemplate(
			id,
			dto.templateId,
			dto.applyToGroup ?? false
		)
	}

	@ApiOperation({ summary: 'Виставити оцінки зведеної відомості' })
	@Patch(':id/grades')
	@HttpCode(HttpStatus.OK)
	public setGrades(@Param('id') id: string, @Body() dto: SetGradesDto) {
		return this.diplomaService.setGrades(id, dto)
	}

	@ApiOperation({ summary: 'Згенерувати .docx диплома або додатка' })
	@ApiQuery({ name: 'doc', required: true, enum: ['diploma', 'addendum'] })
	@ApiResponse({ status: 200, description: '.docx файл' })
	@Get(':id/generate')
	public async generate(
		@Param('id') id: string,
		@Query('doc') doc: DiplomaDocKind,
		@Res() res: Response
	) {
		const { buffer, filename } = await this.generatorService.generateOne(
			id,
			doc
		)
		sendFile(res, buffer, filename, DOCX_MIME)
	}
}
