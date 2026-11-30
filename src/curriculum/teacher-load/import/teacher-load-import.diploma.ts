import {
	NORM_DIPLOMA_SUPERVISION_HOURS_TOTAL,
	NORM_MAX_DIPLOMA_WORKS_PER_TEACHER
} from '../teacher-load.constants'

import type {
	TariffDiplomaChange,
	TariffDiplomaKind,
	TariffDiplomaPlan
} from './teacher-load-import.types'

/** Ознака дипломного контексту: «ДП», «дипломн…», «кваліфікаційна робота». */
const DIPLOMA_CONTEXT = /(^|\s)дп(\s|$)|диплом|кваліфікаційн\S*\s+робот/

/**
 * Розпізнає рядок тарифікації, що стосується кваліфікаційної (дипломної) роботи.
 * Приймає назву після `normalizeSubjectName`. Усе, що не дипломне, повертає null.
 */
export function classifyDiplomaRow(
	subjectKey: string
): TariffDiplomaKind | null {
	if (/рецензуван/.test(subjectKey)) return 'REVIEW'
	if (/(кваліфікаційн|екзаменаційн)\S*\s+комісі/.test(subjectKey))
		return 'COMMITTEE'
	if (!DIPLOMA_CONTEXT.test(subjectKey)) return null
	if (/консультаці\S*\s+з\s/.test(subjectKey)) return 'CONSULTATION'
	if (/загальн\S*\s+керівн/.test(subjectKey)) return 'GENERAL_SUPERVISION'
	if (/керівник|керівництво/.test(subjectKey)) return 'SUPERVISION'
	return null
}

export interface DiplomaPlanRowInput {
	teacherId: string
	teacherName: string
	sourceRow: number
	kind: TariffDiplomaKind
	hours: number
}

/** Що вже збережено в системі на цей навчальний рік. */
export interface DiplomaPlanContext {
	quotaByTeacher: ReadonlyMap<string, number>
	assignedSupervisorsByTeacher: ReadonlyMap<string, number>
	reviewHoursByTeacher: ReadonlyMap<string, number>
	/** Збережені планові години (planned_hours ?? квота × 16). */
	plannedHoursByTeacher: ReadonlyMap<string, number>
}

const round2 = (value: number): number => Math.round(value * 100) / 100

function changeOf(
	current: number | null,
	proposed: number
): TariffDiplomaChange {
	if (current === null) return 'NEW'
	return current === proposed ? 'SAME' : 'DIFFERENT'
}

/**
 * Зводить дипломні рядки тарифікації до плану на викладача (Наказ МОН №686, п.20).
 *
 * Керівництво: до 16 год на студента на всіх керівників і консультантів, тож квота =
 * ceil(години / 16) — «до» означає, що частина годин могла піти консультантам, і
 * округлення вгору не недооцінює кількість робіт. Рецензування зберігається годинами.
 * Комісія й консультації лише повертаються для довідки: комісію система рахує сама з РНП,
 * а консультанти ділять ті самі 16 год на студента й призначаються поштучно в березні.
 */
export function planDiplomaLoads(
	rows: readonly DiplomaPlanRowInput[],
	context: DiplomaPlanContext
): TariffDiplomaPlan[] {
	const byTeacher = new Map<string, DiplomaPlanRowInput[]>()
	for (const row of rows) {
		const list = byTeacher.get(row.teacherId) ?? []
		list.push(row)
		byTeacher.set(row.teacherId, list)
	}

	const plans: TariffDiplomaPlan[] = []
	for (const [teacherId, teacherRows] of byTeacher) {
		const sumHours = (kind: TariffDiplomaKind): number =>
			round2(
				teacherRows
					.filter(r => r.kind === kind)
					.reduce((sum, r) => sum + r.hours, 0)
			)
		const warnings: string[] = []

		const supervisionHours = sumHours('SUPERVISION')
		const generalHours = sumHours('GENERAL_SUPERVISION')
		const consultationHours = sumHours('CONSULTATION')
		const plannedHours = round2(
			supervisionHours + generalHours + consultationHours
		)
		let supervision: TariffDiplomaPlan['supervision'] = null
		if (plannedHours > 0) {
			// Кількість робіт — лише з рядків керівника; години — як у тарифікації,
			// без округлення до цілих робіт (72 год, а не 5 × 16 = 80).
			const proposedQuota = Math.ceil(
				supervisionHours / NORM_DIPLOMA_SUPERVISION_HOURS_TOTAL
			)
			const currentQuota = context.quotaByTeacher.get(teacherId) ?? null
			const currentPlannedHours =
				context.plannedHoursByTeacher.get(teacherId) ?? null
			const assignedCount =
				context.assignedSupervisorsByTeacher.get(teacherId) ?? 0
			supervision = {
				hours: supervisionHours,
				generalHours,
				consultationHours,
				plannedHours,
				currentPlannedHours,
				proposedQuota,
				currentQuota,
				assignedCount,
				change:
					currentQuota === null
						? 'NEW'
						: currentQuota === proposedQuota &&
							  currentPlannedHours === plannedHours
							? 'SAME'
							: 'DIFFERENT'
			}
			if (proposedQuota > NORM_MAX_DIPLOMA_WORKS_PER_TEACHER) {
				warnings.push(
					`Понад ${NORM_MAX_DIPLOMA_WORKS_PER_TEACHER} робіт на одного керівника ` +
						'(Наказ МОН №686, п.20).'
				)
			}
			if (assignedCount > proposedQuota) {
				warnings.push(
					`Уже призначено ${assignedCount} студентів — квоту не можна встановити нижче.`
				)
			}
		}

		const reviewHours = sumHours('REVIEW')
		let review: TariffDiplomaPlan['review'] = null
		if (reviewHours > 0) {
			const currentHours =
				context.reviewHoursByTeacher.get(teacherId) ?? null
			review = {
				hours: reviewHours,
				currentHours,
				change: changeOf(currentHours, reviewHours)
			}
			warnings.push(
				'Положення КПЕФК (п.3.4) передбачає зовнішнього рецензента — переконайтесь, що рядок не помилковий.'
			)
		}

		const first = teacherRows[0]
		if (!first) continue
		plans.push({
			teacherId,
			teacherName: first.teacherName,
			sourceRows: teacherRows.map(r => r.sourceRow),
			supervision,
			review,
			committeeHours: sumHours('COMMITTEE'),
			consultationHours: sumHours('CONSULTATION'),
			warnings
		})
	}

	return plans.sort((a, b) =>
		a.teacherName.localeCompare(b.teacherName, 'uk')
	)
}
