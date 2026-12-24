import type { DiplomaComponentType, DiplomaGrade } from '@prisma/client'

import { HONORS_EXCELLENT_RATIO } from './diploma.constants'

/**
 * §4.5: диплом з відзнакою — ≥75% «Відмінно» серед оцінюваних ОК (за шкалою),
 * без «Задовільно», а підсумкова атестація — «Відмінно».
 * «Зараховано» (PASSED) у відсотку не враховується.
 */
export function computeHonors(
	components: readonly {
		type: DiplomaComponentType
		grade: DiplomaGrade | null
	}[]
): boolean {
	const scaled = components.filter(
		c => c.grade !== null && c.grade !== 'PASSED'
	)
	if (scaled.length === 0) return false
	if (scaled.some(c => c.grade === 'SATISFACTORY')) return false

	const excellent = scaled.filter(c => c.grade === 'EXCELLENT').length
	if (excellent / scaled.length < HONORS_EXCELLENT_RATIO) return false

	return !components.some(
		c =>
			c.type === 'ATTESTATION' &&
			c.grade !== null &&
			c.grade !== 'EXCELLENT'
	)
}
