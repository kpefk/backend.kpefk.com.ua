import {
	ComponentType,
	CurriculumComponentType,
	CurriculumSectionType,
	type PrismaClient
} from '@prisma/client'

/** Компонент плану з розбивкою годин, з якої заповнюються рядки РНП. */
export interface PrefillComponent {
	componentType: ComponentType
	componentKind: CurriculumComponentType
	isRecognizedAtPlanLevel: boolean
	lectureHours: number | null
	practicalHours: number | null
	seminarHours: number | null
	labHours: number | null
	selfStudyHours: number | null
	section: { sectionType: CurriculumSectionType }
}

/** Семестровий терм компонента: його частка в загальному обсязі. */
export interface PrefillTerm {
	id: string
	semesterNumber: number
	hours: number
}

/** Години рядка РНП, які можна заповнити з плану. */
export interface PrefilledHours {
	lectureHours: number
	practicalHours: number
	seminarHours: number
	labHours: number
	independentHours: number
}

export const ZERO_HOURS: PrefilledHours = {
	lectureHours: 0,
	practicalHours: 0,
	seminarHours: 0,
	labHours: 0,
	independentHours: 0
}

/** Типи, що не мають розбивки на види занять: практика (у тижнях) і атестація. */
const NON_CLASS_TYPES: ReadonlySet<ComponentType> = new Set([
	ComponentType.PRACTICE,
	ComponentType.DIPLOMA_PROJECT,
	ComponentType.QUALIFICATION_WORK_DEFENSE,
	ComponentType.QUALIFICATION_EXAM,
	ComponentType.STATE_EXAM
])

const NON_CLASS_KINDS: ReadonlySet<CurriculumComponentType> = new Set([
	CurriculumComponentType.PRACTICE,
	CurriculumComponentType.ATTESTATION
])

const NON_CLASS_SECTIONS: ReadonlySet<CurriculumSectionType> = new Set([
	CurriculumSectionType.PRACTICE,
	CurriculumSectionType.ATTESTATION
])

function hasClassBreakdown(component: PrefillComponent): boolean {
	if (component.isRecognizedAtPlanLevel) return false
	if (NON_CLASS_TYPES.has(component.componentType)) return false
	if (NON_CLASS_KINDS.has(component.componentKind)) return false
	if (NON_CLASS_SECTIONS.has(component.section.sectionType)) return false
	return true
}

/**
 * Ділить ціле `total` пропорційно `weights` методом найбільших залишків:
 * частини цілі й у сумі дають рівно `total`. Нульові ваги всюди → поділ порівну.
 */
export function splitProportionally(
	total: number,
	weights: readonly number[]
): number[] {
	if (weights.length === 0) return []
	if (total <= 0) return weights.map(() => 0)
	const sum = weights.reduce((acc, w) => acc + Math.max(0, w), 0)
	const effective =
		sum > 0 ? weights.map(w => Math.max(0, w)) : weights.map(() => 1)
	const effectiveSum = sum > 0 ? sum : weights.length

	const exact = effective.map(w => (total * w) / effectiveSum)
	const parts = exact.map(Math.floor)
	let remainder = total - parts.reduce((acc, p) => acc + p, 0)

	// Залишок — тим, у кого найбільша дробова частина; при рівності — раніший індекс.
	const order = exact
		.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
		.filter(({ index }) => effective[index] > 0)
		.sort((a, b) => b.fraction - a.fraction || a.index - b.index)
	for (const { index } of order) {
		if (remainder <= 0) break
		parts[index] += 1
		remainder -= 1
	}
	return parts
}

/**
 * Розподіляє розбивку годин компонента (лекції, практичні, семінари,
 * лабораторні, самостійна) між його семестровими термами пропорційно
 * годинам терму. Сума по всіх термах дорівнює значенню в плані.
 *
 * Практика й атестація розбивки не мають — для них усі нулі.
 * `terms` — УСІ терми компонента (не лише семестри поточного РНП),
 * інакше частка семестру була б завищена.
 */
export function prefillComponentTerms(
	component: PrefillComponent,
	terms: readonly PrefillTerm[]
): Map<string, PrefilledHours> {
	const result = new Map<string, PrefilledHours>()
	const ordered = [...terms].sort(
		(a, b) => a.semesterNumber - b.semesterNumber
	)
	if (!hasClassBreakdown(component)) {
		for (const term of ordered) result.set(term.id, { ...ZERO_HOURS })
		return result
	}

	const weights = ordered.map(t => t.hours)
	const split = (value: number | null): number[] =>
		splitProportionally(value ?? 0, weights)
	const lecture = split(component.lectureHours)
	const practical = split(component.practicalHours)
	const seminar = split(component.seminarHours)
	const lab = split(component.labHours)
	const independent = split(component.selfStudyHours)

	ordered.forEach((term, i) => {
		result.set(term.id, {
			lectureHours: lecture[i],
			practicalHours: practical[i],
			seminarHours: seminar[i],
			labHours: lab[i],
			independentHours: independent[i]
		})
	})
	return result
}

/** Мінімальний клієнт Prisma, потрібний для підрахунку (PrismaService або tx). */
type PrefillClient = Pick<PrismaClient, 'curriculumComponentTerm'>

/**
 * Обчислює стартові години для рядків РНП за ID канонічних термів.
 * Частка семестру рахується серед термів компонента, що належать цьому РНП
 * або базовій версії плану (терми, додані ІНШИМИ РНП, не враховуються).
 */
export async function computeTermHoursPrefill(
	prisma: PrefillClient,
	workingCurriculumId: string,
	termIds: readonly string[]
): Promise<Map<string, PrefilledHours>> {
	if (termIds.length === 0) return new Map()
	const targets = await prisma.curriculumComponentTerm.findMany({
		where: { id: { in: [...termIds] } },
		select: { componentId: true }
	})
	const componentIds = [...new Set(targets.map(t => t.componentId))]

	const siblings = await prisma.curriculumComponentTerm.findMany({
		where: {
			componentId: { in: componentIds },
			OR: [
				{ addedByWorkingCurriculumId: null },
				{ addedByWorkingCurriculumId: workingCurriculumId }
			]
		},
		select: {
			id: true,
			semesterNumber: true,
			hours: true,
			componentId: true,
			component: {
				select: {
					componentType: true,
					componentKind: true,
					isRecognizedAtPlanLevel: true,
					lectureHours: true,
					practicalHours: true,
					seminarHours: true,
					labHours: true,
					selfStudyHours: true,
					section: { select: { sectionType: true } }
				}
			}
		}
	})

	const byComponent = new Map<string, typeof siblings>()
	for (const term of siblings) {
		const list = byComponent.get(term.componentId) ?? []
		list.push(term)
		byComponent.set(term.componentId, list)
	}

	const result = new Map<string, PrefilledHours>()
	for (const terms of byComponent.values()) {
		const perTerm = prefillComponentTerms(terms[0].component, terms)
		for (const [id, hours] of perTerm) result.set(id, hours)
	}
	return result
}
