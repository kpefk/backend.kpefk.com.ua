import type { Prisma, TermControlForm } from '@prisma/client'

/**
 * Відхилення робочого навчального плану від навчального.
 *
 * РНП щороку уточнює навчальний план (Наказ МОН №510, п. 5.14) і може мати
 * незначні зміни — зокрема на виконання наказів МОН: іншу назву дисципліни
 * («Основи національного спротиву» на місці ОК9), форму контролю чи кредити.
 * Затверджений план при цьому не змінюється, тож скрізь, де назва чи форма
 * контролю йдуть у розклад, журнал, відомість чи навантаження, діє значення РНП.
 */

interface NameOverride {
	readonly displayName: string | null
}

interface ControlFormOverride {
	readonly controlForm: TermControlForm | null
}

interface EctsOverride {
	readonly ects: Prisma.Decimal | number | null
}

/**
 * Фрагмент запиту для `CurriculumComponentTerm.workingTerms`: відхилення РНП для
 * семестру плану. Семестр плану реалізується в одному навчальному році, тож
 * береться найсвіжіший РНП, де відхилення задано.
 */
export const WORKING_OVERRIDES_ARGS = {
	select: { displayName: true, controlForm: true, ects: true },
	where: {
		OR: [
			{ displayName: { not: null } },
			{ controlForm: { not: null } },
			{ ects: { not: null } }
		]
	},
	orderBy: { workingCurriculum: { academicYear: 'desc' } },
	take: 1
} satisfies Prisma.CurriculumComponentTerm$workingTermsArgs

/** Назва дисципліни з урахуванням РНП. */
export function effectiveSubjectName(
	componentName: string,
	overrides: readonly NameOverride[] | null | undefined
): string {
	return (
		overrides?.find(o => o.displayName !== null)?.displayName ??
		componentName
	)
}

/** Форма підсумкового контролю з урахуванням РНП. */
export function effectiveControlForm(
	planControlForm: TermControlForm | null,
	overrides: readonly ControlFormOverride[] | null | undefined
): TermControlForm | null {
	return (
		overrides?.find(o => o.controlForm !== null)?.controlForm ??
		planControlForm
	)
}

/** Кредити ЄКТС семестру з урахуванням РНП. */
export function effectiveEcts(
	planEcts: Prisma.Decimal | number,
	overrides: readonly EctsOverride[] | null | undefined
): number {
	const override = overrides?.find(o => o.ects !== null)?.ects
	return Number(override ?? planEcts)
}
