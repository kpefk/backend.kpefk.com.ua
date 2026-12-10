/** Поля запису, потрібні для текстового рядка «Відомостей про ПК». */
export interface QualificationUpgradeLineInput {
	organizationName: string | null
	documentType: string | null
	certificateNumber: string | null
	courseName: string
	endDate: Date
	hours: number
	ectsCredits: number | null
}

/** 1 кредит · 2 кредити · 5 кредитів · 1,5 кредиту */
export function creditsWord(credits: number): string {
	if (!Number.isInteger(credits)) return 'кредиту'
	const mod10 = credits % 10
	const mod100 = credits % 100
	if (mod10 === 1 && mod100 !== 11) return 'кредит'
	if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14))
		return 'кредити'
	return 'кредитів'
}

function formatNumberUk(value: number): string {
	return String(Math.round(value * 100) / 100).replace('.', ',')
}

/** Дата видачі зберігається як північ UTC дня з форми — читаємо в UTC. */
function formatDateUk(date: Date): string {
	const dd = String(date.getUTCDate()).padStart(2, '0')
	const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
	return `${dd}.${mm}.${date.getUTCFullYear()}`
}

/**
 * Рядок у форматі відомостей про підвищення кваліфікації — так його бачать
 * у картці й так він дописується в CoursesInfo ЄДЕБО:
 *
 * «ТОВ «Академія цифрового розвитку» - Сертифікат №AIAFEC3-7406 -
 *  «Академія ШІ для освітян 3.0 від Google» - 16.11.2026 · 45 год./1,5 кредиту (ЄКТС)»
 */
export function formatQualificationUpgradeLine(
	u: QualificationUpgradeLineInput
): string {
	const doc = [
		u.documentType?.trim() || null,
		u.certificateNumber?.trim() ? `№${u.certificateNumber.trim()}` : null
	]
		.filter((p): p is string => p !== null)
		.join(' ')
	const topic = `«${u.courseName.trim().replace(/^[«"]+|[»"]+$/g, '')}»`
	const volume =
		u.ectsCredits !== null
			? `${u.hours} год./${formatNumberUk(u.ectsCredits)} ${creditsWord(u.ectsCredits)} (ЄКТС)`
			: `${u.hours} год.`

	return [u.organizationName?.trim() || null, doc || null, topic]
		.filter((p): p is string => p !== null)
		.concat(`${formatDateUk(u.endDate)} · ${volume}`)
		.join(' - ')
}

function normalizeSpaces(text: string): string {
	return text.replace(/\s+/g, ' ').trim()
}

/** Дописує рядок у CoursesInfo (новий рядок), якщо його там ще немає. */
export function appendCoursesInfoLine(
	coursesInfo: string | null,
	line: string
): string {
	const current = (coursesInfo ?? '').trim()
	if (!current) return line
	if (normalizeSpaces(current).includes(normalizeSpaces(line))) return current
	return `${current}\n${line}`
}

/**
 * Вирізає з CoursesInfo рядки, які вже є в системі як ручні записи
 * (дописані з MyKPEFK), — щоб синк не продублював їх як EDEBO_PARSED.
 */
export function stripCoursesInfoLines(
	coursesInfo: string | null,
	lines: readonly string[]
): string | null {
	if (!coursesInfo) return coursesInfo
	let text = normalizeSpaces(coursesInfo)
	for (const line of lines) {
		text = text.split(normalizeSpaces(line)).join(' ')
	}
	text = normalizeSpaces(text)
	return text || null
}
