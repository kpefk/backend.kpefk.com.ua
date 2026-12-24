import {
	type ComponentType,
	type CurriculumComponentType,
	type CurriculumSectionType,
	type DiplomaComponentType,
	type DiplomaGrade,
	GradeScale,
	type NationalGrade,
	type TermControlForm
} from '@prisma/client'

import { nationalFor } from '@/attendance/grade-sheet.logic'
import { SECTION_TO_SCALE } from '@/grades/grades.constants'

/** Семестр компонента плану зі значеннями РНП, якщо вони відрізняються. */
export interface PlanTerm {
	id: string
	semesterNumber: number
	ects: number
	name: string
	controlForm: TermControlForm | null
	hasCourseWork: boolean
	hasCourseProject: boolean
}

export interface PlanComponent {
	id: string
	code: string | null
	name: string
	totalEcts: number
	sectionType: CurriculumSectionType
	componentType: ComponentType
	componentKind: CurriculumComponentType
	/** Один з варіантів вибору (блок ВК або вибіркова група). */
	isElectiveOption: boolean
	hasAlternatives: boolean
	isRecognizedAtPlanLevel: boolean
	courseWorkCount: number
	courseProjectCount: number
	terms: readonly PlanTerm[]
}

/** Рядок зведеної відомості диплома, отриманий з плану й журналу оцінок. */
export interface DerivedComponent {
	code: string | null
	nameUk: string
	ects: number | null
	type: DiplomaComponentType
	controlForm: TermControlForm | null
	grade: DiplomaGrade | null
	/** Що варто перевірити людині: оцінку визначено за правилом, а не прямо. */
	review: string | null
}

export interface StudentRecord {
	/** Компоненти ВК, які обрав здобувач або його група. */
	chosenComponentIds: ReadonlySet<string>
	/** Чинні семестрові оцінки: id семестру плану → національна оцінка. */
	semesterGrades: ReadonlyMap<string, NationalGrade>
	/** Річні оцінки ЗСО (12 балів): id компонента → остання оцінка. */
	annualGrades: ReadonlyMap<string, number>
}

const DIPLOMA_GRADE: Record<NationalGrade, DiplomaGrade | null> = {
	EXCELLENT: 'EXCELLENT',
	GOOD: 'GOOD',
	SATISFACTORY: 'SATISFACTORY',
	PASSED: 'PASSED',
	// Непогашена заборгованість — у додаток не переноситься.
	UNSATISFACTORY: null,
	NOT_PASSED: null
}

const GRADE_UK: Record<NationalGrade, string> = {
	EXCELLENT: 'відмінно',
	GOOD: 'добре',
	SATISFACTORY: 'задовільно',
	UNSATISFACTORY: 'незадовільно',
	PASSED: 'зараховано',
	NOT_PASSED: 'не зараховано'
}

