import { Injectable, Logger, NotFoundException } from '@nestjs/common'
import type {
	ComponentType,
	CurriculumSectionType,
	ExamFormat,
	LessonType,
	LoadDistributionMode,
	PracticeType,
	TermControlForm
} from '@prisma/client'

import {
	effectiveControlForm,
	effectiveSubjectName
} from '@/curriculum/working-curricula/working-overrides'
import { PrismaService } from '@/prisma/prisma.service'

import { DiplomaSupervisionService } from './diploma-supervision.service'
import type {
	AllTeachersLoadDto,
	HoursPerGroupDto,
	LoadComponentDto,
	MyTeacherLoadDto,
	TeacherLoadDto,
	TeacherLoadEntryDto,
	TeacherLoadSummaryDto,
	TeacherSummaryDto,
	TotalHoursDto
} from './dto/teacher-load.dto'
import {
	NORM_DIPLOMA_COMMITTEE_HOURS_PER_MEMBER,
	NORM_MAX_DISCIPLINES,
	NORM_TEACHING_HOURS_PER_RATE,
	teachingHoursLimit
} from './teacher-load.constants'
import {
	computeControlWorksCheckHours,
	computeCourseWorkSupervisionHours,
	computePracticeSupervisionHours,
	computePreControlConsultationHours,
	computeSemesterControlHours
} from './teacher-load.formulas'

// ─── Internal types ───────────────────────────────────────────────────────────

/** Суми годин — до сотих, щоб не накопичувати похибку плаваючої точки (8.91 + …). */
const round2 = (value: number): number => Math.round(value * 100) / 100

type HoursCategory = Exclude<keyof TotalHoursDto, 'subtotal'>

/** Ключ групи «без викладача» у зведенні за призначеннями. */
const UNASSIGNED_KEY = 'unassigned'

/**
 * До якої колонки зведення належить вид заняття з призначень. null — не
 * навантаження викладача (СПРС і консультації РНП у старих записах).
 */
const LESSON_CATEGORY: Record<LessonType, HoursCategory | null> = {
	LECTURE: 'lecture',
	PRACTICE: 'practicalLab',
	LAB: 'practicalLab',
	SEMINAR: 'seminar',
	CONSULTATION: null,
	SPRS: null,
	SEMESTER_CONTROL: 'controlAndExam',
	CONTROL_WORKS_CHECK: 'controlAndExam',
	PRE_CONTROL_CONSULTATION: 'controlAndExam',
	ATTESTATION_CONSULTATION: 'controlAndExam',
	PRACTICE_SUPERVISION: 'practiceSupervision',
	COURSE_WORK_SUPERVISION: 'courseWorkSupervision',
	COURSE_WORK_DEFENSE: 'courseWorkDefense',
	DIPLOMA_COMMITTEE: 'diplomaCommittee',
	ATTESTATION_COMMITTEE: 'diplomaCommittee',
	NORM_CONTROL: 'normControl'
}

function emptyTotals(): TotalHoursDto {
	return {
		lecture: 0,
		practicalLab: 0,
		seminar: 0,
		independent: 0,
		examPrep: 0,
		controlAndExam: 0,
		practiceSupervision: 0,
		courseWorkSupervision: 0,
		diplomaCommittee: 0,
		courseWorkDefense: 0,
		normControl: 0,
		subtotal: 0
	}
}

const TEACHER_ROW_SELECT = {
	id: true,
	firstName: true,
	lastName: true,
	middleName: true,
	skillName: true,
	positionName: true,
	universityFacultyChairFullName: true,
	universityFacultyChairShortName: true,
	rate: true
} as const

/** Плоский рядок, що описує один компонент-семестр для зведення навантаження. */
interface LoadRow {
	componentTermId: string
	teacherId: string | null
	teacher: {
		id: string
		firstName: string
		lastName: string
		middleName: string | null
		skillName: string | null
		positionName: string | null
		departmentName: string | null
		/** Ставка (0.25–1.5), з @default(1.0) завжди присутня */
		rate: number
	} | null
	componentId: string
	componentCode: string | null
	componentName: string
	semesterNumber: number
	groupCount: number
	studentCount: number
	lecture: number
	practical: number
	lab: number
	seminar: number
	independent: number
	examPrep: number
	/** Режим розподілу практик/лаб (визначає множник годин). */
	practiceMode: LoadDistributionMode
	labMode: LoadDistributionMode
	/** Кількість підгруп (≥2 → години діляться/множаться). */
	subgroupCount: number
	/** Форма підсумкового контролю (для розрахунку заліку/екзамену, п.14/16). */
	controlForm: TermControlForm | null
	/** Формат екзамену — усно/письмово (п.16). */
	examFormat: ExamFormat | null
	/** Кількість контрольних робіт: аудиторних (п.11) / самостійних (п.12). */
	controlWorksAuditoryCount: number
	controlWorksIndependentCount: number
	/** Тип освітнього компонента (для розрахунку керівництва практикою, п.17/18). */
	componentType: ComponentType
	/** Вид практики (лише для componentType=PRACTICE). */
	practiceType: PracticeType | null
	/** Тривалість практики в тижнях (лише для componentType=PRACTICE). */
	practiceDurationWeeks: number | null
	/** Чи має термін курсову роботу/проєкт (п.13). */
	hasCourseWork: boolean
	hasCourseProject: boolean
	/** Тип секції плану (для ставки курсового проєкту: загальнотехн./фахова, п.13). */
	sectionType: CurriculumSectionType
	/** Кількість членів комісії захисту дипломних робіт (п.20, лише DIPLOMA_PROJECT/QUALIFICATION_WORK_DEFENSE). */
	diplomaCommitteeSize: number
	/**
	 * Чи несе цей компонент комісію захисту: «Захист кваліфікаційної роботи», або
	 * «Дипломне проєктування», коли окремого захисту в плані немає (одна комісія на групу).
	 */
	hostsDiplomaCommittee: boolean
}

