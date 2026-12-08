import { BadRequestException } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'

import type {
	CreateScheduleEntryDto,
	ScheduleDto,
	UpdateScheduleEntryDto
} from './dto/schedule.dto'
import type { ScheduleSettingsService } from './schedule-settings.service'
import { ScheduleService } from './schedule.service'

/**
 * Валідація вмісту заняття (Фаза 0):
 *  - дисципліна має бути в РНП групи на цей семестр;
 *  - номер пари не виходить за ліміт форми навчання (ТЗ §3.4);
 *  - номер підгрупи не виходить за межу поділу;
 *  - обмін занять — лише в межах одного розкладу.
 */

const SCHEDULE_ID = 'sched-1'
const WC_ID = 'wc-1'
const GROUP_ID = '11111111-1111-4111-8111-111111111111'
const TERM_ID = '22222222-2222-4222-8222-222222222222'

interface PrismaMockOptions {
	/** Результат пошуку робочого терміна РНП; null = дисципліни немає в плані. */
	workingTerm?: { subgroupCount: number; componentType?: string } | null
	/** Заняття для swapEntries: [A, B]. */
	swapPair?: [{ scheduleId: string }, { scheduleId: string }]
	/** Заняття для updateEntry. */
	updateTarget?: {
		scheduleId: string
		curriculumComponentTermId: string
		schedule: { workingCurriculumId: string; semesterNumber: number }
	}
}

function makeService(
	options: PrismaMockOptions = {},
	maxPairs: number | null = 4
) {
	const { workingTerm = { subgroupCount: 1 } } = options

	const swapQueue = options.swapPair ? [...options.swapPair] : []

	const prisma = {
		schedule: {
			findUnique: jest.fn().mockResolvedValue({ id: SCHEDULE_ID }),
			findUniqueOrThrow: jest
				.fn()
				.mockResolvedValue({ workingCurriculumId: WC_ID })
		},
		workingCurriculumComponentTerm: {
			findFirst: jest.fn().mockResolvedValue(
				workingTerm && {
					subgroupCount: workingTerm.subgroupCount,
					componentTerm: {
						component: {
							componentType:
								workingTerm.componentType ?? 'DISCIPLINE'
						}
					}
				}
			)
		},
		workingCurriculum: {
			findUnique: jest.fn().mockResolvedValue({
				version: { curriculum: { educationForm: 'FULL_TIME' } }
			})
		},
		scheduleEntry: {
			create: jest.fn().mockResolvedValue({ id: 'entry-1' }),
			update: jest.fn().mockResolvedValue({ id: 'entry-1' }),
			findUnique: jest.fn().mockImplementation(() => {
				if (options.updateTarget)
					return Promise.resolve(options.updateTarget)
				return Promise.resolve(swapQueue.shift() ?? null)
			})
		},
		$transaction: jest.fn().mockResolvedValue([])
	}

	const maxPairsForForm = jest.fn().mockResolvedValue(maxPairs)
	const settings = {
		maxPairsForForm
	} as unknown as ScheduleSettingsService

	const service = new ScheduleService(
		prisma as unknown as ConstructorParameters<typeof ScheduleService>[0],
		settings,
		new EventEmitter2()
	)

	// toScheduleDto звертається до БД повторно — у цих тестах нас цікавить лише
	// те, чи пройшла валідація, тому серіалізацію підміняємо заглушкою.
	const toScheduleDto = jest
		.spyOn(service, 'toScheduleDto')
		.mockResolvedValue({ id: SCHEDULE_ID } as ScheduleDto)

	return { service, prisma, maxPairsForForm, toScheduleDto }
}

function createDto(
	overrides: Partial<CreateScheduleEntryDto> = {}
): CreateScheduleEntryDto {
	return {
		groupId: GROUP_ID,
		academicYear: '2025-2026',
		semesterNumber: 1,
		dayOfWeek: 1,
		slotNumber: 1,
		weekParity: 'EVERY',
		lessonType: 'LECTURE',
		curriculumComponentTermId: TERM_ID,
		...overrides
	}
}

