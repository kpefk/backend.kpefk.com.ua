import { EventEmitter2 } from '@nestjs/event-emitter'

import type { PrismaService } from '@/prisma/prisma.service'

import type { ScheduleSettingsService } from './schedule-settings.service'
import { ScheduleService } from './schedule.service'

/**
 * resolveWorkingCurriculumId: активна explicit-прив'язка має пріоритет,
 * знята (isActive=false) ігнорується — РНП береться з нормативного призначення.
 */
function build() {
	const prisma = {
		groupWorkingCurriculumAssignment: { findUnique: jest.fn() },
		groupCurriculumAssignment: { findFirst: jest.fn() },
		workingCurriculum: { findUnique: jest.fn() }
	}
	const service = new ScheduleService(
		prisma as unknown as PrismaService,
		{} as ScheduleSettingsService,
		new EventEmitter2()
	)
	return { prisma, service }
}

describe('ScheduleService.resolveWorkingCurriculumId', () => {
	it('повертає РНП з активної explicit-прив’язки', async () => {
		const { prisma, service } = build()
		prisma.groupWorkingCurriculumAssignment.findUnique.mockResolvedValue({
			workingCurriculumId: 'wc-explicit',
			isActive: true
		})

		await expect(
			service.resolveWorkingCurriculumId('g1', '2026-2027')
		).resolves.toBe('wc-explicit')
		expect(
			prisma.groupCurriculumAssignment.findFirst
		).not.toHaveBeenCalled()
	})

	it('ігнорує неактивну explicit-прив’язку і падає на нормативну', async () => {
		const { prisma, service } = build()
		prisma.groupWorkingCurriculumAssignment.findUnique.mockResolvedValue({
			workingCurriculumId: 'wc-wrong',
			isActive: false
		})
		prisma.groupCurriculumAssignment.findFirst.mockResolvedValue({
			versionId: 'ver-1'
		})
		prisma.workingCurriculum.findUnique.mockResolvedValue({
			id: 'wc-normative'
		})

		await expect(
			service.resolveWorkingCurriculumId('g1', '2026-2027')
		).resolves.toBe('wc-normative')
		expect(prisma.workingCurriculum.findUnique).toHaveBeenCalledWith({
			where: {
				versionId_academicYear: {
					versionId: 'ver-1',
					academicYear: '2026-2027'
				}
			},
			select: { id: true }
		})
	})

	it('null, якщо прив’язку знято, а нормативного призначення немає', async () => {
		const { prisma, service } = build()
		prisma.groupWorkingCurriculumAssignment.findUnique.mockResolvedValue({
			workingCurriculumId: 'wc-wrong',
			isActive: false
		})
		prisma.groupCurriculumAssignment.findFirst.mockResolvedValue(null)

		await expect(
			service.resolveWorkingCurriculumId('g1', '2026-2027')
		).resolves.toBeNull()
	})
})
