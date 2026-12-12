import type { Prisma } from '@prisma/client'

/**
 * Куди перейшла когорта навчального плану.
 *
 * У ЄДЕБО переведення на курс і зміна групи — дві окремі дії над довільною
 * вибіркою карток («Перевести на курс», «Встановити групу»). Тому когорта може
 * переходити частинами за кілька синхронізацій, а молодший курс — потрапити
 * в нову групу раніше, ніж звідти пішов старший. Рішення приймається за
 * станом, а не за подією однієї синхронізації.
 *
 * @param inGroup — скільки студентів когорти досі в групі плану
 * @param movedTo — скільки студентів когорти, що вийшли з цієї групи, зараз
 *   у кожній іншій групі
 * @returns група, куди перейшла більшість когорти, або null
 */
export function decideCohortTarget(
	inGroup: number,
	movedTo: ReadonlyMap<string, number>
): string | null {
	let best: string | null = null
	let bestCount = 0
	let moved = 0
	for (const [groupId, count] of movedTo) {
		moved += count
		if (count > bestCount) {
			best = groupId
			bestCount = count
		}
	}
	if (best === null) return null
	const total = inGroup + moved
	// Більшість когорти — в одній новій групі, і там її більше, ніж лишилось.
	return bestCount > inGroup && bestCount * 2 > total ? best : null
}

/**
 * Перший навчальний рік, який когорта проводить у новій групі. Переведення
 * в ЄДЕБО роблять наприкінці літа або на початку вересня, тому з липня
 * це вже наступний рік.
 */
export function promotionAcademicYear(date: Date): string {
	const y = date.getUTCFullYear()
	return date.getUTCMonth() >= 6 ? `${y}-${y + 1}` : `${y - 1}-${y}`
}

/**
 * Студенти когорти з роком вступу `entryYear` — за роком `educationDateBegin`.
 *
 * `licenseYear` для цього НЕ годиться: це рік ліцензійного обсягу, а не рік
 * вступу (на реальних даних — 2027 у студента, що вступив у 2024).
 */
export function cohortEntryYearWhere(
	entryYear: number
): Prisma.StudentWhereInput {
	return {
		educationDateBegin: {
			gte: new Date(Date.UTC(entryYear, 0, 1)),
			lt: new Date(Date.UTC(entryYear + 1, 0, 1))
		}
	}
}
