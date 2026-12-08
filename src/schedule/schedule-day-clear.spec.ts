import { NotFoundException } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'

import { ClearScheduleMode, type ScheduleDto } from './dto/schedule.dto'
import type { ScheduleSettingsService } from './schedule-settings.service'
import {
	concurrentSemesterNumbers,
	semesterNumbersForTerm,
	termOfSemester
} from './schedule.helpers'
import { ScheduleService } from './schedule.service'

/**
 * Фаза 7:
 *  - межі «періоду» для конфліктів — рік + парність семестру, а не точний номер
 *    (восени 1-й курс має семестр 1, 2-й — 3, і вони навчаються одночасно);
 *  - масове очищення розкладу групи.
 */

describe('межі періоду — семестри, що йдуть одночасно', () => {
	it('осінь = непарні наскрізні семестри', () => {
		expect(semesterNumbersForTerm(1)).toEqual([1, 3, 5, 7, 9, 11])
	})

	it('весна = парні наскрізні семестри', () => {
		expect(semesterNumbersForTerm(2)).toEqual([2, 4, 6, 8, 10, 12])
	})

	it('termOfSemester розрізняє сезон за парністю', () => {
		expect(termOfSemester(1)).toBe(1)
		expect(termOfSemester(3)).toBe(1)
		expect(termOfSemester(2)).toBe(2)
		expect(termOfSemester(4)).toBe(2)
	})

	it('семестр 1-го курсу та 3-й семестр 2-го — в одному періоді', () => {
		// Саме через це викладач у двох курсах тепер дає конфлікт.
		expect(concurrentSemesterNumbers(1)).toContain(3)
		expect(concurrentSemesterNumbers(3)).toContain(1)
	})

	it('осінній і весняний семестри в різних періодах', () => {
		expect(concurrentSemesterNumbers(1)).not.toContain(2)
		expect(concurrentSemesterNumbers(2)).not.toContain(1)
	})

	it('період семестру збігається сам із собою незалежно від курсу', () => {
		expect(concurrentSemesterNumbers(5)).toEqual(
			concurrentSemesterNumbers(1)
		)
	})
})

// ── Очищення розкладу ────────────────────────────────────────────────────────

const SCHEDULE_ID = 'sched-1'

function makeService(options: {
	exists?: boolean
	deletedCount?: number
	lockedCount?: number
}) {
	const { exists = true, deletedCount = 0, lockedCount = 0 } = options

	const prisma = {
		schedule: {
			findUnique: jest
				.fn()
				.mockResolvedValue(exists ? { id: SCHEDULE_ID } : null)
		},
		scheduleEntry: {
			deleteMany: jest.fn().mockReturnValue({ op: 'deleteMany' }),
			count: jest.fn().mockReturnValue({ op: 'count' })
		},
		$transaction: jest
			.fn()
			.mockResolvedValue([{ count: deletedCount }, lockedCount])
	}
	const settings = {
		maxPairsForForm: jest.fn().mockResolvedValue(4)
	} as unknown as ScheduleSettingsService

	const service = new ScheduleService(
		prisma as unknown as ConstructorParameters<typeof ScheduleService>[0],
		settings,
		new EventEmitter2()
	)
	jest.spyOn(service, 'toScheduleDto').mockResolvedValue({
		id: SCHEDULE_ID
	} as ScheduleDto)

	return { service, prisma }
}

describe('clearSchedule', () => {
	it('ALL видаляє всі заняття розкладу', async () => {
		const { service, prisma } = makeService({ deletedCount: 12 })
		const result = await service.clearSchedule(
			SCHEDULE_ID,
			ClearScheduleMode.ALL
		)

		expect(prisma.scheduleEntry.deleteMany).toHaveBeenCalledWith({
			where: { scheduleId: SCHEDULE_ID }
		})
		expect(result.deletedCount).toBe(12)
	})

	it('KEEP_LOCKED видаляє лише незакріплені', async () => {
		const { service, prisma } = makeService({
			deletedCount: 8,
			lockedCount: 4
		})
		const result = await service.clearSchedule(
			SCHEDULE_ID,
			ClearScheduleMode.KEEP_LOCKED
		)

		expect(prisma.scheduleEntry.deleteMany).toHaveBeenCalledWith({
			where: { scheduleId: SCHEDULE_ID, isLocked: false }
		})
		expect(result.deletedCount).toBe(8)
		expect(result.keptLockedCount).toBe(4)
	})

	it('ALL не звітує про збережені закріплені (їх не лишилось)', async () => {
		const { service } = makeService({ deletedCount: 12, lockedCount: 4 })
		const result = await service.clearSchedule(
			SCHEDULE_ID,
			ClearScheduleMode.ALL
		)
		expect(result.keptLockedCount).toBe(0)
	})

	it('видалення й підрахунок — однією транзакцією', async () => {
		const { service, prisma } = makeService({})
		await service.clearSchedule(SCHEDULE_ID, ClearScheduleMode.KEEP_LOCKED)
		expect(prisma.$transaction).toHaveBeenCalledTimes(1)
	})

	it('порожній розклад → 0 видалених, без помилки', async () => {
		const { service } = makeService({ deletedCount: 0 })
		const result = await service.clearSchedule(
			SCHEDULE_ID,
			ClearScheduleMode.ALL
		)
		expect(result.deletedCount).toBe(0)
	})

	it('неіснуючий розклад → NotFoundException', async () => {
		const { service, prisma } = makeService({ exists: false })
		await expect(
			service.clearSchedule(SCHEDULE_ID, ClearScheduleMode.ALL)
		).rejects.toBeInstanceOf(NotFoundException)
		expect(prisma.$transaction).not.toHaveBeenCalled()
	})
})
