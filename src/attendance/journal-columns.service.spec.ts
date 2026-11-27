import {
	BadRequestException,
	ConflictException,
	ForbiddenException
} from '@nestjs/common'
import { CurriculumSectionType, UserRole } from '@prisma/client'

import type { PrismaService } from '@/prisma/prisma.service'

import type { AttendanceService } from './attendance.service'
import type { JournalAccessService } from './journal-access.service'
import { JournalColumnsService } from './journal-columns.service'

const COLUMN = {
	id: 'c1',
	groupId: 'g1',
	curriculumComponentTermId: 't1',
	academicYear: '2026-2027',
	semesterNumber: 1,
	title: 'Тема 1',
	date: new Date('2026-11-01')
}

function makeService(opts: {
	sectionType?: CurriculumSectionType
	existing?: {
		studentId: string
		value: number | null
		notAttested: boolean
	}[]
	graded?: number
	writable?: boolean
	canManage?: boolean
}) {
	const auditCreate = jest.fn().mockResolvedValue({})
	const prisma = {
		journalColumn: {
			findMany: jest.fn().mockResolvedValue([COLUMN]),
			findUnique: jest.fn().mockResolvedValue(COLUMN),
			delete: jest.fn().mockResolvedValue(COLUMN)
		},
		journalColumnGrade: {
			findMany: jest.fn().mockResolvedValue(opts.existing ?? []),
			count: jest.fn().mockResolvedValue(opts.graded ?? 0),
			upsert: jest.fn().mockReturnValue('upsert'),
			deleteMany: jest.fn().mockReturnValue('deleteMany')
		},
		student: {
			findMany: jest.fn(
				({ where }: { where: { id: { in: string[] } } }) =>
					Promise.resolve(where.id.in.map(id => ({ id })))
			)
		},
		curriculumComponentTerm: {
			findUniqueOrThrow: jest.fn().mockResolvedValue({
				component: {
					section: {
						sectionType:
							opts.sectionType ??
							CurriculumSectionType.PROFESSIONAL_COMPETENCY
					}
				}
			})
		},
		auditLog: { create: auditCreate }
	}
	const access = {
		assertCanManage: jest.fn(() =>
			opts.canManage === false
				? Promise.reject(new ForbiddenException())
				: Promise.resolve()
		)
	}
	const attendance = {
		isWritable: jest.fn().mockReturnValue(opts.writable ?? true)
	}
	const service = new JournalColumnsService(
		prisma as unknown as PrismaService,
		access as unknown as JournalAccessService,
		attendance as unknown as AttendanceService
	)
	return { service, prisma, auditCreate }
}

const TEACHER = { userId: 'u', role: UserRole.TEACHER }
const ADMIN = { userId: 'a', role: UserRole.ADMINISTRATOR }

describe('JournalColumnsService.prepareGrades', () => {
	it('ОПП: атестація 2..5 — 1 і 6 відхиляються', async () => {
		const { service } = makeService({})
		await expect(
			service.prepareGrades(
				[{ columnId: 'c1', studentId: 's1', value: 1 }],
				TEACHER
			)
		).rejects.toBeInstanceOf(BadRequestException)
		await expect(
			service.prepareGrades(
				[{ columnId: 'c1', studentId: 's1', value: 6 }],
				TEACHER
			)
		).rejects.toBeInstanceOf(BadRequestException)
	})

	it('ЗСО: атестація 1..12', async () => {
		const { service } = makeService({
			sectionType: CurriculumSectionType.SECONDARY_EDUCATION
		})
		const r = await service.prepareGrades(
			[{ columnId: 'c1', studentId: 's1', value: 12 }],
			TEACHER
		)
		expect(r.ops).toHaveLength(1)
	})

	it('не можна одночасно оцінку і н/а', async () => {
		const { service } = makeService({})
		await expect(
			service.prepareGrades(
				[
					{
						columnId: 'c1',
						studentId: 's1',
						value: 4,
						notAttested: true
					}
				],
				TEACHER
			)
		).rejects.toBeInstanceOf(BadRequestException)
	})

	it('поза вікном редагування — 403', async () => {
		const { service } = makeService({ writable: false })
		await expect(
			service.prepareGrades(
				[{ columnId: 'c1', studentId: 's1', value: 4 }],
				TEACHER
			)
		).rejects.toBeInstanceOf(ForbiddenException)
	})

	it('порожнє значення видаляє наявну оцінку', async () => {
		const { service, prisma } = makeService({
			existing: [{ studentId: 's1', value: 4, notAttested: false }]
		})
		const r = await service.prepareGrades(
			[{ columnId: 'c1', studentId: 's1', value: null }],
			TEACHER
		)
		expect(prisma.journalColumnGrade.deleteMany).toHaveBeenCalled()
		expect(r.audits[0]?.changes[0]).toMatchObject({
			before: { value: 4 },
			after: null
		})
	})
})

/** Зміни з першого записаного аудиту. */
function auditedChanges(mock: jest.Mock): { studentId: string }[] {
	const call = mock.mock.calls[0] as [
		{ data: { metadata: { changes: { studentId: string }[] } } }
	]
	return call[0].data.metadata.changes
}

describe('JournalColumnsService.auditGrades', () => {
	const audits = [
		{
			columnId: 'c1',
			changes: [
				{
					studentId: 's1',
					before: null,
					after: { value: 4, notAttested: false }
				},
				{
					studentId: 's2',
					before: { value: 3, notAttested: false },
					after: { value: 5, notAttested: false }
				}
			]
		}
	]

	it('викладач: в аудит лише коригування вже виставлених', async () => {
		const { service, auditCreate } = makeService({})
		await service.auditGrades(TEACHER, audits)
		const changes = auditedChanges(auditCreate)
		expect(changes).toHaveLength(1)
		expect(changes[0]?.studentId).toBe('s2')
	})

	it('адміністратор: в аудит усі зміни', async () => {
		const { service, auditCreate } = makeService({})
		await service.auditGrades(ADMIN, audits)
		expect(auditedChanges(auditCreate)).toHaveLength(2)
	})
})

describe('JournalColumnsService.deleteColumn', () => {
	it('колонку з оцінками викладач не видаляє', async () => {
		const { service } = makeService({ graded: 3 })
		await expect(
			service.deleteColumn('c1', TEACHER)
		).rejects.toBeInstanceOf(ConflictException)
	})

	it('адміністратор видаляє і колонку з оцінками', async () => {
		const { service, prisma } = makeService({ graded: 3 })
		await service.deleteColumn('c1', ADMIN)
		expect(prisma.journalColumn.delete).toHaveBeenCalled()
	})
})
