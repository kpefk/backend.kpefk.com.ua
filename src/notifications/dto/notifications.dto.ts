import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { DevicePlatform, NotificationType } from '@prisma/client'
import { Type } from 'class-transformer'
import {
	IsBoolean,
	IsEnum,
	IsIn,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Matches,
	Max,
	MaxLength,
	Min,
	MinLength
} from 'class-validator'

import {
	NOTIFICATION_CATEGORIES,
	type NotificationCategory
} from '../notification-categories'

/** `HH:MM`, 00:00–23:59. */
const CLOCK_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/
const CLOCK_MESSAGE = 'Час має бути у форматі HH:MM (00:00–23:59).'

// ─── Devices ─────────────────────────────────────────────────────────────────

export class RegisterDeviceDto {
	@ApiProperty({ description: 'FCM registration token' })
	@IsString()
	@MinLength(10)
	@MaxLength(4096)
	token!: string

	@ApiProperty({ enum: DevicePlatform })
	@IsEnum(DevicePlatform)
	platform!: DevicePlatform

	@ApiPropertyOptional({ example: '1.4.0' })
	@IsOptional()
	@IsString()
	@MaxLength(50)
	appVersion?: string
}

export class DeviceDto {
	@ApiProperty() id!: string
	@ApiProperty({ enum: DevicePlatform }) platform!: DevicePlatform
	@ApiProperty({ nullable: true, type: String }) appVersion!: string | null
	@ApiProperty() lastSeenAt!: Date
}

// ─── Feed ────────────────────────────────────────────────────────────────────

export class ListNotificationsQueryDto {
	@ApiPropertyOptional({ description: 'id останнього отриманого сповіщення' })
	@IsOptional()
	@IsUUID('4')
	cursor?: string

	@ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(50)
	limit?: number

	@ApiPropertyOptional({ enum: NOTIFICATION_CATEGORIES })
	@IsOptional()
	@IsIn(NOTIFICATION_CATEGORIES)
	category?: NotificationCategory
}

export class NotificationDto {
	@ApiProperty() id!: string
	@ApiProperty({ enum: NotificationType }) type!: NotificationType
	@ApiProperty({ enum: NOTIFICATION_CATEGORIES })
	category!: NotificationCategory
	@ApiProperty() title!: string
	@ApiProperty() body!: string
	@ApiProperty({
		description:
			'Deep-link: route + ідентифікатори (усі значення — рядки), напр. { route: "/schedule", date: "2026-12-09", entryId }',
		type: 'object',
		additionalProperties: { type: 'string' }
	})
	data!: Record<string, string>
	@ApiProperty({ nullable: true, type: Date }) readAt!: Date | null
	@ApiProperty() createdAt!: Date
	@ApiProperty() updatedAt!: Date
}

export class NotificationPageDto {
	@ApiProperty({ type: [NotificationDto] }) items!: NotificationDto[]
	@ApiProperty({ nullable: true, type: String }) nextCursor!: string | null
	@ApiProperty() unreadCount!: number
}

export class UnreadCountDto {
	@ApiProperty() unreadCount!: number
}

export class MarkAllReadResultDto {
	@ApiProperty() updated!: number
}

// ─── Preferences ─────────────────────────────────────────────────────────────

export class NotificationPreferencesDto {
	@ApiProperty() schedule!: boolean
	@ApiProperty() grades!: boolean
	@ApiProperty({ description: 'Показувати значення оцінки в push' })
	showGradeValue!: boolean
	@ApiProperty() attendance!: boolean
	@ApiProperty() surveys!: boolean
	@ApiProperty() electives!: boolean
	@ApiProperty() journalReminder!: boolean
	@ApiProperty() curatorAttendance!: boolean
	@ApiProperty() curatorGroupSchedule!: boolean
	@ApiProperty() quietHoursEnabled!: boolean
	@ApiProperty({ example: '22:00' }) quietFrom!: string
	@ApiProperty({ example: '07:00' }) quietTo!: string
	@ApiProperty({ example: '18:00' }) journalReminderTime!: string
}

export class UpdateNotificationPreferencesDto {
	@ApiPropertyOptional() @IsOptional() @IsBoolean() schedule?: boolean
	@ApiPropertyOptional() @IsOptional() @IsBoolean() grades?: boolean
	@ApiPropertyOptional() @IsOptional() @IsBoolean() showGradeValue?: boolean
	@ApiPropertyOptional() @IsOptional() @IsBoolean() attendance?: boolean
	@ApiPropertyOptional() @IsOptional() @IsBoolean() surveys?: boolean
	@ApiPropertyOptional() @IsOptional() @IsBoolean() electives?: boolean
	@ApiPropertyOptional() @IsOptional() @IsBoolean() journalReminder?: boolean
	@ApiPropertyOptional()
	@IsOptional()
	@IsBoolean()
	curatorAttendance?: boolean
	@ApiPropertyOptional()
	@IsOptional()
	@IsBoolean()
	curatorGroupSchedule?: boolean
	@ApiPropertyOptional()
	@IsOptional()
	@IsBoolean()
	quietHoursEnabled?: boolean

	@ApiPropertyOptional({ example: '22:00' })
	@IsOptional()
	@Matches(CLOCK_REGEX, { message: CLOCK_MESSAGE })
	quietFrom?: string

	@ApiPropertyOptional({ example: '07:00' })
	@IsOptional()
	@Matches(CLOCK_REGEX, { message: CLOCK_MESSAGE })
	quietTo?: string

	@ApiPropertyOptional({ example: '18:00' })
	@IsOptional()
	@Matches(CLOCK_REGEX, { message: CLOCK_MESSAGE })
	journalReminderTime?: string
}
