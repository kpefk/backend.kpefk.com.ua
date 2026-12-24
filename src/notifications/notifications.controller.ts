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
	Query
} from '@nestjs/common'
import {
	ApiBearerAuth,
	ApiOperation,
	ApiParam,
	ApiResponse,
	ApiTags
} from '@nestjs/swagger'

import {
	ApiKeyAccess,
	ApiKeyDenied
} from '@/auth/decorators/api-key-access.decorator'
import { Authorization } from '@/auth/decorators/auth.decorator'
import { Authorized } from '@/auth/decorators/authorized.decorator'

import {
	DeviceDto,
	ListNotificationsQueryDto,
	MarkAllReadResultDto,
	NotificationDto,
	NotificationPageDto,
	NotificationPreferencesDto,
	RegisterDeviceDto,
	UnreadCountDto,
	UpdateNotificationPreferencesDto
} from './dto/notifications.dto'
import { NotificationsService } from './notifications.service'

/**
 * Сповіщення поточного користувача (будь-яка роль). Усі операції — лише над
 * власними даними: userId береться із сесії, не з запиту.
 */
@ApiTags('Сповіщення')
@ApiBearerAuth('access-token')
@Controller('notifications')
@Authorization()
@ApiKeyAccess('notifications')
export class NotificationsController {
	public constructor(private readonly notifications: NotificationsService) {}

	@ApiOperation({
		summary: 'Зареєструвати FCM-токен пристрою',
		description:
			'Upsert за токеном. Якщо токен належав іншому акаунту — перепризначається поточному.'
	})
	@ApiResponse({ status: 201, type: DeviceDto })
	@Post('devices')
	// Пристрої реєструє лише мобільний застосунок: інакше ключ міг би перенаправити push-и.
	@ApiKeyDenied()
	public registerDevice(
		@Authorized('id') userId: string,
		@Body() dto: RegisterDeviceDto
	): Promise<DeviceDto> {
		return this.notifications.registerDevice(userId, dto)
	}

	@ApiOperation({ summary: 'Видалити FCM-токен (вихід із застосунку)' })
	@ApiParam({ name: 'token', description: 'FCM token (URL-encoded)' })
	@ApiResponse({ status: 204 })
	@Delete('devices/:token')
	@HttpCode(HttpStatus.NO_CONTENT)
	// Пристрої реєструє лише мобільний застосунок: інакше ключ міг би перенаправити push-и.
	@ApiKeyDenied()
	public async removeDevice(
		@Authorized('id') userId: string,
		@Param('token') token: string
	): Promise<void> {
		await this.notifications.removeDevice(userId, token)
	}

	@ApiOperation({
		summary: 'Стрічка сповіщень (курсорна пагінація, нові спочатку)'
	})
	@ApiResponse({ status: 200, type: NotificationPageDto })
	@Get()
	public list(
		@Authorized('id') userId: string,
		@Query() query: ListNotificationsQueryDto
	): Promise<NotificationPageDto> {
		return this.notifications.list(userId, query)
	}

	@ApiOperation({ summary: 'Кількість непрочитаних' })
	@ApiResponse({ status: 200, type: UnreadCountDto })
	@Get('unread-count')
	public async unreadCount(
		@Authorized('id') userId: string
	): Promise<UnreadCountDto> {
		return { unreadCount: await this.notifications.unreadCount(userId) }
	}

	@ApiOperation({ summary: 'Налаштування сповіщень' })
	@ApiResponse({ status: 200, type: NotificationPreferencesDto })
	@Get('preferences')
	public getPreferences(
		@Authorized('id') userId: string
	): Promise<NotificationPreferencesDto> {
		return this.notifications.getPreferences(userId)
	}

	@ApiOperation({
		summary: 'Змінити налаштування сповіщень',
		description: 'Часткове оновлення. Сповіщення безпеки не вимикаються.'
	})
	@ApiResponse({ status: 200, type: NotificationPreferencesDto })
	@Patch('preferences')
	public updatePreferences(
		@Authorized('id') userId: string,
		@Body() dto: UpdateNotificationPreferencesDto
	): Promise<NotificationPreferencesDto> {
		return this.notifications.updatePreferences(userId, dto)
	}

	@ApiOperation({ summary: 'Позначити всі прочитаними' })
	@ApiResponse({ status: 200, type: MarkAllReadResultDto })
	@Post('read-all')
	@HttpCode(HttpStatus.OK)
	public markAllRead(
		@Authorized('id') userId: string
	): Promise<MarkAllReadResultDto> {
		return this.notifications.markAllRead(userId)
	}

	@ApiOperation({ summary: 'Позначити сповіщення прочитаним' })
	@ApiResponse({ status: 200, type: NotificationDto })
	@ApiResponse({ status: 404, description: 'Не знайдено (або чуже)' })
	@Patch(':id/read')
	public markRead(
		@Authorized('id') userId: string,
		@Param('id', new ParseUUIDPipe({ version: '4' })) id: string
	): Promise<NotificationDto> {
		return this.notifications.markRead(userId, id)
	}
}
