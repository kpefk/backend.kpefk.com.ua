/**
 * РНП відрізняється від навчального плану (Наказ МОН №510, п. 5.14):
 *  - власні кредити, форма контролю й назва рядка РНП;
 *  - семестри, яких немає в затвердженому плані (напр. ОНС на місці ОК9).
 *
 * Prisma повністю змокано — БД не потрібна.
 */
import { BadRequestException } from '@nestjs/common'
import { Prisma } from '@prisma/client'

import type { PrismaService } from '../../prisma/prisma.service'

import { WorkingCurriculaService } from './working-curricula.service'
import {
	effectiveControlForm,
	effectiveEcts,
	effectiveSubjectName
} from './working-overrides'

const WC_ID = 'wc-1'
const VERSION_ID = 'v-1'
const COMPONENT_ID = 'c-ok9'

function buildPrisma() {
	const prisma = {
		workingCurriculum: { findUnique: jest.fn() },
		curriculumComponent: { findUnique: jest.fn() },
		curriculumComponentTerm: {
			findUnique: jest.fn(),
			findMany: jest.fn(),
			create: jest.fn(),
			delete: jest.fn().mockReturnValue({ op: 'deleteTerm' })
		},
		workingCurriculumComponentTerm: {
			findUnique: jest.fn(),
			create: jest.fn(),
			createMany: jest.fn(),
			update: jest.fn(),
			delete: jest.fn().mockReturnValue({ op: 'deleteRow' })
		},
		$transaction: jest.fn()
	}
	// Інтерактивна транзакція виконує колбек на тому ж моку; масив — просто резолвиться.
	prisma.$transaction.mockImplementation((arg: unknown) =>
		typeof arg === 'function'
			? (arg as (tx: typeof prisma) => Promise<unknown>)(prisma)
			: Promise.resolve(arg)
	)
	return prisma
}

function makeService() {
	const prisma = buildPrisma()
	const service = new WorkingCurriculaService(
		prisma as unknown as PrismaService
	)
	return { service, prisma }
}

const ADD_DTO = {
	componentId: COMPONENT_ID,
	semesterNumber: 7,
	hours: 39,
	hoursPerWeek: 3,
	ects: 1.83,
	controlForm: 'CREDIT' as const,
	displayName: '  Основи національного спротиву  '
}

function draftWc(overrides: { isApproved?: boolean } = {}) {
	return {
		id: WC_ID,
		versionId: VERSION_ID,
		semesterNumbers: [7, 8],
		isApproved: overrides.isApproved ?? false
	}
}

describe('значення з урахуванням РНП', () => {
	it('назва РНП має пріоритет над назвою компонента', () => {
		expect(
			effectiveSubjectName('Громадянська освіта', [
				{ displayName: 'Основи національного спротиву' }
			])
		).toBe('Основи національного спротиву')
	})

	it('без відхилення — назва й контроль із плану', () => {
		expect(effectiveSubjectName('Громадянська освіта', [])).toBe(
			'Громадянська освіта'
		)
		expect(effectiveSubjectName('Громадянська освіта', undefined)).toBe(
			'Громадянська освіта'
		)
		expect(effectiveControlForm('EXAM', [{ controlForm: null }])).toBe(
			'EXAM'
		)
	})

	it('форма контролю з РНП замінює план, зокрема «не вказано»', () => {
		expect(effectiveControlForm(null, [{ controlForm: 'CREDIT' }])).toBe(
			'CREDIT'
		)
	})

	it('кредити РНП замінюють кредити плану', () => {
		expect(effectiveEcts(new Prisma.Decimal(4.5), [{ ects: 4 }])).toBe(4)
		expect(effectiveEcts(new Prisma.Decimal(4.5), [{ ects: null }])).toBe(
			4.5
		)
	})
})

