import { LessonType, WeekParity } from '@prisma/client'
import { z } from 'zod'

/**
 * Серіалізація знімка розкладу перед генерацією (Фаза 2).
 *
 * Заняття лежать у JSON-колонці, тож при читанні їх треба розбирати, а не
 * кастувати: колонку міг записати старіший код або її могли правити руками.
 */

const snapshotEntrySchema = z.object({
	dayOfWeek: z.number().int(),
	slotNumber: z.number().int(),
	weekParity: z.enum(WeekParity),
	lessonType: z.enum(LessonType),
	subgroupNumber: z.number().int().nullable(),
	curriculumComponentTermId: z.string(),
	teacherId: z.string().nullable(),
	classroomId: z.string().nullable(),
	onlineUrl: z.string().nullable(),
	isLocked: z.boolean(),
	// Межі суботньої пари (ISO). Знімки, записані до появи суботи, полів не мають.
	dateFrom: z
		.string()
		.nullish()
		.transform(v => v ?? null),
	dateTo: z
		.string()
		.nullish()
		.transform(v => v ?? null)
})

const snapshotEntriesSchema = z.array(snapshotEntrySchema)

export type SnapshotEntry = z.infer<typeof snapshotEntrySchema>

function toIso(value: Date | string | null | undefined): string | null {
	if (value == null) return null
	return value instanceof Date ? value.toISOString() : value
}

/** Зводить заняття розкладу до payload, який кладемо в JSON-колонку. */
export function toSnapshotEntries(
	entries: readonly (Omit<SnapshotEntry, 'dateFrom' | 'dateTo'> & {
		dateFrom?: Date | string | null
		dateTo?: Date | string | null
	})[]
): SnapshotEntry[] {
	return entries.map(e => ({
		dayOfWeek: e.dayOfWeek,
		slotNumber: e.slotNumber,
		weekParity: e.weekParity,
		lessonType: e.lessonType,
		subgroupNumber: e.subgroupNumber,
		curriculumComponentTermId: e.curriculumComponentTermId,
		teacherId: e.teacherId,
		classroomId: e.classroomId,
		onlineUrl: e.onlineUrl,
		isLocked: e.isLocked,
		dateFrom: toIso(e.dateFrom),
		dateTo: toIso(e.dateTo)
	}))
}

/**
 * Розбирає JSON-колонку знімка. Невалідні елементи відкидаємо поштучно —
 * один зіпсований запис не має робити весь відкат неможливим.
 *
 * @returns заняття та кількість відкинутих через невалідну структуру
 */
export function parseSnapshotEntries(value: unknown): {
	entries: SnapshotEntry[]
	malformed: number
} {
	if (!Array.isArray(value)) {
		const parsed = snapshotEntriesSchema.safeParse(value)
		return parsed.success
			? { entries: parsed.data, malformed: 0 }
			: { entries: [], malformed: 0 }
	}

	const entries: SnapshotEntry[] = []
	let malformed = 0
	for (const item of value) {
		const parsed = snapshotEntrySchema.safeParse(item)
		if (parsed.success) entries.push(parsed.data)
		else malformed++
	}
	return { entries, malformed }
}

/** Результат звіряння знімка з поточним станом довідників. */
export interface SnapshotReconciliation {
	/** Заняття, готові до відновлення (з уже знеструмленими мертвими посиланнями). */
	entries: SnapshotEntry[]
	/** Пропущені — їхньої дисципліни більше немає в навчальному плані. */
	skippedMissingSubject: number
	/** Скільки занять втратили викладача, якого вже немає. */
	clearedTeachers: number
	/** Скільки занять втратили аудиторію, якої вже немає. */
	clearedClassrooms: number
}

/**
 * Прибирає з знімка посилання на сутності, яких уже немає в БД.
 *
 * Дисципліна обов'язкова (`curriculumComponentTermId` не nullable), тож заняття
 * зниклої дисципліни доводиться пропускати. Викладача й аудиторію можна обнулити.
 */
export function reconcileSnapshot(
	entries: readonly SnapshotEntry[],
	existing: {
		componentTermIds: ReadonlySet<string>
		teacherIds: ReadonlySet<string>
		classroomIds: ReadonlySet<string>
	}
): SnapshotReconciliation {
	const result: SnapshotEntry[] = []
	let skippedMissingSubject = 0
	let clearedTeachers = 0
	let clearedClassrooms = 0

	for (const entry of entries) {
		if (!existing.componentTermIds.has(entry.curriculumComponentTermId)) {
			skippedMissingSubject++
			continue
		}

		let teacherId = entry.teacherId
		if (teacherId !== null && !existing.teacherIds.has(teacherId)) {
			teacherId = null
			clearedTeachers++
		}

		let classroomId = entry.classroomId
		if (classroomId !== null && !existing.classroomIds.has(classroomId)) {
			classroomId = null
			clearedClassrooms++
		}

		result.push({ ...entry, teacherId, classroomId })
	}

	return {
		entries: result,
		skippedMissingSubject,
		clearedTeachers,
		clearedClassrooms
	}
}

/** Людські попередження за результатом звіряння (порожній масив = все чисто). */
export function reconciliationWarnings(
	r: SnapshotReconciliation,
	malformed: number
): string[] {
	const warnings: string[] = []
	if (r.skippedMissingSubject > 0) {
		warnings.push(
			`Пропущено занять, дисципліни яких уже немає в навчальному плані: ` +
				`${r.skippedMissingSubject}.`
		)
	}
	if (r.clearedTeachers > 0) {
		warnings.push(
			`Знято викладача (більше не існує) у заняттях: ${r.clearedTeachers}.`
		)
	}
	if (r.clearedClassrooms > 0) {
		warnings.push(
			`Знято аудиторію (більше не існує) у заняттях: ${r.clearedClassrooms}.`
		)
	}
	if (malformed > 0) {
		warnings.push(`Пропущено пошкоджених записів знімка: ${malformed}.`)
	}
	return warnings
}
