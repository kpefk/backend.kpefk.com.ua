import { Prisma } from '@prisma/client'
import { plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'

import type { PrismaService } from '@/prisma/prisma.service'

import type { DiplomaAutofillService } from './diploma-autofill.service'
import {
	DiplomaContextService,
	type DiplomaOwnFacts
} from './diploma-context.service'
import { entryDocumentEn } from './diploma-english'
import { diplomaFieldsData } from './diploma-fields'
import { DiplomaManualService } from './diploma-manual.service'
import { CreateDiplomaDto, SetSheetDto } from './dto/diploma.dto'

const errorsOf = (dto: object): string[] =>
	validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }).map(
		e => e.property
	)

describe('Дані диплома, внесені вручну', () => {
	it('порожні поля стають null, а англійські заповнюються з українських', () => {
		const dto = plainToInstance(CreateDiplomaDto, {
			lastNameUk: 'Щербак',
			firstNameUk: 'Юлія',
			lastNameEn: ' ',
			firstNameEn: 'Julia',
			birthday: '2000-02-29',
			issueDate: '',
			entryDocumentUk:
				'Свідоцтво про базову загальну середню освіту, ВК 123456, Ліцей № 1, Україна, 15.06.2015',
			entryDocumentEn: '',
			batchName: 'Дублікати'
		})
		expect(errorsOf(dto)).toEqual([])
		expect(diplomaFieldsData(dto)).toMatchObject({
			lastNameEn: 'Shcherbak',
			firstNameEn: 'Julia',
			birthday: new Date('2000-02-29'),
			issueDate: null,
			entryDocumentEn:
				'Certificate of Basic Secondary Education, No. VK 123456, Lyceum № 1, Ukraine, 15.06.2015'
		})
		// Не передане поле не має затерти наявне значення.
		expect(diplomaFieldsData(dto).bossFio).toBeUndefined()
	})

	it('документ без роздільного номера не перекладається з утратою номера', () => {
		expect(
			entryDocumentEn(
				'Атестат про повну загальну середню освіту КВ 1, 2010'
			)
		).toBe('')
		expect(entryDocumentEn('Невідомий документ, АА 1')).toBe('')
	})

	it('відхиляє невідому оцінку й рядок без назви', () => {
		const dto = plainToInstance(SetSheetDto, {
			components: [{ nameUk: '', type: 'REGULAR', grade: 'FIVE' }]
		})
		expect(errorsOf(dto)).toEqual(['components'])
	})
})

describe('DiplomaContextService: випускника немає в системі', () => {
	const own: DiplomaOwnFacts = {
		id: 'd1',
		edeboPersonCode: null,
		personEducationId: null,
		lastNameUk: 'Зразкова',
		firstNameUk: 'Марія',
		birthday: null,
		programId: 'p1',
		admissionBasis: 'AFTER_9TH_GRADE',
		programDurationMonths: null,
		studyDateBegin: new Date('2015-09-01'),
		studyDateEnd: new Date('2019-06-30'),
		components: [
			{ ects: new Prisma.Decimal(100) },
			{ ects: null },
			{ ects: new Prisma.Decimal(80) }
		]
	}
	const service = new DiplomaContextService(
		{
			student: { findMany: async () => [] },
			university: { findUnique: async () => null },
			educationalProgram: {
				findMany: async () => [
					{
						id: 'p1',
						name: 'Менеджмент',
						edeboId: null,
						learningOutcomes: '1. Знати',
						accrCertNumber: '7'
					}
				]
			}
		} as unknown as PrismaService,
		{ get: () => 1 } as never
	)

	it('бере ОПП з диплома, кредити з відомості, тривалість з періоду', async () => {
		const context = (await service.load([own])).get('d1')
		expect(context).toMatchObject({
			studentFound: false,
			studyProgramNameUk: 'Менеджмент',
			learningOutcomesUk: '1. Знати',
			accreditation: { number: '7' },
			curriculum: {
				totalEcts: 180,
				studyDurationMonths: 46,
				admissionBasis: 'AFTER_9TH_GRADE'
			}
		})
	})
})

describe('DiplomaManualService.saveSheet', () => {
	function setup() {
		const prisma = {
			diploma: {
				findUnique: jest.fn().mockResolvedValue({ id: 'd1' }),
				update: jest.fn()
			},
			diplomaComponent: { deleteMany: jest.fn(), createMany: jest.fn() },
			$transaction: jest.fn()
		}
		const service = new DiplomaManualService(
			prisma as unknown as PrismaService,
			{
				loadTranslations: async () => new Map()
			} as unknown as DiplomaAutofillService
		)
		return { prisma, service }
	}

	it('зберігає порядок рядків і дописує відомі переклади', async () => {
		const { prisma, service } = setup()
		await service.saveSheet('d1', {
			components: [
				{ nameUk: 'Менеджмент', type: 'REGULAR', grade: 'EXCELLENT' },
				{ nameUk: 'Своя назва', type: 'ELECTIVE', grade: 'EXCELLENT' }
			]
		})
		expect(prisma.diplomaComponent.createMany).toHaveBeenCalledWith({
			data: [
				expect.objectContaining({
					orderIndex: 0,
					nameEn: 'Management'
				}),
				expect.objectContaining({ orderIndex: 1, nameEn: null })
			]
		})
		expect(prisma.diploma.update).toHaveBeenCalledWith({
			where: { id: 'd1' },
			data: { hasOwnSheet: true, isHonors: true }
		})
	})

	it('не ставить відзнаку, доки є рядки без оцінки', async () => {
		const { prisma, service } = setup()
		await service.saveSheet('d1', {
			components: [
				{ nameUk: 'А', type: 'REGULAR', grade: 'EXCELLENT' },
				{ nameUk: 'Б', type: 'REGULAR' }
			]
		})
		expect(prisma.diploma.update).toHaveBeenCalledWith({
			where: { id: 'd1' },
			data: { hasOwnSheet: true, isHonors: false }
		})
	})
})
