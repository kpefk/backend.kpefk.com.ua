/**
 * Тестове завантаження ОПП інших закладів ФПО в модель навчальних планів.
 *
 * Мета — перевірити, наскільки схема й імпорт (`CurriculumImportService.commit`)
 * придатні для інших коледжів, і зафіксувати, що втрачається при адаптації.
 * Дані — витяги з публічних ОПП (`fixtures/external-opp.json`, поле `source`).
 *
 * ЛИШЕ для тестової бази: скрипт відмовляється працювати, якщо POSTGRES_URI
 * не вказує на localhost або назва бази не містить «test».
 *
 *   POSTGRES_URI=postgresql://postgres@localhost:55432/kpefk_multicollege_test \
 *     bun scripts/multi-college/load-external-curricula.ts
 */
import { AdmissionBasis, EducationForm } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { CurriculumVersionsService } from '../../src/curriculum/curriculum-versions/curriculum-versions.service'
import { CurriculumImportService } from '../../src/curriculum/import/curriculum-import.service'
import type {
	ParsedComponent,
	ParsedCurriculum,
	ParsedSection
} from '../../src/curriculum/import/curriculum-import.types'
import { GradeScaleService } from '../../src/grades/grade-scale.service'
import { PrismaService } from '../../src/prisma/prisma.service'

interface FixtureComponent {
	section: string
	code: string | null
	name: string
	ects: number | null
	controlRaw: string | null
	isElective: boolean
	integratedMarker: boolean
}

interface ElectiveRule {
	kind: 'open_list' | 'mixed'
	choose_ects?: number
	choose_count?: number
	institution_ects?: number
	student_choose_ects?: number
}

interface Fixture {
	slug: string
	institution: string
	source: string
	specialtyCode: string
	specialtyName: string
	programName: string
	qualification: string
	educationForm: EducationForm
	admissionBasisRaw: string
	admissionBasis: AdmissionBasis | null
	studyDurationMonths: number
	declaredEcts: number
	semesters: number
	gradingScaleRaw: string
	electiveRule: ElectiveRule
	components: FixtureComponent[]
}

interface Loss {
	kind: string
	detail: string
}

function assertTestDatabase(): void {
	const uri = process.env.POSTGRES_URI ?? ''
	const url = new URL(uri)
	const local = ['localhost', '127.0.0.1'].includes(url.hostname)
	const testDb = url.pathname.toLowerCase().includes('test')
	if (!local || !testDb || process.env.NODE_ENV === 'production') {
		throw new Error(
			'Відмова: скрипт працює лише з локальною тестовою базою (localhost, назва містить «test»).'
		)
	}
}

/** Сира форма контролю з ОПП → поля ParsedComponent. */
interface ControlMarks {
	exam: boolean
	gradedCredit: boolean
	credit: boolean
	courseWork: boolean
}

function mapControl(
	raw: string | null,
	losses: Loss[],
	name: string
): ControlMarks {
	const r = (raw ?? '').toLowerCase()
	const courseWork = r.includes('курсов')
	const none = { exam: false, gradedCredit: false, credit: false, courseWork }
	if (/^(екзамен|іспит|екзмен)|кваліфікаційний іспит|захист/.test(r))
		return { ...none, exam: true }
	// «Семестрова оцінка» без окремого контрольного заходу — диференційована оцінка.
	if (r.includes('диф') || r.includes('семестров'))
		return { ...none, gradedCredit: true }
	if (r.startsWith('залік')) return { ...none, credit: true }
	if (r.length > 0)
		losses.push({
			kind: 'CONTROL_FORM_NOT_REPRESENTABLE',
			detail: `«${name}»: «${raw}» → невідома форма контролю`
		})
	return none
}

/**
 * ОПП не містить розподілу за семестрами — розкладаємо синтетично:
 * обов'язкові — рівномірно по порядку, практика/атестація — в останні семестри,
 * вибіркові — у другу половину навчання.
 */
function assignSemesters(fx: Fixture): Map<FixtureComponent, number> {
	const result = new Map<FixtureComponent, number>()
	const late = (c: FixtureComponent): boolean =>
		/практик|атестац|іспит|дипломн|сесії/i.test(c.name)
	const mandatory = fx.components.filter(c => !c.isElective && !late(c))
	const perSemester = Math.ceil(
		mandatory.length / Math.max(1, fx.semesters - 1)
	)
	mandatory.forEach((c, i) =>
		result.set(
			c,
			Math.min(fx.semesters - 1, Math.floor(i / perSemester) + 1)
		)
	)
	fx.components.filter(late).forEach(c => result.set(c, fx.semesters))
	const electives = fx.components.filter(c => c.isElective)
	const half = Math.ceil(fx.semesters / 2)
	electives.forEach((c, i) =>
		result.set(c, half + (i % Math.max(1, fx.semesters - half)))
	)
	return result
}