@Injectable()
export class TeacherLoadService {
	private readonly logger = new Logger(TeacherLoadService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly diplomaSupervisionService: DiplomaSupervisionService
	) {}

	// ── Public API ─────────────────────────────────────────────────────────────

	/**
	 * Генерує педагогічне навантаження для заданого робочого навчального плану.
	 *
	 * Алгоритм:
	 *   1. Завантажує WC → компонент-семестри (з викладачами і компонентами), зберігає порядок.
	 *   2. Завантажує активні групи версії та кількість студентів кожної.
	 *   3. Для кожного компонент-семестру будує LoadRow з урахуванням правил множення:
	 *        лекції × 1 (потоковий), решта × groupCount.
	 *   4. Групує по teacherId (null = без призначення).
	 *   5. Рахує нормативні сигнали (не блокуючі).
	 */
	public async generateByWorkingCurriculum(
		id: string
	): Promise<TeacherLoadDto> {
		this.logger.debug(`Generating teacher load for WC id=${id}`)

		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id },
			include: {
				version: {
					select: {
						id: true,
						curriculum: {
							select: {
								educationForm: true,
								entryYear: true,
								program: {
									select: {
										name: true,
										specialty: {
											select: { code: true, name: true }
										}
									}
								}
							}
						}
					}
				},
				componentTerms: {
					include: {
						teacher: {
							select: {
								id: true,
								firstName: true,
								lastName: true,
								middleName: true,
								skillName: true,
								positionName: true,
								universityFacultyChairFullName: true,
								universityFacultyChairShortName: true,
								rate: true
							}
						},
						componentTerm: {
							include: {
								component: {
									select: {
										id: true,
										code: true,
										name: true,
										section: {
											select: {
												orderIndex: true,
												sectionType: true
											}
										},
										orderIndex: true,
										componentType: true,
										practiceType: true
									}
								}
							}
						}
					},
					orderBy: [
						{
							componentTerm: {
								component: { section: { orderIndex: 'asc' } }
							}
						},
						{ componentTerm: { component: { orderIndex: 'asc' } } },
						{ componentTerm: { semesterNumber: 'asc' } }
					]
				}
			}
		})

		if (!wc)
			throw new NotFoundException('Робочий навчальний план не знайдено.')

		const activeGroups =
			await this.prisma.groupCurriculumAssignment.findMany({
				where: { versionId: wc.versionId, isActive: true },
				select: { groupId: true }
			})

		if (activeGroups.length === 0) {
			this.logger.warn(
				`WC id=${id}: no active groups — load will have groupCount=0`
			)
		}

		const groupIds = activeGroups.map(g => g.groupId)
		const groupCount = groupIds.length

		const studentCount =
			groupIds.length > 0
				? await this.prisma.student.count({
						where: { groupId: { in: groupIds } }
					})
				: 0

		const planHasDefense = wc.componentTerms.some(
			t =>
				t.componentTerm.component.componentType ===
				'QUALIFICATION_WORK_DEFENSE'
		)
		const rows = wc.componentTerms.map((wct): LoadRow => {
			const t = wct.teacher
			return {
				componentTermId: wct.componentTermId,
				teacherId: wct.teacherId,
				teacher:
					t !== null
						? {
								id: t.id,
								firstName: t.firstName,
								lastName: t.lastName,
								middleName: t.middleName,
								skillName: t.skillName,
								positionName: t.positionName,
								departmentName:
									t.universityFacultyChairShortName ??
									t.universityFacultyChairFullName ??
									null,
								rate: t.rate.toNumber()
							}
						: null,
				componentId: wct.componentTerm.component.id,
				componentCode: wct.componentTerm.component.code,
				componentName: effectiveSubjectName(
					wct.componentTerm.component.name,
					[wct]
				),
				semesterNumber: wct.componentTerm.semesterNumber,
				groupCount,
				studentCount,
				lecture: wct.lectureHours,
				practical: wct.practicalHours,
				lab: wct.labHours,
				seminar: wct.seminarHours,
				independent: wct.independentHours,
				examPrep: wct.consultationHours,
				practiceMode: wct.practiceMode,
				labMode: wct.labMode,
				subgroupCount:
					wct.subgroupCount ?? wct.componentTerm.subgroupCount ?? 1,
				controlForm: effectiveControlForm(
					wct.componentTerm.controlForm,
					[wct]
				),
				examFormat: wct.examFormat,
				controlWorksAuditoryCount: wct.controlWorksAuditoryCount,
				controlWorksIndependentCount: wct.controlWorksIndependentCount,
				componentType: wct.componentTerm.component.componentType,
				practiceType: wct.componentTerm.component.practiceType,
				practiceDurationWeeks:
					wct.practiceDurationWeeks?.toNumber() ?? null,
				hasCourseWork: wct.componentTerm.hasCourseWork,
				hasCourseProject: wct.componentTerm.hasCourseProject,
				sectionType: wct.componentTerm.component.section.sectionType,
				diplomaCommitteeSize: wct.diplomaCommitteeSize,
				hostsDiplomaCommittee:
					wct.componentTerm.component.componentType ===
						'QUALIFICATION_WORK_DEFENSE' ||
					(wct.componentTerm.component.componentType ===
						'DIPLOMA_PROJECT' &&
						!planHasDefense)
			}
		})

		// Якщо розподіл уже згенеровано — рахуємо за призначеннями (хто реально веде
		// кожне заняття, підгрупу, місце комісії); інакше — за викладачем компонента РНП.
		const entries =
			(await this.buildEntriesFromAssignments(id, rows)) ??
			this.groupAndAggregate(rows)
		await this.applyDiplomaSupervisionHours(entries, id)

		return {
			workingCurriculumId: id,
			academicYear: wc.academicYear,
			generatedAt: new Date().toISOString(),
			teachers: entries
		}
	}

	/**
	 * Додає персональне керівництво дипломними роботами (Наказ МОН №686, п.20) до
	 * підсумку кожного викладача. Масштабується на рівні одного робочого плану
	 * (не всього навчального року), щоб уникнути подвійного підрахунку при агрегації
	 * по кількох планах (`generateAllTeachersSummary`, `generateByTeacher`).
	 *
	 * Охоплює ВСІХ викладачів із реальними призначеннями в цьому плані — не лише тих,
	 * хто вже є в `entries` через `wct.teacherId`. Викладач, який у цьому плані ЛИШЕ
	 * керує дипломами (не відповідальний за жодний інший компонент), інакше ніколи б
	 * не отримав рядка в entries і «зникав» би зі зведення його навантаження.
	 */
	private async applyDiplomaSupervisionHours(
		entries: TeacherLoadEntryDto[],
		workingCurriculumId: string
	): Promise<void> {
		const diplomaHoursByTeacher =
			await this.diplomaSupervisionService.getTeachersDiplomaHoursByWorkingCurriculum(
				workingCurriculumId
			)
		if (diplomaHoursByTeacher.size === 0) return

		const knownTeacherIds = new Set<string>()
		for (const entry of entries) {
			if (entry.teacher === null) continue
			knownTeacherIds.add(entry.teacher.id)
			const diplomaHours =
				diplomaHoursByTeacher.get(entry.teacher.id) ?? 0
			if (diplomaHours === 0) continue

			const wasExceeded = entry.summary.teachingHoursExceeded
			entry.summary.totalTeachingHours = round2(
				entry.summary.totalTeachingHours + diplomaHours
			)
			entry.summary.teachingHoursExceeded =
				entry.summary.totalTeachingHours >
				entry.summary.teachingHoursLimit
			if (entry.summary.teachingHoursExceeded && !wasExceeded) {
				entry.summary.warnings.push(
					`Перевищено ліміт навчального навантаження ${entry.summary.teachingHoursLimit} год/рік ` +
						`з урахуванням керівництва дипломними роботами (Наказ МОН №686 п.20; фактично: ` +
						`${Math.round(entry.summary.totalTeachingHours)} год). Ст. 60 Закону №2745-VIII.`
				)
			}
		}

		const missingTeacherIds = [...diplomaHoursByTeacher.keys()].filter(
			id => !knownTeacherIds.has(id)
		)
		if (missingTeacherIds.length === 0) return

		const missingTeachers = await this.prisma.teacher.findMany({
			where: { id: { in: missingTeacherIds } },
			select: {
				id: true,
				firstName: true,
				lastName: true,
				middleName: true,
				skillName: true,
				positionName: true,
				universityFacultyChairShortName: true,
				universityFacultyChairFullName: true,
				rate: true
			}
		})
		for (const t of missingTeachers) {
			const diplomaHours = diplomaHoursByTeacher.get(t.id) ?? 0
			if (diplomaHours === 0) continue

			const limit = teachingHoursLimit(t.rate.toNumber())
			const teachingHoursExceeded = diplomaHours > limit
			const warnings: string[] = []
			if (teachingHoursExceeded) {
				warnings.push(
					`Перевищено ліміт навчального навантаження ${limit} год/рік ` +
						`лише керівництвом дипломними роботами (Наказ МОН №686 п.20; ` +
						`фактично: ${Math.round(diplomaHours)} год). Ст. 60 Закону №2745-VIII.`
				)
			}
			entries.push({
				teacher: this.teacherToSummary(t),
				summary: {
					totalTeachingHours: diplomaHours,
					teachingHoursLimit: limit,
					teachingHoursExceeded,
					disciplineCount: 0,
					warnings
				},
				components: []
			})
		}
	}

	/**
	 * Повертає всі робочі плани на заданий навчальний рік, де вказаний викладач
	 * є відповідальним хоча б за один компонент АБО керує/консультує дипломну
	 * роботу (`DiplomaSupervisionAssignment`), і генерує зведене навантаження.
	 */
	public async generateByTeacher(
		teacherId: string,
		academicYear?: string
	): Promise<TeacherLoadDto[]> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id: teacherId }
		})
		if (!teacher) throw new NotFoundException('Викладача не знайдено.')

		const [componentTermRows, diplomaRows, assignmentRows] =
			await Promise.all([
				this.prisma.workingCurriculumComponentTerm.findMany({
					where: {
						teacherId,
						...(academicYear
							? { workingCurriculum: { academicYear } }
							: {})
					},
					select: { workingCurriculumId: true },
					distinct: ['workingCurriculumId']
				}),
				// Викладач, який ЛИШЕ керує дипломами в плані (без wct.teacherId в
				// жодному іншому компоненті), інакше ніколи б не потрапив у список планів.
				this.prisma.diplomaSupervisionAssignment.findMany({
					where: {
						teacherId,
						...(academicYear ? { academicYear } : {})
					},
					select: { workingCurriculumId: true },
					distinct: ['workingCurriculumId']
				}),
				// Плани, де викладач є в призначеннях (основний або заміна заняття — місце
				// комісії, друга перевірка КР, нормоконтроль, підгрупа), навіть якщо в РНП
				// компонент записано на іншого.
				this.prisma.teacherLoadSubjectAssignment.findMany({
					where: {
						...(academicYear ? { academicYear } : {}),
						OR: [
							{ primaryTeacherId: teacherId },
							{
								lessonAssignments: {
									some: { overrideTeacherId: teacherId }
								}
							}
						]
					},
					select: { workingCurriculumId: true },
					distinct: ['workingCurriculumId']
				})
			])
		const wcIds = [
			...new Set([
				...componentTermRows.map(r => r.workingCurriculumId),
				...diplomaRows.map(r => r.workingCurriculumId),
				...assignmentRows.map(r => r.workingCurriculumId)
			])
		]

		const results = await Promise.all(
			wcIds.map(workingCurriculumId =>
				this.generateByWorkingCurriculum(workingCurriculumId)
			)
		)
		return results
	}

	/**
	 * Навантаження поточного користувача-викладача (для dashboard).
	 * Резолвить профіль викладача за userId сесії, агрегує його навантаження
	 * по всіх робочих планах (опційно — за навчальний рік).
	 */
	public async generateMyLoad(
		userId: string,
		academicYear?: string
	): Promise<MyTeacherLoadDto> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { userId },
			select: {
				id: true,
				firstName: true,
				lastName: true,
				middleName: true,
				skillName: true,
				positionName: true,
				universityFacultyChairShortName: true,
				universityFacultyChairFullName: true,
				rate: true
			}
		})

		const empty: MyTeacherLoadDto = {
			teacher: null,
			academicYear: academicYear ?? null,
			totalTeachingHours: 0,
			teachingHoursLimit: 0,
			teachingHoursExceeded: false,
			disciplineCount: 0,
			diplomaQuota: null,
			diplomaHoursPlanned: 0,
			diplomaHoursActual: 0,
			diplomaReviewHours: 0,
			plans: []
		}
		if (!teacher) return empty

		// Квота/факт керівництва дипломами — лише коли задано конкретний рік (квота
		// прив'язана до навчального року, а не до конкретного робочого плану).
		const diplomaLoad = academicYear
			? (
					await this.diplomaSupervisionService.getDiplomaYearlyLoadByAcademicYear(
						academicYear,
						[teacher.id]
					)
				).get(teacher.id)
			: undefined
		const diplomaQuota = diplomaLoad?.quota ?? null
		const diplomaHoursPlanned = diplomaLoad?.plannedHours ?? 0
		const diplomaHoursActual = diplomaLoad?.actualHours ?? 0
		const diplomaReviewHours = diplomaLoad?.reviewHours ?? 0
		// Факт уже увійшов у суму планів нижче (applyDiplomaSupervisionHours на рівні
		// кожного WC) — додаємо лише те, на що план перевищує вже врахований факт,
		// а години рецензування (в WC не входять) — повністю.
		const diplomaPlannedExtra =
			Math.max(0, diplomaHoursPlanned - diplomaHoursActual) +
			diplomaReviewHours

		const loads = await this.generateByTeacher(teacher.id, academicYear)
		if (loads.length === 0) {
			const limit = teachingHoursLimit(teacher.rate.toNumber())
			const total = diplomaPlannedExtra
			return {
				...empty,
				teacher: this.teacherToSummary(teacher),
				teachingHoursLimit: limit,
				totalTeachingHours: total,
				teachingHoursExceeded: total > limit,
				diplomaQuota,
				diplomaHoursPlanned,
				diplomaHoursActual,
				diplomaReviewHours
			}
		}

		// Людські назви планів.
		const labels = await this.buildWcLabels(
			loads.map(l => l.workingCurriculumId)
		)

		let total = 0
		const disciplines = new Set<string>()
		let summary: TeacherSummaryDto | null = null
		const plans = []

		for (const load of loads) {
			const entry = load.teachers.find(e => e.teacher?.id === teacher.id)
			if (!entry?.teacher) continue
			summary = entry.teacher
			total += entry.summary.totalTeachingHours
			entry.components.forEach(c => disciplines.add(c.componentName))
			plans.push({
				workingCurriculumId: load.workingCurriculumId,
				academicYear: load.academicYear,
				label:
					labels.get(load.workingCurriculumId) ?? load.academicYear,
				totalTeachingHours: entry.summary.totalTeachingHours,
				components: entry.components
			})
		}
		total = round2(total + diplomaPlannedExtra)

		const rate = summary?.rate ?? teacher.rate.toNumber()
		const limit = teachingHoursLimit(rate)
		return {
			teacher: summary ?? this.teacherToSummary(teacher),
			academicYear: academicYear ?? null,
			totalTeachingHours: total,
			teachingHoursLimit: limit,
			teachingHoursExceeded: total > limit,
			disciplineCount: disciplines.size,
			diplomaQuota,
			diplomaHoursPlanned,
			diplomaHoursActual,
			diplomaReviewHours,
			plans
		}
	}

	/**
	 * Зведене навантаження по ВСІХ викладачах за навчальний рік (для керівництва).
	 * Агрегує результати по всіх робочих планах року.
	 */
	public async generateAllTeachersSummary(
		academicYear: string
	): Promise<AllTeachersLoadDto> {
		const wcs = await this.prisma.workingCurriculum.findMany({
			where: { academicYear },
			select: { id: true }
		})

		const loads = await Promise.all(
			wcs.map(wc => this.generateByWorkingCurriculum(wc.id))
		)

		interface Acc {
			teacher: TeacherSummaryDto
			hours: number
			disciplines: Set<string>
			wcIds: Set<string>
		}
		const acc = new Map<string, Acc>()
		let unassignedComponents = 0

		for (const load of loads) {
			for (const entry of load.teachers) {
				if (!entry.teacher) {
					unassignedComponents += entry.components.length
					continue
				}
				const id = entry.teacher.id
				if (!acc.has(id)) {
					acc.set(id, {
						teacher: entry.teacher,
						hours: 0,
						disciplines: new Set(),
						wcIds: new Set()
					})
				}
				const a = acc.get(id)!
				a.hours += entry.summary.totalTeachingHours
				entry.components.forEach(c =>
					a.disciplines.add(c.componentName)
				)
				a.wcIds.add(load.workingCurriculumId)
			}
		}

		// Квота керівництва дипломами (рахується на рік, Ст. 60 №2745-VIII, а не на
		// окремий план) — доповнює факт, уже врахований вище через
		// applyDiplomaSupervisionHours кожного плану.
		const diplomaLoadByTeacher =
			await this.diplomaSupervisionService.getDiplomaYearlyLoadByAcademicYear(
				academicYear
			)
		// Викладач з оголошеною квотою, але без жодного іншого навантаження/реального
		// призначення цього року, інакше не потрапив би в acc — квота «зникла» б.
		const missingTeacherIds = [...diplomaLoadByTeacher.keys()].filter(
			id => !acc.has(id)
		)
		if (missingTeacherIds.length > 0) {
			const missingTeachers = await this.prisma.teacher.findMany({
				where: { id: { in: missingTeacherIds } },
				select: {
					id: true,
					firstName: true,
					lastName: true,
					middleName: true,
					skillName: true,
					positionName: true,
					universityFacultyChairShortName: true,
					universityFacultyChairFullName: true,
					rate: true
				}
			})
			for (const t of missingTeachers) {
				acc.set(t.id, {
					teacher: this.teacherToSummary(t),
					hours: 0,
					disciplines: new Set(),
					wcIds: new Set()
				})
			}
		}

		const rows = [...acc.entries()]
			.map(([teacherId, a]) => {
				const diplomaLoad = diplomaLoadByTeacher.get(teacherId)
				const plannedExtra = diplomaLoad
					? Math.max(
							0,
							diplomaLoad.plannedHours - diplomaLoad.actualHours
						) + diplomaLoad.reviewHours
					: 0
				const totalTeachingHours = round2(a.hours + plannedExtra)
				const limit = teachingHoursLimit(a.teacher.rate)
				return {
					teacher: a.teacher,
					totalTeachingHours,
					teachingHoursLimit: limit,
					teachingHoursExceeded: totalTeachingHours > limit,
					disciplineCount: a.disciplines.size,
					workingCurriculumCount: a.wcIds.size,
					diplomaQuota: diplomaLoad?.quota ?? null,
					diplomaHoursPlanned: diplomaLoad?.plannedHours ?? 0,
					diplomaHoursActual: diplomaLoad?.actualHours ?? 0,
					diplomaReviewHours: diplomaLoad?.reviewHours ?? 0
				}
			})
			.sort((x, y) => y.totalTeachingHours - x.totalTeachingHours)

		return {
			academicYear,
			generatedAt: new Date().toISOString(),
			rows,
			unassignedComponents
		}
	}

	/** Будує мапу workingCurriculumId → людська назва. */
	private async buildWcLabels(ids: string[]): Promise<Map<string, string>> {
		if (ids.length === 0) return new Map()
		const wcs = await this.prisma.workingCurriculum.findMany({
			where: { id: { in: ids } },
			select: {
				id: true,
				academicYear: true,
				version: {
					select: {
						curriculum: {
							select: {
								program: {
									select: {
										name: true,
										specialty: { select: { code: true } }
									}
								}
							}
						}
					}
				},
				// Групи — щоб розрізняти кілька планів однієї ОПП (3 і 4 курс).
				groupSnapshots: {
					where: { isActive: true },
					select: { group: { select: { name: true } } }
				}
			}
		})
		return new Map(
			wcs.map(wc => {
				const prog = wc.version.curriculum.program
				const groups = [
					...new Set(wc.groupSnapshots.map(g => g.group.name))
				].sort((a, b) => a.localeCompare(b, 'uk', { numeric: true }))
				const groupPart =
					groups.length > 0 ? `, гр. ${groups.join(', ')}` : ''
				return [
					wc.id,
					`${prog.specialty.code} ${prog.name} (${wc.academicYear}${groupPart})`
				]
			})
		)
	}

	private teacherToSummary(t: {
		id: string
		firstName: string
		lastName: string
		middleName: string | null
		skillName: string | null
		positionName: string | null
		universityFacultyChairShortName: string | null
		universityFacultyChairFullName: string | null
		rate: { toNumber(): number }
	}): TeacherSummaryDto {
		return {
			id: t.id,
			firstName: t.firstName,
			lastName: t.lastName,
			middleName: t.middleName,
			skillName: t.skillName,
			positionName: t.positionName,
			departmentName:
				t.universityFacultyChairShortName ??
				t.universityFacultyChairFullName ??
				null,
			rate: t.rate.toNumber()
		}
	}

	// ── Private helpers ────────────────────────────────────────────────────────

	/**
	 * Зведення за згенерованими призначеннями: кожне заняття йде ефективному
	 * викладачу (override ?? основний). Так враховуються підгрупи, заміни, місця
	 * комісій, другий перевіряючий КР і нормоконтроль — їх не виразити одним
	 * викладачем компонента в РНП. null — у плані ще немає призначень.
	 */
	private async buildEntriesFromAssignments(
		workingCurriculumId: string,
		rows: LoadRow[]
	): Promise<TeacherLoadEntryDto[] | null> {
		const subjects =
			await this.prisma.teacherLoadSubjectAssignment.findMany({
				where: { workingCurriculumId },
				select: {
					curriculumComponentTermId: true,
					primaryTeacherId: true,
					lessonAssignments: {
						select: {
							lessonType: true,
							hours: true,
							overrideTeacherId: true
						}
					}
				}
			})
		if (subjects.length === 0) return null

		// teacherKey (UNASSIGNED_KEY = без викладача) → termId → години
		const totals = new Map<string, Map<string, TotalHoursDto>>()
		for (const sa of subjects) {
			for (const la of sa.lessonAssignments) {
				const category = LESSON_CATEGORY[la.lessonType]
				if (category === null) continue
				const key =
					la.overrideTeacherId ??
					sa.primaryTeacherId ??
					UNASSIGNED_KEY
				let byTerm = totals.get(key)
				if (byTerm === undefined) {
					byTerm = new Map()
					totals.set(key, byTerm)
				}
				let t = byTerm.get(sa.curriculumComponentTermId)
				if (t === undefined) {
					t = emptyTotals()
					byTerm.set(sa.curriculumComponentTermId, t)
				}
				const hours = la.hours.toNumber()
				t[category] = round2(t[category] + hours)
				t.subtotal = round2(t.subtotal + hours)
			}
		}

		const teacherIds = [...totals.keys()].filter(k => k !== UNASSIGNED_KEY)
		const teachers =
			teacherIds.length > 0
				? await this.prisma.teacher.findMany({
						where: { id: { in: teacherIds } },
						select: TEACHER_ROW_SELECT
					})
				: []
		const teacherById = new Map(
			teachers.map(t => [
				t.id,
				{
					id: t.id,
					firstName: t.firstName,
					lastName: t.lastName,
					middleName: t.middleName,
					skillName: t.skillName,
					positionName: t.positionName,
					departmentName:
						t.universityFacultyChairShortName ??
						t.universityFacultyChairFullName ??
						null,
					rate: t.rate.toNumber()
				}
			])
		)

		// Порядок викладачів — за першою появою в порядку РНП, «без викладача» в кінці.
		const order: string[] = []
		for (const row of rows) {
			for (const [key, byTerm] of totals) {
				if (byTerm.has(row.componentTermId) && !order.includes(key))
					order.push(key)
			}
		}
		const sortedKeys = [
			...order.filter(k => k !== UNASSIGNED_KEY),
			...(order.includes(UNASSIGNED_KEY) ? [UNASSIGNED_KEY] : [])
		]

		const entries: TeacherLoadEntryDto[] = []
		for (const key of sortedKeys) {
			const byTerm = totals.get(key)
			if (byTerm === undefined) continue
			const teacher =
				key === UNASSIGNED_KEY ? null : (teacherById.get(key) ?? null)
			if (key !== UNASSIGNED_KEY && teacher === null) continue

			const teacherRows: LoadRow[] = []
			const components: LoadComponentDto[] = []
			for (const row of rows) {
				const totalHours = byTerm.get(row.componentTermId)
				if (totalHours === undefined || totalHours.subtotal === 0)
					continue
				teacherRows.push({
					...row,
					teacherId: teacher?.id ?? null,
					teacher
				})
				components.push({
					componentCode: row.componentCode,
					componentName: row.componentName,
					semesterNumber: row.semesterNumber,
					groupCount: row.groupCount,
					studentCount: row.studentCount,
					hoursPerGroup: {
						lecture: row.lecture,
						practicalLab: row.practical + row.lab,
						seminar: row.seminar,
						independent: row.independent,
						examPrep: row.examPrep
					},
					totalHours
				})
			}
			if (components.length === 0) continue

			entries.push({
				teacher:
					teacher !== null ? this.mapTeacherSummary(teacher) : null,
				summary: this.buildSummary(teacherRows, components),
				components
			})
		}
		return entries
	}

	private groupAndAggregate(rows: LoadRow[]): TeacherLoadEntryDto[] {
		const groupOrder: Array<string | null> = []
		const grouped = new Map<string | null, LoadRow[]>()

		for (const row of rows) {
			const key = row.teacherId
			if (!grouped.has(key)) {
				grouped.set(key, [])
				groupOrder.push(key)
			}
			grouped.get(key)!.push(row)
		}

		const sortedKeys = [
			...groupOrder.filter((k): k is string => k !== null),
			...(groupOrder.includes(null) ? [null] : [])
		]

		return sortedKeys.map(key => {
			const groupRows = grouped.get(key) ?? []
			const teacher = groupRows[0]?.teacher ?? null
			const components = groupRows.map(r => this.buildComponent(r))
			const summary = this.buildSummary(groupRows, components)

			return {
				teacher:
					teacher !== null ? this.mapTeacherSummary(teacher) : null,
				summary,
				components
			}
		})
	}

	private buildComponent(row: LoadRow): LoadComponentDto {
		const {
			lecture,
			practical,
			lab,
			seminar,
			independent,
			examPrep,
			groupCount,
			studentCount,
			practiceMode,
			labMode,
			subgroupCount,
			controlForm,
			examFormat,
			controlWorksAuditoryCount,
			controlWorksIndependentCount,
			componentType,
			practiceType,
			practiceDurationWeeks,
			hasCourseWork,
			hasCourseProject,
			sectionType,
			diplomaCommitteeSize
		} = row
		const practicalLab = practical + lab

		const hoursPerGroup: HoursPerGroupDto = {
			lecture,
			practicalLab,
			seminar,
			independent,
			examPrep
		}

		// Множники узгоджені з generate() призначень:
		//  • поділ на підгрупи (≥2) множить ВСІ види занять (кожна підгрупа окремо);
		//  • практики/лаб додатково ×groupCount у режимі PER_GROUP;
		//  • лекції/семінари поза підгрупами — потокові (×1).
		const sub = subgroupCount >= 2 ? subgroupCount : 1
		// Керівництво практикою (Наказ МОН №686, п.17/18) — навчальна практика множиться на
		// підгрупи (як і practical/lab), виробнича вже враховує studentCount напряму.
		const practiceSupervision = computePracticeSupervisionHours(
			componentType,
			practiceType,
			practiceDurationWeeks,
			studentCount,
			subgroupCount
		)
		// Коли керівництво практикою пораховане, воно й є всією роботою викладача:
		// години практики з РНП, залік і консультація — час здобувача (як у тарифікації).
		const isSupervisedPractice = practiceSupervision > 0
		// Дипломні компоненти: години РНП — робота здобувача; навантаження — це комісія
		// нижче та персональне керівництво (DiplomaSupervisionService), як у generate().
		const isDiplomaComponent =
			componentType === 'DIPLOMA_PROJECT' ||
			componentType === 'QUALIFICATION_WORK_DEFENSE'
		const skipClassroomHours = isSupervisedPractice || isDiplomaComponent
		const practiceMul =
			(practiceMode === 'PER_GROUP' ? groupCount : 1) * sub
		const labMul = (labMode === 'PER_GROUP' ? groupCount : 1) * sub
		const practicalLabTotal = skipClassroomHours
			? 0
			: practical * practiceMul + lab * labMul
		const lectureTotal = skipClassroomHours ? 0 : lecture * sub
		const seminarTotal = skipClassroomHours ? 0 : seminar * sub
		// СПРС і семестрові консультації РНП — обсяг роботи здобувача, а не викладача
		// (у тарифікації їх немає). У hoursPerGroup лишаються довідково, у суми не входять.
		const independentTotal = 0
		const examPrepTotal = 0

		// Заліки/екзамени/контрольні/консультації перед контролем (Наказ МОН №686,
		// п.10/11/12/14/16) — не множаться на підгрупи, формула вже враховує
		// groupCount/studentCount напряму.
		const controlAndExam = skipClassroomHours
			? 0
			: computeSemesterControlHours(
					controlForm,
					examFormat,
					groupCount,
					studentCount
				) +
				computeControlWorksCheckHours(
					controlWorksAuditoryCount,
					controlWorksIndependentCount,
					studentCount
				) +
				computePreControlConsultationHours(controlForm, groupCount)

		// Керівництво курсовими роботами/проєктами (Наказ МОН №686, п.13) — на студента,
		// без множення на підгрупи (керує один викладач незалежно від поділу групи).
		const courseWorkSupervision = computeCourseWorkSupervisionHours(
			hasCourseWork,
			hasCourseProject,
			sectionType,
			studentCount
		)

		// Комісія захисту дипломних робіт (Наказ МОН №686, п.20) — 0.5 год кожному члену
		// комісії на кожного студента; лише для дипломних/кваліфікаційних компонентів.
		// Персональне керівництво дипломом (16 год/студента) сюди НЕ входить — воно
		// прив'язане до конкретного студента, а не до групи, і рахується окремо через
		// DiplomaSupervisionService (додається до підсумку викладача в buildSummary()).
		const diplomaCommittee = row.hostsDiplomaCommittee
			? NORM_DIPLOMA_COMMITTEE_HOURS_PER_MEMBER *
				diplomaCommitteeSize *
				studentCount
			: 0

		const totalHours: TotalHoursDto = {
			lecture: lectureTotal, // ×subgroups
			practicalLab: practicalLabTotal, // ×groupCount (PER_GROUP) ×subgroups
			seminar: seminarTotal, // ×subgroups
			independent: independentTotal, // ×subgroups
			examPrep: examPrepTotal, // ×subgroups
			controlAndExam,
			practiceSupervision,
			courseWorkSupervision,
			diplomaCommittee,
			courseWorkDefense: 0,
			normControl: 0,
			subtotal:
				lectureTotal +
				practicalLabTotal +
				seminarTotal +
				independentTotal +
				examPrepTotal +
				controlAndExam +
				practiceSupervision +
				courseWorkSupervision +
				diplomaCommittee
		}

		return {
			componentCode: row.componentCode,
			componentName: row.componentName,
			semesterNumber: row.semesterNumber,
			groupCount: row.groupCount,
			studentCount: row.studentCount,
			hoursPerGroup,
			totalHours
		}
	}

	private buildSummary(
		rows: LoadRow[],
		components: LoadComponentDto[]
	): TeacherLoadSummaryDto {
		const totalTeachingHours = round2(
			components.reduce(
				(s, c) =>
					s +
					c.totalHours.lecture +
					c.totalHours.practicalLab +
					c.totalHours.seminar +
					c.totalHours.independent +
					c.totalHours.examPrep +
					c.totalHours.controlAndExam +
					c.totalHours.practiceSupervision +
					c.totalHours.courseWorkSupervision +
					c.totalHours.diplomaCommittee +
					c.totalHours.courseWorkDefense +
					c.totalHours.normControl,
				0
			)
		)

		// Ставка береться з першого рядка групи (всі рядки одного викладача)
		const rate = rows[0]?.teacher?.rate ?? 1.0
		const limit = teachingHoursLimit(rate)
		const teachingHoursExceeded =
			rows[0]?.teacher !== null ? totalTeachingHours > limit : false

		const disciplineCount = new Set(rows.map(r => r.componentId)).size

		const warnings: string[] = []
		if (teachingHoursExceeded) {
			warnings.push(
				`Перевищено ліміт навчального навантаження ${limit} год/рік ` +
					`(${NORM_TEACHING_HOURS_PER_RATE} год × ${rate} ставки; фактично: ${totalTeachingHours} год). ` +
					`Ст. 60 Закону №2745-VIII.`
			)
		}
		if (disciplineCount > NORM_MAX_DISCIPLINES) {
			warnings.push(
				`Більше ${NORM_MAX_DISCIPLINES} дисциплін (фактично: ${disciplineCount}). ` +
					`Рекомендований норматив Наказу МОН №686.`
			)
		}

		return {
			totalTeachingHours,
			teachingHoursLimit: limit,
			teachingHoursExceeded,
			disciplineCount,
			warnings
		}
	}

	private mapTeacherSummary(
		t: NonNullable<LoadRow['teacher']>
	): TeacherSummaryDto {
		return {
			id: t.id,
			firstName: t.firstName,
			lastName: t.lastName,
			middleName: t.middleName,
			skillName: t.skillName,
			positionName: t.positionName,
			departmentName: t.departmentName,
			rate: t.rate
		}
	}
}
