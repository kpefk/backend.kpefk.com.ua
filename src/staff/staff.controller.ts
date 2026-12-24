import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Patch
} from '@nestjs/common'
import {
	ApiBearerAuth,
	ApiOperation,
	ApiParam,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { UserRole } from '@prisma/client'

import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'

import { UpdateTeacherRateDto } from './dto/update-teacher-rate.dto'
import { StaffService, type StaffView } from './staff.service'

/**
 * Контролер для роботи зі списком викладачів.
 * Список доступний будь-якому авторизованому користувачу (імена потрібні
 * розкладу, кабінетам, навантаженню), але особисті дані (дата народження,
 * стать, громадянство, код фізособи ЄДЕБО) — лише керівництву
 * (STAFF_MANAGE_ROLES), див. StaffService.toView().
 * Синхронізація з ЄДЕБО — окремий маршрут POST /edbo/sync/staff (тільки адміністратор).
 */
@ApiTags('Викладачі')
@ApiBearerAuth('access-token')
@Controller('staff')
@Authorization()
@ApiKeyAccess('staff')
export class StaffController {
	public constructor(private readonly staffService: StaffService) {}

	/**
	 * Повертає повний список викладачів.
	 * Сортування: прізвище → ім'я (asc).
	 * Фільтрація виконується на клієнті.
	 */
	@ApiOperation({ summary: 'Отримати список викладачів' })
	@ApiResponse({ status: 200, description: 'Список викладачів' })
	@ApiResponse({ status: 401, description: 'Не авторизований' })
	@Get()
	@HttpCode(HttpStatus.OK)
	public async findAll(
		@Authorized('role') role: UserRole
	): Promise<StaffView[]> {
		return this.staffService.findAll(role)
	}

	/**
	 * Повертає одного викладача за UUID.
	 */
	@ApiOperation({ summary: 'Отримати викладача за ID' })
	@ApiParam({ name: 'id', description: 'UUID викладача' })
	@ApiResponse({ status: 200, description: 'Знайдений викладач' })
	@ApiResponse({ status: 401, description: 'Не авторизований' })
	@ApiResponse({ status: 404, description: 'Викладача не знайдено' })
	@Get(':id')
	@HttpCode(HttpStatus.OK)
	public async findById(
		@Param('id') id: string,
		@Authorized('role') role: UserRole
	): Promise<StaffView> {
		return this.staffService.findById(id, role)
	}

	/**
	 * Ставку задає коледж: ЄДЕБО (edboStaffRate) може бути не оновлена на
	 * поточний рік, тож вона лише підказка, а sync цього значення не змінює.
	 */
	@ApiOperation({ summary: 'Змінити ставку викладача' })
	@ApiParam({ name: 'id', description: 'UUID викладача' })
	@Authorization(
		UserRole.DEPUTY_DIRECTOR,
		UserRole.DIRECTOR,
		UserRole.ADMINISTRATOR
	)
	@Patch(':id/rate')
	@HttpCode(HttpStatus.OK)
	public async updateRate(
		@Param('id') id: string,
		@Body() dto: UpdateTeacherRateDto,
		@Authorized('role') role: UserRole
	): Promise<StaffView> {
		return this.staffService.updateRate(id, dto.rate, role)
	}
}