function toParsed(fx: Fixture, losses: Loss[]): ParsedCurriculum {
	const semesterOf = assignSemesters(fx)
	losses.push({
		kind: 'NO_SEMESTER_DISTRIBUTION',
		detail: 'ОПП не містить розподілу за семестрами й годин за видами занять — семестри призначено синтетично, години = ЄКТС × 30'
	})
	const sections = new Map<string, ParsedSection>()
	fx.components.forEach((c, row) => {
		const sectionName = c.section
		let section = sections.get(sectionName)
		if (!section) {
			section = {
				name: sectionName,
				part: 'PROFESSIONAL',
				components: [],
				subtotal: null,
				sourceRow: row
			}
			sections.set(sectionName, section)
		}
		if (c.code === null)
			losses.push({
				kind: 'NON_COMPONENT_ROW',
				detail: `Рядок без коду «${c.name}» (${c.ects ?? 0} ЄКТС) входить у суму ОПП, але не є освітнім компонентом`
			})
		const recognized =
			c.ects === 0 && (c.controlRaw ?? '').includes('перезарах')
		if (c.integratedMarker)
			losses.push({
				kind: 'INTEGRATED_WITHOUT_ZSO_ROW',
				detail: `«${c.name}»: позначка інтеграції з ПЗСО, але предмет ПЗСО у плані в годинах, без ЄКТС — зв'язок не відтворюється`
			})
		const control = recognized
			? {
					exam: false,
					gradedCredit: false,
					credit: false,
					courseWork: false
				}
			: mapControl(c.controlRaw, losses, c.name)
		const semester = semesterOf.get(c) ?? 1
		const ects = c.ects ?? 0
		const component: ParsedComponent = {
			code: c.code,
			name: c.name,
			displayMarker: c.integratedMarker ? '*' : null,
			integratedWithCode: null,
			isElectivePlaceholder: false,
			isRecognizedAtPlanLevel: recognized,
			recognitionNote: recognized
				? 'Перезараховано за дипломом кваліфікованого робітника'
				: null,
			isElective: c.isElective,
			electiveGroupCode: c.isElective ? `ВК:${sectionName}` : null,
			examSemesters: control.exam ? [semester] : [],
			creditSemesters: control.credit ? [semester] : [],
			gradedCreditSemesters: control.gradedCredit ? [semester] : [],
			courseWorkSemesters: control.courseWork ? [semester] : [],
			rawExam: null,
			totalHours: Math.round(ects * 30),
			ects,
			auditoryHours: null,
			lectureHours: null,
			practicalHours: null,
			seminarHours: null,
			labHours: null,
			selfStudyHours: null,
			otherHours: null,
			terms: [
				{
					semesterNumber: semester,
					hours: Math.round(ects * 30),
					hoursPerWeek: null
				}
			],
			sourceRow: row
		}
		section.components.push(component)
	})
	return {
		meta: {
			sourceFile: `${fx.slug}.opp`,
			academicYear: null,
			specialtyName: fx.specialtyName
		},
		semesters: Array.from({ length: fx.semesters }, (_, i) => ({
			semesterNumber: i + 1,
			courseNumber: Math.floor(i / 2) + 1,
			weeks: null
		})),
		sections: [...sections.values()],
		electiveBlocks: electiveRules(fx, [...sections.values()]),
		timeBudget: [],
		warnings: []
	}
}

/** Правила вибору блоків для імпорту: вибір закладу — усі варіанти, інакше правило ОПП. */
function electiveRules(
	fx: Fixture,
	sections: ParsedSection[]
): NonNullable<ParsedCurriculum['electiveBlocks']> {
	return sections
		.filter(s => s.components.some(c => c.isElective))
		.map(s => {
			const options = s.components
				.filter(c => c.isElective)
				.map(c => c.ects ?? 0)
			const institution = s.name.includes('вибором закладу')
			const n = institution
				? options.length
				: selectionsFor(fx.electiveRule, options)
			// ОПП задає вибір кредитами, коли немає явної кількості дисциплін.
			const target = institution
				? null
				: fx.electiveRule.choose_count
					? null
					: (fx.electiveRule.student_choose_ects ??
						fx.electiveRule.choose_ects ??
						null)
			return {
				groupCode: `ВК:${s.name}`,
				minSelections: n,
				maxSelections: n,
				selectionEcts: target,
				chosenBy: institution
					? ('INSTITUTION' as const)
					: ('STUDENT' as const)
			}
		})
}