describe('addTerm — семестр, доданий РНП', () => {
	it('створює семестр із позначкою РНП і рядок РНП з назвою', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculum.findUnique.mockResolvedValue(draftWc())
		prisma.curriculumComponent.findUnique.mockResolvedValue({
			electiveBlockId: null,
			section: { versionId: VERSION_ID }
		})
		prisma.curriculumComponentTerm.findUnique.mockResolvedValue(null)
		prisma.curriculumComponentTerm.create.mockResolvedValue({
			id: 'term-7'
		})
		prisma.workingCurriculumComponentTerm.create.mockResolvedValue({
			id: 'row-7'
		})

		await service.addTerm(WC_ID, ADD_DTO)

		const termData = (
			prisma.curriculumComponentTerm.create.mock.calls[0] as [
				{ data: Record<string, unknown> }
			]
		)[0].data
		expect(termData).toMatchObject({
			componentId: COMPONENT_ID,
			semesterNumber: 7,
			hours: 39,
			hoursPerWeek: 3,
			controlForm: 'CREDIT',
			addedByWorkingCurriculumId: WC_ID
		})
		expect(Number(termData.ects)).toBe(1.83)
		expect(
			prisma.workingCurriculumComponentTerm.create
		).toHaveBeenCalledWith({
			data: {
				workingCurriculumId: WC_ID,
				componentTermId: 'term-7',
				displayName: 'Основи національного спротиву'
			}
		})
	})

	it('семестр, що вже є в плані, не дублюється', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculum.findUnique.mockResolvedValue(draftWc())
		prisma.curriculumComponent.findUnique.mockResolvedValue({
			electiveBlockId: null,
			section: { versionId: VERSION_ID }
		})
		prisma.curriculumComponentTerm.findUnique.mockResolvedValue({ id: 't' })

		await expect(service.addTerm(WC_ID, ADD_DTO)).rejects.toBeInstanceOf(
			BadRequestException
		)
		expect(prisma.curriculumComponentTerm.create).not.toHaveBeenCalled()
	})

	it('семестр поза семестрами РНП — 400', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculum.findUnique.mockResolvedValue(draftWc())

		await expect(
			service.addTerm(WC_ID, { ...ADD_DTO, semesterNumber: 5 })
		).rejects.toBeInstanceOf(BadRequestException)
	})

	it('компонент іншої версії плану — 400', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculum.findUnique.mockResolvedValue(draftWc())
		prisma.curriculumComponent.findUnique.mockResolvedValue({
			electiveBlockId: null,
			section: { versionId: 'other-version' }
		})

		await expect(service.addTerm(WC_ID, ADD_DTO)).rejects.toBeInstanceOf(
			BadRequestException
		)
	})

	it('вибірковий компонент — лише через вибір групи', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculum.findUnique.mockResolvedValue(draftWc())
		prisma.curriculumComponent.findUnique.mockResolvedValue({
			electiveBlockId: 'block-1',
			section: { versionId: VERSION_ID }
		})

		await expect(service.addTerm(WC_ID, ADD_DTO)).rejects.toBeInstanceOf(
			BadRequestException
		)
	})

	it('затверджений РНП не змінюється', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculum.findUnique.mockResolvedValue(
			draftWc({ isApproved: true })
		)

		await expect(service.addTerm(WC_ID, ADD_DTO)).rejects.toBeInstanceOf(
			BadRequestException
		)
	})
})

