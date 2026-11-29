/**
 * close() нормативного призначення в одній транзакції знімає і прив'язки
 * групи до РНП, що на нього посилаються.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'

import { PrismaService } from '../../prisma/prisma.service'

import { GroupAssignmentsService } from './group-assignments.service'

function buildPrismaMock() {
	return {
		groupCurriculumAssignment: {
			findUnique: jest.fn(),
			update: jest.fn()
		},
		groupWorkingCurriculumAssignment: { updateMany: jest.fn() },
		$transaction: jest.fn((ops: unknown[]) => Promise.all(ops))
	}
}

describe('GroupAssignmentsService.close', () => {
	let service: GroupAssignmentsService
	let prisma: ReturnType<typeof buildPrismaMock>

	beforeEach(async () => {
		prisma = buildPrismaMock()
		const module: TestingModule = await Test.createTestingModule({
			providers: [
				GroupAssignmentsService,
				{ provide: PrismaService, useValue: prisma }
			]
		}).compile()
		service = module.get(GroupAssignmentsService)
	})

	it('закриває призначення і знімає прив’язки до РНП однією транзакцією', async () => {
		prisma.groupCurriculumAssignment.findUnique.mockResolvedValue({
			id: 'gca-1',
			isActive: true
		})
		const closed = { id: 'gca-1', isActive: false }
		prisma.groupCurriculumAssignment.update.mockResolvedValue(closed)
		prisma.groupWorkingCurriculumAssignment.updateMany.mockResolvedValue({
			count: 2
		})

		await expect(service.close('gca-1')).resolves.toBe(closed)

		expect(prisma.$transaction).toHaveBeenCalledTimes(1)
		expect(prisma.groupCurriculumAssignment.update).toHaveBeenCalledWith({
			where: { id: 'gca-1' },
			data: { isActive: false, effectiveUntil: expect.any(Date) }
		})
		expect(
			prisma.groupWorkingCurriculumAssignment.updateMany
		).toHaveBeenCalledWith({
			where: { assignmentId: 'gca-1', isActive: true },
			data: { isActive: false }
		})
	})

	it('404 для неіснуючого призначення', async () => {
		prisma.groupCurriculumAssignment.findUnique.mockResolvedValue(null)
		await expect(service.close('x')).rejects.toBeInstanceOf(
			NotFoundException
		)
		expect(prisma.$transaction).not.toHaveBeenCalled()
	})

	it('400 для вже закритого призначення', async () => {
		prisma.groupCurriculumAssignment.findUnique.mockResolvedValue({
			id: 'gca-1',
			isActive: false
		})
		await expect(service.close('gca-1')).rejects.toBeInstanceOf(
			BadRequestException
		)
		expect(prisma.$transaction).not.toHaveBeenCalled()
	})
})
