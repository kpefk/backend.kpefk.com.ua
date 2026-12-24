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

import { NON_STUDENT_ROLES } from '@/auth/api-tokens/api-key-scopes'
import { ApiKeyAccess } from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'

import { AssignCuratorDto } from './dto/assign-curator.dto'
import { GroupsService } from './groups.service'

@ApiTags('Академічні групи')
@ApiBearerAuth('access-token')
@Controller('groups')
@Authorization()
@ApiKeyAccess('groups')
export class GroupsController {
	public constructor(private readonly groupsService: GroupsService) {}

	@ApiOperation({
		summary: 'Отримати список всіх груп з агрегованими даними'
	})
	@ApiResponse({ status: 200, description: 'Список груп' })
	@Get()
	@HttpCode(HttpStatus.OK)
	public findAll() {
		return this.groupsService.findAll()
	}

	@ApiOperation({ summary: 'Отримати групу за ID' })
	@ApiParam({ name: 'id', description: 'UUID групи' })
	@ApiResponse({ status: 200, description: 'Дані групи' })
	@ApiResponse({ status: 404, description: 'Групу не знайдено' })
	@Get(':id')
	@HttpCode(HttpStatus.OK)
	// Відповідь містить ПІБ усіх студентів групи — ключам студентів не віддаємо.
	@ApiKeyAccess('groups', NON_STUDENT_ROLES)
	public findById(@Param('id') id: string) {
		return this.groupsService.findById(id)
	}

	@ApiOperation({ summary: 'Призначити або зняти куратора групи' })
	@ApiParam({ name: 'id', description: 'UUID групи' })
	@ApiResponse({ status: 200, description: 'Оновлена група' })
	@ApiResponse({
		status: 400,
		description: 'Некоректні дані або конфлікт куратора'
	})
	@ApiResponse({ status: 403, description: 'Доступ заборонено' })
	@ApiResponse({
		status: 404,
		description: 'Групу або викладача не знайдено'
	})
	@Patch(':id/curator')
	@HttpCode(HttpStatus.OK)
	// Саме @Authorization(...), а не голий @Roles(): клас має @Authorization()
	// без ролей (лише AuthGuard), і без RolesGuard метадані @Roles ніхто не
	// перевіряв — призначити куратора міг будь-який авторизований користувач.
	@Authorization(UserRole.ADMINISTRATOR)
	public assignCurator(
		@Param('id') id: string,
		@Body() dto: AssignCuratorDto
	) {
		return this.groupsService.assignCurator(id, dto)
	}
}