/** Назва компонента для зіставлення: регістр, апострофи, пробіли не важливі. */
export function normalizeName(name: string): string {
	return name
		.toLowerCase()
		.replace(/['’ʼ`‘]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
}

function isSecondary(component: PlanComponent): boolean {
	return SECTION_TO_SCALE[component.sectionType] === GradeScale.TWELVE_POINT
}

function diplomaType(component: PlanComponent): DiplomaComponentType {
	const { componentType, componentKind, sectionType } = component
	if (
		componentKind === 'ATTESTATION' ||
		sectionType === 'ATTESTATION' ||
		componentType === 'DIPLOMA_PROJECT' ||
		componentType === 'QUALIFICATION_WORK_DEFENSE' ||
		componentType === 'QUALIFICATION_EXAM' ||
		componentType === 'STATE_EXAM'
	) {
		return 'ATTESTATION'
	}
	if (
		componentKind === 'PRACTICE' ||
		sectionType === 'PRACTICE' ||
		componentType === 'PRACTICE'
	) {
		return 'PRACTICE'
	}
	if (componentType === 'COURSE_WORK' || componentType === 'COURSE_PROJECT') {
		return 'COURSE_WORK'
	}
	return component.isElectiveOption || sectionType === 'ELECTIVE'
		? 'ELECTIVE'
		: 'REGULAR'
}

/**
 * Підсумкова оцінка з компонента, що викладався кілька семестрів, — результат
 * останнього семестрового контролю. Якщо контролі дали різні оцінки, рядок
 * позначається для перевірки: правила виведення в додаток Положення не містить.
 */
function finalGrade(
	component: PlanComponent,
	record: StudentRecord
): Pick<DerivedComponent, 'grade' | 'review' | 'controlForm'> {
	const terms = [...component.terms].sort(
		(a, b) => a.semesterNumber - b.semesterNumber
	)
	const controlled = terms.filter(
		t => t.controlForm !== null || record.semesterGrades.has(t.id)
	)
	const last = controlled.at(-1)
	const controlForm = last?.controlForm ?? null
	const lastGrade = last ? record.semesterGrades.get(last.id) : undefined
	if (!lastGrade) return { grade: null, review: null, controlForm }

	const scaled = controlled
		.map(t => record.semesterGrades.get(t.id))
		.filter(g => g !== undefined && g !== 'PASSED' && g !== 'NOT_PASSED')
	const review =
		new Set(scaled).size > 1
			? `«${component.name}»: взято останній семестр (${GRADE_UK[lastGrade]}), у семестрах були ${scaled.map(g => GRADE_UK[g]).join(', ')}`
			: null
	return { grade: DIPLOMA_GRADE[lastGrade], review, controlForm }
}

/**
 * Дисципліна ОПП, перезарахована на рівні плану з профільної середньої освіти,
 * власних семестрів не має: оцінка — річна з однойменного предмета ЗСО.
 */
function recognizedGrade(
	component: PlanComponent,
	secondary: readonly PlanComponent[],
	record: StudentRecord
): Pick<DerivedComponent, 'grade' | 'review'> {
	const source = secondary.find(
		s => normalizeName(s.name) === normalizeName(component.name)
	)
	const value = source ? record.annualGrades.get(source.id) : undefined
	if (value === undefined) return { grade: null, review: null }
	const national = nationalFor(value, GradeScale.TWELVE_POINT)
	return {
		grade: DIPLOMA_GRADE[national],
		review: `«${component.name}»: перезараховано з профільної середньої освіти, ${value} балів → ${GRADE_UK[national]}`
	}
}

/**
 * Освітні компоненти додатка (п. 4.3) з навчального плану здобувача.
 *
 * Предмети профільної середньої освіти не входять: на них видається окреме
 * свідоцтво. З вибіркових беруться лише обрані або вже оцінені. Курсові —
 * окремими рядками без кредитів (вони в складі дисципліни).
 */
export function deriveComponents(
	plan: readonly PlanComponent[],
	record: StudentRecord
): DerivedComponent[] {
	const secondary = plan.filter(isSecondary)
	const rows: DerivedComponent[] = []

	for (const component of plan) {
		if (isSecondary(component)) continue
		if (component.hasAlternatives) continue
		if (
			component.isElectiveOption &&
			!record.chosenComponentIds.has(component.id) &&
			!component.terms.some(t => record.semesterGrades.has(t.id))
		) {
			continue
		}

		const final = finalGrade(component, record)
		const outcome =
			final.grade === null && component.isRecognizedAtPlanLevel
				? {
						...final,
						...recognizedGrade(component, secondary, record)
					}
				: final
		const name = component.terms.at(-1)?.name ?? component.name
		const ects = component.terms.length
			? component.terms.reduce((sum, t) => sum + t.ects, 0)
			: component.totalEcts

		rows.push({
			code: component.code,
			nameUk: name,
			ects: ects || component.totalEcts,
			type: diplomaType(component),
			...outcome
		})
		rows.push(...courseWorkRows(component, name))
	}
	return rows
}

function courseWorkRows(
	component: PlanComponent,
	name: string
): DerivedComponent[] {
	const works = Math.max(
		component.courseWorkCount,
		component.terms.filter(t => t.hasCourseWork).length
	)
	const projects = Math.max(
		component.courseProjectCount,
		component.terms.filter(t => t.hasCourseProject).length
	)
	const row = (title: string): DerivedComponent => ({
		code: null,
		nameUk: `${title} з дисципліни «${name}»`,
		ects: null,
		type: 'COURSE_WORK',
		controlForm: 'GRADED_CREDIT',
		grade: null,
		review: null
	})
	return [
		...Array.from({ length: works }, () => row('Курсова робота')),
		...Array.from({ length: projects }, () => row('Курсовий проєкт'))
	]
}
