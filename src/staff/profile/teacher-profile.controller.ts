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
	ParseEnumPipe,
	ParseFilePipe,
	Patch,
	Post,
	Put,
	Req,
	Res,
	UploadedFile,
	UseInterceptors
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger'
import { Throttle } from '@nestjs/throttler'
import { TeacherProfileSection } from '@prisma/client'
import type { Request, Response } from 'express'

import { NON_STUDENT_ROLES } from '@/auth/api-tokens/api-key-scopes'
import {
	ApiKeyAccess,
	ApiKeyDenied
} from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'
import { Public } from '@/auth/decorators/public.decorator'
import { UPLOAD_LIMITS } from '@/libs/common/upload-limits'
import { GoogleDriveService } from '@/libs/google-drive/google-drive.service'

import {
	ReplaceTeacherProfileEntriesDto,
	UpdateQualificationLinksDto,
	UpdateTeacherContactsDto
} from './dto/teacher-profile.dto'
import {
	type CurrentUser,
	TeacherProfileService,
	type TeacherProfileView,
	type TeacherSitemapEntry
} from './teacher-profile.service'

/**
 * Профіль викладача. Читати може будь-хто, зокрема без входу (публічна сторінка
 * замість kpefk.com.ua/pro-nas/vikladachi); змінювати — сам викладач
 * (Teacher.userId) або керівництво: перевірка в сервісі (assertCanEdit), бо роль
 * TEACHER сама по собі не дає права на чужий профіль.
 */
@ApiTags('Профіль викладача')
@ApiBearerAuth('access-token')
@Controller('staff')
@Authorization()
@ApiKeyAccess('staff', NON_STUDENT_ROLES)
export class TeacherProfileController {
	public constructor(
		private readonly service: TeacherProfileService,
		private readonly drive: GoogleDriveService
	) {}

	/** Публічний (для <img>), тому rate-limit і перевірка належності файлу. */
	@ApiOperation({ summary: 'Проксі фото викладача з Google Drive' })
	@Public()
	@Throttle({ default: { ttl: 60_000, limit: 120 } })
	@Get('photos/:googleFileId')
	public async proxyPhoto(
		@Param('googleFileId') googleFileId: string,
		@Res() res: Response
	): Promise<void> {
		await this.service.assertKnownPhotoFileId(googleFileId)
		const { stream, mimeType } = await this.drive.streamFile(googleFileId)
		res.setHeader('Content-Type', mimeType)
		res.setHeader('Cache-Control', 'public, max-age=86400')
		stream.pipe(res)
	}

	/**
	 * Публічний: гість отримує профіль без права редагування. Якщо є сесія —
	 * за нею визначаємо canEdit (глобальний AuthGuard на @Public користувача
	 * не підвантажує, тому читаємо сесію тут і не кидаємо 401).
	 */
	/**
	 * Адреси публічних профілів для sitemap.xml фронтенду (серверний запит,
	 * кешується там на годину): активні викладачі з призначеним slug.
	 */
	@ApiOperation({ summary: 'Публічні профілі викладачів для sitemap' })
	@Public()
	@Throttle({ default: { ttl: 60_000, limit: 30 } })
	@Get('profiles/sitemap')
	@HttpCode(HttpStatus.OK)
	public listSitemapProfiles(): Promise<TeacherSitemapEntry[]> {
		return this.service.listSitemapProfiles()
	}

	@ApiOperation({ summary: 'Профіль викладача (публічний)' })
	@ApiParam({
		name: 'idOrSlug',
		description: 'UUID викладача або slug (поточний чи попередній)'
	})
	@Public()
	// Публічну сторінку рендерить сервер фронтенду (з кешем 5 хв) — усі гості
	// й краулери приходять з однієї його IP, тож ліміт вищий, ніж для браузера.
	@Throttle({ default: { ttl: 60_000, limit: 300 } })
	@Get(':idOrSlug/profile')
	@HttpCode(HttpStatus.OK)
	public async getProfile(
		@Param('idOrSlug') idOrSlug: string,
		@Req() req: Request
	): Promise<TeacherProfileView> {
		const viewer = await this.service.resolveViewer(req.session.userId)
		return this.service.getProfileByIdOrSlug(idOrSlug, viewer)
	}