/** Скільки компонентів з відкритого переліку обирає здобувач (для ElectiveBlock.maxSelections). */
function selectionsFor(rule: ElectiveRule, options: number[]): number {
	if (rule.choose_count) return rule.choose_count
	const target = rule.student_choose_ects ?? rule.choose_ects ?? 0
	const sorted = [...options].sort((a, b) => a - b)
	let sum = 0
	let n = 0
	for (const e of sorted) {
		if (sum >= target) break
		sum += e
		n++
	}
	return Math.max(1, n)
}

async function main(): Promise<void> {
	assertTestDatabase()
	const prisma = new PrismaService()
	await prisma.$connect()
	const importer = new CurriculumImportService(prisma)
	const versions = new CurriculumVersionsService(prisma)
	const scales = new GradeScaleService(prisma)
	const fixtures = JSON.parse(
		readFileSync(join(__dirname, 'fixtures', 'external-opp.json'), 'utf8')
	) as Fixture[]

	const report: Record<string, unknown>[] = []
	for (const fx of fixtures) {
		const losses: Loss[] = []
		const specialty = await prisma.specialty.upsert({
			where: { code: fx.specialtyCode },
			create: { code: fx.specialtyCode, name: fx.specialtyName },
			update: {}
		})
		const program = await prisma.educationalProgram.create({
			data: {
				specialtyId: specialty.id,
				name: `${fx.programName} — ${fx.institution}`,
				qualificationName: fx.qualification,
				notes: `Тест мультиколеджності. Джерело: ${fx.source}`
			}
		})
		if (fx.admissionBasis === null)
			losses.push({
				kind: 'ADMISSION_BASIS_NOT_REPRESENTABLE',
				detail: `Основа вступу «${fx.admissionBasisRaw}» не має значення в enum AdmissionBasis — записано AFTER_11TH_GRADE`
			})
		const parsed = toParsed(fx, losses)
		const committed = await importer.commit({
			programId: program.id,
			educationForm: fx.educationForm,
			admissionBasis:
				fx.admissionBasis ?? AdmissionBasis.AFTER_11TH_GRADE,
			entryYear: 2025,
			studyDurationMonths: fx.studyDurationMonths,
			parsed
		})
		const versionId =
			(committed as { versionId?: string; version?: { id: string } })
				.versionId ??
			(committed as { version?: { id: string } }).version?.id
		const version = await prisma.curriculumVersion.findFirstOrThrow({
			where: versionId
				? { id: versionId }
				: { curriculum: { programId: program.id } },
			include: {
				curriculum: true,
				sections: {
					include: {
						electiveBlocks: { include: { options: true } },
						components: { include: { terms: true } }
					}
				}
			}
		})

		const blocks = version.sections.flatMap(section =>
			section.electiveBlocks.map(block => ({
				section: section.name,
				options: block.options.length,
				maxSelections: block.maxSelections,
				selectionEcts:
					block.selectionEcts === null
						? null
						: Number(block.selectionEcts),
				chosenBy: block.chosenBy
			}))
		)

		const findings = await versions.validateNorms(version.id)
		const scaleBySection = Object.fromEntries(
			version.sections.map(s => [
				`${s.name} [${s.sectionType}]`,
				scales.scaleFromSectionType(s.sectionType)
			])
		)
		const totals = {
			declared: fx.declaredEcts,
			stored: Number(version.curriculum.totalEcts),
			components: version.sections.reduce(
				(n, s) => n + s.components.length,
				0
			)
		}
		report.push({
			slug: fx.slug,
			institution: fx.institution,
			specialty: fx.specialtyCode,
			gradingScaleRaw: fx.gradingScaleRaw,
			totals,
			scaleBySection,
			blocks,
			losses,
			findings: findings.map(f => ({
				severity: f.severity,
				code: f.code,
				message: f.message
			}))
		})
		console.log(
			`${fx.slug}: компонентів ${totals.components}, ЄКТС декл. ${totals.declared} / збережено ${totals.stored}; втрат ${losses.length}; норм-зауважень ${findings.length} (BLOCK ${findings.filter(f => f.severity === 'BLOCK').length})`
		)
	}
	const out = join(__dirname, '..', '..', 'tmp', 'multi-college-report.json')
	writeFileSync(out, JSON.stringify(report, null, 2))
	console.log(`Звіт: ${out}`)
	await prisma.$disconnect()
}

void main()
