import { EventEmitter2 } from '@nestjs/event-emitter'

import type { PlacementOptionsQueryDto } from './dto/schedule-query.dto'
import type {
	PlacementOptionDto,
	PlacementOptionsDto
} from './dto/schedule.dto'
import type { ScheduleSettingsService } from './schedule-settings.service'
import { ScheduleService } from './schedule.service'

/**
 * Фаза 5 — `getPlacementOptions`: куди можна поставити конкретну пару.
 * Повертає доступність КОЖНОЇ клітинки, щоб конструктор підсвітив зони
 * ще до кидка.
 */

const GROUP_ID = '11111111-1111-4111-8111-111111111111'
const TERM_ID = '22222222-2222-4222-8222-222222222222'

interface PeriodEntry {
	dayOfWeek: number
	slotNumber: number
	weekParity: 'ODD' | 'EVEN' | 'EVERY'
	subgroupNumber: number | null
	lessonType: 'LECTURE' | 'PRACTICAL'
	teacherId: string | null
	classroomId: string | null
	teacher: { lastName: string; firstName: string; middleName: string } | null
	curriculumComponentTerm: { component: { name: string }; workingTerms: [] }
	schedule: { groupId: string; group: { shift: number; name: string } }
}

function periodEntry(o: Partial<PeriodEntry> = {}): PeriodEntry {
	return {
		dayOfWeek: 1,
		slotNumber: 1,
		weekParity: 'EVERY',
		subgroupNumber: null,
		lessonType: 'LECTURE',
		teacherId: null,
		classroomId: null,
		teacher: null,
		curriculumComponentTerm: {
			component: { name: 'Математика' },
			workingTerms: []
		},
		schedule: { groupId: GROUP_ID, group: { shift: 1, name: 'КН-11' } },
		...o
	}
}

/** Заняття чужої групи; за замовчуванням тієї самої зміни. */
function foreignEntry(o: Partial<PeriodEntry> = {}, shift = 1): PeriodEntry {
	return periodEntry({
		...o,
		schedule: { groupId: 'other', group: { shift, name: 'БО-21' } }
	})
}

function makeService(
	entries: PeriodEntry[],
	maxPairs: number | null = 4,
	ownShift = 1
) {
	const prisma = {
		groupWorkingCurriculumAssignment: {
			// Активна явна прив'язка: неактивну resolveWorkingCurriculumId ігнорує.
			findUnique: jest.fn().mockResolvedValue({
				workingCurriculumId: 'wc-1',
				isActive: true
			})
		},
		workingCurriculum: {
			findUnique: jest.fn().mockResolvedValue({
				version: { curriculum: { educationForm: 'FULL_TIME' } }
			})
		},
		group: {
			findUnique: jest.fn().mockResolvedValue({ shift: ownShift })
		},
		scheduleEntry: {
			findMany: jest.fn().mockResolvedValue(entries)
		}
	}
	const settings = {
		maxPairsForForm: jest.fn().mockResolvedValue(maxPairs)
	} as unknown as ScheduleSettingsService

	const service = new ScheduleService(
		prisma as unknown as ConstructorParameters<typeof ScheduleService>[0],
		settings,
		new EventEmitter2()
	)
	return { service, prisma }
}

function query(
	o: Partial<PlacementOptionsQueryDto> = {}
): PlacementOptionsQueryDto {
	return {
		groupId: GROUP_ID,
		academicYear: '2025-2026',
		semesterNumber: 1,
		curriculumComponentTermId: TERM_ID,
		lessonType: 'LECTURE',
		weekParity: 'EVERY',
		...o
	}
}

/** Клітинка сітки з відповіді; кидає, якщо її немає — це вже баг тесту. */
function cell(
	result: PlacementOptionsDto,
	day: number,
	slot: number
): PlacementOptionDto {
	const found = result.options.find(
		o => o.dayOfWeek === day && o.slotNumber === slot
	)
	if (!found) throw new Error(`Немає клітинки ${day}:${slot} у відповіді`)
	return found
}

describe('getPlacementOptions — розмір сітки', () => {
	it('порожній розклад → усі клітинки 5×4 доступні', async () => {
		const { service } = makeService([])
		const result = await service.getPlacementOptions(query())

		expect(result.options).toHaveLength(20)
		expect(result.maxSlotNumber).toBe(4)
		expect(result.options.every(o => o.available)).toBe(true)
	})

	it('ліміт форми навчання задає кількість слотів', async () => {
		const { service } = makeService([], 6)
		const result = await service.getPlacementOptions(query())
		expect(result.maxSlotNumber).toBe(6)
		expect(result.options).toHaveLength(30)
	})

	it('без ліміту форми — межа з кількості дзвінків', async () => {
		const { service } = makeService([], null)
		const result = await service.getPlacementOptions(query())
		expect(result.maxSlotNumber).toBe(4)
	})

	it('парність запиту повертається у відповіді', async () => {
		const { service } = makeService([])
		const result = await service.getPlacementOptions(
			query({ weekParity: 'ODD' })
		)
		expect(result.weekParity).toBe('ODD')
	})
})

