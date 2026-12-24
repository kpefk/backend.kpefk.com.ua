import {
	AlignmentType,
	BorderStyle,
	Document,
	ImageRun,
	type IParagraphOptions,
	type ITableCellOptions,
	Packer,
	PageBreak,
	Paragraph,
	Table,
	TableCell,
	TableLayoutType,
	TableRow,
	TextRun,
	VerticalAlign,
	WidthType
} from 'docx'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { SYSTEM_INFO_UK } from './system-info.uk'

/**
 * Вбудовані .docx-шаблони диплома фахового молодшого бакалавра і додатка до
 * нього за формами, затвердженими наказом МОН від 26.04.2021 № 466 (z0786-21).
 *
 * Шаблон — звичайний docxtemplater-документ з тими самими плейсхолдерами, що й
 * файли, які завантажують працівники, тож його можна вивантажити, підправити у
 * Word і завантажити назад. Застосовується, коли для диплома не призначено
 * власного файла.
 *
 * Диплом — двомовний (вимога наказу), додаток — державною мовою (п. III.1
 * Вимог дозволяє додаток лише українською).
 */
export type OfficialTemplateKind = 'diploma' | 'addendum'

const FONT = 'Times New Roman'
/** Поля сторінки з форми наказу, twips. */
const PAGE = {
	size: { width: 11906, height: 16838 },
	margin: { top: 851, right: 1134, bottom: 1701, left: 1134 }
}
const CONTENT_WIDTH = PAGE.size.width - PAGE.margin.left - PAGE.margin.right

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'auto' }
const NO_BORDERS = {
	top: NO_BORDER,
	bottom: NO_BORDER,
	left: NO_BORDER,
	right: NO_BORDER,
	insideHorizontal: NO_BORDER,
	insideVertical: NO_BORDER
}

interface RunStyle {
	bold?: boolean
	italics?: boolean
	/** Кегль у пунктах. */
	size?: number
}

function p(
	text: string,
	style: RunStyle = {},
	options: IParagraphOptions = {}
): Paragraph {
	return new Paragraph({
		...options,
		children: [
			new TextRun({
				text,
				bold: style.bold,
				italics: style.italics,
				size: style.size ? style.size * 2 : undefined
			})
		]
	})
}

/** Абзаци, що друкуються лише коли `flag` істинний (умовна секція). */
function when(flag: string, ...content: Paragraph[]): Paragraph[] {
	return [p(`{#${flag}}`), ...content, p(`{/${flag}}`)]
}

function cell(
	children: (Paragraph | Table)[],
	width: number,
	options: Partial<ITableCellOptions> = {}
): TableCell {
	return new TableCell({
		...options,
		width: { size: width, type: WidthType.DXA },
		children
	})
}

function table(widths: number[], rows: TableRow[], bordered = false): Table {
	return new Table({
		rows,
		columnWidths: widths,
		layout: TableLayoutType.FIXED,
		width: {
			size: widths.reduce((a, b) => a + b, 0),
			type: WidthType.DXA
		},
		...(bordered ? {} : { borders: NO_BORDERS })
	})
}

function documentOf(children: (Paragraph | Table)[], size: number): Document {
	return new Document({
		styles: {
			default: { document: { run: { font: FONT, size: size * 2 } } }
		},
		sections: [{ properties: { page: PAGE }, children }]
	})
}

// ── Диплом ───────────────────────────────────────────────────────────────────

const CENTER = { alignment: AlignmentType.CENTER } as const

interface DiplomaColumn {
	country: string
	title: [string, string]
	firstName: string
	lastName: string
	graduated: string
	institution: string
	obtained: string
	degreeIntro: string
	degree: string
	speciality: string
	specialization: string
	program: string
	accredited: string
	professional: string
	additional: string
}

const DIPLOMA_UK: DiplomaColumn = {
	country: 'УКРАЇНА',
	title: ['ДИПЛОМ', 'ФАХОВОГО МОЛОДШОГО БАКАЛАВРА'],
	firstName: '{firstNameUk}',
	lastName: '{lastNameUk}',
	graduated: '{graduatedVerb} у {graduateYear} році',
	institution: '{universityNameUk}',
	obtained: '{obtainedVerb} освітню кваліфікацію:',
	degreeIntro: 'освітньо-професійний ступінь фахової передвищої освіти',
	degree: 'фаховий молодший бакалавр',
	speciality: 'спеціальність {specialityFullUk}',
	specialization: 'спеціалізація {specializationUk}',
	program: 'освітньо-професійна програма «{studyProgramNameUk}»',
	accredited: 'акредитована {accreditedByUk}',
	professional: 'Професійна кваліфікація {professionalQualificationUk}',
	additional: 'Диплом з відзнакою'
}

