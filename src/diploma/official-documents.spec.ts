import Docxtemplater from 'docxtemplater'
import PizZip from 'pizzip'

import { componentCodeEn, componentNameEn } from './component-names.en'
import {
	type AccreditationFacts,
	type DiplomaContext,
	durationUk,
	EMPTY_CONTEXT,
	institutionInstrumental,
	monthsBetween,
	programLengthUk,
	specialityGenitive,
	splitSpeciality
} from './diploma-context'
import type { DiplomaContextService } from './diploma-context.service'
import { durationEn } from './diploma-english'
import {
	DiplomaGeneratorService,
	type DiplomaRow
} from './diploma-generator.service'
import {
	DiplomaReadinessService,
	type TemplateTexts
} from './diploma-readiness.service'
import { withLists } from './diploma-required-fields'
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
	learningOutcomesEn: 'LO01. First outcome.\nLO02. Second outcome.',
	occupationsUk: '3121 Технік-програміст;\n3439 Фахівець.',
	occupationsEn: '3121 Software technician;\n3439 Specialist.',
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
		nameEn: `Subject ${index}`,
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
		entryDocumentEn:
			'Certificate of Basic Secondary Education, No. ВС 00000001, ЛІЦЕЙ № 1 М. КОВЕЛЯ, 17.06.2022',
		entryYearEnd: 2022,
		studyDateBegin: new Date(Date.UTC(2022, 8, 1)),
		studyDateEnd: new Date(Date.UTC(2026, 5, 30)),
		qualificationWorkTitleUk: null,
		qualificationWorkTitleEn: null,
		programId: null,
		admissionBasis: null,
		programDurationMonths: null,
		isManual: false,
		hasOwnSheet: false,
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

describe('Вбудовані документи коледжу', () => {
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
			doc.render(withLists(data))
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

	it('диплом двомовний, порожні рядки форми лишаються лінійками', async () => {
		const text = await render('diploma')
		expect(text).toContain('закінчив(ла) у 2026 році')
		expect(text).toContain("122 Комп'ютерні науки")
		expect(text).toContain('122 Computer Sciences')
		expect(text).toContain('Державна служба якості освіти України')
		expect(text).toContain('Додаткова інформація Диплом з відзнакою')
		expect(text).toMatch(/спеціалізація _{5}/)
		expect(text).not.toContain('{')
	})

	it('додаток містить дані плану, акредитації та документа про вступ', async () => {
		const text = await render('addendum')
		for (const value of [
			'180 кредитів ЄКТС, 3 роки 10 місяців',
			"Фаховий молодший бакалавр з комп'ютерних наук",
			'Professional Junior Bachelor in Computer Sciences',
			'180 ECTS credits, 3 years 10 months',
			'Базова загальна середня освіта',
			'РН01. Перший результат.\nРН02. Другий результат.',
			'LO02. Second outcome.',
			'ДК 003:2010:\n3121 Технік-програміст;\n3439 Фахівець.\nПерелік посад',
			'3121 Software technician;',
			'ОК1/',
			'EC1',
			'Subject 1',
			'No. VS 00000001, LYCEUM № 1 M. KOVELIA',
			'issued by The State Service of Education Quality of Ukraine (protocol № 13 dated 08/12/2025), valid until 01/07/2030',
			'Ліцей № 1',
			'серія ДС № 006743 від 10/12/2025, виданий Державною службою якості освіти України (протокол № 13 від 08/12/2025), дійсний до 01/07/2030',
			'01/09/2022-30/06/2026\n3 роки 10 місяців',
			'Коледж-партнер (програма академічної мобільності)',
			'01/02/2025-31/05/2025\n4 місяці',
			'Петро ЗРАЗКОВИЙ',
			'180,0'
		]) {
			expect(text).toContain(value)
		}
		expect(text).not.toContain('{')
	})

	it('містить тексти форми з наказу й результат випускника у п. 4.5', async () => {
		expect(await render('diploma')).toContain(
			'У разі наявності в дипломі будь-яких розбіжностей перевагу має текст українською мовою.'
		)
		const honours = await render('addendum')
		expect(honours).toMatch(
			/Загальна класифікація[\s\S]+?\)\s+Диплом з відзнакою\n/
		)
		expect(honours).toContain(
			'Профільна середня освіта є третім рівнем повної загальної середньої освіти'
		)
		const regular = await render('addendum', row({ isHonors: false }))
		expect(regular).toContain('Диплом без відзнаки')
		expect(regular).toContain('Diploma without honours')

		const { buffer } = await generator(row()).generateOne('d1', 'addendum')
		expect(new PizZip(buffer).file('word/media/nqf-uk.jpg')).not.toBeNull()
	})

	it('порожнє обовʼязкове поле друкується лінійкою, а не зникає', async () => {
		const text = await render(
			'addendum',
			row({ entryDocumentUk: null }),
			EMPTY_CONTEXT
		)
		// Без переліку професій у п. 5.2 лишається лінійка, а не порожній список
		expect(text).not.toContain('Фахівець здатен виконувати')
		expect(text).toMatch(/5\.2\sДоступ[^\n]+\n[\s\S]{0,120}_{20,}/)
		expect(text).toMatch(/6\.2\.2[\s\S]+?\n____________\n/)
		expect(text).toMatch(/6\.2\.3[\s\S]+?\n____________\n/)
	})

	it('вступ не після 9 класу → рівень освіти за карткою', async () => {
		const text = await render('addendum', row(), {
			...context,
			curriculum: {
				...context.curriculum!,
				admissionBasis: 'AFTER_11TH_GRADE'
			}
		})
		expect(text).toContain('Повна загальна (профільна) середня освіта')
		expect(text).not.toContain('Базова загальна середня освіта')
	})
})

