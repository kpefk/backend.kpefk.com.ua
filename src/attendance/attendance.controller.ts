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
	Put,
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

import { AttendanceSummaryService } from './attendance-summary.service'
import { ATTENDANCE_ROLES } from './attendance.constants'
import { type Actor, AttendanceService } from './attendance.service'
import {
	AttendanceSummaryQueryDto,
	StudentSummaryQueryDto
} from './dto/attendance-summary.dto'
import {
	ListLessonsQueryDto,
	OpenSessionDto,
	SaveRecordsDto,
	UpdateSessionDto
} from './dto/attendance.dto'
import {
	CreateGradeSheetDto,
	CreateJournalColumnDto,
	JournalGridOptionsQueryDto,
	JournalGridQueryDto,
	ReopenGradeSheetDto,
	SaveGridCellsDto,
	UpdateGradeSheetDto,
	UpdateJournalColumnDto
} from './dto/journal-grid.dto'
import { MyJournalQueryDto } from './dto/my-journal.dto'
import { JournalAccessService } from './journal-access.service'
import { JournalColumnsService } from './journal-columns.service'
import { JournalFinalsService } from './journal-finals.service'
import { JournalGridService } from './journal-grid.service'
import { JournalService } from './journal.service'
import { StudentJournalService } from './student-journal.service'

const DOCX_MIME =
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

@ApiTags('Журнал відвідуваності')
@ApiBearerAuth('access-token')
@Controller('attendance')
@Authorization(...ATTENDANCE_ROLES)
@ApiKeyAccess('attendance')
export class AttendanceController {
	public constructor(
		private readonly attendanceService: AttendanceService,
		private readonly summaryService: AttendanceSummaryService,
		private readonly journalService: JournalService,
		private readonly gridService: JournalGridService,
		private readonly journalAccess: JournalAccessService,
		private readonly columnsService: JournalColumnsService,
		private readonly finalsService: JournalFinalsService,
		private readonly studentJournal: StudentJournalService
	) {}

	@ApiOperation({ summary: 'Заняття на дату (для викладача — власні)' })
	@ApiQuery({ name: 'date', required: true, example: '2026-06-17' })
	@ApiQuery({ name: 'teacherId', required: false })
	@ApiQuery({ name: 'groupId', required: false })
	@Get('lessons')
	@HttpCode(HttpStatus.OK)
	public listLessons(
		@Query() query: ListLessonsQueryDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.attendanceService.listLessons(
			query,
			this.actor(userId, role)
		)
	}

	@ApiOperation({
		summary: 'Групи на практиці в дату (позначка «Практика» замість занять)'
	})
	@ApiQuery({ name: 'date', required: true, example: '2026-11-04' })
	@ApiQuery({ name: 'teacherId', required: false })
	@ApiQuery({ name: 'groupId', required: false })
	@Get('practice-notices')
	@HttpCode(HttpStatus.OK)
	public listPracticeNotices(
		@Query() query: ListLessonsQueryDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.attendanceService.listPracticeNotices(
			query,
			this.actor(userId, role)
		)
	}

	@ApiOperation({ summary: 'Відкрити/створити сторінку журналу заняття' })
	@Post('sessions')
	@HttpCode(HttpStatus.OK)
	public openSession(
		@Body() dto: OpenSessionDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.attendanceService.openSession(dto, this.actor(userId, role))
	}

	@ApiOperation({ summary: 'Сторінка журналу (студенти + статуси/оцінки)' })
	@Get('sessions/:id')
	@HttpCode(HttpStatus.OK)
	public getSession(
		@Param('id') id: string,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.attendanceService.getSession(id, this.actor(userId, role))
	}

	@ApiOperation({ summary: 'Оновити тему/вид заняття' })
	@Patch('sessions/:id')
	@HttpCode(HttpStatus.OK)
	public updateSession(
		@Param('id') id: string,
		@Body() dto: UpdateSessionDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.attendanceService.updateSession(
			id,
			dto,
			this.actor(userId, role)
		)
	}

