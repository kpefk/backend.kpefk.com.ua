/**
 * Зняття прив'язки групи до РНП (GroupWorkingCurriculumAssignment):
 * soft-деактивація, без видалення, дозволена й для затвердженого РНП.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'

import { PrismaService } from '../../prisma/prisma.service'

import { WorkingCurriculaService } from './working-curricula.service'

function buildPrismaMock() {
	return {
		groupWorkingCurriculumAssignment: {
			findUnique: jest.fn(),
			update: jest.fn(),
			delete: jest.fn(),
			deleteMany: jest.fn()
		},
		workingCurriculum: { findUnique: jest.fn(), update: jest.fn() }
	}
}

function makeSnapshot(overrides: { isActive?: boolean } = {}) {
	return {
		id: 'gwa-1',
		groupId: 'group-367',
		workingCurriculumId: 'wc-approved',
		assignmentId: 'gca-1',
		academicYear: '2026-2027',
		isActive: overrides.isActive ?? true,
		assignedBy: null,
		createdAt: new Date()
	}
}

describe('WorkingCurriculaService.deactivateWorkingAssignment', () => {
	let service: WorkingCurriculaService
	let prisma: ReturnType<typeof buildPrismaMock>

	beforeEach(async () => {
		prisma = buildPrismaMock()
		const module: TestingModule = await Test.createTestingModule({
			providers: [
				WorkingCurriculaService,
				{ provide: PrismaService, useValue: prisma }
			]
		}).compile()
		service = module.get(WorkingCurriculaService)
	})

	it('ставить isActive=false і не видаляє запис', async () => {
		prisma.groupWorkingCurriculumAssignment.findUnique.mockResolvedValue(
			makeSnapshot()
		)
		prisma.groupWorkingCurriculumAssignment.update.mockResolvedValue({
			...makeSnapshot(),
			isActive: false
		})

		const result = await service.deactivateWorkingAssignment('gwa-1')

		expect(result.isActive).toBe(false)
		expect(
			prisma.groupWorkingCurriculumAssignment.update
		).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: 'gwa-1' },
				data: { isActive: false }
			})
		)
		expect(
			prisma.groupWorkingCurriculumAssignment.delete
		).not.toHaveBeenCalled()
		expect(
			prisma.groupWorkingCurriculumAssignment.deleteMany
		).not.toHaveBeenCalled()
	})

	it('працює для затвердженого РНП і не змінює сам РНП', async () => {
		prisma.groupWorkingCurriculumAssignment.findUnique.mockResolvedValue(
			makeSnapshot()
		)
		prisma.workingCurriculum.findUnique.mockResolvedValue({
			id: 'wc-approved',
			isApproved: true
		})
		prisma.groupWorkingCurriculumAssignment.update.mockResolvedValue({
			...makeSnapshot(),
			isActive: false
		})

		await expect(
			service.deactivateWorkingAssignment('gwa-1')
		).resolves.toBeDefined()
		expect(prisma.workingCurriculum.update).not.toHaveBeenCalled()
	})

	it('404, якщо прив’язки немає', async () => {
		prisma.groupWorkingCurriculumAssignment.findUnique.mockResolvedValue(
			null
		)
		await expect(
			service.deactivateWorkingAssignment('missing')
		).rejects.toBeInstanceOf(NotFoundException)
		expect(
			prisma.groupWorkingCurriculumAssignment.update
		).not.toHaveBeenCalled()
	})

	it('400, якщо прив’язку вже знято', async () => {
		prisma.groupWorkingCurriculumAssignment.findUnique.mockResolvedValue(
			makeSnapshot({ isActive: false })
		)
		await expect(
			service.deactivateWorkingAssignment('gwa-1')
		).rejects.toBeInstanceOf(BadRequestException)
		expect(
			prisma.groupWorkingCurriculumAssignment.update
		).not.toHaveBeenCalled()
	})
})
