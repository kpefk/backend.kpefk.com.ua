import { Controller, Get, HttpCode, HttpStatus, Param } from '@nestjs/common'
import {
	ApiBearerAuth,
	ApiOperation,
	ApiParam,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'
import { UserRole } from '@prisma/client'

import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'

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
}
