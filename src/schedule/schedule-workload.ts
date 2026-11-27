import type { LessonType, Prisma } from '@prisma/client'

import { HOURS_PER_LESSON } from './schedule.constants'

/**
 * Норма занять із РНП — скільки пар кожної (дисципліна × вид заняття) треба
 * поставити в 2-тижневий цикл.
 *
 * Спільне ядро генератора й індикатора прогресу (Фаза 5): якби кожен рахував
 * своєю формулою, пул нерозставлених пар розійшовся б із тим, що реально
 * ставить генератор.
 */

/** Поле годин у робочому терміні → вид заняття + (опційно) поле тижневих годин. */
export const TYPE_HOUR_FIELDS = [
	{
		lessonType: 'LECTURE',
		hoursField: 'lectureHours',
		weeklyField: 'weeklyLectureHours'
	},
	{
		lessonType: 'PRACTICE',
		hoursField: 'practicalHours',
		weeklyField: 'weeklyPracticalHours'
	},
	{ lessonType: 'LAB', hoursField: 'labHours', weeklyField: null },
	{ lessonType: 'SEMINAR', hoursField: 'seminarHours', weeklyField: null },
	{
		lessonType: 'CONSULTATION',
		hoursField: 'consultationHours',
		weeklyField: null
	}
] as const satisfies readonly {
	lessonType: LessonType
	hoursField: keyof WorkloadTerm
	weeklyField: keyof WorkloadTerm | null
}[]

/** Мінімум полів робочого терміна РНП, потрібний для розрахунку норми. */
export interface WorkloadTerm {
	componentTermId: string
	componentCode: string | null
	subjectName: string
	subgroupCount: number

	lectureHours: number
	practicalHours: number
	labHours: number
	seminarHours: number
	consultationHours: number

	weeklyLectureHours: Prisma.Decimal | null
	weeklyPracticalHours: Prisma.Decimal | null
}

/** Норма пар для однієї (дисципліна × вид заняття). */
export interface LessonDemand {
	componentTermId: string
	componentCode: string | null
	subjectName: string
	lessonType: LessonType
	/** Кількість підгруп (1 = без поділу). */
	subgroupCount: number
	/** Скільки пар 2-тижневого циклу треба поставити. */
	requiredPairs: number
}

/**
 * Кількість пар у 2-тижневому циклі.
 *
 * Якщо в РНП задано тижневі години — беремо їх напряму (це вже «пар на тиждень»,
 * а цикл — два тижні). Інакше розкидаємо семестрові години по тижнях навчання.
 */
export function pairsPerCycle(
	weeklyHours: number | null,
	semesterHours: number,
	weeks: number
): number {
	if (weeklyHours && weeklyHours > 0)
		return Math.max(1, Math.round(weeklyHours))
	if (semesterHours <= 0) return 0
	const totalPairs = Math.ceil(semesterHours / HOURS_PER_LESSON)
	const perWeek = totalPairs / Math.max(1, weeks)
	return Math.max(1, Math.round(perWeek * 2))
}

/** Норма по всіх дисциплінах семестру. Види занять із 0 годин пропускаються. */
export function buildLessonDemand(
	terms: readonly WorkloadTerm[],
	teachingWeeks: number
): LessonDemand[] {
	const demand: LessonDemand[] = []

	for (const term of terms) {
		const subgroupCount = term.subgroupCount >= 2 ? term.subgroupCount : 1

		for (const {
			lessonType,
			hoursField,
			weeklyField
		} of TYPE_HOUR_FIELDS) {
			const hours = term[hoursField] ?? 0
			if (hours <= 0) continue

			const weeklyRaw = weeklyField ? term[weeklyField] : null
			const weekly = weeklyRaw === null ? null : Number(weeklyRaw)

			const requiredPairs = pairsPerCycle(weekly, hours, teachingWeeks)
			if (requiredPairs <= 0) continue

			demand.push({
				componentTermId: term.componentTermId,
				componentCode: term.componentCode,
				subjectName: term.subjectName,
				lessonType,
				subgroupCount,
				requiredPairs
			})
		}
	}

	return demand
}