describe('createEntry — дисципліна має бути в РНП групи', () => {
	it('дисципліни немає в РНП на цей семестр → BadRequestException', async () => {
		const { service, prisma } = makeService({ workingTerm: null })
		await expect(service.createEntry(createDto())).rejects.toBeInstanceOf(
			BadRequestException
		)
		expect(prisma.scheduleEntry.create).not.toHaveBeenCalled()
	})

	it('дисципліна з РНП → заняття створюється', async () => {
		const { service, prisma } = makeService()
		await expect(service.createEntry(createDto())).resolves.toEqual({
			id: SCHEDULE_ID
		})
		expect(prisma.scheduleEntry.create).toHaveBeenCalled()
	})

	it('пошук терміна звіряє і план, і семестр', async () => {
		const { service, prisma } = makeService()
		await service.createEntry(createDto({ semesterNumber: 3 }))
		expect(
			prisma.workingCurriculumComponentTerm.findFirst
		).toHaveBeenCalledWith({
			where: {
				workingCurriculumId: WC_ID,
				componentTermId: TERM_ID,
				componentTerm: { semesterNumber: 3 }
			},
			select: {
				subgroupCount: true,
				componentTerm: {
					select: { component: { select: { componentType: true } } }
				}
			}
		})
	})

	it('практика парами не ставиться → BadRequestException', async () => {
		const { service, prisma } = makeService({
			workingTerm: { subgroupCount: 1, componentType: 'PRACTICE' }
		})
		await expect(service.createEntry(createDto())).rejects.toBeInstanceOf(
			BadRequestException
		)
		expect(prisma.scheduleEntry.create).not.toHaveBeenCalled()
	})
})

describe('createEntry — ліміт пар на день (ТЗ §3.4)', () => {
	it('слот 5 при ліміті 4 → BadRequestException', async () => {
		const { service, prisma } = makeService({}, 4)
		await expect(
			service.createEntry(createDto({ slotNumber: 5 }))
		).rejects.toBeInstanceOf(BadRequestException)
		expect(prisma.scheduleEntry.create).not.toHaveBeenCalled()
	})

	it('слот 4 при ліміті 4 → проходить', async () => {
		const { service, prisma } = makeService({}, 4)
		await service.createEntry(createDto({ slotNumber: 4 }))
		expect(prisma.scheduleEntry.create).toHaveBeenCalled()
	})

	it('ліміт форми = null → межа з кількості дзвінків (4), слот 5 відхиляється', async () => {
		const { service } = makeService({}, null)
		await expect(
			service.createEntry(createDto({ slotNumber: 5 }))
		).rejects.toBeInstanceOf(BadRequestException)
	})

	it('ліміт форми 6 → слот 5 проходить', async () => {
		const { service, prisma } = makeService({}, 6)
		await service.createEntry(createDto({ slotNumber: 5 }))
		expect(prisma.scheduleEntry.create).toHaveBeenCalled()
	})
})

describe('createEntry — межа поділу на підгрупи', () => {
	it('підгрупа 3 при subgroupCount = 1 → проходить (ручний поділ диспетчера)', async () => {
		const { service, prisma } = makeService({
			workingTerm: { subgroupCount: 1 }
		})
		await service.createEntry(createDto({ subgroupNumber: 3 }))
		expect(prisma.scheduleEntry.create).toHaveBeenCalled()
	})

	it('підгрупа 4 при subgroupCount = 1 → BadRequestException', async () => {
		const { service, prisma } = makeService({
			workingTerm: { subgroupCount: 1 }
		})
		await expect(
			service.createEntry(createDto({ subgroupNumber: 4 }))
		).rejects.toBeInstanceOf(BadRequestException)
		expect(prisma.scheduleEntry.create).not.toHaveBeenCalled()
	})

	it('підгрупа 4 при subgroupCount = 4 з РНП → проходить', async () => {
		const { service, prisma } = makeService({
			workingTerm: { subgroupCount: 4 }
		})
		await service.createEntry(createDto({ subgroupNumber: 4 }))
		expect(prisma.scheduleEntry.create).toHaveBeenCalled()
	})

	it('без підгрупи межа не перевіряється', async () => {
		const { service, prisma } = makeService({
			workingTerm: { subgroupCount: 1 }
		})
		await service.createEntry(createDto({ subgroupNumber: null }))
		expect(prisma.scheduleEntry.create).toHaveBeenCalled()
	})
})

