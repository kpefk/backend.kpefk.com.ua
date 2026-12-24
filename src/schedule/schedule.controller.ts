import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	ParseUUIDPipe,
	Patch,
	Post,
	Query,
	Res
} from '@nestjs/common'
import {
	ApiBearerAuth,
	ApiOperation,
	ApiQuery,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { UserRole } from '@prisma/client'
import type { Response } from 'express'

import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'

import {
	CreatePracticePeriodsDto,
	PracticePeriodsQueryDto,
	UpdatePracticePeriodDto
} from './dto/practice-period.dto'
import { MyScheduleDto, MyScheduleQueryDto } from './dto/schedule-me.dto'
import {
	AcademicYearQueryDto,
	DayScheduleQueryDto,
	PeriodQueryDto,
	PlacementOptionsQueryDto,
	ScheduleQueryDto
} from './dto/schedule-query.dto'
import {
	AutoAssignRoomsDto,
	ClearScheduleDto,
	CopyScheduleDto,
	CopyWeekDto,
	CreateScheduleEntryDto,
	CreateSubstitutionDto,
	GenerateAllSchedulesDto,
	GenerateScheduleDto,
	MassReplaceDto,
	PublishManySchedulesDto,
	SetEntryLockDto,
	SetHomeroomDto,
	SetSchedulePeriodDto,
	SwapScheduleEntriesDto,
	UpdateScheduleEntryDto,
	UpdateScheduleSettingsDto
} from './dto/schedule.dto'
import { ScheduleAuditService } from './schedule-audit.service'
import { ScheduleExportService } from './schedule-export.service'
import { ScheduleGeneratorService } from './schedule-generator.service'
import { ScheduleMeService } from './schedule-me.service'
import { SchedulePracticeService } from './schedule-practice.service'
import { ScheduleSettingsService } from './schedule-settings.service'
import { ScheduleSubstitutionService } from './schedule-substitution.service'
import { ScheduleService } from './schedule.service'

/** Ролі, що складають розклад: диспетчер розкладу + керівництво. */
const DISPATCHER_ROLES = [
	UserRole.SCHEDULE_DISPATCHER,
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

@ApiTags('Розклад занять')
@ApiBearerAuth('access-token')
@Controller('schedule')
// Перегляд розкладу доступний будь-якому автентифікованому користувачу
// (студенти бачать свою групу, можуть переглядати інші). Генерація та
// редагування звужені до DISPATCHER_ROLES на рівні окремих методів.
@Authorization()
@ApiKeyAccess('schedule')
export class ScheduleController {
	public constructor(
		private readonly scheduleService: ScheduleService,
		private readonly generatorService: ScheduleGeneratorService,
		private readonly settingsService: ScheduleSettingsService,
		private readonly substitutionService: ScheduleSubstitutionService,
		private readonly exportService: ScheduleExportService,
		private readonly practiceService: SchedulePracticeService,
		private readonly audit: ScheduleAuditService,
		private readonly meService: ScheduleMeService
	) {}

	// ── Read ───────────────────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Розклад групи на семестр',
		description:
			'Повертає ScheduleResponseDto. Якщо для групи немає РНП на рік — ' +
			'schedule = null, hasWorkingCurriculum = false і відповідне попередження.'
	})
	@ApiQuery({ name: 'groupId', required: true })
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@ApiQuery({
		name: 'semesterNumber',
		required: true,
		example: 1,
		description: 'Семестр навчального року: 1 = осінній, 2 = весняний.'
	})
	@Get()
	@HttpCode(HttpStatus.OK)
	public async getSchedule(@Query() query: ScheduleQueryDto) {
		return this.scheduleService.getSchedule(
			query.groupId,
			query.academicYear,
			await this.planSemester(query)
		)
	}

	@ApiOperation({
		summary: 'Мій розклад по датах (мобільний застосунок)',
		description:
			'Конкретні заняття поточного користувача на кожну дату діапазону ' +
			'(до 31 дня): лише опубліковані розклади, парність тижня з періоду ' +
			'розкладу, суботні дати, підгрупа студента, заміни (скасовані — ' +
			"status: 'CANCELLED', змінені — change: { type, before, after, reason }) " +
			'і час дзвінків.'
	})
	@ApiResponse({ status: 200, type: MyScheduleDto })
	@Get('me')
	@HttpCode(HttpStatus.OK)
	public getMySchedule(
		@Authorized('id') userId: string,
		@Query() query: MyScheduleQueryDto
	): Promise<MyScheduleDto> {
		return this.meService.getMySchedule(userId, query.from, query.to)
	}

	@ApiOperation({
		summary: 'Групи для селектора розкладу (з прапором наявності РНП)'
	})
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@Get('eligible-groups')
	@HttpCode(HttpStatus.OK)
	public getEligibleGroups(@Query() query: AcademicYearQueryDto) {
		return this.scheduleService.getEligibleGroups(query.academicYear)
	}

	@ApiOperation({
		summary: 'Зведений розклад усіх груп за рік (перегляд «Усі групи»)'
	})
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@Get('all')
	@HttpCode(HttpStatus.OK)
	public getAll(@Query() query: AcademicYearQueryDto) {
		return this.scheduleService.getAllSchedules(query.academicYear)
	}

	@ApiOperation({
		summary: 'Денна сітка всіх груп (Фаза 7)',
		description:
			'Рядки — групи, колонки — пари. На відміну від /schedule/all тут ' +
			'рахуються конфлікти: це екран, де видно викладача одночасно ' +
			'у двох групах. Архівні групи не показуються.'
	})
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@ApiQuery({
		name: 'term',
		required: true,
		example: 1,
		description: 'Позиція семестру в році: 1 = осінній, 2 = весняний.'
	})
	@ApiQuery({ name: 'dayOfWeek', required: true, example: 1 })
	@ApiQuery({ name: 'weekParity', required: true, example: 'EVERY' })
	@Get('day')
	@HttpCode(HttpStatus.OK)
	public getDaySchedule(@Query() query: DayScheduleQueryDto) {
		return this.scheduleService.getDaySchedule(query)
	}

	@ApiOperation({ summary: 'Розклад викладача за період (ТЗ §3.10)' })
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@ApiQuery({
		name: 'semesterNumber',
		required: true,
		example: 1,
		description: 'Семестр навчального року: 1 = осінній, 2 = весняний.'
	})
	@Get('by-teacher/:teacherId')
	@HttpCode(HttpStatus.OK)
	public getByTeacher(
		@Param('teacherId') teacherId: string,
		@Query() query: PeriodQueryDto
	) {
		return this.scheduleService.getByTeacher(
			teacherId,
			query.academicYear,
			query.semesterNumber
		)
	}

	@ApiOperation({ summary: 'Розклад аудиторії за період (ТЗ §3.10)' })
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@ApiQuery({
		name: 'semesterNumber',
		required: true,
		example: 1,
		description: 'Семестр навчального року: 1 = осінній, 2 = весняний.'
	})
	@Get('by-classroom/:classroomId')
	@HttpCode(HttpStatus.OK)
	public getByClassroom(
		@Param('classroomId') classroomId: string,
		@Query() query: PeriodQueryDto
	) {
		return this.scheduleService.getByClassroom(
			classroomId,
			query.academicYear,
			query.semesterNumber
		)
	}

	@ApiOperation({
		summary: 'Дисципліни РНП, доступні для ручного додавання в розклад'
	})
	@ApiQuery({ name: 'groupId', required: true })
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@ApiQuery({
		name: 'semesterNumber',
		required: true,
		example: 1,
		description: 'Семестр навчального року: 1 = осінній, 2 = весняний.'
	})
	@Authorization(...DISPATCHER_ROLES)
	@Get('available-subjects')
	@HttpCode(HttpStatus.OK)
	public async getAvailableSubjects(@Query() query: ScheduleQueryDto) {
		return this.scheduleService.getAvailableSubjects(
			query.groupId,
			query.academicYear,
			await this.planSemester(query)
		)
	}

	// ── Прогрес і пул нерозставлених пар (Фаза 5) ──────────────────────────────

	@ApiOperation({
		summary: 'Прогрес розкладу групи + пул нерозставлених пар',
		description:
			'Скільки пар кожної (дисципліна × вид заняття) треба за РНП і ' +
			'скільки вже стоїть у сітці. Пул нерозставлених — позиції з ' +
			'remainingPairs > 0. Норму рахує те саме ядро, що й генератор.'
	})
	@ApiQuery({ name: 'groupId', required: true })
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@ApiQuery({
		name: 'semesterNumber',
		required: true,
		example: 1,
		description: 'Семестр навчального року: 1 = осінній, 2 = весняний.'
	})
	@Authorization(...DISPATCHER_ROLES)
	@Get('progress')
	@HttpCode(HttpStatus.OK)
	public async getProgress(@Query() query: ScheduleQueryDto) {
		return this.scheduleService.getProgress(
			query.groupId,
			query.academicYear,
			await this.planSemester(query)
		)
	}

	@ApiOperation({
		summary: 'Куди можна поставити конкретну пару',
		description:
			'Доступність КОЖНОЇ клітинки сітки з причинами недоступності — ' +
			'для підсвітки валідних зон на старті перетягування.'
	})
	@ApiQuery({ name: 'groupId', required: true })
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@ApiQuery({
		name: 'semesterNumber',
		required: true,
		example: 1,
		description: 'Семестр навчального року: 1 = осінній, 2 = весняний.'
	})
	@ApiQuery({ name: 'curriculumComponentTermId', required: true })
	@ApiQuery({ name: 'lessonType', required: true, example: 'LECTURE' })
	@ApiQuery({ name: 'weekParity', required: true, example: 'EVERY' })
	@ApiQuery({ name: 'subgroupNumber', required: false })
	@ApiQuery({ name: 'teacherId', required: false })
	@ApiQuery({ name: 'classroomId', required: false })
	@ApiQuery({
		name: 'excludeEntryId',
		required: false,
		description:
			'Заняття, яке переставляють — його клітинка не рахується зайнятою.'
	})
	@Authorization(...DISPATCHER_ROLES)
	@Get('placement-options')
	@HttpCode(HttpStatus.OK)
	public async getPlacementOptions(@Query() query: PlacementOptionsQueryDto) {
		return this.scheduleService.getPlacementOptions({
			...query,
			semesterNumber: await this.planSemester(query)
		})
	}

	// ── Settings (ТЗ §3.4 — Адміністратор системи) ─────────────────────────────

	@ApiOperation({ summary: 'Налаштування розкладу (ліміти пар на день)' })
	@Get('settings')
	@HttpCode(HttpStatus.OK)
	public getSettings() {
		return this.settingsService.get()
	}

	@ApiOperation({ summary: 'Оновити налаштування розкладу' })
	@Authorization(UserRole.ADMINISTRATOR)
	@Patch('settings')
	@HttpCode(HttpStatus.OK)
	public updateSettings(@Body() dto: UpdateScheduleSettingsDto) {
		return this.settingsService.update(dto)
	}

	// ── Generate ─────────────────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Згенерувати розклад (жадібна евристика)',
		description:
			'Перегенеровує розклад групи з РНП + педагогічного навантаження, ' +
			'уникаючи конфліктів викладача/групи/аудиторії. Чужі групи не чіпаються. ' +
			'Повертає GenerateScheduleResultDto з попередженнями.'
	})
	@ApiResponse({ status: 201, description: 'GenerateScheduleResultDto' })
	@ApiResponse({ status: 404, description: 'Немає РНП для групи на рік' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('generate')
	@HttpCode(HttpStatus.CREATED)
	public async generate(
		@Body() dto: GenerateScheduleDto,
		@Authorized('id') userId: string
	) {
		const result = await this.generatorService.generate(
			{ ...dto, semesterNumber: await this.planSemester(dto) },
			userId
		)
		await this.audit.record(userId, 'GENERATE', result.schedule.id, {
			groupId: dto.groupId,
			semesterNumber: dto.semesterNumber,
			entries: result.schedule.entries.length
		})
		return result
	}

	@ApiOperation({
		summary:
			'Масова генерація розкладу (всім / за курсами / обраним групам)',
		description:
			'Без фільтрів перегенеровує розклади всіх груп із РНП на обраний ' +
			'рік+семестр. Можна звузити явним списком groupIds АБО курсами ' +
			'courses (не одночасно). Групи опрацьовуються послідовно з урахуванням ' +
			'зайнятості викладачів/аудиторій. Групи, яким згенерувати не вдалося, ' +
			'повертаються в results із поясненням.'
	})
	@ApiResponse({ status: 201, description: 'GenerateAllResultDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('generate-all')
	@HttpCode(HttpStatus.CREATED)
	public async generateAll(
		@Body() dto: GenerateAllSchedulesDto,
		@Authorized('id') userId: string
	) {
		const result = await this.generatorService.generateAll(dto, userId)
		await this.audit.record(userId, 'GENERATE_ALL', dto.academicYear, {
			semesterNumber: dto.semesterNumber,
			groupsProcessed: result.groupsProcessed,
			totalEntries: result.totalEntries,
			// Який саме набір груп запускали (Фаза 3).
			scope: dto.groupIds?.length
				? { kind: 'groups', count: dto.groupIds.length }
				: dto.courses?.length
					? { kind: 'courses', courses: dto.courses }
					: { kind: 'all' }
		})
		return result
	}

	// ── Manual editing ───────────────────────────────────────────────────────────

	@ApiOperation({ summary: 'Додати заняття вручну' })
	@ApiResponse({ status: 201, description: 'ScheduleDto (перерахований)' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('entries')
	@HttpCode(HttpStatus.CREATED)
	public async createEntry(
		@Body() dto: CreateScheduleEntryDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.createEntry({
			...dto,
			semesterNumber: await this.planSemester(dto)
		})
		await this.audit.record(userId, 'ENTRY_CREATE', result.id, {
			subject: dto.curriculumComponentTermId,
			lessonType: dto.lessonType
		})
		return result
	}

	@ApiOperation({
		summary: 'Редагувати заняття (перенести/змінити викладача/аудиторію)'
	})
	@ApiResponse({ status: 200, description: 'ScheduleDto (перерахований)' })
	@Authorization(...DISPATCHER_ROLES)
	@Patch('entries/:id')
	@HttpCode(HttpStatus.OK)
	public async updateEntry(
		@Param('id') id: string,
		@Body() dto: UpdateScheduleEntryDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.updateEntry(id, dto)
		await this.audit.record(userId, 'ENTRY_UPDATE', result.id, {
			entryId: id
		})
		return result
	}

	@ApiOperation({ summary: 'Поміняти місцями два заняття (drag & drop)' })
	@ApiResponse({
		status: 200,
		description: 'ScheduleDto (перерахований з конфліктами)'
	})
	@Authorization(...DISPATCHER_ROLES)
	@Post('entries/swap')
	@HttpCode(HttpStatus.OK)
	public async swapEntries(
		@Body() dto: SwapScheduleEntriesDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.swapEntries(dto)
		await this.audit.record(userId, 'ENTRY_SWAP', result.id, {
			a: dto.entryAId,
			b: dto.entryBId
		})
		return result
	}

	@ApiOperation({ summary: 'Масова заміна викладача/аудиторії (ТЗ §3.8)' })
	@ApiResponse({ status: 200, description: 'ScheduleDto (перерахований)' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('entries/mass-replace')
	@HttpCode(HttpStatus.OK)
	public async massReplace(
		@Body() dto: MassReplaceDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.massReplace(dto)
		await this.audit.record(userId, 'MASS_REPLACE', result.id, {
			count: dto.entryIds.length
		})
		return result
	}

	@ApiOperation({
		summary: 'Закріпити / зняти закріплення занять (Фаза 1)',
		description:
			'Закріплене заняття переживає перегенерацію розкладу групи і не ' +
			'звільняє свій слот. Один запис — масив із одного id. Захищає лише ' +
			'від генерації: явне видалення заняття працює як і раніше.'
	})
	@ApiResponse({ status: 200, description: 'ScheduleDto (перерахований)' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('entries/lock')
	@HttpCode(HttpStatus.OK)
	public async setEntryLock(
		@Body() dto: SetEntryLockDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.setEntryLock(dto)
		await this.audit.record(userId, 'ENTRY_LOCK', result.id, {
			count: dto.entryIds.length,
			isLocked: dto.isLocked
		})
		return result
	}

	@ApiOperation({ summary: 'Видалити заняття' })
	@ApiResponse({ status: 200, description: 'ScheduleDto (перерахований)' })
	@Authorization(...DISPATCHER_ROLES)
	@Delete('entries/:id')
	@HttpCode(HttpStatus.OK)
	public async deleteEntry(
		@Param('id') id: string,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.deleteEntry(id)
		await this.audit.record(userId, 'ENTRY_DELETE', result.id, {
			entryId: id
		})
		return result
	}

	// ── Homeroom (ТЗ §3.5) ──────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Призначити/прибрати день виховної години для групи'
	})
	@ApiResponse({ status: 200, description: 'ScheduleDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('homeroom')
	@HttpCode(HttpStatus.OK)
	public async setHomeroom(
		@Body() dto: SetHomeroomDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.setHomeroom({
			...dto,
			semesterNumber: await this.planSemester(dto)
		})
		await this.audit.record(userId, 'HOMEROOM_SET', result.id, {
			dayOfWeek: dto.dayOfWeek
		})
		return result
	}

	// ── Період дії ──────────────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Задати період дії розкладу (з якого по яке число)',
		description:
			'Обидві дати null — повернути типовий період: від початку семестру ' +
			'на тижні теоретичного навчання за графіком навчального процесу.'
	})
	@ApiResponse({ status: 200, description: 'ScheduleDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('period')
	@HttpCode(HttpStatus.OK)
	public async setPeriod(
		@Body() dto: SetSchedulePeriodDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.setPeriod({
			...dto,
			semesterNumber: await this.planSemester(dto)
		})
		await this.audit.record(userId, 'PERIOD_SET', result.id, {
			validFrom: dto.validFrom,
			validTo: dto.validTo
		})
		return result
	}

	// ── Copy as template (ТЗ §3.8) ──────────────────────────────────────────────

	@ApiOperation({
		summary: 'Скопіювати розклад як шаблон у цільову групу/семестр'
	})
	@ApiResponse({ status: 201, description: 'ScheduleDto (цільовий)' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('copy')
	@HttpCode(HttpStatus.CREATED)
	public async copySchedule(
		@Body() dto: CopyScheduleDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.copySchedule({
			...dto,
			toSemesterNumber: await this.planSemester({
				groupId: dto.toGroupId,
				academicYear: dto.toAcademicYear,
				semesterNumber: dto.toSemesterNumber
			})
		})
		await this.audit.record(userId, 'COPY', result.id, {
			from: dto.fromScheduleId
		})
		return result
	}

	// ── Substitutions (ТЗ §3.8, §7.3) ───────────────────────────────────────────

	@ApiOperation({ summary: 'Створити/оновити заміну заняття на дату' })
	@ApiResponse({ status: 200, description: 'ScheduleDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('substitutions')
	@HttpCode(HttpStatus.OK)
	public async upsertSubstitution(
		@Body() dto: CreateSubstitutionDto,
		@Authorized('id') userId: string
	) {
		const result = await this.substitutionService.upsert(dto, userId)
		await this.audit.record(userId, 'SUBSTITUTION_SET', result.id, {
			entryId: dto.entryId,
			type: dto.type,
			date: dto.date
		})
		return result
	}

	@ApiOperation({ summary: 'Видалити заміну заняття' })
	@ApiResponse({ status: 200, description: 'ScheduleDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Delete('substitutions/:id')
	@HttpCode(HttpStatus.OK)
	public async removeSubstitution(
		@Param('id') id: string,
		@Authorized('id') userId: string
	) {
		const result = await this.substitutionService.remove(id, userId)
		await this.audit.record(userId, 'SUBSTITUTION_DELETE', result.id, {
			subId: id
		})
		return result
	}

	// ── Practice periods (наказ МОН № 510, Положення про практичну підготовку) ──

	@ApiOperation({
		summary: 'Періоди практики групи за навчальний рік',
		description:
			'У ці дні (або обрані дні / пари) аудиторних занять у групи немає: ' +
			'розклад і журнал їх не показують.'
	})
	@Get('practice-periods')
	@HttpCode(HttpStatus.OK)
	public listPracticePeriods(@Query() query: PracticePeriodsQueryDto) {
		return this.practiceService.list(query.groupId, query.academicYear)
	}

	@ApiOperation({
		summary: 'Практики з РНП групи й групи з тим самим РНП'
	})
	@Authorization(...DISPATCHER_ROLES)
	@Get('practice-options')
	@HttpCode(HttpStatus.OK)
	public practiceOptions(@Query() query: PracticePeriodsQueryDto) {
		return this.practiceService.options(query.groupId, query.academicYear)
	}

	@ApiOperation({
		summary: 'Задати період практики одній або кільком групам одного РНП'
	})
	@Authorization(...DISPATCHER_ROLES)
	@Post('practice-periods')
	@HttpCode(HttpStatus.OK)
	public async createPracticePeriods(
		@Body() dto: CreatePracticePeriodsDto,
		@Authorized('id') userId: string
	) {
		const result = await this.practiceService.create(dto, userId)
		for (const p of result) {
			await this.audit.record(userId, 'PRACTICE_PERIOD_CREATE', p.id, {
				groupId: p.groupId,
				componentTermId: p.curriculumComponentTermId,
				dateFrom: p.dateFrom,
				dateTo: p.dateTo,
				mode: p.mode
			})
		}
		return result
	}

	@ApiOperation({ summary: 'Змінити період практики' })
	@Authorization(...DISPATCHER_ROLES)
	@Patch('practice-periods/:id')
	@HttpCode(HttpStatus.OK)
	public async updatePracticePeriod(
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() dto: UpdatePracticePeriodDto,
		@Authorized('id') userId: string
	) {
		const result = await this.practiceService.update(id, dto)
		await this.audit.record(userId, 'PRACTICE_PERIOD_UPDATE', id, {
			groupId: result.groupId,
			dateFrom: result.dateFrom,
			dateTo: result.dateTo,
			mode: result.mode
		})
		return result
	}

	@ApiOperation({ summary: 'Видалити період практики' })
	@Authorization(...DISPATCHER_ROLES)
	@Delete('practice-periods/:id')
	@HttpCode(HttpStatus.OK)
	public async removePracticePeriod(
		@Param('id', new ParseUUIDPipe()) id: string,
		@Authorized('id') userId: string
	) {
		const result = await this.practiceService.remove(id)
		await this.audit.record(userId, 'PRACTICE_PERIOD_DELETE', id, {
			groupId: result.groupId
		})
		return result
	}

	// ── Audit log (ТЗ §7.6) ─────────────────────────────────────────────────────

	@ApiOperation({ summary: 'Журнал змін розкладу' })
	@Authorization(...DISPATCHER_ROLES)
	@Get(':id/audit')
	@HttpCode(HttpStatus.OK)
	public getAudit(@Param('id') id: string) {
		return this.audit.list(id)
	}

	// ── Export (ТЗ §3.11) ───────────────────────────────────────────────────────

	@ApiOperation({ summary: 'Експорт розкладу групи в iCalendar (.ics)' })
	@ApiQuery({ name: 'groupId', required: true })
	@ApiQuery({ name: 'academicYear', required: true, example: '2025-2026' })
	@ApiQuery({
		name: 'semesterNumber',
		required: true,
		example: 1,
		description: 'Семестр навчального року: 1 = осінній, 2 = весняний.'
	})
	@Get('export/ics')
	public async exportIcs(
		@Query() query: ScheduleQueryDto,
		@Res() res: Response
	) {
		const { filename, content } = await this.exportService.toIcs(
			query.groupId,
			query.academicYear,
			await this.planSemester(query)
		)
		res.setHeader('Content-Type', 'text/calendar; charset=utf-8')
		res.setHeader(
			'Content-Disposition',
			`attachment; filename="${filename}"`
		)
		res.end(content)
	}

	// ── Масове очищення (Фаза 7) ────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Очистити розклад групи',
		description:
			'ALL — видалити всі заняття, зокрема закріплені. KEEP_LOCKED — лише ' +
			'незакріплені; оскільки ручне створення й редагування закріплюють ' +
			'автоматично, це те саме, що «видалити лише згенероване».'
	})
	@ApiResponse({ status: 200, description: 'ClearScheduleResultDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post(':id/clear')
	@HttpCode(HttpStatus.OK)
	public async clearSchedule(
		@Param('id') id: string,
		@Body() dto: ClearScheduleDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.clearSchedule(id, dto.mode)
		await this.audit.record(userId, 'CLEAR', result.schedule.id, {
			mode: dto.mode,
			deletedCount: result.deletedCount,
			keptLockedCount: result.keptLockedCount
		})
		return result
	}

	// ── Копіювання тижня ────────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Скопіювати непарний тиждень на парний або навпаки',
		description:
			'Протилежний тиждень стає копією обраного: його власні заняття ' +
			'видаляються, заняття тижня-джерела дублюються з протилежною парністю ' +
			'(закріпленими). Заняття «щотижня» не змінюються.'
	})
	@ApiResponse({ status: 200, description: 'CopyWeekResultDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post(':id/copy-week')
	@HttpCode(HttpStatus.OK)
	public async copyWeek(
		@Param('id') id: string,
		@Body() dto: CopyWeekDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.copyWeek(id, dto.from)
		await this.audit.record(userId, 'COPY_WEEK', id, {
			from: dto.from,
			copiedCount: result.copiedCount,
			replacedCount: result.replacedCount
		})
		return {
			schedule: await this.scheduleService.toScheduleDto(id),
			copiedCount: result.copiedCount,
			replacedCount: result.replacedCount
		}
	}

	// ── Undo generation (Фаза 2) ────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Скасувати останню генерацію розкладу',
		description:
			'Повертає розклад у стан ПЕРЕД останньою генерацією зі знімка. ' +
			'Разом із генерацією скасовує й ручні правки, зроблені після неї. ' +
			'Знімок після успішного відкату видаляється.'
	})
	@ApiResponse({ status: 200, description: 'UndoGenerationResultDto' })
	@ApiResponse({ status: 404, description: 'Знімка для відкату немає' })
	@Authorization(...DISPATCHER_ROLES)
	@Post(':id/undo-generation')
	@HttpCode(HttpStatus.OK)
	public async undoGeneration(
		@Param('id') id: string,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.undoGeneration(id)
		await this.audit.record(userId, 'GENERATE_UNDO', result.schedule.id, {
			restoredEntries: result.restoredEntries,
			warnings: result.warnings.length
		})
		return result
	}

	// ── Publish ──────────────────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Опублікувати розклад',
		description:
			'Блокується, якщо є конфлікти зайнятості викладача або аудиторії ' +
			'(Фаза 4). Інші конфлікти — ліміт пар на день, тип і місткість ' +
			'аудиторії — лишаються попередженнями і публікацію не зупиняють.'
	})
	@ApiResponse({ status: 200, description: 'ScheduleDto' })
	@ApiResponse({
		status: 400,
		description:
			'Є блокуючі конфлікти. Тіло містить blockingConflicts: BlockingConflictDto[].'
	})
	@Authorization(...DISPATCHER_ROLES)
	@Post(':id/publish')
	@HttpCode(HttpStatus.OK)
	public async publish(
		@Param('id') id: string,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.setStatus(id, true)
		await this.audit.record(userId, 'PUBLISH', result.id)
		return result
	}

	@ApiOperation({
		summary: 'Затвердити (опублікувати) кілька розкладів одразу',
		description:
			'Режим «Всі групи». Кожен розклад перевіряється окремо: розклади з ' +
			'блокуючими конфліктами (зайнятий викладач/аудиторія) лишаються ' +
			'чернетками й повертаються в skipped, решта публікуються. Порожні ' +
			'та вже опубліковані розклади не змінюються.'
	})
	@ApiResponse({ status: 200, description: 'PublishManyResultDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('publish-many')
	@HttpCode(HttpStatus.OK)
	public async publishMany(
		@Body() dto: PublishManySchedulesDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.publishMany(dto.scheduleIds)
		await this.audit.record(userId, 'PUBLISH_MANY', 'bulk', {
			requested: dto.scheduleIds.length,
			published: result.published,
			skipped: result.skipped.map(s => s.scheduleId)
		})
		return result
	}

	@ApiOperation({
		summary: 'Автоматично замінити зайняті аудиторії',
		description:
			'Для занять із конфліктом «аудиторія зайнята» підбирає вільну: ' +
			'спершу кабінет, завідувач якого — викладач пари, далі кабінет без ' +
			'завідувача, далі будь-яку вільну. Змінені заняття закріплюються.'
	})
	@ApiResponse({ status: 200, description: 'AutoAssignRoomsResultDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post('auto-assign-rooms')
	@HttpCode(HttpStatus.OK)
	public async autoAssignRooms(
		@Body() dto: AutoAssignRoomsDto,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.autoAssignRooms(
			dto.scheduleIds
		)
		await this.audit.record(userId, 'AUTO_ASSIGN_ROOMS', 'bulk', {
			scheduleIds: dto.scheduleIds,
			reassigned: result.reassigned,
			ownRoom: result.ownRoom,
			unresolved: result.unresolved
		})
		return result
	}

	@ApiOperation({ summary: 'Повернути розклад у чернетку' })
	@ApiResponse({ status: 200, description: 'ScheduleDto' })
	@Authorization(...DISPATCHER_ROLES)
	@Post(':id/unpublish')
	@HttpCode(HttpStatus.OK)
	public async unpublish(
		@Param('id') id: string,
		@Authorized('id') userId: string
	) {
		const result = await this.scheduleService.setStatus(id, false)
		await this.audit.record(userId, 'UNPUBLISH', result.id)
		return result
	}

	/**
	 * API розкладу приймає семестр навчального року (1 / 2); сервіси працюють
	 * із наскрізним семестром групи (3, 4, 5…) — переводимо на вході.
	 */
	private planSemester(query: {
		groupId: string
		academicYear: string
		semesterNumber: number
	}): Promise<number> {
		return this.scheduleService.planSemester(
			query.groupId,
			query.academicYear,
			query.semesterNumber
		)
	}
}
