import { BadRequestException, NotFoundException } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'

import type { ScheduleDto } from './dto/schedule.dto'
import type { ScheduleSettingsService } from './schedule-settings.service'
import {
	countCyclePairs,
	lessonBudgetKey,
	type PlacementCell
} from './schedule.helpers'
import { ScheduleService } from './schedule.service'

/**
 * Фаза 1 — закріплення занять:
 *  - облік бюджету РНП, з'їденого закріпленими заняттями (`countCyclePairs`);
 *  - `setEntryLock` працює лише в межах одного розкладу;
 *  - ручні операції (create/update/swap) закріплюють автоматично, copy — ні.
 */

const TERM = 'ct-1'
const OTHER_TERM = 'ct-2'

function locked(o: Partial<PlacementCell> = {}): PlacementCell {
	return {
		curriculumComponentTermId: o.curriculumComponentTermId ?? TERM,
		lessonType: o.lessonType ?? 'LECTURE',
		dayOfWeek: o.dayOfWeek ?? 1,
		slotNumber: o.slotNumber ?? 1,
		weekParity: o.weekParity ?? 'EVERY'
	}
}

describe('countCyclePairs — бюджет закріплених занять', () => {
	const key = lessonBudgetKey(TERM, 'LECTURE')

	it('порожній список → порожня мапа', () => {
		expect(countCyclePairs([]).size).toBe(0)
	})

	it('EVERY = 2 пари циклу', () => {
		expect(countCyclePairs([locked()]).get(key)).toBe(2)
	})

	it('ODD = 1 пара циклу', () => {
		expect(countCyclePairs([locked({ weekParity: 'ODD' })]).get(key)).toBe(
			1
		)
	})

	it('ODD + EVEN в одному слоті = 2 пари циклу', () => {
		const pairs = countCyclePairs([
			locked({ weekParity: 'ODD' }),
			locked({ weekParity: 'EVEN' })
		])
		expect(pairs.get(key)).toBe(2)
	})

	it('паралельні підгрупи в одній клітинці рахуються один раз', () => {
		// Три підгрупи в один слот — це одна пара в сітці, а не три.
		const pairs = countCyclePairs([locked(), locked(), locked()])
		expect(pairs.get(key)).toBe(2)
	})

	it('різні слоти сумуються', () => {
		const pairs = countCyclePairs([
			locked({ slotNumber: 1 }),
			locked({ slotNumber: 2, weekParity: 'ODD' })
		])
		expect(pairs.get(key)).toBe(3)
	})

	it('різні види занять — окремі бюджети', () => {
		const pairs = countCyclePairs([
			locked({ lessonType: 'LECTURE' }),
			locked({ lessonType: 'PRACTICE', slotNumber: 2 })
		])
		expect(pairs.get(lessonBudgetKey(TERM, 'LECTURE'))).toBe(2)
		expect(pairs.get(lessonBudgetKey(TERM, 'PRACTICE'))).toBe(2)
	})

	it('різні дисципліни — окремі бюджети', () => {
		const pairs = countCyclePairs([
			locked({ curriculumComponentTermId: TERM }),
			locked({ curriculumComponentTermId: OTHER_TERM, slotNumber: 2 })
		])
		expect(pairs.get(lessonBudgetKey(TERM, 'LECTURE'))).toBe(2)
		expect(pairs.get(lessonBudgetKey(OTHER_TERM, 'LECTURE'))).toBe(2)
	})

	it('той самий слот у різні дні — окремі клітинки', () => {
		const pairs = countCyclePairs([
			locked({ dayOfWeek: 1 }),
			locked({ dayOfWeek: 2 })
		])
		expect(pairs.get(key)).toBe(4)
	})
})

// ── setEntryLock / авто-закріплення ──────────────────────────────────────────

const SCHEDULE_ID = 'sched-1'

function makeService(entries: { id: string; scheduleId: string }[]) {
	const prisma = {
		scheduleEntry: {
			findMany: jest.fn().mockResolvedValue(entries),
			updateMany: jest.fn().mockResolvedValue({ count: entries.length })
		}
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

describe('setEntryLock — закріплення набору занять', () => {
	it('закріплює всі передані заняття', async () => {
		const { service, prisma } = makeService([
			{ id: 'a', scheduleId: SCHEDULE_ID },
			{ id: 'b', scheduleId: SCHEDULE_ID }
		])
		await service.setEntryLock({ entryIds: ['a', 'b'], isLocked: true })
		expect(prisma.scheduleEntry.updateMany).toHaveBeenCalledWith({
			where: { id: { in: ['a', 'b'] } },
			data: { isLocked: true }
		})
	})

	it('знімає закріплення', async () => {
		const { service, prisma } = makeService([
			{ id: 'a', scheduleId: SCHEDULE_ID }
		])
		await service.setEntryLock({ entryIds: ['a'], isLocked: false })
		expect(prisma.scheduleEntry.updateMany).toHaveBeenCalledWith({
			where: { id: { in: ['a'] } },
			data: { isLocked: false }
		})
	})

	it('заняття з різних розкладів → BadRequestException', async () => {
		const { service, prisma } = makeService([
			{ id: 'a', scheduleId: SCHEDULE_ID },
			{ id: 'b', scheduleId: 'sched-2' }
		])
		await expect(
			service.setEntryLock({ entryIds: ['a', 'b'], isLocked: true })
		).rejects.toBeInstanceOf(BadRequestException)
		expect(prisma.scheduleEntry.updateMany).not.toHaveBeenCalled()
	})

	it('неіснуюче заняття → NotFoundException', async () => {
		// findMany поверне лише одне з двох замовлених занять.
		const { service, prisma } = makeService([
			{ id: 'a', scheduleId: SCHEDULE_ID }
		])
		await expect(
			service.setEntryLock({ entryIds: ['a', 'missing'], isLocked: true })
		).rejects.toBeInstanceOf(NotFoundException)
		expect(prisma.scheduleEntry.updateMany).not.toHaveBeenCalled()
	})

	it('порожній масив → BadRequestException', async () => {
		const { service } = makeService([])
		await expect(
			service.setEntryLock({ entryIds: [], isLocked: true })
		).rejects.toBeInstanceOf(BadRequestException)
	})
})
