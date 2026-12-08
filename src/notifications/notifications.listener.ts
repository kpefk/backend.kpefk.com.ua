import { Injectable, Logger } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'

import { securityText } from './notification-texts'
import {
	NotificationEvents,
	type SchedulesPublishedEvent,
	type SecurityEvent,
	type SubstitutionRemovedEvent,
	type SubstitutionUpsertedEvent,
	type SurveyOpenedEvent
} from './notification.events'
import { NotificationsService } from './notifications.service'
import { ScheduleNotificationsService } from './schedule-notifications.service'
import { SurveyNotificationsService } from './survey-notifications.service'

/**
 * Реагує на доменні події. Обробники асинхронні й ізольовані: збій
 * сповіщення не має впливати на запит, що змінив розклад, — тому кожен
 * обробник сам ловить і логує помилки.
 */
@Injectable()
export class NotificationsListener {
	private readonly logger = new Logger(NotificationsListener.name)

	public constructor(
		private readonly schedule: ScheduleNotificationsService,
		private readonly notifications: NotificationsService,
		private readonly surveys: SurveyNotificationsService
	) {}

	@OnEvent(NotificationEvents.SUBSTITUTION_UPSERTED, { async: true })
	public async handleSubstitutionUpserted(
		event: SubstitutionUpsertedEvent
	): Promise<void> {
		await this.safely('substitution upsert', () =>
			this.schedule.onSubstitutionUpserted(event)
		)
	}

	@OnEvent(NotificationEvents.SUBSTITUTION_REMOVED, { async: true })
	public async handleSubstitutionRemoved(
		event: SubstitutionRemovedEvent
	): Promise<void> {
		await this.safely('substitution remove', () =>
			this.schedule.onSubstitutionRemoved(event)
		)
	}

	@OnEvent(NotificationEvents.SCHEDULES_PUBLISHED, { async: true })
	public async handleSchedulesPublished(
		event: SchedulesPublishedEvent
	): Promise<void> {
		await this.safely('schedule publish', () =>
			this.schedule.onSchedulesPublished(event.scheduleIds)
		)
	}

	@OnEvent(NotificationEvents.SECURITY, { async: true })
	public async handleSecurity(event: SecurityEvent): Promise<void> {
		await this.safely('security', () =>
			this.notifications.notify([
				{
					userId: event.userId,
					type: 'SECURITY',
					...securityText(event.kind),
					data: { route: '/settings/security', kind: event.kind },
					collapseKey: null,
					eventDate: null
				}
			])
		)
	}

	@OnEvent(NotificationEvents.SURVEY_OPENED, { async: true })
	public async handleSurveyOpened(event: SurveyOpenedEvent): Promise<void> {
		await this.safely('survey opened', async () => {
			await this.surveys.announceSurvey(event.surveyId, new Date())
		})
	}

	private async safely(
		label: string,
		run: () => Promise<void>
	): Promise<void> {
		try {
			await run()
		} catch (error) {
			this.logger.error(
				`Сповіщення (${label}) не створено: ${error instanceof Error ? error.message : String(error)}`
			)
		}
	}
}