	@ApiOperation({ summary: 'Оновити контакти викладача' })
	@Patch(':teacherId/profile/contacts')
	@HttpCode(HttpStatus.NO_CONTENT)
	public updateContacts(
		@Param('teacherId') teacherId: string,
		@Body() dto: UpdateTeacherContactsDto,
		@Authorized() user: CurrentUser
	): Promise<void> {
		return this.service.updateContacts(teacherId, dto, user)
	}

	@ApiOperation({ summary: 'Замінити записи розділу профілю' })
	@ApiParam({ name: 'section', enum: TeacherProfileSection })
	@Put(':teacherId/profile/sections/:section')
	@HttpCode(HttpStatus.NO_CONTENT)
	public replaceEntries(
		@Param('teacherId') teacherId: string,
		@Param('section', new ParseEnumPipe(TeacherProfileSection))
		section: TeacherProfileSection,
		@Body() dto: ReplaceTeacherProfileEntriesDto,
		@Authorized() user: CurrentUser
	): Promise<void> {
		return this.service.replaceEntries(teacherId, section, dto, user)
	}

	@ApiOperation({ summary: 'Посилання до записів підвищення кваліфікації' })
	@Put(':teacherId/profile/qualification-links')
	@HttpCode(HttpStatus.NO_CONTENT)
	public updateQualificationLinks(
		@Param('teacherId') teacherId: string,
		@Body() dto: UpdateQualificationLinksDto,
		@Authorized() user: CurrentUser
	): Promise<void> {
		return this.service.updateQualificationLinks(teacherId, dto, user)
	}

	@ApiOperation({ summary: 'Завантажити фото викладача' })
	@Throttle({ default: { ttl: 60_000, limit: 10 } })
	@Post(':teacherId/profile/photo')
	@HttpCode(HttpStatus.OK)
	@UseInterceptors(
		FileInterceptor('file', {
			limits: { fileSize: UPLOAD_LIMITS.teacherPhoto, files: 1 }
		})
	)
	public uploadPhoto(
		@Param('teacherId') teacherId: string,
		@UploadedFile(
			new ParseFilePipe({
				validators: [
					new MaxFileSizeValidator({
						maxSize: UPLOAD_LIMITS.teacherPhoto
					}),
					new FileTypeValidator({
						fileType: /image\/(jpeg|png|webp)/
					})
				]
			})
		)
		file: Express.Multer.File,
		@Authorized() user: CurrentUser
	): Promise<{ photoUrl: string }> {
		return this.service.uploadPhoto(teacherId, file, user)
	}

	@ApiOperation({ summary: 'Видалити фото викладача' })
	@Delete(':teacherId/profile/photo')
	@HttpCode(HttpStatus.NO_CONTENT)
	public deletePhoto(
		@Param('teacherId') teacherId: string,
		@Authorized() user: CurrentUser
	): Promise<void> {
		return this.service.deletePhoto(teacherId, user)
	}

	@ApiOperation({ summary: 'Оновити документи про освіту з ЄДЕБО' })
	// Кожен виклик — 1–2 запити до ЄДЕБО.
	@Throttle({ default: { ttl: 60_000, limit: 5 } })
	@Post(':teacherId/profile/education/sync')
	@HttpCode(HttpStatus.OK)
	// Запити до ЄДЕБО — лише вручну з кабінету.
	@ApiKeyDenied()
	public syncEducation(
		@Param('teacherId') teacherId: string,
		@Authorized() user: CurrentUser
	) {
		return this.service.syncEducation(teacherId, user)
	}
}