const DIPLOMA_EN: DiplomaColumn = {
	country: 'UKRAINE',
	title: ['DIPLOMA', 'OF PROFESSIONAL JUNIOR BACHELOR'],
	firstName: '{firstNameEn}',
	lastName: '{lastNameEn}',
	graduated: 'in {graduateYear} graduated from',
	institution: '{universityNameEn}',
	obtained: 'obtained educational qualification:',
	degreeIntro:
		'professional pre-higher education educational-professional degree',
	degree: 'Professional Junior Bachelor',
	speciality: 'Specialty {specialityFullEn}',
	specialization: 'Specialization ____________',
	program: 'Educational-professional programme “{studyProgramNameEn}”',
	accredited: 'accredited by {accreditedByEn}',
	professional: 'Professional qualification ____________',
	additional: 'Diploma with Honours'
}

/**
 * Рядок «українською | англійською»: спільна висота рядка тримає відповідні
 * написи навпроти, навіть коли один із перекладів довший.
 */
function bilingualRow(
	uk: Paragraph[],
	en: Paragraph[],
	half: number
): TableRow {
	const margins = { left: 60, right: 60 }
	return new TableRow({
		cantSplit: true,
		children: [cell(uk, half, { margins }), cell(en, half, { margins })]
	})
}

function buildDiploma(): Document {
	const half = CONTENT_WIDTH / 2
	const both = (make: (c: DiplomaColumn) => Paragraph[]): TableRow =>
		bilingualRow(make(DIPLOMA_UK), make(DIPLOMA_EN), half)
	const line = (text: string, style: RunStyle = {}, after = 100): Paragraph =>
		p(text, style, { ...CENTER, spacing: { after } })

	/**
	 * Рядок, який зникає цілком, коли `flag` порожній: секція відкривається в
	 * першій комірці й закривається в останній, тож docxtemplater прибирає весь
	 * рядок таблиці, а не лишає порожнє місце.
	 */
	const optional = (
		flag: string,
		text: (c: DiplomaColumn) => string,
		style: RunStyle = {}
	): TableRow =>
		bilingualRow(
			[line(`{#${flag}}${text(DIPLOMA_UK)}`, style)],
			[line(`${text(DIPLOMA_EN)}{/${flag}}`, style)],
			half
		)

	const body = table(
		[half, half],
		[
			both(c => [line(c.country, { bold: true, size: 14 }, 160)]),
			both(c => [
				line(c.title[0], { bold: true, size: 22 }, 0),
				line(c.title[1], { bold: true, size: 13 }, 120)
			]),
			both(() => [
				line('{documentSeries} № {documentNumber}', { size: 14 }, 200)
			]),
			both(c => [
				line(c.firstName, { bold: true, size: 18 }, 0),
				line(c.lastName, { bold: true, size: 18 }, 160)
			]),
			both(c => [line(c.graduated)]),
			both(c => [line(c.institution, { bold: true }, 160)]),
			both(c => [line(c.obtained)]),
			both(c => [line(c.degreeIntro, {}, 0)]),
			both(c => [line(c.degree, { bold: true, size: 14 }, 160)]),
			both(c => [line(c.speciality)]),
			optional('specializationUk', c => c.specialization),
			optional('studyProgramNameUk', c => c.program),
			optional('accreditedByUk', c => c.accredited),
			optional('professionalQualificationUk', c => c.professional),
			optional('isHonors', c => c.additional, { bold: true, size: 14 })
		]
	)

	const side = Math.round(CONTENT_WIDTH * 0.36)
	const middle = CONTENT_WIDTH - side * 2
	const signature = table(
		[side, middle, side],
		[
			new TableRow({
				cantSplit: true,
				children: [
					cell([p('{bossPost}'), p('{bossPostEn}')], side),
					cell(
						[
							p('____________________', {}, CENTER),
							p('Підпис / Signature', { size: 9 }, CENTER),
							p(
								'М.П. / Seal',
								{ size: 9 },
								{
									...CENTER,
									spacing: { before: 120 }
								}
							)
						],
						middle
					),
					cell(
						[
							p('{bossFio}', { bold: true }),
							p('{bossFioEn}', { bold: true })
						],
						side,
						{ margins: { left: 120 } }
					)
				]
			})
		]
	)

	return documentOf(
		[
			body,
			p('', {}, { spacing: { before: 240 } }),
			signature,
			p(
				'{issueDateUk} / {issueDateEn}',
				{},
				{
					...CENTER,
					spacing: { before: 240 }
				}
			),
			p('(дата видачі / date of issue)', { size: 9 }, CENTER),
			p(
				'У разі наявності в дипломі будь-яких розбіжностей перевагу має текст українською мовою. / In case of any discrepancies in the diploma, the text in Ukrainian shall prevail.',
				{ italics: true, size: 9 },
				{ ...CENTER, spacing: { before: 240 } }
			)
		],
		12
	)
}