	@ApiOperation({ summary: 'Зберегти відвідуваність та оцінки' })
	@Put('sessions/:id/records')
	@HttpCode(HttpStatus.OK)
	public saveRecords(
		@Param('id') id: string,
		@Body() dto: SaveRecordsDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.attendanceService.saveRecords(
			id,
			dto,
			this.actor(userId, role)
		)
	}

	@ApiOperation({
		summary: 'Перенести відвідуваність із попереднього заняття групи'
	})
	@Post('sessions/:id/carry-over')
	@HttpCode(HttpStatus.OK)
	public carryOver(
		@Param('id') id: string,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.attendanceService.carryOver(id, this.actor(userId, role))
	}

	@ApiOperation({
		summary: 'Зведена відвідуваності по дисципліні за семестр'
	})
	@Get('summary')
	@HttpCode(HttpStatus.OK)
	public async getAttendanceSummary(
		@Query() query: AttendanceSummaryQueryDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		await this.journalAccess.assertCanView(
			{
				groupId: query.groupId,
				componentTermId: query.componentTermId,
				academicYear: query.academicYear,
				semesterNumber: query.semesterNumber
			},
			this.actor(userId, role)
		)
		return this.summaryService.getAttendanceSummary(
			query.componentTermId,
			query.groupId,
			query.academicYear,
			query.semesterNumber
		)
	}

	@ApiOperation({
		summary:
			'Зведена відвідуваності студента за семестр (студент — лише власну)'
	})
	// Route-level ролі перекривають class-level (getAllAndOverride): відкриваємо STUDENT
	// саме тут; ownership (IDOR-захист) перевіряється в сервісі.
	@Authorization(...ATTENDANCE_ROLES, UserRole.STUDENT)
	@Get('student-summary/:studentId')
	@HttpCode(HttpStatus.OK)
	public getStudentSemesterSummary(
		@Param('studentId') studentId: string,
		@Query() query: StudentSummaryQueryDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.summaryService.getStudentSemesterSummary(
			studentId,
			query.academicYear,
			query.semesterNumber,
			this.actor(userId, role)
		)
	}

	@ApiOperation({ summary: 'Журнал (DOCX): матриця оцінок + зміст занять' })
	@ApiQuery({ name: 'groupId', required: true })
	@ApiQuery({ name: 'academicYear', required: true })
	@ApiQuery({ name: 'semesterNumber', required: true, type: Number })
	@ApiResponse({ status: 200, description: 'DOCX file' })
	@Get('journal/:componentTermId')
	@HttpCode(HttpStatus.OK)
	public async generateJournal(
		@Param('componentTermId') componentTermId: string,
		@Query('groupId') groupId: string,
		@Query('academicYear') academicYear: string,
		@Query('semesterNumber') semesterNumber: string,
		@Res() res: Response,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		await this.journalAccess.assertCanView(
			{
				groupId,
				componentTermId,
				academicYear,
				semesterNumber: Number(semesterNumber)
			},
			this.actor(userId, role)
		)
		const { buffer, filename } = await this.journalService.generate(
			componentTermId,
			groupId,
			academicYear,
			Number(semesterNumber)
		)
		const asciiName = filename.replace(/[^\x20-\x7E]/g, '_')
		res.set({
			'Content-Type': DOCX_MIME,
			'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
			'Content-Length': String(buffer.length)
		})
		res.end(buffer)
	}

	@ApiOperation({
		summary:
			'Дисципліни груп із заняттями в журналі (вибір для зведеної таблиці)'
	})
	@Get('grid/options')
	@HttpCode(HttpStatus.OK)
	public listGridOptions(
		@Query() query: JournalGridOptionsQueryDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.gridService.listOptions(query, this.actor(userId, role))
	}

	@ApiOperation({
		summary: 'Зведений журнал дисципліни групи: студенти × заняття'
	})
	@Get('grid')
	@HttpCode(HttpStatus.OK)
	public getGrid(
		@Query() query: JournalGridQueryDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.gridService.getGrid(query, this.actor(userId, role))
	}

