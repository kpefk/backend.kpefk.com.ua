import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { SurveyStatus } from '@prisma/client'

import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'

import { KYIV_TIME_ZONE, kyivNow } from './kyiv-time'
import { surveyNewText } from './notification-texts'
import { NotificationsService, type NotifyInput } from './notifications.service'

/** Маркер «опитування вже анонсовано» — спільний для всіх отримувачів. */
export function surveyCollapseKey(surveyId: string): string {
	return `survey:${surveyId}`
}

/**
 * Сповіщення SURVEY_NEW студентам цільових груп (або всім активним, якщо
 * груп не задано — так само, як у `SurveysService.listMy`).
 *
 * Опитування анонсується один раз: повторне відкриття після повернення в
 * чернетку не розсилає його вдруге. Якщо `opensAt` у майбутньому, студенти ще
 * не бачать опитування — анонс відкладається, і його надсилає cron, щойно
 * настане `opensAt`.
 */
@Injectable()
export class SurveyNotificationsService {
	private readonly logger = new Logger(SurveyNotificationsService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly notifications: NotificationsService
	) {}

	@Cron('*/15 * * * *', {
		name: 'notifications-deferred-surveys',
		timeZone: KYIV_TIME_ZONE
	})
	public async scheduledDeferredSurveys(): Promise<void> {
		try {
			await this.announceDeferredSurveys(new Date())
		} catch (error) {
			this.logger.error(
				`Відкладені анонси опитувань не надіслано: ${error instanceof Error ? error.message : String(error)}`
			)
		}
	}

	/**
	 * Анонсує опитування, якщо воно вже видиме студентам і ще не анонсоване.
	 * @returns кількість створених сповіщень.
	 */
	public async announceSurvey(surveyId: string, now: Date): Promise<number> {
		const survey = await this.prisma.survey.findUnique({
			where: { id: surveyId },
			select: {
				id: true,
				title: true,
				status: true,
				opensAt: true,
				closesAt: true,
				targetGroups: { select: { groupId: true } }
			}
		})
		if (!survey || survey.status !== SurveyStatus.OPEN) return 0
		if (survey.opensAt && survey.opensAt > now) return 0
		if (survey.closesAt && survey.closesAt < now) return 0

		const collapseKey = surveyCollapseKey(survey.id)
		if (await this.notifications.existsWithCollapseKey(collapseKey)) {
			return 0
		}

		const userIds = await this.recipientUserIds(
			survey.targetGroups.map(t => t.groupId)
		)
		if (userIds.length === 0) return 0

		const today = kyivNow(now).date
		const text = surveyNewText({
			title: survey.title,
			closesOn: survey.closesAt ? kyivNow(survey.closesAt).date : null,
			today
		})
		const inputs: NotifyInput[] = userIds.map(userId => ({
			userId,
			type: 'SURVEY_NEW',
			...text,
			data: { route: '/surveys', surveyId: survey.id },
			collapseKey,
			eventDate: null
		}))
		await this.notifications.notify(inputs, now)
		this.logger.log(
			`[Survey] id=${survey.id} анонсовано: ${inputs.length} отримувачів`
		)
		return inputs.length
	}

	/** Відкриті опитування з настанням `opensAt`, які ще не анонсовано. */
	public async announceDeferredSurveys(now: Date): Promise<number> {
		const due = await this.prisma.survey.findMany({
			where: {
				status: SurveyStatus.OPEN,
				opensAt: { not: null, lte: now },
				OR: [{ closesAt: null }, { closesAt: { gte: now } }]
			},
			select: { id: true }
		})
		let total = 0
		for (const { id } of due) {
			total += await this.announceSurvey(id, now)
		}
		return total
	}

	private async recipientUserIds(groupIds: string[]): Promise<string[]> {
		const students = await this.prisma.student.findMany({
			where: {
				AND: [
					groupIds.length > 0 ? { groupId: { in: groupIds } } : {},
					activeStudentWhere(),
					{ user: { isActive: true } }
				]
			},
			select: { userId: true }
		})
		return [
			...new Set(
				students
					.map(s => s.userId)
					.filter((id): id is string => id !== null)
			)
		]
	}
}