describe('DiplomaReadinessService.issuesOf', () => {
	const service = new DiplomaReadinessService(
		null as never,
		null as never,
		generator(row())
	)
	let templates: TemplateTexts
	beforeAll(async () => {
		templates = await service.templateTexts(null)
	})
	const codes = (d: DiplomaRow, ctx = context): string[] =>
		service.issuesOf(d, ctx, templates).map(i => i.code)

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

	it('просить англійські тексти, лише коли шаблон їх друкує', () => {
		const d = row({
			components: [component(1, { nameEn: null, ects: 180 as never })]
		})
		const ctx = {
			...context,
			learningOutcomesEn: null,
			occupationsEn: null
		}
		expect(codes(d, ctx)).toEqual([
			'learningOutcomesEn',
			'componentNamesEn',
			'occupationsEn'
		])
		const ukrainianOnly: TemplateTexts = {
			diploma: '{lastNameUk}',
			addendum: '{lastNameUk}{learningOutcomesUk}{nameUk}'
		}
		expect(service.issuesOf(d, ctx, ukrainianOnly)).toEqual([])
	})

	it('називає випускника, якого немає серед здобувачів', () => {
		const unknown = { ...context, studentFound: false }
		const ungraded = { components: [component(1, { grade: null })] }
		expect(codes(row(ungraded), unknown)).toContain('studentNotFound')
		// Відомість уже внесено або диплом додано вручну — нагадувати нема чого.
		expect(codes(row(), unknown)).not.toContain('studentNotFound')
		expect(
			codes(row({ ...ungraded, isManual: true }), unknown)
		).not.toContain('studentNotFound')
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

	it('місяці навчання рахує з останнім днем включно', () => {
		const date = (y: number, m: number, d: number): Date =>
			new Date(Date.UTC(y, m - 1, d))
		expect(monthsBetween(date(2022, 9, 1), date(2026, 1, 31))).toBe(41)
		expect(monthsBetween(date(2022, 9, 1), date(2026, 6, 30))).toBe(46)
		expect(monthsBetween(date(2022, 9, 1), date(2026, 6, 15))).toBe(45)
		expect(durationEn(13)).toBe('1 year 1 month')
	})

	it.each([
		['Менеджмент', 'менеджменту'],
		["Комп'ютерні науки", "комп'ютерних наук"],
		['Галузеве машинобудування', 'галузевого машинобудування'],
		['Автомобільний транспорт', 'автомобільного транспорту'],
		[
			'Транспортні технології (на автомобільному транспорті)',
			'транспортних технологій (на автомобільному транспорті)'
		],
		['Невідоме щось', null]
	])('спеціальність у родовому відмінку: %s', (name, expected) => {
		expect(specialityGenitive(name)).toBe(expected)
	})

	it('перекладає курсові за назвою дисципліни, невідоме лишає порожнім', () => {
		expect(
			componentNameEn('Курсова робота з дисципліни «Менеджмент»')
		).toBe('Course work in management')
		expect(componentNameEn('Невідома дисципліна')).toBeNull()
		expect(componentCodeEn('ОК 12')).toBe('EC 12')
		expect(componentCodeEn('ВК1')).toBe('SC1')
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
