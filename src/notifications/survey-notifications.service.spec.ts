import { SurveyStatus } from '@prisma/client'

import type { PrismaService } from '@/prisma/prisma.service'

import { surveyNewText } from './notification-texts'
import type { NotificationsService, NotifyInput } from './notifications.service'
import {
	surveyCollapseKey,
	SurveyNotificationsService
} from './survey-notifications.service'

const NOW = new Date('2026-12-08T10:00:00Z')

interface SurveyRow {
	id: string
	title: string
	status: SurveyStatus
	opensAt: Date | null
	closesAt: Date | null
	targetGroups: { groupId: string }[]
}

function setup(
	survey: SurveyRow | null,
	opts: { announced?: boolean; students?: { userId: string | null }[] } = {}
) {
	const sent: NotifyInput[][] = []
	const students = opts.students ?? [
		{ userId: 'u1' },
		{ userId: 'u2' },
		{ userId: null }
	]
	const studentFindMany = jest.fn((_args: { where: { AND: unknown[] } }) =>
		Promise.resolve(students)
	)
	const prisma = {
		survey: {
			findUnique: jest.fn().mockResolvedValue(survey),
			findMany: jest
				.fn()
				.mockResolvedValue(survey ? [{ id: survey.id }] : [])
		},
		student: { findMany: studentFindMany }
	} as unknown as PrismaService
	const notifications = {
		existsWithCollapseKey: jest
			.fn()
			.mockResolvedValue(opts.announced ?? false),
		notify: jest.fn((inputs: NotifyInput[]) => {
			sent.push(inputs)
			return Promise.resolve()
		})
	} as unknown as NotificationsService
	const service = new SurveyNotificationsService(prisma, notifications)
	return { service, sent, studentFindMany }
}

function survey(o: Partial<SurveyRow> = {}): SurveyRow {
	return {
		id: 's1',
		title: 'Якість викладання: 1 семестр',
		status: SurveyStatus.OPEN,
		opensAt: null,
		closesAt: new Date('2026-12-15T21:59:00Z'),
		targetGroups: [{ groupId: 'g1' }],
		...o
	}
}

describe('surveyNewText', () => {
	it('з дедлайном і без нього', () => {
		expect(
			surveyNewText({
				title: 'Опитування',
				closesOn: '2026-12-15',
				today: '2026-12-08'
			})
		).toEqual({
			title: 'Нове опитування',
			body: '«Опитування». Відповідь до 15 грудня'
		})
		expect(
			surveyNewText({
				title: 'Опитування',
				closesOn: '2026-12-09',
				today: '2026-12-08'
			}).body
		).toBe('«Опитування». Відповідь до завтра')
		expect(
			surveyNewText({
				title: 'Опитування',
				closesOn: null,
				today: '2026-12-08'
			}).body
		).toBe('«Опитування».')
	})
})

describe('SurveyNotificationsService.announceSurvey', () => {
	it('анонсує студентам цільових груп з deep-link і маркером', async () => {
		const { service, sent, studentFindMany } = setup(survey())
		expect(await service.announceSurvey('s1', NOW)).toBe(2)
		expect(sent[0].map(i => i.userId)).toEqual(['u1', 'u2'])
		expect(sent[0][0]).toMatchObject({
			type: 'SURVEY_NEW',
			title: 'Нове опитування',
			body: '«Якість викладання: 1 семестр». Відповідь до 15 грудня',
			data: { route: '/surveys', surveyId: 's1' },
			collapseKey: surveyCollapseKey('s1')
		})
		const where = studentFindMany.mock.calls[0][0].where
		expect(where.AND[0]).toEqual({ groupId: { in: ['g1'] } })
	})

	it('без цільових груп — усім активним студентам', async () => {
		const { service, studentFindMany } = setup(survey({ targetGroups: [] }))
		await service.announceSurvey('s1', NOW)
		expect(studentFindMany.mock.calls[0][0].where.AND[0]).toEqual({})
	})

	it('не анонсує повторно', async () => {
		const { service, sent } = setup(survey(), { announced: true })
		expect(await service.announceSurvey('s1', NOW)).toBe(0)
		expect(sent).toHaveLength(0)
	})

	it('відкладає, поки не настав opensAt', async () => {
		const { service, sent } = setup(
			survey({ opensAt: new Date('2026-12-10T06:00:00Z') })
		)
		expect(await service.announceSurvey('s1', NOW)).toBe(0)
		expect(sent).toHaveLength(0)
	})

	it('ігнорує чернетку, закрите або прострочене опитування', async () => {
		for (const s of [
			survey({ status: SurveyStatus.DRAFT }),
			survey({ status: SurveyStatus.CLOSED }),
			survey({ closesAt: new Date('2026-12-01T00:00:00Z') })
		]) {
			const { service, sent } = setup(s)
			expect(await service.announceSurvey('s1', NOW)).toBe(0)
			expect(sent).toHaveLength(0)
		}
	})
})
