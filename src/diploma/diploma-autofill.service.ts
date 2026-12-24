import { Injectable, Logger, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'

import {
	effectiveControlForm,
	effectiveEcts,
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { EdboSyncService } from '@/edbo/sync/edbo-sync.service'
import { PrismaService } from '@/prisma/prisma.service'

import { componentNameEn } from './component-names.en'
import {
	DiplomaContextService,
	type DiplomaStudent,
	pickAssignment
} from './diploma-context.service'
import { DiplomaEdboService } from './diploma-edbo.service'
import { computeHonors } from './diploma-honors'
import {
	deriveComponents,
	type DerivedComponent,
	normalizeName,
	type PlanComponent,
	type StudentRecord
} from './diploma-plan-components'

const DIPLOMA_SELECT = {
	id: true,
	lastNameUk: true,
	firstNameUk: true,
	birthday: true,
	isManual: true,
	edeboPersonCode: true,
	personEducationId: true,
	personId: true,
	status: true,
	components: { orderBy: { orderIndex: 'asc' } }
} satisfies Prisma.DiplomaSelect

type DiplomaRow = Prisma.DiplomaGetPayload<{ select: typeof DIPLOMA_SELECT }>

export interface AutofillResult {
	/** Дипломи, у яких щось змінено. */
	updated: number
	/** Дипломи зі статусом «Готовий» — не змінюються. */
	skippedReady: number
	componentsCreated: number
	gradesFilled: number
	/** Випускники, яких немає серед здобувачів: оцінки вносять відомістю. */
	notInSystem: number
	/** З них — заповнено дані з картки навчання в ЄДЕБО. */
	cardsFilled: number
	/** Картки, які ЄДЕБО не віддав: варто повторити. */
	cardsFailed: number
	/** Чи оновлено ОПП з акредитацією з ЄДЕБО перед заповненням. */
	programsSynced: boolean
	/** Оцінки, виведені за правилом: варто перевірити перед друком. */
	review: { diplomaId: string; fullName: string; notes: string[] }[]
}

/**
 * Заповнює дипломи партії даними системи: освітні компоненти з навчального
 * плану, оцінки з журналу, період навчання, відзнака. Заповнює лише порожнє —
 * оцінки й компоненти, внесені вручну, не змінюються.
 */
@Injectable()
export class DiplomaAutofillService {
	private readonly logger = new Logger(DiplomaAutofillService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly contexts: DiplomaContextService,
		private readonly edboSync: EdboSyncService,
		private readonly diplomaEdbo: DiplomaEdboService
	) {}

	public async autofillBatch(batchId: string): Promise<AutofillResult> {
		const batch = await this.prisma.diplomaBatch.findUnique({
			where: { id: batchId },
			select: { id: true }
		})
		if (!batch) throw new NotFoundException('Партію не знайдено.')

		const all = await this.prisma.diploma.findMany({
			where: { batchId },
			orderBy: [{ lastNameUk: 'asc' }, { firstNameUk: 'asc' }],
			select: DIPLOMA_SELECT
		})
		const diplomas = all.filter(d => d.status !== 'READY')
		const result: AutofillResult = {
			updated: 0,
			skippedReady: all.length - diplomas.length,
			componentsCreated: 0,
			gradesFilled: 0,
			notInSystem: 0,
			cardsFilled: 0,
			cardsFailed: 0,
			programsSynced: await this.syncPrograms(),
			review: []
		}

		const students = await this.contexts.matchStudents(diplomas)
		const missing = diplomas.filter(d => !students.has(d.id))
		if (missing.length > 0) {
			// Після ОПП: програму картки шукаємо серед уже оновлених.
			const cards = await this.diplomaEdbo.fillFromCards(
				missing.map(d => d.id)
			)
			result.notInSystem = missing.length
			result.cardsFilled = cards.filled
			result.cardsFailed = cards.failed
		}
		const plans = await this.loadPlans(
			[...students.values()].flatMap(
				s => pickAssignment(s).assignment?.versionId ?? []
			)
		)
		const records = await this.loadRecords([...students.values()])
		const translations = await this.loadTranslations()

		for (const diploma of diplomas) {
			const student = students.get(diploma.id)
			if (!student) continue
			const versionId = pickAssignment(student).assignment?.versionId
			const plan = versionId ? plans.get(versionId) : undefined
			const derived = plan
				? deriveComponents(plan, records.get(student.id)!)
				: []
			const change = await this.fill(
				diploma,
				student,
				derived,
				translations
			)

			result.updated++
			result.componentsCreated += change.created
			result.gradesFilled += change.graded
			const notes = derived.flatMap(c => c.review ?? [])
			if (notes.length > 0) {
				result.review.push({
					diplomaId: diploma.id,
					fullName: `${diploma.lastNameUk} ${diploma.firstNameUk}`,
					notes
				})
			}
		}

		this.logger.log(
			`Diploma batch ${batchId}: autofilled ${result.updated} diplomas ` +
				`(components=${result.componentsCreated}, grades=${result.gradesFilled})`
		)
		return result
	}

	// ── Запис ────────────────────────────────────────────────────────────────

	private async fill(
		diploma: DiplomaRow,
		student: DiplomaStudent,
		derived: readonly DerivedComponent[],
		translations: ReadonlyMap<string, string>
	): Promise<{ created: number; graded: number }> {
		const isNew = diploma.components.length === 0
		const grades = isNew ? [] : missingGrades(diploma.components, derived)
		const untranslated = diploma.components.flatMap(c => {
			const nameEn = c.nameEn?.trim()
				? null
				: componentNameEn(c.nameUk, translations)
			return nameEn ? [{ id: c.id, nameEn }] : []
		})
		const gradeById = new Map(grades.map(g => [g.id, g.grade]))
		const finalComponents = isNew
			? derived
			: diploma.components.map(c => ({
					type: c.type,
					grade: c.grade ?? gradeById.get(c.id) ?? null
				}))
		const filled = isNew
			? derived.filter(c => c.grade !== null).length
			: grades.length

		// Відзнака визначається лише за повним набором оцінок: інакше один
		// «відмінно» на початку дав би диплом з відзнакою.
		const isComplete =
			finalComponents.length > 0 &&
			finalComponents.every(c => c.grade !== null)

		await this.prisma.$transaction([
			...(isNew && derived.length > 0
				? [
						this.prisma.diplomaComponent.createMany({
							data: derived.map((c, i) => ({
								diplomaId: diploma.id,
								code: c.code,
								nameUk: c.nameUk,
								nameEn: componentNameEn(c.nameUk, translations),
								ects: c.ects,
								type: c.type,
								controlForm: c.controlForm,
								orderIndex: i,
								grade: c.grade
							}))
						})
					]
				: []),
			...untranslated.map(c =>
				this.prisma.diplomaComponent.update({
					where: { id: c.id },
					data: { nameEn: c.nameEn }
				})
			),
			...grades.map(g =>
				this.prisma.diplomaComponent.update({
					where: { id: g.id },
					data: { grade: g.grade }
				})
			),
			this.prisma.diploma.update({
				where: { id: diploma.id },
				data: {
					personId: student.personId,
					studyDateBegin: student.educationDateBegin,
					studyDateEnd: student.educationDateEnd,
					...(filled > 0 &&
						isComplete && {
							isHonors: computeHonors(finalComponents)
						})
				}
			})
		])
		return { created: isNew ? derived.length : 0, graded: filled }
	}

	// ── Дані ─────────────────────────────────────────────────────────────────

	/**
	 * Освіжає ОПП (назви, акредитація) — 1 запит до ЄДЕБО на 100 програм.
	 * Недоступність ЄДЕБО не має зривати заповнення з локальних даних.
	 */
	private async syncPrograms(): Promise<boolean> {
		try {
			await this.edboSync.syncStudyPrograms()
			return true
		} catch (error) {
			this.logger.warn(
				`ОПП не оновлено з ЄДЕБО: ${error instanceof Error ? error.message : String(error)}`
			)
			return false
		}
	}

	/** Компоненти навчальних планів (ключ — id версії плану). */
	public async loadPlans(
		versionIds: readonly string[]
	): Promise<Map<string, PlanComponent[]>> {
		const sections = await this.prisma.curriculumSection.findMany({
			where: { versionId: { in: [...new Set(versionIds)] } },
			orderBy: { orderIndex: 'asc' },
			include: {
				components: {
					orderBy: { orderIndex: 'asc' },
					include: {
						_count: { select: { alternatives: true } },
						terms: {
							orderBy: { semesterNumber: 'asc' },
							include: { workingTerms: WORKING_OVERRIDES_ARGS }
						}
					}
				}
			}
		})

		const plans = new Map<string, PlanComponent[]>()
		for (const section of sections) {
			const list = plans.get(section.versionId) ?? []
			plans.set(section.versionId, list)
			for (const c of section.components) {
				list.push({
					id: c.id,
					code: c.code,
					name: c.name,
					totalEcts: Number(c.totalEcts),
					sectionType: section.sectionType,
					componentType: c.componentType,
					componentKind: c.componentKind,
					isElectiveOption:
						c.electiveBlockId !== null ||
						c.parentComponentId !== null,
					hasAlternatives: c._count.alternatives > 0,
					isRecognizedAtPlanLevel: c.isRecognizedAtPlanLevel,
					courseWorkCount: c.courseWorkCount,
					courseProjectCount: c.courseProjectCount,
					terms: c.terms.map(t => ({
						id: t.id,
						semesterNumber: t.semesterNumber,
						ects: effectiveEcts(t.ects, t.workingTerms),
						name: effectiveSubjectName(c.name, t.workingTerms),
						controlForm: effectiveControlForm(
							t.controlForm,
							t.workingTerms
						),
						hasCourseWork: t.hasCourseWork,
						hasCourseProject: t.hasCourseProject
					}))
				})
			}
		}
		return plans
	}

	/** Оцінки й вибір ВК здобувачів (ключ — id здобувача). */
	private async loadRecords(
		students: readonly DiplomaStudent[]
	): Promise<Map<string, StudentRecord>> {
		const studentIds = students.map(s => s.id)
		const assignmentIds = students.flatMap(
			s => pickAssignment(s).assignment?.id ?? []
		)
		const [semester, annual, own, group] = await Promise.all([
			this.prisma.semesterGrade.findMany({
				where: { studentId: { in: studentIds }, status: 'ACTIVE' },
				orderBy: { attempt: 'asc' },
				select: {
					studentId: true,
					curriculumComponentTermId: true,
					nationalGrade: true
				}
			}),
			this.prisma.annualGrade.findMany({
				where: { studentId: { in: studentIds } },
				orderBy: { academicYear: 'asc' },
				select: {
					studentId: true,
					curriculumComponentId: true,
					value: true
				}
			}),
			this.prisma.studentElectiveSelection.findMany({
				where: { studentId: { in: studentIds }, status: 'CONFIRMED' },
				select: {
					studentId: true,
					componentId: true,
					component: { select: { electiveBlockId: true } }
				}
			}),
			this.prisma.groupElectiveSelection.findMany({
				where: { assignmentId: { in: assignmentIds } },
				select: {
					assignmentId: true,
					blockId: true,
					componentId: true
				}
			})
		])

		return new Map(
			students.map(student => {
				const assignmentId = pickAssignment(student).assignment?.id
				const mine = own.filter(s => s.studentId === student.id)
				// Власний вибір здобувача заступає вибір групи в тому ж блоці.
				const ownBlocks = new Set(
					mine.map(s => s.component.electiveBlockId)
				)
				return [
					student.id,
					{
						chosenComponentIds: new Set([
							...mine.map(s => s.componentId),
							...group
								.filter(
									s =>
										s.assignmentId === assignmentId &&
										!ownBlocks.has(s.blockId)
								)
								.map(s => s.componentId)
						]),
						semesterGrades: new Map(
							semester
								.filter(g => g.studentId === student.id)
								.map(g => [
									g.curriculumComponentTermId,
									g.nationalGrade
								])
						),
						annualGrades: new Map(
							annual
								.filter(g => g.studentId === student.id)
								.map(g => [g.curriculumComponentId, g.value])
						)
					}
				]
			})
		)
	}

	/**
	 * Англійські назви компонентів, які вже перекладено в шаблонах або раніше
	 * виданих дипломах: у навчальному плані перекладу немає. Переклад з диплома
	 * має перевагу — його перевірено перед друком.
	 */
	public async loadTranslations(): Promise<Map<string, string>> {
		const translated = {
			where: { nameEn: { not: null } },
			distinct: ['nameUk', 'nameEn'],
			select: { nameUk: true, nameEn: true }
		} satisfies Prisma.DiplomaTemplateComponentFindManyArgs &
			Prisma.DiplomaComponentFindManyArgs
		const [templates, diplomas] = await Promise.all([
			this.prisma.diplomaTemplateComponent.findMany(translated),
			this.prisma.diplomaComponent.findMany({
				...translated,
				orderBy: { diploma: { createdAt: 'asc' } }
			})
		])
		return new Map(
			[...templates, ...diplomas].flatMap(r =>
				r.nameEn?.trim()
					? [[normalizeName(r.nameUk), r.nameEn] as const]
					: []
			)
		)
	}
}

/**
 * Оцінки для порожніх рядків наявної відомості. Рядок шукаємо за назвою, а за
 * кодом — лише коли назва не знайшлась: коди «ВК 1» у різних планах означають
 * різні дисципліни.
 */
function missingGrades(
	existing: DiplomaRow['components'],
	derived: readonly DerivedComponent[]
): { id: string; grade: NonNullable<DerivedComponent['grade']> }[] {
	const code = (value: string | null): string =>
		(value ?? '').replace(/\s+/g, '').toUpperCase()
	const byName = new Map(derived.map(d => [normalizeName(d.nameUk), d]))
	const byCode = new Map(
		derived.filter(d => d.code).map(d => [code(d.code), d])
	)

	return existing.flatMap(row => {
		if (row.grade !== null) return []
		const source =
			byName.get(normalizeName(row.nameUk)) ??
			(row.type !== 'ELECTIVE' && row.code
				? byCode.get(code(row.code))
				: undefined)
		return source?.grade ? [{ id: row.id, grade: source.grade }] : []
	})
}