	@ApiOperation({
		summary:
			'Зберегти зведений журнал: відмітки/оцінки занять і оцінки атестацій'
	})
	@Patch('grid/cells')
	@HttpCode(HttpStatus.OK)
	public saveGridCells(
		@Body() dto: SaveGridCellsDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.gridService.save(dto, this.actor(userId, role))
	}

	@ApiOperation({
		summary: 'Додати колонку тематичної оцінки / проміжної атестації'
	})
	@Post('grid/columns')
	@HttpCode(HttpStatus.CREATED)
	public createColumn(
		@Body() dto: CreateJournalColumnDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.columnsService.createColumn(dto, this.actor(userId, role))
	}

	@ApiOperation({ summary: 'Перейменувати / перенести колонку атестації' })
	@Patch('grid/columns/:id')
	@HttpCode(HttpStatus.OK)
	public updateColumn(
		@Param('id', ParseUUIDPipe) id: string,
		@Body() dto: UpdateJournalColumnDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.columnsService.updateColumn(
			id,
			dto,
			this.actor(userId, role)
		)
	}

	@ApiOperation({
		summary: 'Видалити колонку атестації (з оцінками — лише адміністратор)'
	})
	@Delete('grid/columns/:id')
	@HttpCode(HttpStatus.NO_CONTENT)
	public async deleteColumn(
		@Param('id', ParseUUIDPipe) id: string,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<void> {
		await this.columnsService.deleteColumn(id, this.actor(userId, role))
	}

	@ApiOperation({
		summary:
			'Створити відомість перескладання / комісійну для боржників попередньої'
	})
	@Post('grid/sheets')
	@HttpCode(HttpStatus.CREATED)
	public createSheet(
		@Body() dto: CreateGradeSheetDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	) {
		return this.finalsService.createNextSheet(dto, this.actor(userId, role))
	}

	@ApiOperation({ summary: 'Номер і дата відомості' })
	@Patch('grid/sheets/:id')
	@HttpCode(HttpStatus.NO_CONTENT)
	public async updateSheet(
		@Param('id', ParseUUIDPipe) id: string,
		@Body() dto: UpdateGradeSheetDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<void> {
		await this.finalsService.updateSheet(id, dto, this.actor(userId, role))
	}

	@ApiOperation({
		summary: 'Закрити відомість: зафіксувати оцінки в SemesterGrade'
	})
	@Post('grid/sheets/:id/close')
	@HttpCode(HttpStatus.NO_CONTENT)
	public async closeSheet(
		@Param('id', ParseUUIDPipe) id: string,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<void> {
		await this.finalsService.closeSheet(id, this.actor(userId, role))
	}

	@ApiOperation({
		summary:
			'Повторно відкрити відомість (завідувач відділення / керівництво, з причиною)'
	})
	@Post('grid/sheets/:id/reopen')
	@HttpCode(HttpStatus.NO_CONTENT)
	public async reopenSheet(
		@Param('id', ParseUUIDPipe) id: string,
		@Body() dto: ReopenGradeSheetDto,
		@Authorized('id') userId: string,
		@Authorized('role') role: UserRole
	): Promise<void> {
		await this.finalsService.reopenSheet(
			id,
			dto.reason,
			this.actor(userId, role)
		)
	}

	@ApiOperation({
		summary:
			'Мої оцінки (студент): заняття, атестації й закриті відомості за навчальний рік'
	})
	// Route-level ролі перекривають class-level: лише STUDENT; studentId — з облікового запису.
	@Authorization(UserRole.STUDENT)
	@Get('my-journal')
	@HttpCode(HttpStatus.OK)
	public getMyJournal(
		@Query() query: MyJournalQueryDto,
		@Authorized('id') userId: string
	) {
		return this.studentJournal.getMyJournal(userId, query.academicYear)
	}

	private actor(userId: string, role: UserRole): Actor {
		return { userId, role }
	}
}
