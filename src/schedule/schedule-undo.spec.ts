import { NotFoundException } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'

import type { ScheduleDto } from './dto/schedule.dto'
import type { ScheduleSettingsService } from './schedule-settings.service'
import type { SnapshotEntry } from './schedule-snapshot'
import { ScheduleService } from './schedule.service'

/**
 * Фаза 2 — `undoGeneration`: розклад повертається у стан перед генерацією,
 * знімок після використання зникає, протухлі посилання не валять відкат.
 */

const SCHEDULE_ID = 'sched-1'

function entry(o: Partial<SnapshotEntry> = {}): SnapshotEntry {
	return {
		dayOfWeek: 1,
		slotNumber: 1,
		weekParity: 'EVERY',
		lessonType: 'LECTURE',
		subgroupNumber: null,
		curriculumComponentTermId: 'ct-1',
		teacherId: 't-1',
		classroomId: 'c-1',
		onlineUrl: null,
		isLocked: false,
		dateFrom: null,
		dateTo: null,
		...o
	}
}

interface Options {
	/** null = знімка немає. */
	snapshot?: {
		entries: unknown
		homeroomDayOfWeek: number | null
		previousGeneratedAt: Date | null
	} | null
	/** Довідники, що ще існують у БД. */
	existing?: {
		terms?: string[]
		teachers?: string[]
		classrooms?: string[]
	}
}

