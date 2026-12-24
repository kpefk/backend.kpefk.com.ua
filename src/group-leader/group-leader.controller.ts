import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Put,
	Query,
	Req,
	Res,
	UseGuards
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger'
import { UserRole } from '@prisma/client'
import type { Request, Response } from 'express'

import { NON_STUDENT_ROLES } from '@/auth/api-tokens/api-key-scopes'
import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'

import { AttendancePeriodQueryDto } from './dto/attendance-period-query.dto'
import { UpdateParentInfoDto } from './dto/update-parent-info.dto'
import { GroupAttendanceService } from './group-attendance.service'
import { GroupLeaderService } from './group-leader.service'
import { GroupLeaderGuard } from './guards/group-leader.guard'

@ApiTags('Керівник групи')
@ApiBearerAuth('access-token')
@Controller()
@Authorization()
@ApiKeyAccess('my-group', NON_STUDENT_ROLES)
export class GroupLeaderController {
	public constructor(
		private readonly service: GroupLeaderService,
		private readonly attendance: GroupAttendanceService
	) {}

	// ── My groups ──────────────────────────────────────────────────────────────

	@ApiOperation({
		summary:
			'Групи «Моєї групи»: власна (куратор) + групи закріплених спеціальностей (завідувач відділення)'
	})
	@Get('group-leader/my-groups')
	@HttpCode(HttpStatus.OK)
	public getMyGroups(
		@Req() req: Request & { user: { id: string; role: UserRole } },
		@Query() query: AttendancePeriodQueryDto
	) {
		return this.service.getMyGroups(req.user.id, req.user.role, query.month)
	}

	// ── Attendance (guarded by GroupLeaderGuard) ──────────────────────────────

	@ApiOperation({
		summary:
			'Відвідуваність групи за місяць (?month=YYYY-MM) або з початку навчального року'
	})
	@ApiParam({ name: 'groupId' })
	@UseGuards(GroupLeaderGuard)
	@Get('group-leader/:groupId/attendance')
	@HttpCode(HttpStatus.OK)
	public getGroupAttendance(
		@Param('groupId') groupId: string,
		@Query() query: AttendancePeriodQueryDto
	) {
		return this.attendance.groupAttendance(groupId, query.month)
	}

	@ApiOperation({
		summary: 'Відвідуваність студента з початку навчального року'
	})
	@ApiParam({ name: 'groupId' })
	@ApiParam({ name: 'studentId' })
	@UseGuards(GroupLeaderGuard)
	@Get('group-leader/:groupId/students/:studentId/attendance')
	@HttpCode(HttpStatus.OK)
	public getStudentAttendance(
		@Param('groupId') groupId: string,
		@Param('studentId') studentId: string,
		@Query() query: AttendancePeriodQueryDto
	) {
		return this.attendance.studentAttendance(
			groupId,
			studentId,
			query.month
		)
	}

	// ── Students (guarded by GroupLeaderGuard) ────────────────────────────────

	@ApiOperation({
		summary: 'Список студентів групи з батьківськими контактами'
	})
	@ApiParam({ name: 'groupId' })
	@UseGuards(GroupLeaderGuard)
	@Get('group-leader/:groupId/students')
	@HttpCode(HttpStatus.OK)
	public getGroupStudents(
		@Param('groupId') groupId: string,
		@Req() req: Request & { user: { id: string } }
	) {
		return this.service.getGroupStudents(groupId, req.user.id, req)
	}

	@ApiOperation({ summary: 'Профіль студента + контакти батьків' })
	@ApiParam({ name: 'groupId' })
	@ApiParam({ name: 'studentId' })
	@UseGuards(GroupLeaderGuard)
	@Get('group-leader/:groupId/students/:studentId')
	@HttpCode(HttpStatus.OK)
	public getStudent(
		@Param('groupId') groupId: string,
		@Param('studentId') studentId: string,
		@Req() req: Request & { user: { id: string } }
	) {
		return this.service.getStudent(groupId, studentId, req.user.id, req)
	}

	@ApiOperation({ summary: 'Оновити контакти батьків (upsert)' })
	@ApiParam({ name: 'groupId' })
	@ApiParam({ name: 'studentId' })
	@UseGuards(GroupLeaderGuard)
	@Put('group-leader/:groupId/students/:studentId/parent-info')
	@HttpCode(HttpStatus.OK)
	public upsertParentInfo(
		@Param('groupId') groupId: string,
		@Param('studentId') studentId: string,
		@Body() dto: UpdateParentInfoDto,
		@Req() req: Request & { user: { id: string } }
	) {
		return this.service.upsertParentInfo(
			groupId,
			studentId,
			dto,
			req.user.id,
			req
		)
	}

	@ApiOperation({ summary: 'Завантажити список групи у форматі Excel' })
	@ApiParam({ name: 'groupId' })
	@UseGuards(GroupLeaderGuard)
	@Get('group-leader/:groupId/export')
	public async exportExcel(
		@Param('groupId') groupId: string,
		@Req() req: Request & { user: { id: string } },
		@Res() res: Response
	) {
		const buf = await this.service.exportGroupExcel(
			groupId,
			req.user.id,
			req
		)
		res.setHeader(
			'Content-Type',
			'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
		)
		res.setHeader(
			'Content-Disposition',
			`attachment; filename="group-${groupId}.xlsx"`
		)
		res.end(buf)
	}

	// ── Admin: parent info without groupId (HEAD_OF_DEPARTMENT+) ─────────────

	@ApiOperation({ summary: '(Адмін) Контакти батьків студента' })
	@ApiParam({ name: 'studentId' })
	@Authorization(
		UserRole.HEAD_OF_DEPARTMENT,
		UserRole.DEPUTY_DIRECTOR,
		UserRole.DIRECTOR,
		UserRole.ADMINISTRATOR
	)
	@Get('students/:studentId/parent-info')
	@HttpCode(HttpStatus.OK)
	@ApiKeyAccess('students')
	public getParentInfoAdmin(
		@Param('studentId') studentId: string,
		@Req() req: Request & { user: { id: string; role: UserRole } }
	) {
		return this.service.getParentInfoAdmin(
			studentId,
			req.user.id,
			req.user.role,
			req
		)
	}

	@ApiOperation({ summary: '(Адмін) Оновити контакти батьків студента' })
	@ApiParam({ name: 'studentId' })
	@Authorization(
		UserRole.HEAD_OF_DEPARTMENT,
		UserRole.DEPUTY_DIRECTOR,
		UserRole.DIRECTOR,
		UserRole.ADMINISTRATOR
	)
	@Put('students/:studentId/parent-info')
	@HttpCode(HttpStatus.OK)
	@ApiKeyAccess('students')
	public upsertParentInfoAdmin(
		@Param('studentId') studentId: string,
		@Body() dto: UpdateParentInfoDto,
		@Req() req: Request & { user: { id: string; role: UserRole } }
	) {
		return this.service.upsertParentInfoAdmin(
			studentId,
			dto,
			req.user.id,
			req.user.role,
			req
		)
	}
}
