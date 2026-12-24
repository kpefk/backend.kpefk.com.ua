import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	ParseUUIDPipe,
	Post,
	Query
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { UserRole } from '@prisma/client'

import { ATTENDANCE_ROLES } from '@/attendance/attendance.constants'
import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'

import {
	ArchiveClassroomCoursesDto,
	type ArchiveCoursesResultDto,
	type ClassroomCoursesDto,
	type ClassroomCourseStateDto,
	type ClassroomCourseWorkDto,
	type ClassroomLessonDto,
	ClassroomLessonsQueryDto,
	CreateClassroomCoursesDto,
	type CreateCourseResultDto,
	GradeImportDto,
	GradeImportPreviewDto,
	type GradeImportPreviewResultDto,
	type GradeImportResultDto,
	ListClassroomCoursesQueryDto
} from './dto/google-classroom.dto'
import { GoogleClassroomImportService } from './google-classroom-import.service'
import { GoogleClassroomService } from './google-classroom.service'

@ApiTags('Google Classroom')
@ApiBearerAuth('access-token')
@Controller('google-classroom')
@Authorization(...ATTENDANCE_ROLES)
@ApiKeyAccess('google-classroom')
export class GoogleClassroomController {
	public constructor(
		private readonly service: GoogleClassroomService,
		private readonly importService: GoogleClassroomImportService
	) {}

	@ApiOperation({
		summary:
			'Курси навчального року: заплановані за навантаженням і створені'
	})
	@Get('courses')
	public listCourses(
		@Query() query: ListClassroomCoursesQueryDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<ClassroomCoursesDto> {
		return this.service.listCourses({ userId, role }, query)
	}

	@ApiOperation({
		summary: 'Створити курси в Google Classroom і синхронізувати склад'
	})
	@Post('courses')
	@HttpCode(HttpStatus.OK)
	public createCourses(
		@Body() dto: CreateClassroomCoursesDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<CreateCourseResultDto[]> {
		return this.service.createCourses(
			{ userId, role },
			dto.academicYear,
			dto.keys
		)
	}

	@ApiOperation({ summary: 'Заархівувати курси (кінець навчального року)' })
	@Post('courses/archive')
	@HttpCode(HttpStatus.OK)
	public archiveCourses(
		@Body() dto: ArchiveClassroomCoursesDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<ArchiveCoursesResultDto> {
		return this.service.archiveCourses({ userId, role }, dto.courseIds)
	}

	@ApiOperation({ summary: 'Синхронізувати склад курсу зараз' })
	@Post('courses/:id/sync')
	@HttpCode(HttpStatus.OK)
	public syncCourse(
		@Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<ClassroomCourseStateDto> {
		return this.service.syncCourse({ userId, role }, id)
	}

	// ── Імпорт оцінок ─────────────────────────────────────────────────────────

	@ApiOperation({ summary: 'Опубліковані завдання курсу в Classroom' })
	@Get('courses/:id/coursework')
	public listCourseWork(
		@Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<ClassroomCourseWorkDto[]> {
		return this.importService.listCourseWork({ userId, role }, id)
	}

	@ApiOperation({ summary: 'Заняття журналу, куди можна імпортувати оцінки' })
	@Get('courses/:id/lessons')
	public listLessons(
		@Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
		@Query() query: ClassroomLessonsQueryDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<ClassroomLessonDto[]> {
		return this.importService.listLessons(
			{ userId, role },
			id,
			query.componentTermId,
			query.semesterNumber
		)
	}

	@ApiOperation({ summary: 'Попередній перегляд імпорту оцінок завдання' })
	@Post('courses/:id/import/preview')
	@HttpCode(HttpStatus.OK)
	public previewImport(
		@Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
		@Body() dto: GradeImportPreviewDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<GradeImportPreviewResultDto> {
		return this.importService.preview(
			{ userId, role },
			id,
			dto.courseWorkId,
			dto.sessionId
		)
	}

	@ApiOperation({ summary: 'Записати підтверджені оцінки в журнал' })
	@Post('courses/:id/import')
	@HttpCode(HttpStatus.OK)
	public importGrades(
		@Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
		@Body() dto: GradeImportDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<GradeImportResultDto> {
		return this.importService.importGrades(
			{ userId, role },
			id,
			dto.courseWorkId,
			dto.sessionId,
			dto.grades
		)
	}
}
