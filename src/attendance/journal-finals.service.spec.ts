import {
	BadRequestException,
	ConflictException,
	ForbiddenException
} from '@nestjs/common'
import {
	CurriculumSectionType,
	GradeOrigin,
	GradeScale,
	GradeSheetKind,
	GradeSheetOutcome,
	GradeSheetStatus,
	TermControlForm,
	UserRole
} from '@prisma/client'

import type { PrismaService } from '@/prisma/prisma.service'

import type { JournalAccessService } from './journal-access.service'
import { JournalFinalsService } from './journal-finals.service'

const KEY = {
	groupId: 'g1',
	componentTermId: 't1',
	academicYear: '2026-2027',
	semesterNumber: 1
}

type Entry = {
	id: string
	studentId: string
	admitted: boolean
	outcome: GradeSheetOutcome | null
	finalGrade: number | null
	nationalGrade: null
	currentGrade: number | null
	semesterGradeId: string | null
}

function sheet(
	kind: GradeSheetKind,
	status: GradeSheetStatus,
	entries: Partial<Entry>[] = []
) {
	return {
		id: `sh-${kind}`,
		groupId: 'g1',
		curriculumComponentTermId: 't1',
		academicYear: '2026-2027',
		semesterNumber: 1,
		kind,
		status,
		controlForm: TermControlForm.EXAM,
		gradeScale: GradeScale.FIVE_POINT,
		number: null,
		controlDate: null,
		closedAt: null,
		reopenReason: null,
		entries: entries.map((e, i) => ({
			id: `e${i}`,
			studentId: `s${i}`,
			admitted: true,
			outcome: null,
			finalGrade: null,
			nationalGrade: null,
			currentGrade: null,
			semesterGradeId: null,
			...e
		}))
	}
}

function makeService(opts: {
	sheets?: ReturnType<typeof sheet>[]
	recognized?: string[]
	students?: { id: string; personFIO: string }[]
	canReopen?: boolean
}) {
	const sheets = opts.sheets ?? []
	const students = opts.students ?? [{ id: 's0', personFIO: 'Студент А' }]
	const prisma = {
		curriculumComponentTerm: {
			findUniqueOrThrow: jest.fn().mockResolvedValue({
				controlForm: TermControlForm.EXAM,
				semesterNumber: 1,
				workingTerms: [],
				componentId: 'c1',
				component: {
					section: {
						sectionType:
							CurriculumSectionType.PROFESSIONAL_COMPETENCY
					},
					terms: [{ id: 't1', semesterNumber: 1 }]
				}
			})
		},
		student: { findMany: jest.fn().mockResolvedValue(students) },
		gradeSheet: {
			findMany: jest.fn().mockResolvedValue(sheets),
			findUnique: jest.fn(({ where }: { where: { id: string } }) =>
				Promise.resolve(sheets.find(s => s.id === where.id) ?? null)
			),
			findFirst: jest.fn(() =>
				Promise.resolve(sheets.length > 1 ? { id: 'later' } : null)
			),
			create: jest.fn().mockResolvedValue({ id: 'new' }),
			update: jest.fn().mockResolvedValue({})
		},
		semesterGrade: {
			findMany: jest.fn().mockResolvedValue(
				(opts.recognized ?? []).map(studentId => ({
					studentId,
					origin: GradeOrigin.RECOGNIZED
				}))
			)
		},
		gradeSheetEntry: { upsert: jest.fn().mockReturnValue('upsert') },
		auditLog: { create: jest.fn().mockResolvedValue({}) }
	}
	const access = {
		assertCanManage: jest.fn().mockResolvedValue(undefined),
		canReopen: jest.fn().mockResolvedValue(opts.canReopen ?? false)
	}
	return {
		service: new JournalFinalsService(
			prisma as unknown as PrismaService,
			access as unknown as JournalAccessService
		),
		prisma
	}
}

const TEACHER = { userId: 'u', role: UserRole.TEACHER }

