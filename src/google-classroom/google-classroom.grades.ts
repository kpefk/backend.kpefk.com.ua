import type { AttendanceStatus } from '@prisma/client'

/**
 * Переведення балів Classroom у поточну оцінку журналу.
 *  - 12-бальна (ЗСО): пропорційно максимуму, округлення до цілого, межі 1..12;
 *  - 5-бальна (ОПП): ≥90% → 5, ≥75% → 4, ≥60% → 3, інакше 2.
 * Викладач бачить пропозицію в попередньому перегляді й може її змінити.
 */
export function convertPoints(
	points: number,
	maxPoints: number,
	gradeMax: number
): number {
	const ratio =
		maxPoints > 0 ? Math.min(1, Math.max(0, points / maxPoints)) : 0
	if (gradeMax <= 5) {
		if (ratio >= 0.9) return 5
		if (ratio >= 0.75) return 4
		if (ratio >= 0.6) return 3
		return 2
	}
	return Math.min(gradeMax, Math.max(1, Math.round(ratio * gradeMax)))
}

export type ImportRowIssue =
	/** Робота не оцінена (або оцінку ще не повернено студентові). */
	| 'NOT_GRADED'
	/** Студента курсу немає серед студентів цього заняття в журналі. */
	| 'NOT_IN_JOURNAL'
	/** На занятті ще немає відмітки студента — спершу відмітьте присутність. */
	| 'NO_RECORD'

export interface ImportPreviewRow {
	studentId: string | null
	studentName: string
	email: string | null
	points: number | null
	/** Поточна оцінка в клітинці заняття. */
	currentGrade: number | null
	status: AttendanceStatus | null
	suggestedGrade: number | null
	/** У клітинці вже інша оцінка. */
	conflict: boolean
	issue: ImportRowIssue | null
}

export interface PreviewInput {
	maxPoints: number
	gradeMax: number
	/** Студенти заняття (склад журналу) з корпоративною поштою. */
	roster: ReadonlyArray<{
		studentId: string
		name: string
		email: string | null
	}>
	/** Відмітки на занятті. */
	records: ReadonlyMap<
		string,
		{ status: AttendanceStatus; grade: number | null }
	>
	/** Google userId → пошта. */
	profiles: ReadonlyMap<string, string>
	submissions: ReadonlyArray<{ userId: string; assignedGrade: number | null }>
}

/**
 * Рядки попереднього перегляду: кожен студент заняття плюс студенти курсу,
 * яких у журналі не знайдено (пошти порівнюються без урахування регістру).
 */
export function buildPreviewRows(input: PreviewInput): ImportPreviewRow[] {
	const pointsByEmail = new Map<string, number | null>()
	for (const s of input.submissions) {
		const email = input.profiles.get(s.userId)
		if (email) pointsByEmail.set(email.toLowerCase(), s.assignedGrade)
	}

	const rosterEmails = new Set<string>()
	const rows: ImportPreviewRow[] = input.roster.map(student => {
		const email = student.email?.toLowerCase() ?? null
		if (email) rosterEmails.add(email)
		const points = email ? (pointsByEmail.get(email) ?? null) : null
		const record = input.records.get(student.studentId) ?? null
		const suggested =
			points === null
				? null
				: convertPoints(points, input.maxPoints, input.gradeMax)
		const issue: ImportRowIssue | null =
			points === null
				? 'NOT_GRADED'
				: record === null
					? 'NO_RECORD'
					: null
		return {
			studentId: student.studentId,
			studentName: student.name,
			email,
			points,
			currentGrade: record?.grade ?? null,
			status: record?.status ?? null,
			suggestedGrade: suggested,
			conflict:
				issue === null &&
				record !== null &&
				record.grade !== null &&
				record.grade !== suggested,
			issue
		}
	})

	for (const [email, points] of pointsByEmail) {
		if (rosterEmails.has(email) || points === null) continue
		rows.push({
			studentId: null,
			studentName: email,
			email,
			points,
			currentGrade: null,
			status: null,
			suggestedGrade: null,
			conflict: false,
			issue: 'NOT_IN_JOURNAL'
		})
	}
	return rows
}
