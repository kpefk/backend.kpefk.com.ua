import { DiplomaAutofillService } from './diploma-autofill.service'
import type { DiplomaContextService } from './diploma-context.service'

/** Перший аргумент першого виклику мока. */
const firstArg = <T = unknown>(mock: jest.Mock): T =>
	(mock.mock.calls as T[][])[0][0]

/** Автозаповнення не має права змінити те, що вже внесла людина. */
describe('DiplomaAutofillService.autofillBatch', () => {
	const student = {
		id: 's1',
		personId: 5,
		educationDateBegin: new Date(Date.UTC(2022, 8, 1)),
		educationDateEnd: new Date(Date.UTC(2026, 5, 30)),
		individualPlans: [],
		group: {
			curriculumAssignments: [
				{ id: 'a1', versionId: 'v1', curriculum: { entryYear: 2022 } }
			]
		}
	}
	const planComponent = (id: string, name: string) => ({
		id,
		code: id,
		name,
		totalEcts: 3,
		componentType: 'DISCIPLINE',
		componentKind: 'REGULAR',
		electiveBlockId: null,
		parentComponentId: null,
		isRecognizedAtPlanLevel: false,
		courseWorkCount: 0,
		courseProjectCount: 0,
		_count: { alternatives: 0 },
		terms: [
			{
				id: `${id}-t`,
				semesterNumber: 5,
				ects: 3,
				controlForm: 'EXAM',
				hasCourseWork: false,
				hasCourseProject: false,
				workingTerms: []
			}
		]
	})

	function setup(diploma: Record<string, unknown>) {
		const findMany = (rows: unknown[]) => ({
			findMany: jest.fn().mockResolvedValue(rows)
		})
		const prisma = {
			diplomaBatch: {
				findUnique: jest.fn().mockResolvedValue({ id: 'b1' })
			},
			diploma: {
				...findMany([
					{
						id: 'd1',
						lastNameUk: 'Зразкова',
						firstNameUk: 'Марія',
						status: 'DRAFT',
						components: [],
						...diploma
					}
				]),
				update: jest.fn()
			},
			diplomaComponent: {
				createMany: jest.fn(),
				update: jest.fn(),
				...findMany([{ nameUk: 'Право', nameEn: 'Law' }])
			},
			curriculumSection: findMany([
				{
					versionId: 'v1',
					sectionType: 'GENERAL_COMPETENCY',
					components: [
						planComponent('ОК1', 'Історія'),
						planComponent('ОК2', 'Право')
					]
				}
			]),
			semesterGrade: findMany(
				['ОК1-t', 'ОК2-t'].map(id => ({
					studentId: 's1',
					curriculumComponentTermId: id,
					nationalGrade: 'EXCELLENT'
				}))
			),
			annualGrade: findMany([]),
			studentElectiveSelection: findMany([]),
			groupElectiveSelection: findMany([]),
			diplomaTemplateComponent: findMany([
				{ nameUk: 'ІСТОРІЯ', nameEn: 'History' }
			]),
			$transaction: jest.fn()
		}
		const contexts = {
			matchStudents: jest
				.fn()
				.mockResolvedValue(new Map([['d1', student]]))
		}
		const sync = {
			syncStudyPrograms: jest.fn().mockRejectedValue(new Error('offline'))
		}
		const diplomaEdbo = {
			fillFromCards: jest.fn().mockResolvedValue({ filled: 1, failed: 0 })
		}
		const service = new DiplomaAutofillService(
			prisma as never,
			contexts as unknown as DiplomaContextService,
			sync as never,
			diplomaEdbo as never
		)
		return { prisma, service, contexts, diplomaEdbo }
	}

	it('порожньому диплому створює компоненти з плану, оцінки й відзнаку', async () => {
		const { prisma, service } = setup({})
		const result = await service.autofillBatch('b1')

		expect(result).toMatchObject({
			updated: 1,
			componentsCreated: 2,
			gradesFilled: 2,
			programsSynced: false
		})
		const { data } = firstArg<{ data: unknown[] }>(
			prisma.diplomaComponent.createMany
		)
		expect(data[0]).toMatchObject({
			nameUk: 'Історія',
			nameEn: 'History',
			grade: 'EXCELLENT'
		})
		expect(firstArg(prisma.diploma.update)).toMatchObject({
			data: {
				isHonors: true,
				personId: 5
			}
		})
	})

	it('заповнює лише порожні оцінки й переклади, внесені вручну не чіпає', async () => {
		const manual = (id: string, nameUk: string, grade: string | null) => ({
			id,
			code: null,
			nameUk,
			type: 'REGULAR',
			grade
		})
		const { prisma, service } = setup({
			components: [
				manual('x1', 'Історія', 'SATISFACTORY'),
				manual('x2', 'право', null)
			]
		})
		await service.autofillBatch('b1')

		expect(prisma.diplomaComponent.createMany).not.toHaveBeenCalled()
		expect(prisma.diplomaComponent.update.mock.calls).toEqual([
			[{ where: { id: 'x1' }, data: { nameEn: 'History' } }],
			[{ where: { id: 'x2' }, data: { nameEn: 'Law' } }],
			[{ where: { id: 'x2' }, data: { grade: 'EXCELLENT' } }]
		])
		expect(firstArg(prisma.diploma.update)).toMatchObject({
			data: { isHonors: false }
		})
	})

	it('диплом зі статусом «Готовий» пропускає', async () => {
		const { prisma, service } = setup({ status: 'READY' })
		expect(await service.autofillBatch('b1')).toMatchObject({
			updated: 0,
			skippedReady: 1
		})
		expect(prisma.$transaction).not.toHaveBeenCalled()
	})

	it('кого немає серед здобувачів — заповнює з картки ЄДЕБО', async () => {
		const { service, contexts, diplomaEdbo } = setup({})
		contexts.matchStudents.mockResolvedValue(new Map())
		expect(await service.autofillBatch('b1')).toMatchObject({
			updated: 0,
			notInSystem: 1,
			cardsFilled: 1
		})
		expect(diplomaEdbo.fillFromCards).toHaveBeenCalledWith(['d1'])
	})
})