describe('JournalFinalsService.prepare', () => {
	it('закриту відомість викладач не змінює', async () => {
		const { service } = makeService({
			sheets: [
				sheet(GradeSheetKind.REGULAR, GradeSheetStatus.CLOSED, [{}])
			]
		})
		await expect(
			service.prepare(
				KEY,
				[
					{
						kind: GradeSheetKind.REGULAR,
						studentId: 's0',
						admitted: false
					}
				],
				[],
				TEACHER
			)
		).rejects.toBeInstanceOf(ConflictException)
	})

	it('перезарахованого студента в журналі не оцінюють', async () => {
		const { service } = makeService({
			sheets: [sheet(GradeSheetKind.REGULAR, GradeSheetStatus.OPEN)],
			recognized: ['s0']
		})
		await expect(
			service.prepare(
				KEY,
				[
					{
						kind: GradeSheetKind.REGULAR,
						studentId: 's0',
						outcome: GradeSheetOutcome.GRADED,
						finalGrade: 4
					}
				],
				[],
				TEACHER
			)
		).rejects.toBeInstanceOf(ConflictException)
	})

	it('недопуск знімає результат контролю', async () => {
		const { service, prisma } = makeService({
			sheets: [
				sheet(GradeSheetKind.REGULAR, GradeSheetStatus.OPEN, [
					{ outcome: GradeSheetOutcome.GRADED, finalGrade: 4 }
				])
			]
		})
		await service.prepare(
			KEY,
			[
				{
					kind: GradeSheetKind.REGULAR,
					studentId: 's0',
					admitted: false
				}
			],
			[],
			TEACHER
		)
		const call = prisma.gradeSheetEntry.upsert.mock.calls[0] as [
			{ update: { admitted: boolean; outcome: null; finalGrade: null } }
		]
		expect(call[0].update).toMatchObject({
			admitted: false,
			outcome: null,
			finalGrade: null
		})
	})

	it('екзамен ОПП: оцінка поза 2..5 відхиляється', async () => {
		const { service } = makeService({
			sheets: [sheet(GradeSheetKind.REGULAR, GradeSheetStatus.OPEN)]
		})
		await expect(
			service.prepare(
				KEY,
				[
					{
						kind: GradeSheetKind.REGULAR,
						studentId: 's0',
						outcome: GradeSheetOutcome.GRADED,
						finalGrade: 1
					}
				],
				[],
				TEACHER
			)
		).rejects.toBeInstanceOf(BadRequestException)
	})

	it('у відомості перескладання — лише боржники', async () => {
		const { service } = makeService({
			sheets: [
				sheet(GradeSheetKind.REGULAR, GradeSheetStatus.CLOSED, [{}]),
				sheet(GradeSheetKind.RETAKE, GradeSheetStatus.OPEN, [])
			]
		})
		await expect(
			service.prepare(
				KEY,
				[
					{
						kind: GradeSheetKind.RETAKE,
						studentId: 's0',
						admitted: true
					}
				],
				[],
				TEACHER
			)
		).rejects.toBeInstanceOf(BadRequestException)
	})
})

describe('JournalFinalsService: закриття / відкриття / перескладання', () => {
	it('не закриває, поки не всім виставлено результат', async () => {
		const { service } = makeService({
			sheets: [sheet(GradeSheetKind.REGULAR, GradeSheetStatus.OPEN, [])]
		})
		await expect(service.closeSheet('sh-REGULAR', TEACHER)).rejects.toThrow(
			/Не виставлено результат/
		)
	})

	it('відкрити закриту може лише завідувач / керівництво', async () => {
		const { service } = makeService({
			sheets: [sheet(GradeSheetKind.REGULAR, GradeSheetStatus.CLOSED)],
			canReopen: false
		})
		await expect(
			service.reopenSheet('sh-REGULAR', 'помилка', TEACHER)
		).rejects.toBeInstanceOf(ForbiddenException)
	})

	it('основну не відкрити, якщо вже є перескладання', async () => {
		const { service } = makeService({
			sheets: [
				sheet(GradeSheetKind.REGULAR, GradeSheetStatus.CLOSED),
				sheet(GradeSheetKind.RETAKE, GradeSheetStatus.OPEN)
			],
			canReopen: true
		})
		await expect(
			service.reopenSheet('sh-REGULAR', 'помилка', {
				userId: 'a',
				role: UserRole.DEPUTY_DIRECTOR
			})
		).rejects.toBeInstanceOf(ConflictException)
	})

	it('перескладання — лише після закриття основної з боржниками', async () => {
		const open = makeService({
			sheets: [sheet(GradeSheetKind.REGULAR, GradeSheetStatus.OPEN, [{}])]
		})
		await expect(
			open.service.createNextSheet(
				{ ...KEY, kind: GradeSheetKind.RETAKE },
				TEACHER
			)
		).rejects.toBeInstanceOf(BadRequestException)

		const closed = makeService({
			sheets: [
				sheet(GradeSheetKind.REGULAR, GradeSheetStatus.CLOSED, [
					{ outcome: GradeSheetOutcome.ABSENT },
					{ outcome: GradeSheetOutcome.GRADED, finalGrade: 5 }
				])
			]
		})
		await closed.service.createNextSheet(
			{ ...KEY, kind: GradeSheetKind.RETAKE },
			TEACHER
		)
		const call = closed.prisma.gradeSheet.create.mock.calls[0] as [
			{ data: { entries: { create: { studentId: string }[] } } }
		]
		expect(call[0].data.entries.create).toEqual([
			{ studentId: 's0', updatedById: 'u' }
		])
	})
})
