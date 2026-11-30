import * as XLSX from 'xlsx'

import { ParsedTariffRow, ParsedTariffSheet } from './teacher-load-import.types'

/**
 * Парсер аркуша «Тарифікаційний список» з тарифікаційного .xlsx.
 *
 * Шапка аркуша має фіксовані текстові заголовки колонок («ОК», «Номер групи»,
 * «Форма навчання» тощо), але САМ індекс колонки шукаємо динамічно (як і в
 * curriculum-xls.parser) — бо порядок/наявність колонок може «попливти» між
 * тарифікаціями різних років.
 *
 * Нетривіальна особливість шаблону: розбивка «Номер групи» на окремі коди
 * (для рядків з кількома паралельними групами, напр. «271, 272») винесена не
 * одразу після самої колонки «Номер групи», а через одну колонку — після
 * «К-сть студентів в групі». Тобто колонки з окремими кодами груп — це
 * groupsColIdx+2, +3, +4 (до 3 паралельних груп в одному рядку тарифікації).
 */

type Matrix = string[][]

const norm = (v: unknown): string => {
	if (typeof v === 'string') return v.replace(/\s+/g, ' ').trim()
	if (typeof v === 'number' || typeof v === 'boolean') return String(v)
	return ''
}

/** Латинські літери, що візуально збігаються з кириличними в кодах груп («OO-11», «AT-11»). */
const LATIN_LOOKALIKES: Record<string, string> = {
	A: 'А',
	B: 'В',
	C: 'С',
	E: 'Е',
	H: 'Н',
	I: 'І',
	K: 'К',
	M: 'М',
	O: 'О',
	P: 'Р',
	T: 'Т',
	X: 'Х'
}

/**
 * Залишає лише буквено-цифрові символи у верхньому регістрі; латиницю, схожу
 * на кирилицю, замінює кирилицею — щоб «OO-11» з Excel збігся з «ОО-11» у БД.
 */
function normalizeGroupToken(raw: string): string {
	return raw
		.toUpperCase()
		.replace(/[ABCEHIKMOPTX]/g, ch => LATIN_LOOKALIKES[ch] ?? ch)
		.replace(/[^0-9A-ZА-ЯІЇЄҐ]/g, '')
		.trim()
}

/** Шукає індекс колонки за предикатом тексту заголовка; null якщо не знайдено. */
function findColumn(
	headerRow: string[],
	predicate: (cell: string) => boolean
): number | null {
	for (let i = 0; i < headerRow.length; i++) {
		if (predicate(norm(headerRow[i]))) return i
	}
	return null
}

/**
 * Розбирає сирий текст ПІБ на прізвище/ім'я/по батькові. Комірка містить ще
 * посаду в дужках і подекуди дату («… (Викладач, спеціаліст) 03.09.2026»);
 * norm() уже злив перенос рядка в пробіл, тож відсікаємо все від першої дужки.
 */
