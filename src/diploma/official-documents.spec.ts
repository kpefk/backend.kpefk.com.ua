import Docxtemplater from 'docxtemplater'
import PizZip from 'pizzip'

import {
	type AccreditationFacts,
	type DiplomaContext,
	durationUk,
	EMPTY_CONTEXT,
	institutionInstrumental,
	programLengthUk,
	splitSpeciality
} from './diploma-context'
import type { DiplomaContextService } from './diploma-context.service'
import {
	DiplomaGeneratorService,
	type DiplomaRow
} from './diploma-generator.service'
import { DiplomaReadinessService } from './diploma-readiness.service'
import { findMissingPlaceholders } from './diploma.placeholders'
import { officialTemplate } from './official/official-template'

/**
 * Вбудовані форми наказу МОН № 466: рендеримо справжній .docx і читаємо текст —
 * так ловляться і розірвані теги, і поля, яких немає в buildData().
 */

const accreditation: AccreditationFacts = {
	series: 'ДС',
	number: '006743',
	certDate: '2025-12-10T00:00:00.000Z',
	endDate: '2030-07-01T00:00:00.000Z',
	protocol: '13',
	decisionDate: '2025-12-08T00:00:00.000Z',
	institution: 'Державна служба якості освіти України',
	institutionEn: 'The State Service of Education Quality of Ukraine'
}

const context: DiplomaContext = {
	...EMPTY_CONTEXT,
	studentFound: true,
	curriculum: {
		totalEcts: 180,
		studyDurationMonths: 46,
		admissionBasis: 'AFTER_9TH_GRADE'
	},
	specialityCode: '122',
	learningOutcomesUk: 'РН01. Перший результат.\nРН02. Другий результат.',
	accreditation,
	institution: {
		name: 'Фаховий коледж',
		statusUk:
			'Відокремлений структурний підрозділ; форма власності: державна',
		contactsUk: '00000, м. Місто, вул. Зразкова, 1; тел. 000'
	},
	mobility: [
		{
			name: 'Коледж-партнер',
			from: new Date(Date.UTC(2025, 1, 1)),
			to: new Date(Date.UTC(2025, 4, 31))
		}
	]
}

function component(
	index: number,
	over: Partial<DiplomaRow['components'][number]>
): DiplomaRow['components'][number] {
	return {
		id: `c${index}`,
		diplomaId: 'd1',
		code: `ОК${index}`,
		nameUk: `Дисципліна ${index}`,
		nameEn: null,
		ects: 90 as never,
		type: 'REGULAR',
		controlForm: 'EXAM',
		orderIndex: index,
		grade: 'EXCELLENT',
		...over
	}
}

function row(over: Partial<DiplomaRow> = {}): DiplomaRow {
	return {
		id: 'd1',
		batchId: 'b1',
		templateId: null,
		template: null,
		lastNameUk: 'ЗРАЗКОВА',
		firstNameUk: 'Марія',
		lastNameEn: 'ZRAZKOVA',
		firstNameEn: 'Mariia',
		birthday: new Date(Date.UTC(2007, 5, 13)),
		edeboPersonCode: 'code',
		personId: 1234567,
		personEducationId: 7654321,
		inn: null,
		sexName: 'Жіноча',
		documentSeries: 'X26',
		documentNumber: '000001',
		supplementId: 7654321,
		graduateDate: new Date(Date.UTC(2026, 5, 30)),
		issueDate: new Date(Date.UTC(2026, 5, 30)),
		specialityName: "Комп'ютерні науки",
		specialityNameEn: 'Computer Sciences',
		qualificationName: null,
		studyProgramName: "Комп'ютерні науки",
		studyProgramNameEn: 'Computer Sciences',
		studyGroupName: 'КН-41',
		courseName: null,
		accreditationName: null,
		accreditationNameEn: null,
		bossFio: 'Петро ЗРАЗКОВИЙ',
		bossPost: 'Директор',
		bossFioEn: 'Petro ZRAZKOVYI',
		bossPostEn: 'Director',
		universityPrintName: 'Фаховий коледж',
		universityPrintNameEn: 'Professional College',
		paymentTypeName: null,
		educationFormName: 'Очна (денна)',
		entryDocumentUk:
			'Свідоцтво про здобуття базової середньої освіти, AA 00000001, Ліцей № 1, Україна, 17.06.2022',
		entryDocumentEn: null,
		entryYearEnd: 2022,
		studyDateBegin: new Date(Date.UTC(2022, 8, 1)),
		studyDateEnd: new Date(Date.UTC(2026, 5, 30)),
		qualificationWorkTitleUk: null,
		qualificationWorkTitleEn: null,
		isHonors: true,
		status: 'DRAFT',
		createdAt: new Date(),
		updatedAt: new Date(),
		components: [component(1, {}), component(2, {})],
		...over
	}
}

function generator(d: DiplomaRow, ctx: DiplomaContext = context) {
	return new DiplomaGeneratorService(
		{
			diploma: { findUnique: jest.fn().mockResolvedValue(d) }
		} as never,
		{
			load: jest.fn().mockResolvedValue(new Map([[d.id, ctx]]))
		} as unknown as DiplomaContextService
	)
}

