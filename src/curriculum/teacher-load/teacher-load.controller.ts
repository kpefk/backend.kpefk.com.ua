import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Patch,
	Post,
	Put,
	Query,
	Req
} from '@nestjs/common'
import {
	ApiBearerAuth,
	ApiOperation,
	ApiParam,
	ApiQuery,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { UserRole } from '@prisma/client'
import type { Request } from 'express'

import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'

import { DiplomaSupervisionService } from './diploma-supervision.service'
import {
	AssignDiplomaSupervisionDto,
	UpsertDiplomaQuotaDto
} from './dto/diploma-supervision.dto'
import {
	ConfirmSubjectAssignmentsDto,
	RevokeSubjectAssignmentsDto,
	SetDistributionModeDto,
	UpdateLessonAssignmentDto,
	UpdateSubjectAssignmentDto
} from './dto/subject-assignment.dto'
import { SubjectAssignmentsService } from './subject-assignments.service'
import { TeacherLoadService } from './teacher-load.service'

/** Ролі, що керують навантаженням (перегляд усіх + редагування чернеток). */
const MANAGER_ROLES = [
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
] as const

@ApiTags('Навчальний план — Педагогічне навантаження')
@ApiBearerAuth('access-token')
@Controller('teacher-load')
// За замовчуванням доступ лише керівництву; окремі ендпоінти послаблюють/звужують.
@Authorization(...MANAGER_ROLES)
@ApiKeyAccess('teacher-load')
export class TeacherLoadController {
	public constructor(
		private readonly teacherLoadService: TeacherLoadService,
		private readonly subjectAssignmentsService: SubjectAssignmentsService,
		private readonly diplomaSupervisionService: DiplomaSupervisionService
	) {}

	// ── Teacher self-service ───────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Моє педагогічне навантаження (для викладача)',
		description:
			'Повертає агреговане навантаження поточного користувача-викладача ' +
			'(резолвиться за сесією). Доступно викладачам і будь-якій ролі, ' +
			'що може мати картку викладача; без картки — порожня відповідь.'
	})
	@ApiQuery({ name: 'academicYear', required: false, example: '2024-2025' })
	@ApiResponse({ status: 200, description: 'MyTeacherLoadDto' })
	// Завідувач і диспетчер теж можуть викладати: доступ визначає картка
	// викладача (Teacher.userId), а не роль.
	@Authorization(
		UserRole.TEACHER,
		UserRole.HEAD_OF_DEPARTMENT,
		UserRole.SCHEDULE_DISPATCHER,
		...MANAGER_ROLES
	)
	@Get('my')
	@HttpCode(HttpStatus.OK)
	public getMy(
		@Authorized('id') userId: string,
		@Query('academicYear') academicYear?: string
	) {
		return this.teacherLoadService.generateMyLoad(userId, academicYear)
	}

	// ── Manager overview ───────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Зведене навантаження по всіх викладачах за рік',
		description:
			'Лише для керівництва. Агрегує всі робочі плани навчального року.'
	})
	@ApiQuery({ name: 'academicYear', required: true, example: '2024-2025' })
	@ApiResponse({ status: 200, description: 'AllTeachersLoadDto' })
	@Get('by-all-teachers')
	@HttpCode(HttpStatus.OK)
	public getAllTeachers(@Query('academicYear') academicYear: string) {
		return this.teacherLoadService.generateAllTeachersSummary(academicYear)
	}

	// ── Read-only computation ──────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Педагогічне навантаження по робочому навчальному плану',
		description:
			'Динамічно генерує зведення навантаження: групує компоненти по викладачах, ' +
			'застосовує правила множення годин (лекції × 1, решта × groupCount), ' +
			'повертає інформаційні сигнали щодо нормативів МОН №686.'
	})
	@ApiParam({ name: 'id', description: 'UUID робочого навчального плану' })
	@ApiResponse({ status: 200, description: 'TeacherLoadDto' })
	@ApiResponse({ status: 404, description: 'Робочий план не знайдено' })
	@Get('by-working-curriculum/:id')
	@HttpCode(HttpStatus.OK)
	public getByWorkingCurriculum(@Param('id') id: string) {
		return this.teacherLoadService.generateByWorkingCurriculum(id)
	}

	@ApiOperation({
		summary: 'Педагогічне навантаження по викладачу',
		description:
			'Повертає список TeacherLoadDto для всіх робочих планів, ' +
			'де цей викладач веде хоча б один компонент. ' +
			'Може бути відфільтровано за навчальним роком.'
	})
	@ApiParam({ name: 'teacherId', description: 'UUID викладача' })
	@ApiQuery({ name: 'academicYear', required: false, example: '2024-2025' })
	@ApiResponse({ status: 200, description: 'TeacherLoadDto[]' })
	@ApiResponse({ status: 404, description: 'Викладача не знайдено' })
	@Get('by-teacher/:teacherId')
	@HttpCode(HttpStatus.OK)
	public getByTeacher(
		@Param('teacherId') teacherId: string,
		@Query('academicYear') academicYear?: string
	) {
		return this.teacherLoadService.generateByTeacher(
			teacherId,
			academicYear
		)
	}

	// ── Subject assignments ────────────────────────────────────────────────────

	@ApiOperation({
		summary: 'Згенерувати DRAFT subject assignments',
		description:
			'Автоматично створює DRAFT записи з бюджету годин робочого плану. ' +
			'LECTURE + SEMINAR/CONSULTATION/SPRS + потокові PRACTICE/LAB → один спільний stream subject (groupId=null). ' +
			'PRACTICE/LAB у режимі PER_GROUP → окремий subject на кожну активну групу. ' +
			'Призначення викладачів з попередніх DRAFT зберігаються. ' +
			'CONFIRMED-записи не чіпаються.'
	})
	@ApiParam({
		name: 'workingCurriculumId',
		description: 'UUID робочого плану'
	})
	@ApiResponse({ status: 201, description: 'SubjectAssignmentDto[]' })
	@Post('subject-assignments/generate/:workingCurriculumId')
	@HttpCode(HttpStatus.CREATED)
	public generate(
		@Param('workingCurriculumId') workingCurriculumId: string,
		@Authorized('id') userId: string
	) {
		return this.subjectAssignmentsService.generate(
			workingCurriculumId,
			userId
		)
	}

	@ApiOperation({ summary: 'Отримати subject assignments по робочому плану' })
	@ApiQuery({
		name: 'workingCurriculumId',
		description: 'UUID робочого плану'
	})
	@ApiResponse({ status: 200, description: 'SubjectAssignmentDto[]' })
	@Get('subject-assignments')
	@HttpCode(HttpStatus.OK)
	public findAll(@Query('workingCurriculumId') workingCurriculumId: string) {
		return this.subjectAssignmentsService.findAll(workingCurriculumId)
	}

	@ApiOperation({
		summary: 'Оновити основного викладача компонента',
		description:
			'Оновлює primaryTeacherId subject assignment. ' +
			'Lesson overrides не змінюються — effectiveTeacher перераховується автоматично. ' +
			'[HARD BLOCK] якщо статус CONFIRMED.'
	})
	@ApiParam({ name: 'id', description: 'UUID subject assignment' })
	@ApiResponse({ status: 200, description: 'SubjectAssignmentDto' })
	@ApiResponse({
		status: 400,
		description: 'Підтверджені записи не можна редагувати'
	})
	@ApiResponse({ status: 404, description: 'Subject assignment не знайдено' })
	@Patch('subject-assignments/:id')
	@HttpCode(HttpStatus.OK)
	public updateSubjectAssignment(
		@Param('id') id: string,
		@Body() dto: UpdateSubjectAssignmentDto,
		@Authorized('id') userId: string
	) {
		return this.subjectAssignmentsService.updateSubject(id, dto, userId)
	}

	@ApiOperation({
		summary: 'Оновити викладача-виняток для виду заняття',
		description:
			'Оновлює overrideTeacherId lesson assignment. ' +
			'Якщо override == primary → автоматично очищається до null. ' +
			'[HARD BLOCK] subgroupNumber для LECTURE/SEMINAR/CONSULTATION/SPRS. ' +
			'[SOFT WARN] менше 10 студентів у підгрупі.'
	})
	@ApiParam({ name: 'id', description: 'UUID lesson assignment' })
	@ApiResponse({ status: 200, description: 'LessonAssignmentDto' })
	@ApiResponse({
		status: 400,
		description: 'Підтверджені записи / заборонена підгрупа'
	})
	@ApiResponse({ status: 404, description: 'Lesson assignment не знайдено' })
	@Patch('lesson-assignments/:id')
	@HttpCode(HttpStatus.OK)
	public updateLessonAssignment(
		@Param('id') id: string,
		@Body() dto: UpdateLessonAssignmentDto,
		@Authorized('id') userId: string
	) {
		return this.subjectAssignmentsService.updateLesson(id, dto, userId)
	}

	@ApiOperation({
		summary: 'Змінити режим розподілу практик/лаб (потік ↔ по групах)',
		description:
			'Оновлює practiceMode/labMode для ОК-семестру робочого плану і ' +
			'перегенеровує DRAFT-призначення під новий режим. [HARD BLOCK] якщо є CONFIRMED.'
	})
	@ApiResponse({
		status: 200,
		description: 'SubjectAssignmentDto[] (перегенеровано)'
	})
	@ApiResponse({
		status: 400,
		description: 'Навантаження вже підтверджено наказом'
	})
	@Patch('distribution-mode')
	@HttpCode(HttpStatus.OK)
	public setDistributionMode(
		@Body() dto: SetDistributionModeDto,
		@Authorized('id') userId: string
	) {
		return this.subjectAssignmentsService.setDistributionMode(dto, userId)
	}

	@ApiOperation({
		summary: 'Підтвердити навантаження наказом директора',
		description:
			'Переводить усі DRAFT записи у CONFIRMED, записує номер і дату наказу. ' +
			'Доступно лише ролям DIRECTOR та ADMINISTRATOR. ' +
			'[HARD BLOCK] якщо хтось з викладачів перевищує 720 × rate год/рік. ' +
			'[SOFT WARN] дата наказу після 01.09. ' +
			'Повертає ConfirmSubjectAssignmentsResultDto з попередженнями.'
	})
	@ApiResponse({
		status: 200,
		description: 'ConfirmSubjectAssignmentsResultDto'
	})
	@ApiResponse({
		status: 400,
		description: 'Немає DRAFT-записів / перевищення ліміту годин'
	})
	@ApiResponse({
		status: 403,
		description: 'Потрібна роль DIRECTOR або ADMINISTRATOR'
	})
	@Authorization('DIRECTOR', 'ADMINISTRATOR')
	@Post('subject-assignments/confirm')
	@HttpCode(HttpStatus.OK)
	public confirm(
		@Body() dto: ConfirmSubjectAssignmentsDto,
		@Authorized('id') userId: string
	) {
		return this.subjectAssignmentsService.confirm(dto, userId)
	}

	@ApiOperation({
		summary: 'Скасувати наказ (повернути навантаження у чернетку)',
		description:
			'Повертає всі CONFIRMED записи робочого плану у статус DRAFT, очищає ' +
			'номер/дату наказу та підпис директора. Дія фіксується в журналі аудиту. ' +
			'Лише ролі DIRECTOR та ADMINISTRATOR.'
	})
	@ApiResponse({
		status: 200,
		description: 'RevokeSubjectAssignmentsResultDto'
	})
	@ApiResponse({ status: 400, description: 'Немає підтверджених записів' })
	@ApiResponse({
		status: 403,
		description: 'Потрібна роль DIRECTOR або ADMINISTRATOR'
	})
	@Authorization('DIRECTOR', 'ADMINISTRATOR')
	@Post('subject-assignments/revoke')
	@HttpCode(HttpStatus.OK)
	public revoke(
		@Body() dto: RevokeSubjectAssignmentsDto,
		@Authorized('id') userId: string,
		@Req() req: Request
	) {
		return this.subjectAssignmentsService.revoke(dto, userId, req)
	}

	// ── Diploma supervision (п.20 Наказу №686) ────────────────────────────────
	// Персональна прив'язка «студент → керівник/консультант», поза DRAFT/CONFIRMED
	// workflow вище — завжди активне призначення.

	@ApiOperation({
		summary: 'Студенти + призначені керівники/консультанти дипломних робіт',
		description:
			"Повертає студентів груп, прив'язаних до робочого плану, з поточними " +
			'призначеннями на заданий дипломний компонент-семестр і обчисленими годинами ' +
			'(16 / кількість призначених цьому студенту, Наказ МОН №686 п.20).'
	})
	@ApiQuery({
		name: 'workingCurriculumId',
		description: 'UUID робочого плану'
	})
	@ApiQuery({
		name: 'componentTermId',
		description: 'UUID дипломного компонент-семестру'
	})
	@ApiResponse({ status: 200, description: 'DiplomaStudentRowDto[]' })
	@Get('diploma-supervision')
	@HttpCode(HttpStatus.OK)
	public listDiplomaSupervision(
		@Query('workingCurriculumId') workingCurriculumId: string,
		@Query('componentTermId') componentTermId: string
	) {
		return this.diplomaSupervisionService.listAssignableStudents(
			workingCurriculumId,
			componentTermId
		)
	}

	@ApiOperation({
		summary: 'Призначити керівника чи консультанта дипломної роботи',
		description:
			'[SOFT WARN] якщо керівник вже має ≥ 8 дипломних робіт цього навчального року ' +
			'(Наказ МОН №686 п.20).'
	})
	@ApiResponse({
		status: 201,
		description: 'AssignDiplomaSupervisionResultDto'
	})
	@ApiResponse({
		status: 400,
		description: 'Цей викладач вже призначений цьому студенту'
	})
	@Post('diploma-supervision')
	@HttpCode(HttpStatus.CREATED)
	public assignDiplomaSupervision(
		@Body() dto: AssignDiplomaSupervisionDto,
		@Authorized('id') userId: string
	) {
		return this.diplomaSupervisionService.assign(dto, userId)
	}

	@ApiOperation({
		summary: 'Зняти призначення керівника/консультанта дипломної роботи'
	})
	@ApiParam({ name: 'id', description: 'UUID призначення' })
	@ApiResponse({ status: 200, description: 'OK' })
	@Delete('diploma-supervision/:id')
	@HttpCode(HttpStatus.OK)
	public unassignDiplomaSupervision(@Param('id') id: string) {
		return this.diplomaSupervisionService.unassign(id)
	}

	// ── Diploma supervision quotas (заздалегідь, до реального розподілу в березні) ──

	@ApiOperation({
		summary: 'Квоти керівництва дипломними роботами на рік',
		description:
			'Повертає всі квоти (`DiplomaSupervisionQuota`), встановлені на заданий ' +
			'навчальний рік, разом із фактичною кількістю вже призначених робіт.'
	})
	@ApiQuery({ name: 'academicYear', required: true, example: '2024-2025' })
	@ApiResponse({ status: 200, description: 'DiplomaQuotaRowDto[]' })
	@Get('diploma-quota')
	@HttpCode(HttpStatus.OK)
	public listDiplomaQuotas(@Query('academicYear') academicYear: string) {
		return this.diplomaSupervisionService.listQuotas(academicYear)
	}

	@ApiOperation({
		summary: 'Встановити/оновити квоту керівництва дипломними роботами',
		description:
			'Квота — на рівні (викладач × навчальний рік), незалежно від робочого ' +
			'плану. Жорстко обмежує нові призначення ролі SUPERVISOR в березні ' +
			'(DiplomaSupervisionService.assign()) і враховується в hard-block ' +
			'720×ставка при підтвердженні наказу.'
	})
	@ApiResponse({ status: 200, description: 'DiplomaQuotaRowDto' })
	@Put('diploma-quota')
	@HttpCode(HttpStatus.OK)
	public upsertDiplomaQuota(
		@Body() dto: UpsertDiplomaQuotaDto,
		@Authorized('id') userId: string
	) {
		return this.diplomaSupervisionService.upsertQuota(dto, userId)
	}

	@ApiOperation({
		summary: 'Видалити квоту керівництва дипломними роботами',
		description:
			'Повертає викладача до орієнтовного нормативу (NORM_MAX_DIPLOMA_WORKS_PER_TEACHER) без hard-block.'
	})
	@ApiParam({ name: 'id', description: 'UUID квоти' })
	@ApiResponse({ status: 200, description: 'OK' })
	@Delete('diploma-quota/:id')
	@HttpCode(HttpStatus.OK)
	public deleteDiplomaQuota(@Param('id') id: string) {
		return this.diplomaSupervisionService.deleteQuota(id)
	}
}
