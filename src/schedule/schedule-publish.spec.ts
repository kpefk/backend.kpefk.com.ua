import { BadRequestException, NotFoundException } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { ClassroomType } from '@prisma/client'

import { NotificationEvents } from '@/notifications/notification.events'

import type { ScheduleDto } from './dto/schedule.dto'
import type { ScheduleSettingsService } from './schedule-settings.service'
import {
	BLOCKING_CONFLICT_KINDS,
	buildConflictIndex,
	describeBlockingConflict,
	detectConflicts,
	type EntryRow,
	isBlockingConflict
} from './schedule.helpers'
import { ScheduleService } from './schedule.service'

/**
 * Фаза 4 — публікація блокується лише фізично нездійсненними конфліктами:
 * зайнятий викладач і зайнята аудиторія. Ліміт пар, тип і місткість аудиторії
 * лишаються попередженнями.
 */

type Overrides = Partial<{
	id: string
	scheduleId: string
	dayOfWeek: number
	slotNumber: number
	weekParity: EntryRow['weekParity']
	lessonType: EntryRow['lessonType']
	subgroupNumber: number | null
	classroom: EntryRow['classroom']
	teacherId: string | null
	classroomId: string | null
	subjectName: string
}>

function entry(o: Overrides = {}): EntryRow & { scheduleId: string } {
	return {
		id: o.id ?? 'e1',
		scheduleId: o.scheduleId ?? 's1',
		dayOfWeek: o.dayOfWeek ?? 1,
		slotNumber: o.slotNumber ?? 1,
		weekParity: o.weekParity ?? 'EVERY',
		lessonType: o.lessonType ?? 'LECTURE',
		subgroupNumber: o.subgroupNumber ?? null,
		curriculumComponentTermId: 'ct1',
		teacherId: o.teacherId ?? null,
		classroomId: o.classroomId ?? null,
		onlineUrl: null,
		isLocked: false,
		teacher: null,
		classroom: o.classroom ?? null,
		curriculumComponentTerm: {
			component: { code: 'ОК1', name: o.subjectName ?? 'Математика' }
		},
		substitutions: [],
		createdAt: new Date('2026-01-01T00:00:00Z'),
		updatedAt: new Date('2026-01-01T00:00:00Z')
	} as unknown as EntryRow & { scheduleId: string }
}

function classroom(
	capacity: number | null,
	type: ClassroomType | null
): EntryRow['classroom'] {
	return { id: 'c1', number: '101', name: 'Ауд', capacity, type }
}

function kinds(
	row: EntryRow & { scheduleId: string },
	period: (EntryRow & { scheduleId: string })[],
	ctx: Parameters<typeof detectConflicts>[3] = {}
): string[] {
	return detectConflicts(row, 's1', buildConflictIndex(period), ctx).map(
		c => c.kind
	)
}

describe('BLOCKING_CONFLICT_KINDS — що саме блокує публікацію', () => {
	it('блокують лише зайнятість викладача й аудиторії', () => {
		expect([...BLOCKING_CONFLICT_KINDS].sort()).toEqual([
			'CLASSROOM_BUSY',
			'TEACHER_BUSY'
		])
	})

	it('решта видів — попередження', () => {
		expect(isBlockingConflict('GROUP_OVERLAP')).toBe(false)
		expect(isBlockingConflict('CLASSROOM_CAPACITY')).toBe(false)
		expect(isBlockingConflict('CLASSROOM_TYPE')).toBe(false)
		expect(isBlockingConflict('DAILY_LIMIT')).toBe(false)
	})
})