function makeService(options: Options = {}) {
	const {
		snapshot = {
			entries: [entry()],
			homeroomDayOfWeek: 3,
			previousGeneratedAt: new Date('2026-09-01T00:00:00Z')
		},
		existing = {}
	} = options

	const prisma = {
		scheduleGenerationSnapshot: {
			findUnique: jest.fn().mockResolvedValue(snapshot),
			delete: jest.fn().mockReturnValue({ op: 'snapshot.delete' })
		},
		curriculumComponentTerm: {
			findMany: jest
				.fn()
				.mockResolvedValue(
					(existing.terms ?? ['ct-1']).map(id => ({ id }))
				)
		},
		teacher: {
			findMany: jest
				.fn()
				.mockResolvedValue(
					(existing.teachers ?? ['t-1']).map(id => ({ id }))
				)
		},
		classroom: {
			findMany: jest
				.fn()
				.mockResolvedValue(
					(existing.classrooms ?? ['c-1']).map(id => ({ id }))
				)
		},
		scheduleEntry: {
			deleteMany: jest.fn().mockReturnValue({ op: 'entries.deleteMany' }),
			createMany: jest.fn().mockReturnValue({ op: 'entries.createMany' })
		},
		schedule: {
			update: jest.fn().mockReturnValue({ op: 'schedule.update' })
		},
		$transaction: jest.fn().mockResolvedValue([])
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

/** Перший аргумент першого виклику мока, типізовано (mock.calls — any[]). */
function firstArg<T>(fn: jest.Mock): T {
	const calls = fn.mock.calls as unknown as [T][]
	return calls[0][0]
}

/** `data` з першого виклику createMany. */
function createdRows<T>(fn: jest.Mock): T[] {
	return firstArg<{ data: T[] }>(fn).data
}

describe('undoGeneration — базовий сценарій', () => {
	it('знімка немає → NotFoundException', async () => {
		const { service, prisma } = makeService({ snapshot: null })
		await expect(
			service.undoGeneration(SCHEDULE_ID)
		).rejects.toBeInstanceOf(NotFoundException)
		expect(prisma.$transaction).not.toHaveBeenCalled()
	})

	it('відкат чистить розклад ПОВНІСТЮ перед відновленням', async () => {
		// Інакше закріплені заняття, які генерація не видаляла, подвоїлися б.
		const { service, prisma } = makeService()
		await service.undoGeneration(SCHEDULE_ID)
		expect(prisma.scheduleEntry.deleteMany).toHaveBeenCalledWith({
			where: { scheduleId: SCHEDULE_ID }
		})
	})

	it('відновлює заняття зі знімка з прив’язкою до розкладу', async () => {
		const { service, prisma } = makeService()
		const result = await service.undoGeneration(SCHEDULE_ID)

		expect(result.restoredEntries).toBe(1)
		const rows = createdRows<{ scheduleId: string }>(
			prisma.scheduleEntry.createMany
		)
		expect(rows).toHaveLength(1)
		expect(rows[0].scheduleId).toBe(SCHEDULE_ID)
	})

	it('повертає homeroomDayOfWeek і generatedAt зі знімка', async () => {
		const previous = new Date('2026-09-01T00:00:00Z')
		const { service, prisma } = makeService({
			snapshot: {
				entries: [entry()],
				homeroomDayOfWeek: 4,
				previousGeneratedAt: previous
			}
		})
		await service.undoGeneration(SCHEDULE_ID)
		expect(prisma.schedule.update).toHaveBeenCalledWith({
			where: { id: SCHEDULE_ID },
			data: { homeroomDayOfWeek: 4, generatedAt: previous }
		})
	})

	it('знімок видаляється в тій самій транзакції', async () => {
		const { service, prisma } = makeService()
		await service.undoGeneration(SCHEDULE_ID)
		expect(prisma.scheduleGenerationSnapshot.delete).toHaveBeenCalledWith({
			where: { scheduleId: SCHEDULE_ID }
		})
		// Усі чотири операції — одним $transaction, а не поштучно.
		expect(firstArg<unknown[]>(prisma.$transaction)).toHaveLength(4)
	})

	it('порожній знімок → розклад стає порожнім (це валідний відкат)', async () => {
		const { service, prisma } = makeService({
			snapshot: {
				entries: [],
				homeroomDayOfWeek: null,
				previousGeneratedAt: null
			}
		})
		const result = await service.undoGeneration(SCHEDULE_ID)
		expect(result.restoredEntries).toBe(0)
		expect(result.warnings).toEqual([])
		expect(prisma.scheduleEntry.deleteMany).toHaveBeenCalled()
	})
})

describe('undoGeneration — закріплені заняття (Фаза 1)', () => {
	it('isLocked відновлюється зі знімка', async () => {
		const { service, prisma } = makeService({
			snapshot: {
				entries: [entry({ isLocked: true }), entry({ slotNumber: 2 })],
				homeroomDayOfWeek: null,
				previousGeneratedAt: null
			}
		})
		await service.undoGeneration(SCHEDULE_ID)
		const rows = createdRows<{ isLocked: boolean }>(
			prisma.scheduleEntry.createMany
		)
		expect(rows.map(e => e.isLocked)).toEqual([true, false])
	})
})

describe('undoGeneration — протухлі посилання', () => {
	it('видалена аудиторія → відкат проходить, поле null + попередження', async () => {
		const { service, prisma } = makeService({
			existing: { classrooms: [] }
		})
		const result = await service.undoGeneration(SCHEDULE_ID)

		const rows = createdRows<{ classroomId: string | null }>(
			prisma.scheduleEntry.createMany
		)
		expect(rows[0].classroomId).toBeNull()
		expect(result.restoredEntries).toBe(1)
		expect(result.warnings.join(' ')).toContain('аудиторію')
	})

	it('зникла дисципліна → заняття пропускається з попередженням', async () => {
		const { service } = makeService({ existing: { terms: [] } })
		const result = await service.undoGeneration(SCHEDULE_ID)
		expect(result.restoredEntries).toBe(0)
		expect(result.warnings.join(' ')).toContain('навчальному плані')
	})

	it('пошкоджений запис у JSON не валить відкат', async () => {
		const { service } = makeService({
			snapshot: {
				entries: [entry(), { dayOfWeek: 'пн' }],
				homeroomDayOfWeek: null,
				previousGeneratedAt: null
			}
		})
		const result = await service.undoGeneration(SCHEDULE_ID)
		expect(result.restoredEntries).toBe(1)
		expect(result.warnings.join(' ')).toContain('пошкоджених')
	})
})
