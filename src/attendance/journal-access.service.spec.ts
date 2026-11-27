import { ForbiddenException } from '@nestjs/common'
import { UserRole } from '@prisma/client'

import type { GroupAccessService } from '@/group-leader/group-access.service'
import type { PrismaService } from '@/prisma/prisma.service'

import { JournalAccessService } from './journal-access.service'

const KEY = {
	groupId: 'g1',
	componentTermId: 't1',
	academicYear: '2026-2027',
	semesterNumber: 1
}

function makeService(opts: {
	teacherId?: string | null
	ownSession?: boolean
	assignment?: boolean
	groupAccess?: 'CURATOR' | 'DEPARTMENT'
}) {
	const prisma = {
		teacher: {
			findUnique: jest
				.fn()
				.mockResolvedValue(
					opts.teacherId ? { id: opts.teacherId } : null
				)
		},
		lessonSession: {
			findFirst: jest
				.fn()
				.mockResolvedValue(opts.ownSession ? { id: 's1' } : null)
		},
		teacherLoadSubjectAssignment: {
			findFirst: jest
				.fn()
				.mockResolvedValue(opts.assignment ? { id: 'a1' } : null)
		}
	}
	const groupAccess = {
		accessibleGroups: jest
			.fn()
			.mockResolvedValue(
				new Map(opts.groupAccess ? [['g1', opts.groupAccess]] : [])
			)
	}
	return new JournalAccessService(
		prisma as unknown as PrismaService,
		groupAccess as unknown as GroupAccessService
	)
}

describe('JournalAccessService.assertCanView', () => {
	it('заступник/директор/адміністратор бачать будь-який журнал', async () => {
		for (const role of [
			UserRole.DEPUTY_DIRECTOR,
			UserRole.DIRECTOR,
			UserRole.ADMINISTRATOR
		]) {
			await expect(
				makeService({}).assertCanView(KEY, { userId: 'u', role })
			).resolves.toBeUndefined()
		}
	})

	it('викладач, що веде заняття дисципліни в групі, бачить журнал', async () => {
		await expect(
			makeService({ teacherId: 'tch', ownSession: true }).assertCanView(
				KEY,
				{ userId: 'u', role: UserRole.TEACHER }
			)
		).resolves.toBeUndefined()
	})

	it('викладач, закріплений у навантаженні, бачить журнал', async () => {
		await expect(
			makeService({ teacherId: 'tch', assignment: true }).assertCanView(
				KEY,
				{ userId: 'u', role: UserRole.TEACHER }
			)
		).resolves.toBeUndefined()
	})

	it('куратор і завідувач відділення бачать журнал своєї групи', async () => {
		await expect(
			makeService({
				teacherId: 'tch',
				groupAccess: 'CURATOR'
			}).assertCanView(KEY, { userId: 'u', role: UserRole.TEACHER })
		).resolves.toBeUndefined()
		await expect(
			makeService({ groupAccess: 'DEPARTMENT' }).assertCanView(KEY, {
				userId: 'u',
				role: UserRole.HEAD_OF_DEPARTMENT
			})
		).resolves.toBeUndefined()
	})

	it('чужий викладач і завідувач без закріплення отримують 403', async () => {
		await expect(
			makeService({ teacherId: 'tch' }).assertCanView(KEY, {
				userId: 'u',
				role: UserRole.TEACHER
			})
		).rejects.toBeInstanceOf(ForbiddenException)
		await expect(
			makeService({}).assertCanView(KEY, {
				userId: 'u',
				role: UserRole.HEAD_OF_DEPARTMENT
			})
		).rejects.toBeInstanceOf(ForbiddenException)
	})
})

describe('JournalAccessService.canManage', () => {
	it('атестаціями керує викладач дисципліни і керівництво, не куратор/завідувач', () => {
		const svc = makeService({})
		expect(svc.canManage('TEACHER')).toBe(true)
		expect(svc.canManage('FULL')).toBe(true)
		expect(svc.canManage('CURATOR')).toBe(false)
		expect(svc.canManage('DEPARTMENT')).toBe(false)
		expect(svc.canManage(null)).toBe(false)
	})
})