// ── Додаток ──────────────────────────────────────────────────────────────────

function sectionTitle(text: string): Paragraph {
	return p(
		text,
		{ bold: true },
		{ keepNext: true, spacing: { before: 240, after: 100 } }
	)
}

/** «Номер і назва пункту» жирним, значення — наступним абзацом. */
function field(label: string, value: string): Paragraph[] {
	return [
		p(label, { bold: true }, { keepNext: true, spacing: { before: 80 } }),
		p(value)
	]
}

function componentsTable(): Table {
	const widths = [1100, CONTENT_WIDTH - 1100 - 1500 - 1700, 1500, 1700]
	const row = (
		cells: string[],
		options: { bold?: boolean; header?: boolean } = {}
	): TableRow =>
		new TableRow({
			cantSplit: true,
			tableHeader: options.header,
			children: cells.map((value, i) =>
				cell(
					[
						p(
							value,
							{ bold: options.bold },
							i === 1 && !options.header ? {} : CENTER
						)
					],
					widths[i],
					{
						verticalAlign: VerticalAlign.CENTER,
						margins: { left: 80, right: 80, top: 20, bottom: 20 }
					}
				)
			)
		})
	return table(
		widths,
		[
			row(['Код', 'Освітній компонент', 'Кредити ЄКТС', 'Оцінка'], {
				bold: true,
				header: true
			}),
			row([
				'{#components}{code}',
				'{nameUk}',
				'{ects}',
				'{gradeUk}{/components}'
			]),
			row(['', 'Загальна кількість кредитів ЄКТС', '{totalEcts}', ''], {
				bold: true
			})
		],
		true
	)
}

/**
 * Рисунок лежить поруч із кодом: у dist його копіює nest-cli (`assets`).
 * Шлях — від кореня проєкту: `__dirname` недоступний в ESM-режимі Jest.
 */
function frameworkImage(): Buffer {
	const relative = join('diploma', 'official', 'assets', 'nqf-uk.jpg')
	const path = ['dist', 'src']
		.map(root => join(process.cwd(), root, relative))
		.find(existsSync)
	if (!path) throw new Error(`Не знайдено рисунок шаблону: ${relative}`)
	return readFileSync(path)
}

function systemInfo(): Paragraph[] {
	return SYSTEM_INFO_UK.map(block => {
		switch (block.kind) {
			case 'heading':
				return p(
					block.text,
					{ bold: true },
					{ keepNext: true, spacing: { before: 120, after: 40 } }
				)
			case 'text':
				return p(
					block.text,
					{},
					{
						alignment: AlignmentType.JUSTIFIED,
						indent: { firstLine: 400 }
					}
				)
			case 'item':
				return p(
					block.text,
					{},
					{
						alignment: AlignmentType.JUSTIFIED,
						indent: { left: 300 }
					}
				)
			case 'qualifications-framework':
				return new Paragraph({
					...CENTER,
					spacing: { before: 120, after: 120 },
					children: [
						new ImageRun({
							type: 'jpg',
							data: frameworkImage(),
							transformation: { width: 520, height: 396 },
							altText: {
								name: 'Національна рамка кваліфікацій України',
								description:
									'Схема відповідності рівнів освіти України рівням НРК, ЄРК та РК ЄПВО'
							}
						})
					]
				})
		}
	})
}

