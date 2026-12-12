/**
 * create() не дає прив'язати групу до плану з іншою основою вступу,
 * ніж у її студентів за ЄДЕБО (`baseQualificationName`).
 */
import { BadRequestException } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'

import { PrismaService } from '../../prisma/prisma.service'

import { GroupAssignmentsService } from './group-assignments.service'

function buildPrismaMock() {
	const tx = {
		groupCurriculumAssignment: {
			findFirst: jest.fn().mockResolvedValue(null),
			update: jest.fn(),
			create: jest.fn().mockResolvedValue({ id: 'gca-new' })
		}
	}
	return {
		group: { findUnique: jest.fn().mockResolvedValue({ id: 'g-1' }) },
		curriculumVersion: {
			findUnique: jest.fn().mockResolvedValue({
				id: 'v-1',
				curriculumId: 'c-1',
				isPublished: true
			})
		},
		curriculum: {
			findUnique: jest
				.fn()
				.mockResolvedValue({ admissionBasis: 'AFTER_11TH_GRADE' })
		},
		student: { findMany: jest.fn() },
		$transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx))
	}
}

const dto = {
	groupId: 'g-1',
	curriculumId: 'c-1',
	versionId: 'v-1',
	effectiveFrom: '2026-09-01'
}

describe('GroupAssignmentsService.create — основа вступу', () => {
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

	it('відхиляє план на основі 11 класів для групи після 9 класів', async () => {
		prisma.student.findMany.mockResolvedValue([
			{ baseQualificationName: 'Базова загальна середня освіта' }
		])
		await expect(service.create(dto)).rejects.toBeInstanceOf(
			BadRequestException
		)
	})

	it('приймає, якщо основа збігається', async () => {
		prisma.student.findMany.mockResolvedValue([
			{ baseQualificationName: 'Повна загальна середня освіта' }
		])
		await expect(service.create(dto)).resolves.toEqual({ id: 'gca-new' })
	})

	it('приймає, якщо ЄДЕБО основи вступу не дав', async () => {
		prisma.student.findMany.mockResolvedValue([
			{ baseQualificationName: null }
		])
		await expect(service.create(dto)).resolves.toEqual({ id: 'gca-new' })
	})
})
