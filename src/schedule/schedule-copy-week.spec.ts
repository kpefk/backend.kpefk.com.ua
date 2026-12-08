import { NotFoundException } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'

import { CopyWeekSource } from './dto/schedule.dto'
import type { ScheduleSettingsService } from './schedule-settings.service'
import { ScheduleService } from './schedule.service'

// Копіювання тижня: протилежний тиждень стає копією обраного.

const SCHEDULE_ID = 'sched-1'

const entry = (id: string, weekParity: 'ODD' | 'EVEN', isLocked = false) => ({
	id,
	scheduleId: SCHEDULE_ID,
	dayOfWeek: 1,
	slotNumber: 2,
	weekParity,
	lessonType: 'LECTURE',
	subgroupNumber: null,
	curriculumComponentTermId: 'term-1',
	teacherId: 'teacher-1',
	classroomId: 'room-1',
	onlineUrl: null,
	isLocked
})

function makeService(options: { exists?: boolean; replaced?: number }) {
	const { exists = true, replaced = 0 } = options
	const sourceEntries = [entry('e1', 'ODD'), entry('e2', 'ODD', true)]

	const prisma = {
		schedule: {
			findUnique: jest
				.fn()
				.mockResolvedValue(exists ? { id: SCHEDULE_ID } : null)
		},
		scheduleEntry: {
			findMany: jest.fn().mockResolvedValue(sourceEntries),
			deleteMany: jest.fn().mockReturnValue({ op: 'deleteMany' }),
			createMany: jest.fn().mockReturnValue({ op: 'createMany' })
		},
		$transaction: jest
			.fn()
			.mockResolvedValue([
				{ count: replaced },
				{ count: sourceEntries.length }
			])
	}
	const settings = {} as unknown as ScheduleSettingsService
	const service = new ScheduleService(
		prisma as unknown as ConstructorParameters<typeof ScheduleService>[0],
		settings,
		new EventEmitter2()
	)
	return { service, prisma }
}

describe('copyWeek', () => {
	it('непарний → парний: бере лише заняття непарного тижня', async () => {
		const { service, prisma } = makeService({})
		await service.copyWeek(SCHEDULE_ID, CopyWeekSource.ODD)
		expect(prisma.scheduleEntry.findMany).toHaveBeenCalledWith({
			where: { scheduleId: SCHEDULE_ID, weekParity: 'ODD' }
		})
	})

	it('замінює заняття лише цільового тижня — «щотижня» не чіпає', async () => {
		const { service, prisma } = makeService({ replaced: 3 })
		const result = await service.copyWeek(SCHEDULE_ID, CopyWeekSource.ODD)
		expect(prisma.scheduleEntry.deleteMany).toHaveBeenCalledWith({
			where: { scheduleId: SCHEDULE_ID, weekParity: 'EVEN' }
		})
		expect(result.replacedCount).toBe(3)
		expect(result.copiedCount).toBe(2)
	})

	it('копії отримують протилежну парність і закріплення, решта полів — як у джерела', async () => {
		const { service, prisma } = makeService({})
		await service.copyWeek(SCHEDULE_ID, CopyWeekSource.ODD)
		const calls = prisma.scheduleEntry.createMany.mock.calls as [
			{ data: Record<string, unknown>[] }
		][]
		const { data } = calls[0][0]
		expect(data).toHaveLength(2)
		for (const row of data) {
			expect(row).toMatchObject({
				weekParity: 'EVEN',
				isLocked: true,
				dayOfWeek: 1,
				slotNumber: 2,
				teacherId: 'teacher-1',
				classroomId: 'room-1',
				curriculumComponentTermId: 'term-1'
			})
			expect(row).not.toHaveProperty('id')
		}
	})

	it('парний → непарний — дзеркально', async () => {
		const { service, prisma } = makeService({})
		await service.copyWeek(SCHEDULE_ID, CopyWeekSource.EVEN)
		expect(prisma.scheduleEntry.findMany).toHaveBeenCalledWith({
			where: { scheduleId: SCHEDULE_ID, weekParity: 'EVEN' }
		})
		expect(prisma.scheduleEntry.deleteMany).toHaveBeenCalledWith({
			where: { scheduleId: SCHEDULE_ID, weekParity: 'ODD' }
		})
	})

	it('видалення й створення — однією транзакцією', async () => {
		const { service, prisma } = makeService({})
		await service.copyWeek(SCHEDULE_ID, CopyWeekSource.ODD)
		expect(prisma.$transaction).toHaveBeenCalledTimes(1)
	})

	it('невідомий розклад → 404', async () => {
		const { service } = makeService({ exists: false })
		await expect(
			service.copyWeek(SCHEDULE_ID, CopyWeekSource.ODD)
		).rejects.toBeInstanceOf(NotFoundException)
	})
})
