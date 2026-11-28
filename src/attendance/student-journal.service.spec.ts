import { ForbiddenException } from '@nestjs/common'
import {
	AttendanceStatus,
	CurriculumSectionType,
	GradeSheetKind,
	GradeSheetOutcome,
	GradeSheetStatus,
	LessonType,
	NationalGrade
} from '@prisma/client'

import type { PrismaService } from '@/prisma/prisma.service'

import { StudentJournalService } from './student-journal.service'

function session(date: string, subgroupNumber: number, grade: number | null) {
	return {
		date: new Date(date),
		semesterNumber: 1,
		subgroupNumber,
		lessonType: LessonType.PRACTICE,
		topic: null,
		curriculumComponentTermId: 't1',
		records:
			grade === null
				? []
				: [{ status: AttendanceStatus.PRESENT, grade, madeUpAt: null }]
	}
}

function makeService(opts: { linked?: boolean } = {}) {
	const gradeSheetFindMany = jest.fn().mockResolvedValue([
		{
			curriculumComponentTermId: 't1',
			kind: GradeSheetKind.REGULAR,
			controlDate: null,
			entries: [
				{
					currentGrade: 4,
					admitted: true,
					outcome: GradeSheetOutcome.GRADED,
					finalGrade: 5,
					nationalGrade: NationalGrade.EXCELLENT
				}
			]
		}
	])
	const prisma = {
		student: {
			findUnique: jest
				.fn()
				.mockResolvedValue(opts.linked === false ? null : { id: 'me' }),
			findUniqueOrThrow: jest
				.fn()
				.mockResolvedValue({ groupId: 'g1', group: { name: '456' } })
		},
		lessonSession: {
			findMany: jest
				.fn()
				.mockResolvedValue([
					session('2026-10-01', 0, 5),
					session('2026-10-02', 1, 4),
					session('2026-10-03', 2, 3)
				])
		},
		studentSubgroup: {
			findMany: jest
				.fn()
				.mockResolvedValue([
					{ curriculumComponentTermId: 't1', subgroupNumber: 1 }
				])
		},
		journalColumn: { findMany: jest.fn().mockResolvedValue([]) },
		gradeSheet: { findMany: gradeSheetFindMany },
		semesterGrade: { findMany: jest.fn().mockResolvedValue([]) },
		curriculumComponentTerm: {
			findMany: jest.fn().mockResolvedValue([
				{
					id: 't1',
					semesterNumber: 1,
					controlForm: null,
					workingTerms: [],
					component: {
						name: 'Математика',
						code: null,
						section: {
							sectionType:
								CurriculumSectionType.PROFESSIONAL_COMPETENCY
						}
					}
				}
			])
		}
	}
	return {
		service: new StudentJournalService(prisma as unknown as PrismaService),
		prisma,
		gradeSheetFindMany
	}
}

describe('StudentJournalService', () => {
	it('без привʼязаної картки студента — 403', async () => {
		const { service } = makeService({ linked: false })
		await expect(
			service.getMyJournal('u', '2026-2027')
		).rejects.toBeInstanceOf(ForbiddenException)
	})

	it('читає лише власні записи й лише закриті відомості', async () => {
		const { service, prisma, gradeSheetFindMany } = makeService()
		await service.getMyJournal('u', '2026-2027')
		const sessionsArgs = prisma.lessonSession.findMany.mock.calls[0] as [
			{ select: { records: { where: { studentId: string } } } }
		]
		expect(sessionsArgs[0].select.records.where.studentId).toBe('me')
		const sheetArgs = gradeSheetFindMany.mock.calls[0] as [
			{ where: { status: GradeSheetStatus } }
		]
		expect(sheetArgs[0].where.status).toBe(GradeSheetStatus.CLOSED)
	})

	it('заняття чужої підгрупи не показуються; статистика й семестрова', async () => {
		const { service } = makeService()
		const r = await service.getMyJournal('u', '2026-2027')
		const d = r.disciplines[0]
		expect(d?.lessons.map(l => l.date)).toEqual([
			'2026-10-01',
			'2026-10-02'
		])
		expect(d?.stats).toMatchObject({
			lessons: 2,
			present: 2,
			averageGrade: 4.5
		})
		expect(d?.currentGrade).toBe(4)
		expect(d?.sheets[0]).toMatchObject({ finalGrade: 5 })
	})
})