describe('updateEntry — перевіряє лише передані поля', () => {
	const target = {
		scheduleId: SCHEDULE_ID,
		curriculumComponentTermId: TERM_ID,
		schedule: { workingCurriculumId: WC_ID, semesterNumber: 1 }
	}

	function updateDto(o: UpdateScheduleEntryDto = {}): UpdateScheduleEntryDto {
		return o
	}

	it('слот 5 при ліміті 4 → BadRequestException', async () => {
		const { service, prisma } = makeService({ updateTarget: target }, 4)
		await expect(
			service.updateEntry('entry-1', updateDto({ slotNumber: 5 }))
		).rejects.toBeInstanceOf(BadRequestException)
		expect(prisma.scheduleEntry.update).not.toHaveBeenCalled()
	})

	it('зміна лише викладача не смикає перевірку слота', async () => {
		const { service, prisma, maxPairsForForm } = makeService(
			{ updateTarget: target },
			4
		)
		await service.updateEntry('entry-1', updateDto({ teacherId: 't-1' }))
		expect(maxPairsForForm).not.toHaveBeenCalled()
		expect(prisma.scheduleEntry.update).toHaveBeenCalled()
	})

	it('підгрупа 4 при subgroupCount = 1 → BadRequestException', async () => {
		const { service, prisma } = makeService({
			updateTarget: target,
			workingTerm: { subgroupCount: 1 }
		})
		await expect(
			service.updateEntry('entry-1', updateDto({ subgroupNumber: 4 }))
		).rejects.toBeInstanceOf(BadRequestException)
		expect(prisma.scheduleEntry.update).not.toHaveBeenCalled()
	})
})

describe('swapEntries — лише в межах одного розкладу', () => {
	it('різні розклади → BadRequestException', async () => {
		const { service, prisma } = makeService({
			swapPair: [{ scheduleId: 'sched-1' }, { scheduleId: 'sched-2' }]
		})
		await expect(
			service.swapEntries({ entryAId: 'a', entryBId: 'b' })
		).rejects.toBeInstanceOf(BadRequestException)
		expect(prisma.$transaction).not.toHaveBeenCalled()
	})

	it('один розклад → обмін виконується', async () => {
		const { service, prisma } = makeService({
			swapPair: [{ scheduleId: 'sched-1' }, { scheduleId: 'sched-1' }]
		})
		await service.swapEntries({ entryAId: 'a', entryBId: 'b' })
		expect(prisma.$transaction).toHaveBeenCalled()
	})
})

describe('авто-закріплення ручних операцій (Фаза 1)', () => {
	it('createEntry ставить isLocked = true', async () => {
		const { service, prisma } = makeService()
		await service.createEntry(createDto())
		expect(prisma.scheduleEntry.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ isLocked: true })
			})
		)
	})

	it('updateEntry ставить isLocked = true', async () => {
		const { service, prisma } = makeService({
			updateTarget: {
				scheduleId: SCHEDULE_ID,
				curriculumComponentTermId: TERM_ID,
				schedule: { workingCurriculumId: WC_ID, semesterNumber: 1 }
			}
		})
		await service.updateEntry('entry-1', { teacherId: 't-1' })
		expect(prisma.scheduleEntry.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ isLocked: true })
			})
		)
	})

	it('swapEntries закріплює обидва заняття', async () => {
		const { service, prisma } = makeService({
			swapPair: [{ scheduleId: 'sched-1' }, { scheduleId: 'sched-1' }]
		})
		await service.swapEntries({ entryAId: 'a', entryBId: 'b' })
		// $transaction отримує масив із двох update-операцій; перевіряємо,
		// що обидві прийшли з isLocked.
		const updates = prisma.scheduleEntry.update.mock.calls.map(
			(c: [{ data: { isLocked?: boolean } }]) => c[0].data.isLocked
		)
		expect(updates).toEqual([true, true])
	})
})
