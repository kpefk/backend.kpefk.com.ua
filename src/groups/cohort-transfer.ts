import { GroupChangeReason } from '@prisma/client'

/** Перехід когорти: стара група → група, куди перейшла більшість. */
export interface CohortTransfer {
	fromGroupId: string
	toGroupId: string
}

/** Переміщення студента, з якого виводиться перехід когорти. */
export interface CohortMove {
	fromGroupId: string | null
	toGroupId: string
	reason: GroupChangeReason
}

/**
 * Пари «стара група → нова група» для масових переведень (COURSE_PROMOTION).
 * Ціль — група, куди перейшла найбільша частина переведених студентів.
 */
export function detectCohortTransfers(
	moves: readonly CohortMove[]
): CohortTransfer[] {
	const flows = new Map<string, Map<string, number>>()
	for (const move of moves) {
		if (move.reason !== GroupChangeReason.COURSE_PROMOTION) continue
		if (move.fromGroupId === null || move.fromGroupId === move.toGroupId)
			continue
		const targets = flows.get(move.fromGroupId) ?? new Map<string, number>()
		targets.set(move.toGroupId, (targets.get(move.toGroupId) ?? 0) + 1)
		flows.set(move.fromGroupId, targets)
	}

	const transfers: CohortTransfer[] = []
	for (const [fromGroupId, targets] of flows) {
		let best: string | null = null
		let bestCount = 0
		for (const [toGroupId, count] of targets) {
			if (count > bestCount) {
				best = toGroupId
				bestCount = count
			}
		}
		if (best !== null) transfers.push({ fromGroupId, toGroupId: best })
	}
	return transfers
}

/**
 * Порядок перенесення: група спершу віддає свої атрибути наступному курсу,
 * а вже потім приймає атрибути молодшої когорти (ПІ-21 → ПІ-31 раніше,
 * ніж ПІ-11 → ПІ-21). Ланцюги, що замикаються в цикл, не переносяться.
 */
export function orderCohortTransfers(transfers: readonly CohortTransfer[]): {
	ordered: CohortTransfer[]
	cyclic: CohortTransfer[]
} {
	const bySource = new Map(transfers.map(t => [t.fromGroupId, t] as const))
	const ordered: CohortTransfer[] = []
	const cyclic: CohortTransfer[] = []
	const done = new Set<string>()

	for (const start of transfers) {
		if (done.has(start.fromGroupId)) continue
		// Іти ланцюгом уперед, доки ціль ще щось віддає.
		const chain: CohortTransfer[] = []
		const onChain = new Set<string>()
		let current: CohortTransfer | undefined = start
		let isCycle = false
		while (current && !done.has(current.fromGroupId)) {
			if (onChain.has(current.fromGroupId)) {
				isCycle = true
				break
			}
			onChain.add(current.fromGroupId)
			chain.push(current)
			current = bySource.get(current.toGroupId)
		}
		for (const t of chain) done.add(t.fromGroupId)
		if (isCycle) cyclic.push(...chain)
		else ordered.push(...chain.reverse())
	}
	return { ordered, cyclic }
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