describe('getPlacementOptions — зайнятість групи', () => {
	it('клітинка з заняттям групи недоступна', async () => {
		const { service } = makeService([periodEntry()])
		const result = await service.getPlacementOptions(query())

		expect(cell(result, 1, 1).available).toBe(false)
		expect(cell(result, 1, 1).blockers[0].kind).toBe('GROUP_BUSY')
		expect(cell(result, 1, 2).available).toBe(true)
	})

	it('інша підгрупа в тій самій клітинці не блокує', async () => {
		const { service } = makeService([periodEntry({ subgroupNumber: 1 })])
		const result = await service.getPlacementOptions(
			query({ subgroupNumber: 2 })
		)
		expect(cell(result, 1, 1).available).toBe(true)
	})

	it('та сама підгрупа блокує', async () => {
		const { service } = makeService([periodEntry({ subgroupNumber: 1 })])
		const result = await service.getPlacementOptions(
			query({ subgroupNumber: 1 })
		)
		expect(cell(result, 1, 1).available).toBe(false)
	})

	it('заняття чужої групи саме по собі не блокує клітинку', async () => {
		const { service } = makeService([foreignEntry()])
		const result = await service.getPlacementOptions(query())
		expect(cell(result, 1, 1).available).toBe(true)
	})
})

describe('getPlacementOptions — парність', () => {
	it('ODD не конфліктує з EVEN у тому самому слоті', async () => {
		const { service } = makeService([periodEntry({ weekParity: 'EVEN' })])
		const result = await service.getPlacementOptions(
			query({ weekParity: 'ODD' })
		)
		expect(cell(result, 1, 1).available).toBe(true)
	})

	it('EVERY конфліктує з ODD', async () => {
		const { service } = makeService([periodEntry({ weekParity: 'ODD' })])
		const result = await service.getPlacementOptions(
			query({ weekParity: 'EVERY' })
		)
		expect(cell(result, 1, 1).available).toBe(false)
	})
})

describe('getPlacementOptions — викладач і аудиторія', () => {
	it('зайнятий викладач блокує клітинку', async () => {
		const { service } = makeService([foreignEntry({ teacherId: 't-1' })])
		const result = await service.getPlacementOptions(
			query({ teacherId: 't-1' })
		)
		expect(cell(result, 1, 1).blockers.map(b => b.kind)).toContain(
			'TEACHER_BUSY'
		)
	})

	it('пише, КИМ зайнятий викладач і аудиторія', async () => {
		const { service } = makeService([
			foreignEntry({
				teacherId: 't-1',
				classroomId: 'c-1',
				teacher: {
					lastName: 'Петренко',
					firstName: 'Іван',
					middleName: 'Олегович'
				}
			})
		])
		const result = await service.getPlacementOptions(
			query({ teacherId: 't-1', classroomId: 'c-1' })
		)
		const messages = cell(result, 1, 1).blockers.map(b => b.message)
		expect(messages).toContain(
			'Викладач у цей час зайнятий: БО-21 — Математика (Лекція)'
		)
		expect(
			messages.some(m =>
				m.startsWith(
					'Аудиторія в цей час зайнята: БО-21 — Математика (Лекція), Петренко'
				)
			)
		).toBe(true)
	})

	it('зайнята аудиторія блокує клітинку', async () => {
		const { service } = makeService([foreignEntry({ classroomId: 'c-1' })])
		const result = await service.getPlacementOptions(
			query({ classroomId: 'c-1' })
		)
		expect(cell(result, 1, 1).blockers.map(b => b.kind)).toContain(
			'CLASSROOM_BUSY'
		)
	})

	it('без заданої аудиторії її зайнятість не перевіряється', async () => {
		// При перетягуванні з пулу аудиторію ще не обрано.
		const { service } = makeService([foreignEntry({ classroomId: 'c-1' })])
		const result = await service.getPlacementOptions(query())
		expect(cell(result, 1, 1).available).toBe(true)
	})
})

describe('getPlacementOptions — зміни (Фаза 6)', () => {
	it('зайнята аудиторія в ІНШІЙ зміні не блокує', async () => {
		const { service } = makeService(
			[foreignEntry({ classroomId: 'c-1' }, 2)],
			4,
			1
		)
		const result = await service.getPlacementOptions(
			query({ classroomId: 'c-1' })
		)
		expect(cell(result, 1, 1).available).toBe(true)
	})

	it('зайнятий викладач в ІНШІЙ зміні не блокує', async () => {
		const { service } = makeService(
			[foreignEntry({ teacherId: 't-1' }, 2)],
			4,
			1
		)
		const result = await service.getPlacementOptions(
			query({ teacherId: 't-1' })
		)
		expect(cell(result, 1, 1).available).toBe(true)
	})

	it('у ТІЙ САМІЙ зміні аудиторія далі блокує', async () => {
		const { service } = makeService(
			[foreignEntry({ classroomId: 'c-1' }, 2)],
			4,
			2
		)
		const result = await service.getPlacementOptions(
			query({ classroomId: 'c-1' })
		)
		expect(cell(result, 1, 1).blockers.map(b => b.kind)).toContain(
			'CLASSROOM_BUSY'
		)
	})
})

describe('getPlacementOptions — ліміт пар на день', () => {
	it('день із вичерпаним лімітом не приймає новий слот', async () => {
		// Група вже має 4 пари в понеділок при ліміті 4.
		const { service } = makeService(
			[1, 2, 3, 4].map(slot =>
				periodEntry({ dayOfWeek: 1, slotNumber: slot })
			),
			4
		)
		const result = await service.getPlacementOptions(query())

		expect(cell(result, 2, 1).available).toBe(true)
		expect(cell(result, 1, 1).blockers.map(b => b.kind)).toContain(
			'GROUP_BUSY'
		)
	})
})

describe('getPlacementOptions — перестановка наявного заняття', () => {
	it('власна клітинка заняття не вважається зайнятою', async () => {
		const { service, prisma } = makeService([])
		await service.getPlacementOptions(query({ excludeEntryId: 'e-1' }))

		const where = (
			prisma.scheduleEntry.findMany.mock.calls[0] as [
				{ where: { id?: { not: string } } }
			]
		)[0].where
		expect(where.id).toEqual({ not: 'e-1' })
	})
})