describe('detectConflicts — типи конфліктів', () => {
	it('зайнятий викладач → TEACHER_BUSY', () => {
		const a = entry({ id: 'a', teacherId: 't1' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		expect(kinds(a, [a, b])).toContain('TEACHER_BUSY')
	})

	it('зайнята аудиторія → CLASSROOM_BUSY', () => {
		const a = entry({ id: 'a', classroomId: 'c1' })
		const b = entry({ id: 'b', scheduleId: 's2', classroomId: 'c1' })
		expect(kinds(a, [a, b])).toContain('CLASSROOM_BUSY')
	})

	it('накладання в групі → GROUP_OVERLAP (не блокує)', () => {
		const a = entry({ id: 'a' })
		const b = entry({ id: 'b' })
		const result = kinds(a, [a, b])
		expect(result).toContain('GROUP_OVERLAP')
		expect(
			result.some(k => BLOCKING_CONFLICT_KINDS.includes(k as never))
		).toBe(false)
	})

	it('замала аудиторія → CLASSROOM_CAPACITY (не блокує)', () => {
		const a = entry({ classroom: classroom(20, null), classroomId: 'c1' })
		expect(kinds(a, [a], { groupSize: 30 })).toEqual(['CLASSROOM_CAPACITY'])
	})

	it('невідповідний тип аудиторії → CLASSROOM_TYPE (не блокує)', () => {
		const a = entry({
			lessonType: 'LAB',
			classroom: classroom(null, ClassroomType.LECTURE),
			classroomId: 'c1'
		})
		expect(kinds(a, [a])).toEqual(['CLASSROOM_TYPE'])
	})

	it('перевищення ліміту пар → DAILY_LIMIT (не блокує)', () => {
		const day = [1, 2, 3, 4, 5].map(slot =>
			entry({ id: `e${slot}`, slotNumber: slot })
		)
		expect(kinds(day[4], day, { maxPairsPerDay: 4 })).toEqual([
			'DAILY_LIMIT'
		])
	})

	it('дедуплікація: викладач зайнятий двома заняттями → один конфлікт', () => {
		const a = entry({ id: 'a', teacherId: 't1' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		const c = entry({ id: 'c', scheduleId: 's3', teacherId: 't1' })
		expect(kinds(a, [a, b, c])).toEqual(['TEACHER_BUSY'])
	})

	it('повідомлення називає, КИМ зайнятий викладач і аудиторія', () => {
		const a = entry({ id: 'a', teacherId: 't1', classroomId: 'c1' })
		const b = entry({
			id: 'b',
			scheduleId: 's2',
			teacherId: 't1',
			subjectName: 'Фізика'
		})
		const c = entry({
			id: 'c',
			scheduleId: 's3',
			classroomId: 'c1',
			subjectName: 'Хімія',
			subgroupNumber: 2
		})
		const index = buildConflictIndex(
			[a, b, c],
			undefined,
			new Map([
				['s2', 'КН-21'],
				['s3', 'БО-31']
			])
		)
		const messages = detectConflicts(a, 's1', index).map(m => m.message)
		expect(messages).toContain('Викладач зайнятий: КН-21 — Фізика (Лекція)')
		expect(messages).toContain(
			'Аудиторія зайнята: БО-31 — Хімія (Лекція), 2 підгр.'
		)
	})

	it('чистий запис → жодного конфлікту', () => {
		const a = entry({ teacherId: 't1', classroomId: 'c1' })
		expect(kinds(a, [a])).toEqual([])
	})
})

describe('describeBlockingConflict — опис із місцем у сітці', () => {
	it('містить дисципліну, вид заняття, день і пару', () => {
		const text = describeBlockingConflict(
			entry({ dayOfWeek: 1, slotNumber: 2, subjectName: 'Фізика' }),
			{ kind: 'TEACHER_BUSY', message: 'Викладач зайнятий: П. І.' }
		)
		expect(text).toContain('Фізика')
		expect(text).toContain('Лекція')
		expect(text).toContain('Пн 2 пара')
		expect(text).toContain('Викладач зайнятий')
	})

	it('позначає парність для чисельника і знаменника', () => {
		const odd = describeBlockingConflict(entry({ weekParity: 'ODD' }), {
			kind: 'TEACHER_BUSY',
			message: 'x'
		})
		const even = describeBlockingConflict(entry({ weekParity: 'EVEN' }), {
			kind: 'TEACHER_BUSY',
			message: 'x'
		})
		const every = describeBlockingConflict(entry({ weekParity: 'EVERY' }), {
			kind: 'TEACHER_BUSY',
			message: 'x'
		})
		expect(odd).toContain('чисельник')
		expect(even).toContain('знаменник')
		expect(every).not.toContain('чисельник')
	})

	it('позначає підгрупу, якщо заняття підгрупове', () => {
		const text = describeBlockingConflict(entry({ subgroupNumber: 2 }), {
			kind: 'CLASSROOM_BUSY',
			message: 'x'
		})
		expect(text).toContain('2 підгр.')
	})
})

// ── setStatus ────────────────────────────────────────────────────────────────

const SCHEDULE_ID = 's1'

/**
 * @param own заняття ЦЬОГО розкладу (schedule.entries)
 * @param foreign заняття інших груп періоду — беруть участь лише в конфліктах
 */
function makeService(
	own: (EntryRow & { scheduleId: string })[],
	foreign: (EntryRow & { scheduleId: string })[] = []
) {
	const prisma = {
		schedule: {
			findUnique: jest.fn().mockResolvedValue({
				id: SCHEDULE_ID,
				academicYear: '2025-2026',
				semesterNumber: 1,
				workingCurriculumId: 'wc-1',
				group: { _count: { students: 25 } },
				entries: own
			}),
			// Зміни груп періоду — усі в 1-й зміні.
			findMany: jest.fn().mockResolvedValue([]),
			update: jest.fn().mockResolvedValue({ id: SCHEDULE_ID })
		},
		scheduleEntry: {
			findMany: jest.fn().mockResolvedValue([...own, ...foreign])
		},
		workingCurriculum: {
			findUnique: jest.fn().mockResolvedValue({
				version: { curriculum: { educationForm: 'FULL_TIME' } }
			})
		}
	}
	const settings = {
		maxPairsForForm: jest.fn().mockResolvedValue(4)
	} as unknown as ScheduleSettingsService

	const events = new EventEmitter2()
	const service = new ScheduleService(
		prisma as unknown as ConstructorParameters<typeof ScheduleService>[0],
		settings,
		events
	)
	jest.spyOn(service, 'toScheduleDto').mockResolvedValue({
		id: SCHEDULE_ID
	} as ScheduleDto)

	return { service, prisma, events }
}

describe('setStatus — публікація', () => {
	it('чистий розклад публікується', async () => {
		const { service, prisma } = makeService([
			entry({ id: 'a', teacherId: 't1', classroomId: 'c1' })
		])
		await service.setStatus(SCHEDULE_ID, true)
		expect(prisma.schedule.update).toHaveBeenCalledWith({
			where: { id: SCHEDULE_ID },
			data: { status: 'PUBLISHED' }
		})
	})

	it('конфлікт викладача блокує публікацію (400)', async () => {
		const a = entry({ id: 'a', teacherId: 't1' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		const { service, prisma } = makeService([a], [b])

		await expect(
			service.setStatus(SCHEDULE_ID, true)
		).rejects.toBeInstanceOf(BadRequestException)
		expect(prisma.schedule.update).not.toHaveBeenCalled()
	})

	it('конфлікт аудиторії блокує публікацію', async () => {
		const a = entry({ id: 'a', classroomId: 'c1' })
		const b = entry({ id: 'b', scheduleId: 's2', classroomId: 'c1' })
		const { service, prisma } = makeService([a], [b])

		await expect(
			service.setStatus(SCHEDULE_ID, true)
		).rejects.toBeInstanceOf(BadRequestException)
		expect(prisma.schedule.update).not.toHaveBeenCalled()
	})

	it('перевищення ліміту пар публікацію НЕ блокує', async () => {
		const day = [1, 2, 3, 4, 5].map(slot =>
			entry({ id: `e${slot}`, slotNumber: slot })
		)
		const { service, prisma } = makeService(day)
		await service.setStatus(SCHEDULE_ID, true)
		expect(prisma.schedule.update).toHaveBeenCalled()
	})

	it('невідповідний тип аудиторії публікацію НЕ блокує', async () => {
		const { service, prisma } = makeService([
			entry({
				lessonType: 'LAB',
				classroom: classroom(null, ClassroomType.LECTURE),
				classroomId: 'c1'
			})
		])
		await service.setStatus(SCHEDULE_ID, true)
		expect(prisma.schedule.update).toHaveBeenCalled()
	})

	it('тіло помилки містить структурований blockingConflicts', async () => {
		const a = entry({ id: 'a', teacherId: 't1', subjectName: 'Хімія' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		const { service } = makeService([a], [b])

		await service.setStatus(SCHEDULE_ID, true).catch((e: unknown) => {
			const response = (e as BadRequestException).getResponse() as {
				message: string[]
				blockingConflicts: { entryId: string; kind: string }[]
			}
			expect(response.blockingConflicts).toHaveLength(1)
			expect(response.blockingConflicts[0].entryId).toBe('a')
			expect(response.blockingConflicts[0].kind).toBe('TEACHER_BUSY')
			expect(response.message[0]).toContain('Хімія')
		})
		expect.hasAssertions()
	})

	it('зняття публікації не перевіряє конфлікти', async () => {
		const a = entry({ id: 'a', teacherId: 't1' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		const { service, prisma } = makeService([a], [b])

		await service.setStatus(SCHEDULE_ID, false)
		expect(prisma.schedule.update).toHaveBeenCalledWith({
			where: { id: SCHEDULE_ID },
			data: { status: 'DRAFT' }
		})
	})

	it('неіснуючий розклад → NotFoundException', async () => {
		const { service, prisma } = makeService([])
		prisma.schedule.findUnique.mockResolvedValue(null)
		await expect(
			service.setStatus(SCHEDULE_ID, true)
		).rejects.toBeInstanceOf(NotFoundException)
	})
})

describe('publishMany — масове затвердження', () => {
	type Row = {
		id: string
		status: 'DRAFT' | 'PUBLISHED'
		group: { name: string }
		_count: { entries: number }
	}
	const row = (
		id: string,
		status: Row['status'] = 'DRAFT',
		entries = 3
	): Row => ({
		id,
		status,
		group: { name: `Група ${id}` },
		_count: { entries }
	})

	function make(rows: Row[], conflictsFor: Record<string, number> = {}) {
		const prisma = {
			schedule: {
				findMany: jest.fn().mockResolvedValue(rows),
				updateMany: jest
					.fn()
					.mockImplementation(
						({ where }: { where: { id: { in: string[] } } }) =>
							Promise.resolve({ count: where.id.in.length })
					)
			}
		}
		const service = new ScheduleService(
			prisma as unknown as ConstructorParameters<
				typeof ScheduleService
			>[0],
			{} as ScheduleSettingsService,
			new EventEmitter2()
		)
		const collect = jest
			.spyOn(service, 'collectBlockingConflicts')
			.mockImplementation(id =>
				Promise.resolve(
					Array.from({ length: conflictsFor[id] ?? 0 }, () => ({
						entryId: 'x',
						kind: 'TEACHER_BUSY'
					})) as never
				)
			)
		return { service, prisma, collect }
	}

	it('публікує чисті чернетки, пропускає конфліктні з причиною', async () => {
		const { service, prisma } = make([row('a'), row('b'), row('c')], {
			b: 2
		})
		const result = await service.publishMany(['a', 'b', 'c'])

		expect(prisma.schedule.updateMany).toHaveBeenCalledWith({
			where: { id: { in: ['a', 'c'] } },
			data: { status: 'PUBLISHED' }
		})
		expect(result.published).toBe(2)
		expect(result.skipped).toHaveLength(1)
		expect(result.skipped[0].groupName).toBe('Група b')
		expect(result.skipped[0].blockingConflicts).toHaveLength(2)
	})

	it('вже опубліковані й порожні розклади не чіпає', async () => {
		const { service, prisma, collect } = make([
			row('a', 'PUBLISHED'),
			row('b', 'DRAFT', 0)
		])
		const result = await service.publishMany(['a', 'b'])

		expect(prisma.schedule.updateMany).not.toHaveBeenCalled()
		expect(collect).not.toHaveBeenCalled()
		expect(result).toEqual({
			published: 0,
			alreadyPublished: 1,
			skipped: []
		})
	})
})

describe('setStatus / publishMany — подія для сповіщень', () => {
	it('публікація чернетки емітить SCHEDULES_PUBLISHED', async () => {
		const { service, events } = makeService([entry({ id: 'a' })])
		const listener = jest.fn()
		events.on(NotificationEvents.SCHEDULES_PUBLISHED, listener)
		await service.setStatus(SCHEDULE_ID, true)
		expect(listener).toHaveBeenCalledWith({ scheduleIds: [SCHEDULE_ID] })
	})

	it('повторна публікація й зняття публікації подію не емітять', async () => {
		const { service, prisma, events } = makeService([entry({ id: 'a' })])
		const listener = jest.fn()
		events.on(NotificationEvents.SCHEDULES_PUBLISHED, listener)
		await service.setStatus(SCHEDULE_ID, false)
		prisma.schedule.findUnique.mockResolvedValue({
			id: SCHEDULE_ID,
			status: 'PUBLISHED',
			academicYear: '2025-2026',
			semesterNumber: 1,
			workingCurriculumId: 'wc-1',
			group: { _count: { students: 25 } },
			entries: []
		})
		await service.setStatus(SCHEDULE_ID, true)
		expect(listener).not.toHaveBeenCalled()
	})
})
