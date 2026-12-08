import { Module } from '@nestjs/common'

import { AttendanceModule } from '@/attendance/attendance.module'
import { PrismaModule } from '@/prisma/prisma.module'
import { UserModule } from '@/user/user.module'

import { NotificationRemindersService } from './notification-reminders.service'
import { NotificationsController } from './notifications.controller'
import { NotificationsListener } from './notifications.listener'
import { NotificationsService } from './notifications.service'
import { FcmPushService } from './push/fcm-push.service'
import { PushDispatcher } from './push/push-dispatcher.service'
import { PushService } from './push/push.service'
import { ScheduleNotificationsService } from './schedule-notifications.service'
import { SurveyNotificationsService } from './survey-notifications.service'

/**
 * In-app + push сповіщення. Джерела (розклад, авторизація, опитування) емітять доменні
 * події через EventEmitter2 і від цього модуля не залежать.
 */
@Module({
	imports: [PrismaModule, UserModule, AttendanceModule],
	controllers: [NotificationsController],
	providers: [
		NotificationsService,
		ScheduleNotificationsService,
		SurveyNotificationsService,
		NotificationsListener,
		NotificationRemindersService,
		PushDispatcher,
		{ provide: PushService, useClass: FcmPushService }
	],
	exports: [NotificationsService]
})
export class NotificationsModule {}
