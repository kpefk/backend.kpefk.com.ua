import { DiplomaEdboService } from './diploma-edbo.service'

/**
 * Матчинг шаблону диплома до акредитації ЄДЕБО. Ключовий кейс: шаблон без коду
 * спеціальності (лише назва, напр. «Компютерні науки» без апострофа) має
 * знаходити акредитацію за назвою.
 */
describe('DiplomaEdboService.findAccreditation', () => {
	const service = new DiplomaEdboService(
		null as never,
		null as never,
		null as never,
		null as never
	)

	const rec = (over: {
		specialityId: number
		specialityName: string | null
		isCertificateExist?: boolean
		certificateNumber?: string | null
	}) =>
		({
			isCertificateExist: over.isCertificateExist ?? true,
			specialityId: over.specialityId,
			specialityName: over.specialityName,
			certificateNumber: over.certificateNumber ?? ''
		}) as unknown as Parameters<typeof service.findAccreditation>[1][number]

	it('матч за назвою без коду, ігноруючи апостроф', () => {
		const records = [
			rec({
				specialityId: 121,
				specialityName: 'Інженерія програмного забезпечення'
			}),
			rec({
				specialityId: 122,
				specialityName: "Комп'ютерні науки",
				certificateNumber: 'CN-122'
			})
		]
		const hit = service.findAccreditation(
			{ specialtyCode: null, specialtyName: 'Компютерні науки' },
			records
		)
		expect(hit?.certificateNumber).toBe('CN-122')
	})

	it('матч за назвою з кодом-префіксом у назві запису', () => {
		const records = [
			rec({
				specialityId: 122,
				specialityName: "122 Комп'ютерні науки",
				certificateNumber: 'CN-122'
			})
		]
		const hit = service.findAccreditation(
			{ specialtyCode: null, specialtyName: 'Компютерні науки' },
			records
		)
		expect(hit?.certificateNumber).toBe('CN-122')
	})

	it('матч за кодом спеціальності, коли він заданий у шаблоні', () => {
		const records = [
			rec({
				specialityId: 122,
				specialityName: 'Інша назва',
				certificateNumber: 'CN-122'
			})
		]
		const hit = service.findAccreditation(
			{ specialtyCode: '122', specialtyName: null },
			records
		)
		expect(hit?.certificateNumber).toBe('CN-122')
	})

	it('ігнорує записи без діючого сертифіката', () => {
		const records = [
			rec({
				specialityId: 122,
				specialityName: "Комп'ютерні науки",
				isCertificateExist: false
			})
		]
		const hit = service.findAccreditation(
			{ specialtyCode: null, specialtyName: 'Компютерні науки' },
			records
		)
		expect(hit).toBeUndefined()
	})

	it('повертає undefined, коли нічого не збігається', () => {
		const records = [rec({ specialityId: 35, specialityName: 'Філологія' })]
		const hit = service.findAccreditation(
			{ specialtyCode: null, specialtyName: 'Компютерні науки' },
			records
		)
		expect(hit).toBeUndefined()
	})
})

describe('DiplomaEdboService.syncEntryDocuments', () => {
	const savedDocument = (update: jest.Mock): string | undefined =>
		(update.mock.calls as [{ data: { entryDocumentUk?: string } }][])[0][0]
			.data.entryDocumentUk

	const doc = (id: number, name: string, yearEnd: number) => ({
		id_PersonDocument: id,
		personDocumentTypeName: name,
		documentSeries: 'AA',
		documentNumbers: String(id),
		documentDateGet: `${yearEnd}-06-17T00:00:00+03:00`,
		documentIssued: 'Ліцей № 1',
		documentIssuedUniversityFullName: '',
		isEntrantDocument: 1,
		yearEnd
	})

	function setup(post: jest.Mock) {
		const update = jest.fn()
		const prisma = {
			diplomaBatch: { findUnique: jest.fn().mockResolvedValue({}) },
			diploma: {
				findMany: jest.fn().mockResolvedValue([
					{
						id: 'd1',
						edeboPersonCode: 'p',
						documentNumber: null,
						personEducationId: 77
					}
				]),
				update
			}
		}
		const edbo = {
			post,
			getPersonDocumentsSync: jest
				.fn()
				.mockResolvedValue([
					doc(1, 'Свідоцтво про базову середню освіту', 2020),
					doc(2, 'Свідоцтво про повну загальну середню освіту', 2022)
				])
		}
		const service = new DiplomaEdboService(
			prisma as never,
			edbo as never,
			null as never,
			{ matchStudents: jest.fn().mockResolvedValue(new Map()) } as never
		)
		return { service, update }
	}

	it('бере документ, указаний у картці, а не найдавніший', async () => {
		const { service, update } = setup(
			jest.fn().mockResolvedValue({ documentEducationId: 2 })
		)
		await service.syncEntryDocuments('b1')
		expect(savedDocument(update)).toBe(
			'Свідоцтво про повну загальну середню освіту, AA 2, Ліцей № 1, Україна, 17.06.2022'
		)
	})

	it('без картки ЄДЕБО повертається до евристики', async () => {
		const { service, update } = setup(
			jest.fn().mockRejectedValue(new Error('timeout'))
		)
		await service.syncEntryDocuments('b1')
		expect(savedDocument(update)).toContain('17.06.2020')
	})
})

describe('DiplomaEdboService.fillFromCards', () => {
	const card = {
		educationId: 77,
		personId: 5,
		personCodeU: 'p',
		educationDateBegin: '2018-09-01T00:00:00+03:00',
		educationDateEnd: '2022-06-30T00:00:00+03:00',
		baseQualificationName: 'Базова загальна середня освіта',
		universityStudyProgramId: 900,
		studyProgramName: 'З картки'
	}

	function setup(post: jest.Mock) {
		const update = jest.fn()
		const service = new DiplomaEdboService(
			{
				diploma: {
					findMany: jest.fn().mockResolvedValue([
						{
							id: 'd1',
							personEducationId: 77,
							personId: null,
							studyDateBegin: null,
							studyDateEnd: null,
							programId: null,
							admissionBasis: null,
							studyProgramName: 'З файлу'
						}
					]),
					update
				},
				educationalProgram: {
					findUnique: jest.fn().mockResolvedValue({ id: 'prog' })
				}
			} as never,
			{ post } as never,
			{ getOrThrow: () => '1' } as never,
			null as never
		)
		return { service, update }
	}

	it('переносить дані картки, не змінюючи того, що вже є', async () => {
		const { service, update } = setup(jest.fn().mockResolvedValue([card]))
		expect(await service.fillFromCards(['d1'])).toEqual({
			filled: 1,
			failed: 0
		})
		expect(update).toHaveBeenCalledWith({
			where: { id: 'd1' },
			data: expect.objectContaining({
				personId: 5,
				studyDateBegin: new Date('2018-09-01'),
				studyDateEnd: new Date('2022-06-30'),
				programId: 'prog',
				admissionBasis: 'AFTER_9TH_GRADE',
				studyProgramName: 'З файлу'
			}) as unknown
		})
	})

	it('не бере чужу картку й переживає недоступність ЄДЕБО', async () => {
		const other = setup(
			jest.fn().mockResolvedValue([{ ...card, educationId: 78 }])
		)
		expect(await other.service.fillFromCards(['d1'])).toEqual({
			filled: 0,
			failed: 0
		})
		expect(other.update).not.toHaveBeenCalled()

		const offline = setup(jest.fn().mockRejectedValue(new Error('timeout')))
		expect(await offline.service.fillFromCards(['d1'])).toEqual({
			filled: 0,
			failed: 1
		})
	})
})