async function render(
	kind: 'diploma' | 'addendum',
	d: DiplomaRow = row(),
	ctx?: DiplomaContext
): Promise<string> {
	const { buffer } = await generator(d, ctx).generateOne('d1', kind)
	return new PizZip(buffer)
		.file('word/document.xml')!
		.asText()
		.replace(/<\/w:p>/g, '\n')
		.replace(/<[^>]+>/g, '')
		.replace(/&apos;/g, "'")
}

describe('Вбудовані документи за наказом МОН № 466', () => {
	it.each(['diploma', 'addendum'] as const)(
		'%s: buildData() покриває кожен плейсхолдер форми',
		async kind => {
			const unknown: string[] = []
			const data = generator(row()).buildData(row(), context)
			const doc = new Docxtemplater(
				new PizZip(await officialTemplate(kind)),
				{
					paragraphLoop: true,
					nullGetter: part => {
						unknown.push(String((part as { value?: string }).value))
						return ''
					}
				}
			)
			doc.render(data)
			expect(unknown).toEqual([])
		}
	)

	it.each(['diploma', 'addendum'] as const)(
		'%s: форму можна вивантажити, змінити у Word і завантажити назад',
		async kind => {
			expect(
				findMissingPlaceholders(await officialTemplate(kind), kind)
			).toEqual([])
		}
	)

	it('диплом двомовний, дієслова узгоджено зі статтю', async () => {
		const text = await render('diploma')
		expect(text).toContain('закінчила у 2026 році')
		expect(text).toContain('Здобула освітню кваліфікацію:')
		expect(text).toContain("спеціальність 122 Комп'ютерні науки")
		expect(text).toContain('Specialty 122 Computer Sciences')
		expect(text).toContain(
			'акредитована Державною службою якості освіти України'
		)
		expect(text).toContain('Диплом з відзнакою')
		expect(text).not.toMatch(/спеціалізація|Професійна кваліфікація|\{/)
	})

	it('додаток містить дані плану, акредитації та документа про вступ', async () => {
		const text = await render('addendum')
		for (const value of [
			'180 кредитів ЄКТС, 3 роки 10 місяців',
			'Базова середня освіта',
			'РН01. Перший результат.',
			'Ліцей № 1',
			'серія ДС № 006743 від 10/12/2025, виданий Державною службою якості освіти України (протокол № 13 від 08/12/2025), дійсний до 01/07/2030',
			'Фаховий коледж: 01/09/2022-30/06/2026',
			'Коледж-партнер (програма академічної мобільності): 01/02/2025-31/05/2025',
			'П. ЗРАЗКОВИЙ',
			'180,0'
		]) {
			expect(text).toContain(value)
		}
		expect(text).not.toContain('{')
	})

	it('порожнє обовʼязкове поле друкується лінійкою, а не зникає', async () => {
		const text = await render(
			'addendum',
			row({ entryDocumentUk: null }),
			EMPTY_CONTEXT
		)
		expect(text).toMatch(/6\.2\.2[^\n]+\n____________/)
		expect(text).toMatch(/6\.2\.3[^\n]+\n____________/)
	})
})

describe('DiplomaReadinessService.issuesOf', () => {
	const service = new DiplomaReadinessService(
		null as never,
		null as never,
		generator(row())
	)
	const codes = (d: DiplomaRow, ctx = context): string[] =>
		service.issuesOf(d, ctx).map(i => i.code)

	it('повністю заповнений диплом не має зауважень', () => {
		expect(codes(row())).toEqual([])
	})

	it('називає порожні поля, оцінки й розбіжність кредитів', () => {
		const d = row({
			lastNameEn: null,
			components: [component(1, { grade: null })]
		})
		expect(codes(d)).toEqual(['lastNameEn', 'grades', 'ects'])
	})

	it('попереджає, коли акредитація спливає до дати видачі', () => {
		expect(
			codes(row(), {
				...context,
				accreditation: {
					...accreditation,
					endDate: '2026-06-01T00:00:00.000Z'
				}
			})
		).toEqual(['accreditationExpired'])
	})
})

describe('Форматування даних форми', () => {
	it('тривалість і кредити узгоджено за числом', () => {
		expect(durationUk(41)).toBe('3 роки 5 місяців')
		expect(durationUk(12)).toBe('1 рік')
		expect(durationUk(22)).toBe('1 рік 10 місяців')
		expect(
			programLengthUk({
				totalEcts: 121,
				studyDurationMonths: 24,
				admissionBasis: 'AFTER_11TH_GRADE'
			})
		).toBe('121 кредит ЄКТС, 2 роки')
	})

	it('відокремлює код спеціальності від назви', () => {
		expect(splitSpeciality("F3 Комп'ютерні науки")).toEqual({
			code: 'F3',
			name: "Комп'ютерні науки"
		})
		expect(splitSpeciality('Менеджмент')).toEqual({
			code: null,
			name: 'Менеджмент'
		})
	})

	it('невідому назву органу акредитації не змінює', () => {
		expect(institutionInstrumental('Агенція якості')).toBe('Агенція якості')
	})
})