function buildAddendum(): Document {
	const title = (text: string, style: RunStyle, after = 60): Paragraph =>
		p(text, style, { ...CENTER, spacing: { after } })

	return documentOf(
		[
			title('УКРАЇНА', { bold: true, size: 14 }),
			title('{universityNameUk}', { bold: true }, 200),
			title('ДОДАТОК ДО ДИПЛОМА', { bold: true, size: 18 }),
			title(
				'Диплом {documentSeries} № {documentNumber}, дата видачі {issueDateUk}',
				{}
			),
			title(
				'Додаток до диплома № {supplementId}, дата видачі {issueDateUk}',
				{}
			),
			title('(без диплома недійсний)', { italics: true }, 160),

			sectionTitle(
				'1. ІНФОРМАЦІЯ ПРО ОСОБУ, ЯКІЙ ПРИСВОЄНО КВАЛІФІКАЦІЮ'
			),
			...field('1.1 Прізвище', '{lastNameUk}'),
			...field("1.2 Власне ім'я", '{firstNameUk}'),
			...field('1.3 Дата народження (дд/мм/рррр)', '{birthday}'),
			...field('1.4 Код картки фізичної особи в ЄДЕБО', '{personId}'),

			sectionTitle('2. ІНФОРМАЦІЯ ПРО ПРИСВОЄНУ КВАЛІФІКАЦІЮ'),
			...field(
				'2.1 Назва освітньої кваліфікації та присвоєний освітньо-професійний ступінь',
				'{qualificationFullUk}'
			),
			...field(
				'2.1.1 Освітньо-професійний ступінь фахової передвищої освіти',
				'Фаховий молодший бакалавр'
			),
			...field(
				'2.1.2 Спеціальність (код та найменування)',
				'{specialityFullUk}'
			),
			...when(
				'specializationUk',
				...field('2.1.3 Спеціалізація', '{specializationUk}')
			),
			...when(
				'studyProgramNameUk',
				...field(
					'2.1.4 Освітньо-професійна програма',
					'{studyProgramNameUk}'
				)
			),
			...when(
				'professionalQualificationUk',
				...field(
					'2.2 Професійна кваліфікація (у разі присвоєння)',
					'{professionalQualificationUk}'
				)
			),
			...field(
				'2.3 Найменування та статус закладу, який присвоїв кваліфікацію',
				'{institutionStatusUk}'
			),
			...field('2.4 Мова(и) навчання/оцінювання', 'Українська'),

			sectionTitle(
				'3. ІНФОРМАЦІЯ ПРО КВАЛІФІКАЦІЮ І ТРИВАЛІСТЬ ЇЇ ЗДОБУТТЯ'
			),
			...field(
				'3.1 Рівень кваліфікації згідно з Національною рамкою кваліфікацій',
				'5 рівень Національної рамки кваліфікацій України'
			),
			...field(
				'3.2 Офіційна тривалість освітньо-професійної програми в кредитах та/або роках',
				'{programLengthUk}'
			),
			...field('3.3 Вимоги для вступу', '{admissionRequirementsUk}'),

			sectionTitle(
				'4. ІНФОРМАЦІЯ ПРО ЗАВЕРШЕНУ ОСВІТНЬО-ПРОФЕСІЙНУ ПРОГРАМУ ТА ЗДОБУТІ РЕЗУЛЬТАТИ НАВЧАННЯ'
			),
			...field('4.1 Форма здобуття освіти', '{educationFormName}'),
			...field(
				'4.2 Програмні результати навчання',
				'{learningOutcomesUk}'
			),
			p(
				'4.3 Відомості про програму, накопичені індивідуальні кредити та отримані бали/оцінки',
				{ bold: true },
				{ keepNext: true, spacing: { before: 80, after: 80 } }
			),
			componentsTable(),
			...when(
				'qualificationWorkTitleUk',
				p(
					'Тема кваліфікаційної роботи: «{qualificationWorkTitleUk}»',
					{},
					{ spacing: { before: 80 } }
				)
			),
			...field(
				'4.4 Система оцінювання та, за наявності, таблиця розподілу оцінок',
				'Результати навчання з екзаменів, диференційованих заліків, практик, курсових робіт (проєктів) та атестації оцінюються за чотирибальною шкалою: «відмінно», «добре», «задовільно», «незадовільно». Результати заліків оцінюються за шкалою «зараховано», «незараховано».'
			),
			...field(
				'4.5 Загальна класифікація кваліфікації',
				'{#isHonors}Диплом з відзнакою{/isHonors}{^isHonors}Диплом без відзнаки{/isHonors}'
			),

			sectionTitle(
				'5. ІНФОРМАЦІЯ ПРО АКАДЕМІЧНІ ТА ПРОФЕСІЙНІ ПРАВА, ЩО ПЕРЕДБАЧЕНІ ПРИСВОЄНОЮ КВАЛІФІКАЦІЄЮ'
			),
			...field(
				'5.1 Доступ до подальшого навчання',
				'Можливість навчання за програмами початкового рівня (короткого циклу) та першого (бакалаврського) рівня вищої освіти'
			),
			...field(
				'5.2 Доступ до регульованої професії (за наявності)',
				'Не передбачено'
			),

			sectionTitle('6. ДОДАТКОВА ІНФОРМАЦІЯ'),
			p('6.1 Додаткова інформація', { bold: true }, { keepNext: true }),
			p(
				'6.1.1 Найменування всіх закладів фахової передвищої освіти (структурних підрозділів закладів вищої освіти або філій закладів фахової передвищої освіти), у яких здобувалася освітня кваліфікація (у тому числі заклади освіти, в яких здобувач фахової передвищої освіти вивчав окремі дисципліни за програмами академічної мобільності)',
				{ bold: true },
				{ keepNext: true, spacing: { before: 80 } }
			),
			p('{#studyPlaces}'),
			p('{name}'),
			p('{/studyPlaces}'),
			p(
				'6.1.2 Строки навчання в кожному з них',
				{ bold: true },
				{ keepNext: true, spacing: { before: 80 } }
			),
			p('{#studyPlaces}'),
			p('{name}: {period}'),
			p('{/studyPlaces}'),
			p(
				'6.2 Інша інформація',
				{ bold: true },
				{ keepNext: true, spacing: { before: 80 } }
			),
			...field(
				"6.2.1 Контактна інформація закладу фахової передвищої освіти (іншого суб'єкта освітньої діяльності)",
				'{contactsUk}'
			),
			...field(
				'6.2.2 Документ про освіту, що був підставою для вступу (вид документа, серія та реєстраційний номер, найменування закладу освіти, який видав документ, країна видачі, дата видачі). Інформація про визнання іноземного документа про освіту в Україні (у разі вступу на його підставі)',
				'{entryDocumentUk}'
			),
			...field(
				'6.2.3 Інформація про акредитацію освітньо-професійної програми (реєстраційний номер і дата акредитаційного сертифіката / рішення (сертифікатів/рішень), найменування органу (органів) акредитації)',
				'{accreditationText}'
			),
			...field(
				'6.2.4 Інформація про особливі досягнення та відзнаки',
				'{#isHonors}Диплом з відзнакою{/isHonors}{^isHonors}Немає{/isHonors}'
			),
			...field('6.2.5 Інша інформація', 'Немає'),

			sectionTitle('7. ЗАСВІДЧЕННЯ ДОДАТКА ДО ДИПЛОМА'),
			...field('7.1 Дата', '{issueDateUk}'),
			...field('7.2 Підпис', '______________________________'),
			p(
				'7.3 Керівник або уповноважена особа закладу фахової передвищої освіти',
				{ bold: true },
				{ keepNext: true, spacing: { before: 80 } }
			),
			...field('7.3.1 Ініціали, прізвище', '{bossInitialsSurname}'),
			...field(
				"7.3.2 Посада керівника або іншої уповноваженої особи закладу фахової передвищої освіти (іншого суб'єкта освітньої діяльності)",
				'{bossPost}'
			),
			...field('7.4 Офіційна печатка', ''),

			new Paragraph({ children: [new PageBreak()] }),
			sectionTitle('8. ІНФОРМАЦІЯ ПРО СИСТЕМУ ФАХОВОЇ ПЕРЕДВИЩОЇ ОСВІТИ'),
			...systemInfo(),
			p(
				'У разі наявності в додатку до диплома будь-яких розбіжностей перевагу має текст українською мовою.',
				{ italics: true },
				{ spacing: { before: 200 } }
			),
			// Остання сторінка лишається порожньою — місце для апостиля (п. III.3 Вимог).
			p('', {}, { pageBreakBefore: true })
		],
		11
	)
}

const cache = new Map<OfficialTemplateKind, Promise<Buffer>>()

/** .docx вбудованого шаблону з плейсхолдерами; будується один раз на процес. */
export function officialTemplate(kind: OfficialTemplateKind): Promise<Buffer> {
	let built = cache.get(kind)
	if (!built) {
		built = Packer.toBuffer(
			kind === 'diploma' ? buildDiploma() : buildAddendum()
		)
		// Невдалу збірку не кешуємо — інакше помилка лишилась би до рестарту.
		built.catch(() => cache.delete(kind))
		cache.set(kind, built)
	}
	return built
}
