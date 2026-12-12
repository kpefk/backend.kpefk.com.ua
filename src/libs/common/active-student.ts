import type { Prisma } from '@prisma/client'

import { EDBO_LEFT_STATUSES } from './edbo-education-status'

/**
 * Where-фільтр «активного» студента: не відрахований, не в академвідпустці,
 * термін навчання ще не завершено (або не вказано). Спільний для модулів
 * відвідуваності та підгруп — щоб журнал не показував вибулих студентів.
 */
export function activeStudentWhere(): Prisma.StudentWhereInput {
	return {
		expelEducationTypeName: null,
		academicLeaveTypeName: null,
		OR: [
			{ educationDateEnd: null },
			{ educationDateEnd: { gte: new Date() } }
		]
	}
}

/**
 * Where-фільтр контингенту групи: не відрахований і не завершив навчання
 * (академвідпустка лишає здобувача в групі). Після звірки вибулих зі sync
 * картка вибулого має статус 110/100/101 і причину відрахування.
 */
export function contingentStudentWhere(): Prisma.StudentWhereInput {
	return {
		expelEducationTypeName: null,
		historyTypeId: { notIn: [...EDBO_LEFT_STATUSES] },
		OR: [
			{ educationDateEnd: null },
			{ educationDateEnd: { gte: new Date() } }
		]
	}
}
