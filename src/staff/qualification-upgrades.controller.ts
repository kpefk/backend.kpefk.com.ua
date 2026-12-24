import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Patch,
	Post
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger'
import { UserRole } from '@prisma/client'

import {
	ApiKeyAccess,
	ApiKeyDenied
} from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'

import {
	CreateQualificationUpgradeDto,
	UpdateQualificationUpgradeDto
} from './dto/create-qualification-upgrade.dto'
import { QualificationUpgradesEdboService } from './qualification-upgrades-edbo.service'
import { QualificationUpgradesService } from './qualification-upgrades.service'

@ApiTags('Підвищення кваліфікації')
@ApiBearerAuth('access-token')
@Controller('staff/:teacherId/qualification-upgrades')
@Authorization()
@ApiKeyAccess('staff')
export class QualificationUpgradesController {
	public constructor(
		private readonly service: QualificationUpgradesService,
		private readonly edboService: QualificationUpgradesEdboService
	) {}

	@ApiOperation({
		summary: 'Список записів підвищення кваліфікації викладача'
	})
	@ApiParam({ name: 'teacherId', description: 'ID викладача' })
	@Get()
	@HttpCode(HttpStatus.OK)
	public findAll(@Param('teacherId') teacherId: string) {
		return this.service.findAll(teacherId)
	}

	// Читати може будь-хто з авторизованих (картка викладача), вносити й
	// змінювати — лише адміністратор.
	@ApiOperation({ summary: 'Додати запис підвищення кваліфікації' })
	@ApiParam({ name: 'teacherId', description: 'ID викладача' })
	@Authorization(UserRole.ADMINISTRATOR)
	@Post()
	@HttpCode(HttpStatus.CREATED)
	public create(
		@Param('teacherId') teacherId: string,
		@Body() dto: CreateQualificationUpgradeDto
	) {
		return this.service.create(teacherId, dto)
	}

	@ApiOperation({ summary: 'Змінити ручний запис підвищення кваліфікації' })
	@ApiParam({ name: 'teacherId', description: 'ID викладача' })
	@ApiParam({ name: 'id', description: 'ID запису' })
	@Authorization(UserRole.ADMINISTRATOR)
	@Patch(':id')
	@HttpCode(HttpStatus.OK)
	public update(
		@Param('teacherId') teacherId: string,
		@Param('id') id: string,
		@Body() dto: UpdateQualificationUpgradeDto
	) {
		return this.service.update(teacherId, id, dto)
	}

	@ApiOperation({
		summary: 'Дописати ручний запис у CoursesInfo картки ЄДЕБО',
		description:
			'POST api/university/staff/update. Лише production — в інших тірах 403.'
	})
	@ApiParam({ name: 'teacherId', description: 'ID викладача' })
	@ApiParam({ name: 'id', description: 'ID запису' })
	@Authorization(UserRole.ADMINISTRATOR)
	@Post(':id/edbo')
	@HttpCode(HttpStatus.OK)
	// Запис у ЄДЕБО — лише вручну з кабінету.
	@ApiKeyDenied()
	public pushToEdbo(
		@Param('teacherId') teacherId: string,
		@Param('id') id: string
	) {
		return this.edboService.pushToEdbo(teacherId, id)
	}

	@ApiOperation({ summary: 'Видалити ручний запис підвищення кваліфікації' })
	@ApiParam({ name: 'teacherId', description: 'ID викладача' })
	@ApiParam({ name: 'id', description: 'ID запису' })
	@Authorization(UserRole.ADMINISTRATOR)
	@Delete(':id')
	@HttpCode(HttpStatus.OK)
	public remove(
		@Param('teacherId') teacherId: string,
		@Param('id') id: string
	) {
		return this.service.remove(teacherId, id)
	}
}