function parseTeacherName(raw: string): {
	lastName: string | null
	firstName: string | null
	middleName: string | null
} {
	const namePart = raw.split(/[(\n]/)[0]?.trim() ?? ''
	const tokens = namePart.split(/\s+/).filter(Boolean)
	if (tokens.length < 2)
		return { lastName: null, firstName: null, middleName: null }
	return {
		lastName: tokens[0],
		firstName: tokens[1],
		middleName: tokens[2] ?? null
	}
}

/** Навчальний рік із заголовка («…— 2026/2027 навчальний рік» → "2026-2027"). */
function parseAcademicYear(rows: Matrix): string | null {
	for (const row of rows.slice(0, 4)) {
		const text = row.map(norm).join(' ')
		const match = text.match(/(\d{4})\s*\/\s*(\d{4})/)
		if (match) return `${match[1]}-${match[2]}`
	}
	return null
}

/** Рядок-заголовок категорії персоналу, напр. «І. Штатний персонал…» — не рядок даних. */
function isSectionHeaderRow(serialCell: string, subjectCell: string): boolean {
	return serialCell !== '' && !/^\d+$/.test(serialCell) && subjectCell === ''
}

/** Підсумковий рядок «Загальна кількість годин:» на завершення блоку викладача. */
function isSubtotalRow(serialCell: string): boolean {
	return serialCell.startsWith('Загальна кількість')
}

/** Головна точка входу: парсить .xlsx-буфер тарифікації у плоский список рядків. */
export function parseTariffWorkbook(buffer: Buffer): ParsedTariffSheet {
	const warnings: string[] = []
	const wb = XLSX.read(buffer, { type: 'buffer' })

	const sheetName =
		wb.SheetNames.find(n =>
			norm(n).toLowerCase().includes('тарифікаційний')
		) ?? wb.SheetNames[0]
	const sheet = sheetName ? wb.Sheets[sheetName] : undefined
	if (!sheet) {
		warnings.push('Не знайдено аркуш «Тарифікаційний список».')
		return { academicYear: null, rows: [], warnings }
	}

	const rows = XLSX.utils.sheet_to_json<string[]>(sheet, {
		header: 1,
		raw: false,
		defval: ''
	})

	const academicYear = parseAcademicYear(rows)

	const headerRowIdx = rows.findIndex(r =>
		r.some(c => norm(c).includes('Прізвище'))
	)
	if (headerRowIdx === -1) {
		warnings.push("Не знайдено рядок заголовків («Прізвище, ім'я…»).")
		return { academicYear, rows: [], warnings }
	}
	const headerRow = rows[headerRowIdx]

	const serialColIdx = findColumn(headerRow, c => c.startsWith('№')) ?? 0
	const teacherColIdx = findColumn(headerRow, c => c.includes('Прізвище'))
	const subjectColIdx = findColumn(headerRow, c => c === 'ОК')
	const groupsColIdx = findColumn(headerRow, c => c.includes('Номер групи'))
	const studyFormColIdx = findColumn(headerRow, c =>
		c.includes('Форма навчання')
	)
	const auditoryColIdx = findColumn(headerRow, c => c === 'Аудиторні')
	const practicalColIdx = findColumn(headerRow, c =>
		c.startsWith('Практичні')
	)
	const labColIdx = findColumn(headerRow, c => c.startsWith('Лабораторні'))
	const totalColIdx = findColumn(headerRow, c => c.startsWith('Всього'))
	const courseWorkConsultationColIdx = findColumn(headerRow, c =>
		c.startsWith('КР (консульт')
	)
	const courseWorkCheckColIdx = findColumn(headerRow, c =>
		c.startsWith('КР (перевір')
	)
	const hoursAt = (row: string[], idx: number | null): number => {
		if (idx === null) return 0
		const value = Number.parseFloat(norm(row[idx]).replace(',', '.'))
		return Number.isFinite(value) ? value : 0
	}

	if (
		teacherColIdx === null ||
		subjectColIdx === null ||
		groupsColIdx === null
	) {
		warnings.push(
			"Не знайдено одну з обов'язкових колонок (ПІБ / ОК / Номер групи)."
		)
		return { academicYear, rows: [], warnings }
	}

	const groupTokenCols = [
		groupsColIdx + 2,
		groupsColIdx + 3,
		groupsColIdx + 4
	]

	const parsedRows: ParsedTariffRow[] = []
	let currentTeacherRaw = ''

	for (let i = headerRowIdx + 1; i < rows.length; i++) {
		const row = rows[i]
		if (!row || row.every(c => norm(c) === '')) continue // повністю порожній рядок

		const serialCell = norm(row[serialColIdx])
		const subjectCell = norm(row[subjectColIdx])
		const teacherCell = norm(row[teacherColIdx])
		const groupsCell = norm(row[groupsColIdx])

		if (isSubtotalRow(serialCell)) continue
		if (isSectionHeaderRow(serialCell, subjectCell)) continue

		if (/^\d+$/.test(serialCell) && teacherCell !== '') {
			currentTeacherRaw = teacherCell
		}

		// Рядок без ОК/групи — не навантаження конкретного компонента (напр. порожній роздільник).
		if (subjectCell === '' || groupsCell === '') continue

		if (currentTeacherRaw === '') {
			warnings.push(
				`Рядок ${i + 1}: не визначено викладача (немає попереднього ПІБ у блоці).`
			)
			continue
		}

		let groupTokens = groupTokenCols
			.map(idx => norm(row[idx]))
			.filter(v => v !== '')
			.map(normalizeGroupToken)
			.filter(v => v !== '')

		if (groupTokens.length === 0) {
			// Фолбек: деякі рядки можуть не мати розбитих колонок — розбираємо «271, 272» самі.
			groupTokens = groupsCell
				.split(/[,/]/)
				.map(normalizeGroupToken)
				.filter(v => v !== '')
		}

		const studyFormRaw =
			studyFormColIdx !== null ? norm(row[studyFormColIdx]) : ''

		parsedRows.push({
			sourceRow: i + 1,
			rawTeacherName: currentTeacherRaw,
			...parseTeacherName(currentTeacherRaw),
			subjectName: subjectCell,
			groupTokens,
			studyForm: studyFormRaw !== '' ? studyFormRaw : null,
			hours: {
				auditory: hoursAt(row, auditoryColIdx),
				practical: hoursAt(row, practicalColIdx),
				lab: hoursAt(row, labColIdx),
				courseWorkConsultation: hoursAt(
					row,
					courseWorkConsultationColIdx
				),
				courseWorkCheck: hoursAt(row, courseWorkCheckColIdx),
				total: hoursAt(row, totalColIdx)
			}
		})
	}

	return { academicYear, rows: parsedRows, warnings }
}

export { normalizeGroupToken }