describe('removeAddedTerm', () => {
	function addedRow(addedBy: string | null, isApproved = false) {
		return {
			workingCurriculumId: WC_ID,
			componentTermId: 'term-7',
			workingCurriculum: { isApproved },
			componentTerm: { addedByWorkingCurriculumId: addedBy }
		}
	}

	it('прибирає рядок і семестр однією транзакцією', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculumComponentTerm.findUnique.mockResolvedValue(
			addedRow(WC_ID)
		)

		await service.removeAddedTerm('row-7')

		expect(prisma.$transaction).toHaveBeenCalledWith([
			{ op: 'deleteRow' },
			{ op: 'deleteTerm' }
		])
	})

	it('семестр навчального плану через РНП не видаляється', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculumComponentTerm.findUnique.mockResolvedValue(
			addedRow(null)
		)

		await expect(service.removeAddedTerm('row-7')).rejects.toBeInstanceOf(
			BadRequestException
		)
		expect(prisma.$transaction).not.toHaveBeenCalled()
	})

	it('за семестром уже є заняття (FK) — зрозуміла 400, а не 500', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculumComponentTerm.findUnique.mockResolvedValue(
			addedRow(WC_ID)
		)
		prisma.$transaction.mockRejectedValue(
			new Prisma.PrismaClientKnownRequestError('fk', {
				code: 'P2003',
				clientVersion: 'test'
			})
		)

		await expect(service.removeAddedTerm('row-7')).rejects.toBeInstanceOf(
			BadRequestException
		)
	})
})

describe('initializeTerms', () => {
	it('бере семестри плану й додані саме цим РНП', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculum.findUnique.mockResolvedValue(draftWc())
		prisma.curriculumComponentTerm.findMany
			// канонічні терми РНП
			.mockResolvedValueOnce([{ id: 't1' }])
			// компоненти цих термів
			.mockResolvedValueOnce([{ componentId: 'c1' }])
			// усі терми компонентів — для частки семестру
			.mockResolvedValueOnce([
				{
					id: 't1',
					semesterNumber: 1,
					hours: 120,
					componentId: 'c1',
					component: {
						componentType: 'DISCIPLINE',
						componentKind: 'REGULAR',
						isRecognizedAtPlanLevel: false,
						lectureHours: 32,
						practicalHours: 16,
						seminarHours: null,
						labHours: 16,
						selfStudyHours: 56,
						section: { sectionType: 'PROFESSIONAL_COMPETENCY' }
					}
				}
			])
		jest.spyOn(service, 'findById').mockResolvedValue(
			{} as Awaited<ReturnType<WorkingCurriculaService['findById']>>
		)

		await service.initializeTerms(WC_ID)

		const where = (
			prisma.curriculumComponentTerm.findMany.mock.calls[0] as [
				{ where: Record<string, unknown> }
			]
		)[0].where
		expect(where.OR).toEqual([
			{ addedByWorkingCurriculumId: null },
			{ addedByWorkingCurriculumId: WC_ID }
		])
	})

	it('заповнює рядки годинами з розбивки компонента в плані', async () => {
		const { service, prisma } = makeService()
		prisma.workingCurriculum.findUnique.mockResolvedValue(draftWc())
		prisma.curriculumComponentTerm.findMany
			.mockResolvedValueOnce([{ id: 't1' }])
			.mockResolvedValueOnce([{ componentId: 'c1' }])
			.mockResolvedValueOnce([
				{
					id: 't1',
					semesterNumber: 1,
					hours: 120,
					componentId: 'c1',
					component: {
						componentType: 'DISCIPLINE',
						componentKind: 'REGULAR',
						isRecognizedAtPlanLevel: false,
						lectureHours: 32,
						practicalHours: 16,
						seminarHours: null,
						labHours: 16,
						selfStudyHours: 56,
						section: { sectionType: 'PROFESSIONAL_COMPETENCY' }
					}
				}
			])
		jest.spyOn(service, 'findById').mockResolvedValue(
			{} as Awaited<ReturnType<WorkingCurriculaService['findById']>>
		)

		await service.initializeTerms(WC_ID)

		expect(
			prisma.workingCurriculumComponentTerm.createMany
		).toHaveBeenCalledWith({
			data: [
				{
					workingCurriculumId: WC_ID,
					componentTermId: 't1',
					lectureHours: 32,
					practicalHours: 16,
					seminarHours: 0,
					labHours: 16,
					independentHours: 56,
					consultationHours: 0
				}
			],
			skipDuplicates: true
		})
	})
})
