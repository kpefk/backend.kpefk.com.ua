import { UserRole } from '@prisma/client'

import type { PrismaService } from '@/prisma/prisma.service'

import { GroupAccessService } from './group-access.service'

/** Мок Prisma: g-cur — група куратора, g-dep — група спеціальності завідувача. */
function makeService(opts: {
	curatedGroupId?: string
	programEdeboIds?: number[]
}) {
	const programEdeboIds = opts.programEdeboIds ?? []
	const departmentGroups = programEdeboIds.length > 0 ? ['g-dep'] : []

	const prisma = {
		teacher: {
			findUnique: jest
				.fn()
				.mockResolvedValue(
					opts.curatedGroupId
						? { group: { id: opts.curatedGroupId } }
						: null
				)
		},
		educationalProgram: {
			findMany: jest
				.fn()
				.mockResolvedValue(
					programEdeboIds.map(edeboId => ({ edeboId }))
				)
		},
		group: {
			findMany: jest
				.fn()
				.mockResolvedValue(departmentGroups.map(id => ({ id }))),
			findFirst: jest.fn(
				({ where }: { where: { id: string; curator?: unknown } }) => {
					if (where.curator)
						return Promise.resolve(
							where.id === opts.curatedGroupId
								? { id: where.id }
								: null
						)
					return Promise.resolve(
						departmentGroups.includes(where.id)
							? { id: where.id }
							: null
					)
				}
			)
		}
	}
	return new GroupAccessService(prisma as unknown as PrismaService)
}

describe('GroupAccessService', () => {
	it('завідувач бачить групи закріплених спеціальностей і власну', async () => {
		const service = makeService({
			curatedGroupId: 'g-cur',
			programEdeboIds: [101]
		})
		const groups = await service.accessibleGroups(
			'u1',
			UserRole.HEAD_OF_DEPARTMENT
		)
		expect([...groups]).toEqual([
			['g-cur', 'CURATOR'],
			['g-dep', 'DEPARTMENT']
		])
		await expect(
			service.canAccessGroup('u1', UserRole.HEAD_OF_DEPARTMENT, 'g-dep')
		).resolves.toBe(true)
		await expect(
			service.canAccessGroup('u1', UserRole.HEAD_OF_DEPARTMENT, 'g-other')
		).resolves.toBe(false)
	})

	it('завідувач без закріплених спеціальностей не бачить чужих груп', async () => {
		const service = makeService({})
		await expect(
			service.canAccessGroup('u1', UserRole.HEAD_OF_DEPARTMENT, 'g-dep')
		).resolves.toBe(false)
		expect(
			(await service.accessibleGroups('u1', UserRole.HEAD_OF_DEPARTMENT))
				.size
		).toBe(0)
	})

	it('викладачеві групи спеціальностей не додаються', async () => {
		const service = makeService({
			curatedGroupId: 'g-cur',
			programEdeboIds: [101]
		})
		const groups = await service.accessibleGroups('u1', UserRole.TEACHER)
		expect([...groups.keys()]).toEqual(['g-cur'])
		await expect(
			service.canAccessGroup('u1', UserRole.TEACHER, 'g-dep')
		).resolves.toBe(false)
	})

	it.each([
		UserRole.DEPUTY_DIRECTOR,
		UserRole.DIRECTOR,
		UserRole.ADMINISTRATOR
	])('%s має доступ до будь-якої групи', async role => {
		await expect(
			makeService({}).canAccessGroup('u1', role, 'g-any')
		).resolves.toBe(true)
	})

	describe('canAccessStudent', () => {
		const ownProgram = { groupId: null, universityStudyProgramId: 101 }
		const otherProgram = {
			groupId: 'g-other',
			universityStudyProgramId: 999
		}

		it('завідувач бачить студента своєї спеціальності навіть без групи', async () => {
			const service = makeService({ programEdeboIds: [101] })
			await expect(
				service.canAccessStudent(
					'u1',
					UserRole.HEAD_OF_DEPARTMENT,
					ownProgram
				)
			).resolves.toBe(true)
		})

		it('завідувач не бачить студента чужої спеціальності', async () => {
			const service = makeService({ programEdeboIds: [101] })
			await expect(
				service.canAccessStudent(
					'u1',
					UserRole.HEAD_OF_DEPARTMENT,
					otherProgram
				)
			).resolves.toBe(false)
		})

		it('завідувач-куратор бачить студента своєї групи', async () => {
			const service = makeService({ curatedGroupId: 'g-cur' })
			await expect(
				service.canAccessStudent('u1', UserRole.HEAD_OF_DEPARTMENT, {
					groupId: 'g-cur',
					universityStudyProgramId: 999
				})
			).resolves.toBe(true)
		})

		it('директор бачить будь-якого студента', async () => {
			await expect(
				makeService({}).canAccessStudent(
					'u1',
					UserRole.DIRECTOR,
					otherProgram
				)
			).resolves.toBe(true)
		})
	})
})
