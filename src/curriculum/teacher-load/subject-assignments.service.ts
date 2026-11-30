import {
	BadRequestException,
	ConflictException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { LessonType, LoadDistributionMode } from '@prisma/client'
import { randomUUID } from 'crypto'
import type { Request } from 'express'

import {
	effectiveControlForm,
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'

import { DiplomaSupervisionService } from './diploma-supervision.service'
import type {
	ConfirmSubjectAssignmentsDto,
	ConfirmSubjectAssignmentsResultDto,
	LessonAssignmentDto,
	RevokeSubjectAssignmentsDto,
	RevokeSubjectAssignmentsResultDto,
	SetDistributionModeDto,
	SubjectAssignmentDto,
	TeacherRefDto,
	UpdateLessonAssignmentDto,
	UpdateSubjectAssignmentDto
} from './dto/subject-assignment.dto'
import {
	MIN_PRACTICE_SUBGROUP_SIZE,
	MIN_SUBGROUP_SIZE,
	NORM_ATTESTATION_CONSULTATION_HOURS_PER_GROUP,
	NORM_ATTESTATION_HOURS_PER_STUDENT_PER_MEMBER,
	NORM_COURSE_WORK_DEFENSE_HOURS_PER_STUDENT,
	NORM_DIPLOMA_COMMITTEE_HOURS_PER_MEMBER,
	NORM_DIPLOMA_NORM_CONTROL_HOURS_PER_STUDENT,
	NORM_MAX_DIPLOMA_WORKS_PER_TEACHER,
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

// ─── Prisma includes ──────────────────────────────────────────────────────────

/** Поля викладача, необхідні для TeacherRefDto */
/**
 * Види занять, що є обсягом роботи здобувача, а не навантаженням викладача:
 * СПРС і семестрові консультації з РНП (у тарифікації коледжу їх немає).
 */
const NON_TEACHER_LESSON_TYPES: LessonType[] = ['SPRS', 'CONSULTATION']

/** Години призначень — до сотих (Decimal(7,2)): 0.33 × 27 = 8.91, як у тарифікації. */
const roundHours = (value: number): number => Math.round(value * 100) / 100

/**
 * Види, які можуть лишатися без викладача на момент наказу (лише попередження):
 * комісія захисту диплома, другий перевіряючий КР і нормоконтроль. Записи з ЛИШЕ
 * цими видами створюються без основного викладача — призначаються окремо.
 */
const OPTIONAL_LESSON_TYPES: LessonType[] = [
	'DIPLOMA_COMMITTEE',
	'COURSE_WORK_DEFENSE',
	'NORM_CONTROL'
]

/**
 * Суфікс ключа збереження для окремих записів, що ділять (термін, група) з іншими:
 * інакше їхній порожній основний викладач перетер би викладача курсової при
 * перегенерації.
 */
function separateSubjectSuffix(
	lessonTypes: readonly LessonType[]
): string | null {
	if (lessonTypes.length === 0) return null
	if (lessonTypes.every(t => t === 'NORM_CONTROL')) return ':norm-control'
	if (lessonTypes.every(t => t === 'COURSE_WORK_DEFENSE'))
		return ':course-work-defense'
	return null
}

const TEACHER_SELECT = {
	id: true,
	lastName: true,
	firstName: true,
	middleName: true,
	positionName: true,
	universityFacultyChairShortName: true,
	universityFacultyChairFullName: true,
	rate: true
} satisfies Prisma.TeacherSelect

const SUBJECT_INCLUDE = {
	primaryTeacher: { select: TEACHER_SELECT },
	group: { select: { id: true, name: true } },
	curriculumComponentTerm: {
		include: {
			component: {
				select: {
					id: true,
					code: true,
					name: true,
					section: { select: { orderIndex: true } },
					orderIndex: true
				}
			},
			workingTerms: WORKING_OVERRIDES_ARGS
		}
	},
	lessonAssignments: {
		include: { overrideTeacher: { select: TEACHER_SELECT } },
		orderBy: [
			{ lessonType: 'asc' as const },
			{ subgroupNumber: 'asc' as const }
		]
	}
} satisfies Prisma.TeacherLoadSubjectAssignmentInclude

type SubjectRow = Prisma.TeacherLoadSubjectAssignmentGetPayload<{
	include: typeof SUBJECT_INCLUDE
}>

type TeacherSelectResult = Prisma.TeacherGetPayload<{
	select: typeof TEACHER_SELECT
}>

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class SubjectAssignmentsService {
	private readonly logger = new Logger(SubjectAssignmentsService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly diplomaSupervisionService: DiplomaSupervisionService
	) {}

	// ── Public API ─────────────────────────────────────────────────────────────

	/**
	 * Генерує DRAFT subject assignments із бюджету годин робочого плану.
	 *
	 * Правила розподілу:
	 *  - LECTURE + PRACTICE / LAB / SEMINAR (усі потокові аудиторні види занять
	 *      терміну) → ОДИН спільний stream subject (groupId = null) з окремим
	 *      lesson row на кожен вид заняття;
	 *  - СПРС і семестрові консультації з РНП — обсяг роботи здобувача, а не
	 *      викладача (у тарифікації їх немає), тож lesson rows для них не створюються;
	 *      PRACTICE / LAB при subgroupCount >= 2 → окремий lesson row на кожну підгрупу
	 *
	 * Якщо DRAFT-записи вже існують — вони перегенеровуються.
	 * primaryTeacher і overrideTeacher зберігаються.
	 * CONFIRMED-записи ніколи не чіпаються.
	 */
	public async generate(
		workingCurriculumId: string,
		userId: string
	): Promise<SubjectAssignmentDto[]> {
		this.logger.log(
			`Generating subject assignments for WC id=${workingCurriculumId}`
		)

		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id: workingCurriculumId },
			include: {
				componentTerms: {
					include: {
						componentTerm: {
							select: {
								id: true,
								subgroupCount: true,
								controlForm: true,
								hasCourseWork: true,
								hasCourseProject: true,
								component: {
									select: {
										componentType: true,
										practiceType: true,
										section: {
											select: { sectionType: true }
										}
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
		const groupIds = activeGroups.map(g => g.groupId)

		// Кількість студентів по кожній групі — для заліків/екзаменів/контрольних (п.11/12/14/16),
		// де норма визначається на студента, а не на групу як ціле.
		const studentCounts =
			groupIds.length > 0
				? await this.prisma.student.groupBy({
						by: ['groupId'],
						where: {
							groupId: { in: groupIds },
							...activeStudentWhere()
						},
						_count: { id: true }
					})
				: []
		const studentCountByGroup = new Map(
			studentCounts.map(s => [s.groupId, s._count.id])
		)

		// Зберігаємо призначення з існуючих DRAFT
		const existingSubjects =
			await this.prisma.teacherLoadSubjectAssignment.findMany({
				where: { workingCurriculumId, status: 'DRAFT' },
				include: {
					lessonAssignments: {
						select: {
							lessonType: true,
							subgroupNumber: true,
							overrideTeacherId: true
						}
					}
				}
			})

		// savedPrimary: "${termId}:${groupId ?? 'stream'}" → primaryTeacherId
		const savedPrimary = new Map<string, string | null>()
		// savedOverride: "${termId}:${groupId ?? 'stream'}:${lessonType}:${subgroup}" → overrideTeacherId
		const savedOverride = new Map<string, string | null>()

		for (const sa of existingSubjects) {
			const sk =
				`${sa.curriculumComponentTermId}:${sa.groupId ?? 'stream'}` +
				(separateSubjectSuffix(
					sa.lessonAssignments.map(la => la.lessonType)
				) ?? '')
			savedPrimary.set(sk, sa.primaryTeacherId)
			for (const la of sa.lessonAssignments) {
				if (la.overrideTeacherId !== null) {
					// ключ включає subgroupNumber щоб різнити підгрупи
					savedOverride.set(
						`${sk}:${la.lessonType}:${la.subgroupNumber ?? 'null'}`,
						la.overrideTeacherId
					)
				}
			}
		}

		// Будуємо нові рядки
		type SubjectInput = Prisma.TeacherLoadSubjectAssignmentCreateManyInput
		type LessonInput = Prisma.TeacherLoadLessonAssignmentCreateManyInput

		const subjectRows: SubjectInput[] = []
		const lessonRows: LessonInput[] = []

		// Додає lesson-рядки для типу заняття; PRACTICE/LAB з subgroupCount >= 2
		// розбиваються на підгрупи (окремий рядок на кожну) для різних викладачів.
		const pushLessons = (
			saId: string,
			sk: string,
			type: LessonType,
			hours: number,
			subgroupCount: number
		): void => {
			// Поділ на підгрупи охоплює ВСІ види занять: кожна підгрупа ведеться
			// окремо (свій викладач, повні години). Тип заняття не обмежує поділ.
			const canSplit = subgroupCount >= 2
			if (canSplit) {
				for (let sg = 1; sg <= subgroupCount; sg++) {
					lessonRows.push({
						id: randomUUID(),
						subjectAssignmentId: saId,
						lessonType: type,
						subgroupNumber: sg,
						hours,
						overrideTeacherId:
							savedOverride.get(`${sk}:${type}:${sg}`) ?? null
					})
				}
			} else {
				lessonRows.push({
					id: randomUUID(),
					subjectAssignmentId: saId,
					lessonType: type,
					subgroupNumber: null,
					hours,
					overrideTeacherId:
						savedOverride.get(`${sk}:${type}:null`) ?? null
				})
			}
		}

		// Комісія захисту — одна на групу (як у тарифікації): на «Захисті
		// кваліфікаційної роботи», а на «Дипломному проєктуванні» — лише якщо
		// окремого компонента захисту в плані немає.
		const planHasDefense = wc.componentTerms.some(
			t =>
				t.componentTerm.component.componentType ===
				'QUALIFICATION_WORK_DEFENSE'
		)

		for (const wct of wc.componentTerms) {
			const termId = wct.componentTermId
			const year = wc.academicYear
			const subgroupCount =
				wct.subgroupCount ?? wct.componentTerm.subgroupCount ?? 1
			const { componentType, practiceType } = wct.componentTerm.component
			// Дипломні компоненти: п.20 Наказу №686 охоплює керівництво, консультування,
			// рецензування й захист (до 20 год на здобувача) — це DiplomaSupervisionAssignment
			// і комісія нижче. Години РНП (270/90 год «практичних») — обсяг роботи
			// здобувача, а не викладацьке навантаження, тож потокових/контрольних записів
			// для них не створюємо — інакше цілі сотні годин лягли б на одного викладача.
			const isDiplomaComponent =
				componentType === 'DIPLOMA_PROJECT' ||
				componentType === 'QUALIFICATION_WORK_DEFENSE'
			// Практика з визначеними типом і тривалістю: усю роботу викладача покриває
			// керівництво практикою (п.17/18) нижче. Години практики з РНП, залік і
			// консультація перед ним — це час здобувача; тарифікація їх не містить
			// (переддипломна: лише 81 год керівництва, а не 135 + 81 + 2 + 2).
			const isSupervisedPractice =
				computePracticeSupervisionHours(
					componentType,
					practiceType,
					wct.practiceDurationWeeks?.toNumber() ?? null,
					1
				) > 0
			const skipClassroomHours =
				isDiplomaComponent || isSupervisedPractice

			// ── Потоковий subject: усі потокові види занять одного терміну ───────────
			// Лекції + семінари/консультації/СПРС + практики/лаб у режимі STREAM належать
			// ОДНОМУ subject'у (groupId = null). Раніше лекції та решта потокових типів
			// створювались як ДВА окремих DRAFT-записи з однаковим ключем `${termId}:stream` —
			// другий запис не потрапляв у UI-картку призначення викладача і лишався
			// незаповненим, через що confirm() блокував наказ уже після того, як усі видимі
			// ОК отримали викладача. PER_GROUP-практики/лаб ідуть нижче окремими subject'ами.
			// СПРС (independentHours) і семестрові консультації РНП (consultationHours) —
			// не навантаження викладача: тарифікація їх не містить, а консультації перед
			// контролем (п.10) рахуються окремо як PRE_CONTROL_CONSULTATION.
			const streamTypes: Array<[LessonType, number]> = []
			if (wct.lectureHours > 0)
				streamTypes.push(['LECTURE', wct.lectureHours])
			streamTypes.push(['SEMINAR', wct.seminarHours])
			if (wct.practiceMode === 'STREAM')
				streamTypes.push(['PRACTICE', wct.practicalHours])
			if (wct.labMode === 'STREAM')
				streamTypes.push(['LAB', wct.labHours])
			const activeStreamTypes = skipClassroomHours
				? []
				: streamTypes.filter(([, h]) => h > 0)

			if (activeStreamTypes.length > 0) {
				const sk = `${termId}:stream`
				const saId = randomUUID()
				subjectRows.push({
					id: saId,
					workingCurriculumId,
					curriculumComponentTermId: termId,
					groupId: null,
					academicYear: year,
					primaryTeacherId: savedPrimary.get(sk) ?? null,
					assignedById: userId,
					status: 'DRAFT'
				})
				for (const [type, hours] of activeStreamTypes) {
					pushLessons(saId, sk, type, hours, subgroupCount)
				}
			}

			// ── Per-group subjects: практики/лаб у режимі PER_GROUP ───────────────────
			// Окремий subject на кожну активну групу — щоб призначати різних викладачів.
			const perGroupTypes: Array<[LessonType, number]> = []
			if (wct.practiceMode === 'PER_GROUP' && wct.practicalHours > 0) {
				perGroupTypes.push(['PRACTICE', wct.practicalHours])
			}
			if (wct.labMode === 'PER_GROUP' && wct.labHours > 0) {
				perGroupTypes.push(['LAB', wct.labHours])
			}

			if (perGroupTypes.length > 0 && !skipClassroomHours) {
				for (const gid of groupIds) {
					const sk = `${termId}:${gid}`
					const saId = randomUUID()
					subjectRows.push({
						id: saId,
						workingCurriculumId,
						curriculumComponentTermId: termId,
						groupId: gid,
						academicYear: year,
						primaryTeacherId: savedPrimary.get(sk) ?? null,
						assignedById: userId,
						status: 'DRAFT'
					})
					for (const [type, hours] of perGroupTypes) {
						pushLessons(saId, sk, type, hours, subgroupCount)
					}
				}
			}

			// ── Per-group subjects: заліки/екзамени/контрольні (п.11/12/14/16) ────────
			// Завжди по групах (кожна група проходить контроль окремо), без поділу на
			// підгрупи. Дробові норми Наказу №686 (0.25/0.33/0.5) зберігаються до сотих.
			for (const gid of skipClassroomHours ? [] : groupIds) {
				const studentCount = studentCountByGroup.get(gid) ?? 0
				const semesterControlHours = roundHours(
					computeSemesterControlHours(
						effectiveControlForm(wct.componentTerm.controlForm, [
							wct
						]),
						wct.examFormat,
						1,
						studentCount
					)
				)
				const controlWorksHours = roundHours(
					computeControlWorksCheckHours(
						wct.controlWorksAuditoryCount,
						wct.controlWorksIndependentCount,
						studentCount
					)
				)
				const preControlConsultationHours = roundHours(
					computePreControlConsultationHours(
						effectiveControlForm(wct.componentTerm.controlForm, [
							wct
						]),
						1
					)
				)

				if (
					semesterControlHours === 0 &&
					controlWorksHours === 0 &&
					preControlConsultationHours === 0
				)
					continue

				const sk = `${termId}:${gid}`
				const saId = randomUUID()
				subjectRows.push({
					id: saId,
					workingCurriculumId,
					curriculumComponentTermId: termId,
					groupId: gid,
					academicYear: year,
					primaryTeacherId: savedPrimary.get(sk) ?? null,
					assignedById: userId,
					status: 'DRAFT'
				})
				if (semesterControlHours > 0) {
					lessonRows.push({
						id: randomUUID(),
						subjectAssignmentId: saId,
						lessonType: 'SEMESTER_CONTROL',
						subgroupNumber: null,
						hours: semesterControlHours,
						overrideTeacherId:
							savedOverride.get(`${sk}:SEMESTER_CONTROL:null`) ??
							null
					})
				}
				if (controlWorksHours > 0) {
					lessonRows.push({
						id: randomUUID(),
						subjectAssignmentId: saId,
						lessonType: 'CONTROL_WORKS_CHECK',
						subgroupNumber: null,
						hours: controlWorksHours,
						overrideTeacherId:
							savedOverride.get(
								`${sk}:CONTROL_WORKS_CHECK:null`
							) ?? null
					})
				}
				if (preControlConsultationHours > 0) {
					lessonRows.push({
						id: randomUUID(),
						subjectAssignmentId: saId,
						lessonType: 'PRE_CONTROL_CONSULTATION',
						subgroupNumber: null,
						hours: preControlConsultationHours,
						overrideTeacherId:
							savedOverride.get(
								`${sk}:PRE_CONTROL_CONSULTATION:null`
							) ?? null
					})
				}
			}

			// ── Per-group subjects: керівництво практикою (п.17/18) ───────────────────
			// Завжди по групах, з підтримкою поділу на підгрупи (18 год/тижд на кожну
			// підгрупу для навчальної практики — pushLessons() розбиває автоматично).
			if (componentType === 'PRACTICE') {
				for (const gid of groupIds) {
					const studentCount = studentCountByGroup.get(gid) ?? 0
					const practiceHours = roundHours(
						computePracticeSupervisionHours(
							componentType,
							practiceType,
							wct.practiceDurationWeeks?.toNumber() ?? null,
							studentCount
						)
					)
					if (practiceHours === 0) continue

					const sk = `${termId}:${gid}`
					const saId = randomUUID()
					subjectRows.push({
						id: saId,
						workingCurriculumId,
						curriculumComponentTermId: termId,
						groupId: gid,
						academicYear: year,
						primaryTeacherId: savedPrimary.get(sk) ?? null,
						assignedById: userId,
						status: 'DRAFT'
					})
					pushLessons(
						saId,
						sk,
						'PRACTICE_SUPERVISION',
						practiceHours,
						subgroupCount
					)
				}
			}

			// ── Per-group subjects: керівництво курсовими роботами/проєктами (п.13) ──
			// На студента, без поділу на підгрупи — курсовою керує один викладач
			// незалежно від того, чи ділиться група на практичні підгрупи.
			const { hasCourseWork, hasCourseProject } = wct.componentTerm
			if (hasCourseWork || hasCourseProject) {
				for (const gid of groupIds) {
					const studentCount = studentCountByGroup.get(gid) ?? 0
					const courseWorkHours = roundHours(
						computeCourseWorkSupervisionHours(
							hasCourseWork,
							hasCourseProject,
							wct.componentTerm.component.section.sectionType,
							studentCount
						)
					)
					if (courseWorkHours === 0) continue

					const sk = `${termId}:${gid}`
					const saId = randomUUID()
					subjectRows.push({
						id: saId,
						workingCurriculumId,
						curriculumComponentTermId: termId,
						groupId: gid,
						academicYear: year,
						primaryTeacherId: savedPrimary.get(sk) ?? null,
						assignedById: userId,
						status: 'DRAFT'
					})
					lessonRows.push({
						id: randomUUID(),
						subjectAssignmentId: saId,
						lessonType: 'COURSE_WORK_SUPERVISION',
						subgroupNumber: null,
						hours: courseWorkHours,
						overrideTeacherId:
							savedOverride.get(
								`${sk}:COURSE_WORK_SUPERVISION:null`
							) ?? null
					})

					// Перевірка КР (0.33 год/здобувача): перше місце — керівник КР (цей
					// запис), друге — окремий запис без викладача, призначається іншому.
					const defenseHours = roundHours(
						NORM_COURSE_WORK_DEFENSE_HOURS_PER_STUDENT *
							studentCount
					)
					if (defenseHours > 0) {
						lessonRows.push({
							id: randomUUID(),
							subjectAssignmentId: saId,
							lessonType: 'COURSE_WORK_DEFENSE',
							subgroupNumber: null,
							hours: defenseHours,
							overrideTeacherId:
								savedOverride.get(
									`${sk}:COURSE_WORK_DEFENSE:null`
								) ?? null
						})

						const secondSk = `${sk}:course-work-defense`
						const secondId = randomUUID()
						subjectRows.push({
							id: secondId,
							workingCurriculumId,
							curriculumComponentTermId: termId,
							groupId: gid,
							academicYear: year,
							primaryTeacherId:
								savedPrimary.get(secondSk) ?? null,
							assignedById: userId,
							status: 'DRAFT'
						})
						lessonRows.push({
							id: randomUUID(),
							subjectAssignmentId: secondId,
							lessonType: 'COURSE_WORK_DEFENSE',
							subgroupNumber: null,
							hours: defenseHours,
							overrideTeacherId:
								savedOverride.get(
									`${secondSk}:COURSE_WORK_DEFENSE:null`
								) ?? null
						})
					}
				}
			}

			// ── Per-group subjects: нормоконтроль дипломних робіт ─────────────────────
			// 1 год на здобувача, один викладач. Лише на «Дипломному проєктуванні» —
			// на «Захисті» не дублюємо (у тарифікації один рядок на групу).
			if (componentType === 'DIPLOMA_PROJECT') {
				for (const gid of groupIds) {
					const studentCount = studentCountByGroup.get(gid) ?? 0
					const normControlHours = roundHours(
						NORM_DIPLOMA_NORM_CONTROL_HOURS_PER_STUDENT *
							studentCount
					)
					if (normControlHours === 0) continue

					const sk = `${termId}:${gid}:norm-control`
					const saId = randomUUID()
					subjectRows.push({
						id: saId,
						workingCurriculumId,
						curriculumComponentTermId: termId,
						groupId: gid,
						academicYear: year,
						primaryTeacherId: savedPrimary.get(sk) ?? null,
						assignedById: userId,
						status: 'DRAFT'
					})
					lessonRows.push({
						id: randomUUID(),
						subjectAssignmentId: saId,
						lessonType: 'NORM_CONTROL',
						subgroupNumber: null,
						hours: normControlHours,
						overrideTeacherId:
							savedOverride.get(`${sk}:NORM_CONTROL:null`) ?? null
					})
				}
			}

			// ── Per-group subjects: комісія захисту дипломних робіт (п.20) ────────────
			// Seat-based через pushLessons() — кожне "місце" комісії незалежно
			// призначається через існуючий UI (LessonTeacherSelectCell). Персональне
			// керівництво дипломом сюди НЕ входить — воно живе в DiplomaSupervisionAssignment,
			// поза цим DRAFT/CONFIRMED workflow.
			const hostsCommittee =
				componentType === 'QUALIFICATION_WORK_DEFENSE' ||
				(componentType === 'DIPLOMA_PROJECT' && !planHasDefense)
			if (hostsCommittee) {
				for (const gid of groupIds) {
					const studentCount = studentCountByGroup.get(gid) ?? 0
					const committeeHours = roundHours(
						NORM_DIPLOMA_COMMITTEE_HOURS_PER_MEMBER * studentCount
					)
					if (committeeHours === 0) continue

					const sk = `${termId}:${gid}`
					const saId = randomUUID()
					subjectRows.push({
						id: saId,
						workingCurriculumId,
						curriculumComponentTermId: termId,
						groupId: gid,
						academicYear: year,
						primaryTeacherId: savedPrimary.get(sk) ?? null,
						assignedById: userId,
						status: 'DRAFT'
					})
					pushLessons(
						saId,
						sk,
						'DIPLOMA_COMMITTEE',
						committeeHours,
						wct.diplomaCommitteeSize
					)
				}
			}

			// ── Per-group subjects: атестація у формі іспиту (п.19, п.21, п.22) ───────
			// Кваліфікаційний іспит / ЄДКІ — п.22, ДПА за курс профільної середньої
			// школи — п.19: по 0.5 год на здобувача на кожного члена комісії.
			// Консультації перед атестацією — 2 год на групу (п.21 для кваліфікаційного
			// іспиту; п.10 — перед атестацією з дисципліни, що входить до програми).
			// Місця в комісії розподіляються окремо, як і для захисту дипломів (п.20).
			if (
				componentType === 'QUALIFICATION_EXAM' ||
				componentType === 'STATE_EXAM'
			) {
				for (const gid of groupIds) {
					const studentCount = studentCountByGroup.get(gid) ?? 0
					if (studentCount === 0) continue

					const sk = `${termId}:${gid}`
					const saId = randomUUID()
					subjectRows.push({
						id: saId,
						workingCurriculumId,
						curriculumComponentTermId: termId,
						groupId: gid,
						academicYear: year,
						primaryTeacherId: savedPrimary.get(sk) ?? null,
						assignedById: userId,
						status: 'DRAFT'
					})

					lessonRows.push({
						id: randomUUID(),
						subjectAssignmentId: saId,
						lessonType: 'ATTESTATION_CONSULTATION',
						subgroupNumber: null,
						hours: NORM_ATTESTATION_CONSULTATION_HOURS_PER_GROUP,
						overrideTeacherId:
							savedOverride.get(
								`${sk}:ATTESTATION_CONSULTATION:null`
							) ?? null
					})

					const committeeHours = roundHours(
						NORM_ATTESTATION_HOURS_PER_STUDENT_PER_MEMBER *
							studentCount
					)
					if (committeeHours > 0) {
						pushLessons(
							saId,
							sk,
							'ATTESTATION_COMMITTEE',
							committeeHours,
							wct.attestationCommitteeSize
						)
					}
				}
			}
		}

		// Транзакція: видаляємо DRAFT, вставляємо нові записи.
		// Явний таймаут: deleteMany + 2×createMany для великих планів (реально 100–300 термів,
		// теоретична межа ~5000) може перевищити дефолтні 5с інтерактивної транзакції Prisma.
		await this.prisma.$transaction(
			async tx => {
				await tx.teacherLoadSubjectAssignment.deleteMany({
					where: { workingCurriculumId, status: 'DRAFT' }
				})
				await tx.teacherLoadSubjectAssignment.createMany({
					data: subjectRows
				})
				await tx.teacherLoadLessonAssignment.createMany({
					data: lessonRows
				})
			},
			{ timeout: 30_000, maxWait: 10_000 }
		)

		this.logger.log(
			`Generated ${subjectRows.length} subject + ${lessonRows.length} lesson rows for WC id=${workingCurriculumId}`
		)
		return this.findAll(workingCurriculumId)
	}

	/** Повертає всі subject assignments для робочого плану в документному порядку. */
	public async findAll(
		workingCurriculumId: string
	): Promise<SubjectAssignmentDto[]> {
		const rows = await this.prisma.teacherLoadSubjectAssignment.findMany({
			where: { workingCurriculumId },
			include: SUBJECT_INCLUDE,
			orderBy: [
				{
					curriculumComponentTerm: {
						component: { section: { orderIndex: 'asc' } }
					}
				},
				{
					curriculumComponentTerm: {
						component: { orderIndex: 'asc' }
					}
				},
				{ curriculumComponentTerm: { semesterNumber: 'asc' } },
				{ group: { name: 'asc' } }
			]
		})

		// Режими розподілу по ОК-семестрах робочого плану.
		const modeRows =
			await this.prisma.workingCurriculumComponentTerm.findMany({
				where: { workingCurriculumId },
				select: {
					componentTermId: true,
					practiceMode: true,
					labMode: true,
					subgroupCount: true
				}
			})
		const modes = new Map(
			modeRows.map(m => [
				m.componentTermId,
				{
					practiceMode: m.practiceMode,
					labMode: m.labMode,
					subgroupCount: m.subgroupCount
				}
			])
		)

		return rows.map(r =>
			this.mapSubjectToDto(r, [], modes.get(r.curriculumComponentTermId))
		)
	}

	/**
	 * Оновлює primaryTeacherId на рівні subject assignment.
	 *
	 * Lesson overrides не змінюються — effectiveTeacher для кожного lesson
	 * перераховується автоматично (overrideTeacherId ?? новий primaryTeacherId).
	 */
	public async updateSubject(
		id: string,
		dto: UpdateSubjectAssignmentDto,
		userId: string
	): Promise<SubjectAssignmentDto> {
		const existing =
			await this.prisma.teacherLoadSubjectAssignment.findUnique({
				where: { id },
				select: { id: true, status: true }
			})
		if (!existing)
			throw new NotFoundException('Subject assignment не знайдено.')
		if (existing.status === 'CONFIRMED') {
			throw new BadRequestException(
				'Підтверджені записи не можна редагувати.'
			)
		}

		const updated = await this.prisma.teacherLoadSubjectAssignment.update({
			where: { id },
			data: {
				...(dto.primaryTeacherId !== undefined && {
					primaryTeacherId: dto.primaryTeacherId
				}),
				assignedById: userId
			},
			include: SUBJECT_INCLUDE
		})

		const modeRow =
			await this.prisma.workingCurriculumComponentTerm.findUnique({
				where: {
					workingCurriculumId_componentTermId: {
						workingCurriculumId: updated.workingCurriculumId,
						componentTermId: updated.curriculumComponentTermId
					}
				},
				select: {
					practiceMode: true,
					labMode: true,
					subgroupCount: true
				}
			})

		return this.mapSubjectToDto(updated, [], modeRow ?? undefined)
	}

	/**
	 * Оновлює overrideTeacherId для конкретного виду заняття.
	 *
	 * Правило: якщо overrideTeacherId == primaryTeacherId батьківського subject —
	 * override очищається до null (override на того самого викладача безглуздий).
	 *
	 * [HARD BLOCK] subgroupNumber ≠ null для LECTURE/SEMINAR/CONSULTATION/SPRS.
	 * [SOFT WARN]  Менше 10 студентів у підгрупі (практ./лаб.).
	 */
	public async updateLesson(
		id: string,
		dto: UpdateLessonAssignmentDto,
		_userId: string
	): Promise<LessonAssignmentDto> {
		const lesson = await this.prisma.teacherLoadLessonAssignment.findUnique(
			{
				where: { id },
				include: {
					subjectAssignment: {
						select: {
							status: true,
							primaryTeacherId: true,
							groupId: true,
							curriculumComponentTerm: {
								select: { subgroupCount: true }
							}
						}
					}
				}
			}
		)
		if (!lesson)
			throw new NotFoundException('Lesson assignment не знайдено.')
		if (lesson.subjectAssignment.status === 'CONFIRMED') {
			throw new BadRequestException(
				'Підтверджені записи не можна редагувати.'
			)
		}

		// При поділі дисципліни на підгрупи кожна підгрупа ведеться окремо в УСІХ
		// видах занять (своя викладач), тому обмеження типу тут немає.
		const newSubgroup =
			dto.subgroupNumber !== undefined
				? dto.subgroupNumber
				: lesson.subgroupNumber

		// Якщо override == primary → очищаємо override до null (зайва надмірність)
		let resolvedOverrideId =
			dto.overrideTeacherId !== undefined
				? dto.overrideTeacherId
				: lesson.overrideTeacherId

		if (
			resolvedOverrideId !== null &&
			resolvedOverrideId === lesson.subjectAssignment.primaryTeacherId
		) {
			resolvedOverrideId = null
		}

		const updated = await this.prisma.teacherLoadLessonAssignment.update({
			where: { id },
			data: {
				...(dto.overrideTeacherId !== undefined && {
					overrideTeacherId: resolvedOverrideId
				}),
				...(dto.subgroupNumber !== undefined && {
					subgroupNumber: dto.subgroupNumber
				})
			},
			include: { overrideTeacher: { select: TEACHER_SELECT } }
		})

		// R3: [SOFT WARN] мінімум студентів у підгрупі
		const warnings: string[] = []
		if (newSubgroup !== null && lesson.subjectAssignment.groupId !== null) {
			const studentCount = await this.prisma.student.count({
				where: { groupId: lesson.subjectAssignment.groupId }
			})
			const subgroupCount =
				lesson.subjectAssignment.curriculumComponentTerm.subgroupCount
			const perSubgroup =
				subgroupCount > 0
					? Math.floor(studentCount / subgroupCount)
					: studentCount
			const isPractice = lesson.lessonType === 'PRACTICE_SUPERVISION'
			const minSize = isPractice
				? MIN_PRACTICE_SUBGROUP_SIZE
				: MIN_SUBGROUP_SIZE
			const normRef = isPractice ? 'п.17' : 'п.5'
			if (perSubgroup < minSize) {
				warnings.push(
					`У підгрупі ≈${perSubgroup} студентів — менше мінімуму ${minSize} осіб ` +
						`(Наказ МОН №686 ${normRef}). Поділ допустимий лише за наявності педагогічного обґрунтування.`
				)
			}
		}

		// Для effectiveTeacher потрібен primaryTeacher батьківського subject
		const primaryTeacher =
			lesson.subjectAssignment.primaryTeacherId !== null
				? await this.prisma.teacher.findUnique({
						where: {
							id: lesson.subjectAssignment.primaryTeacherId
						},
						select: TEACHER_SELECT
					})
				: null

		return this.mapLessonToDto(updated, primaryTeacher, warnings)
	}

	/**
	 * Підтверджує наказом усі DRAFT subject assignments для заданого WC.
	 *
	 * [HARD BLOCK] Перевищення 720 × rate год/рік для effectiveTeacher будь-якого lesson.
	 * [SOFT WARN]  Дата наказу після 01.09 навчального року.
	 * [SOFT WARN]  Підтвердження адміністратором (не директором).
	 * [SOFT WARN]  Відсутнє погодження профспілки.
	 */
	public async confirm(
		dto: ConfirmSubjectAssignmentsDto,
		userId: string
	): Promise<ConfirmSubjectAssignmentsResultDto> {
		const { workingCurriculumId, orderNumber, orderDate } = dto

		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id: workingCurriculumId },
			select: { id: true, academicYear: true, tradeUnionApprovedAt: true }
		})
		if (!wc)
			throw new NotFoundException('Робочий навчальний план не знайдено.')

		const draftCount = await this.prisma.teacherLoadSubjectAssignment.count(
			{
				where: { workingCurriculumId, status: 'DRAFT' }
			}
		)
		if (draftCount === 0) {
			throw new BadRequestException(
				'Немає DRAFT-записів для підтвердження. Спочатку згенеруйте розподіл.'
			)
		}

		const warnings: string[] = []

		// C6 [SOFT WARN]: підтвердження адміністратором (не залежить від знімка БД)
		const confirmingUser = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { role: true }
		})
		if (confirmingUser?.role === 'ADMINISTRATOR') {
			warnings.push(
				'Наказ підтверджено адміністратором системи. ' +
					'Юридично наказ підписує директор (Ст. 60 Закону №2745-VIII).'
			)
		}

		// R1 [SOFT WARN]: дата наказу після 01.09
		const [yearStart] = wc.academicYear.split('-')
		if (yearStart !== undefined) {
			const sept1 = new Date(`${yearStart}-09-01`)
			if (new Date(orderDate) > sept1) {
				warnings.push(
					`Дата наказу (${new Date(orderDate).toLocaleDateString('uk-UA')}) ` +
						`пізніше 01.09.${yearStart}. ` +
						`Рекомендовано затверджувати навантаження до початку навчального року.`
				)
			}
		}

		// J1 [SOFT WARN]: погодження профспілки
		if (wc.tradeUnionApprovedAt === null) {
			warnings.push(
				'Не зафіксовано погодження профспілкового комітету. ' +
					'Наказ може бути оскаржений (Ст. 60 п.5 Закону №2745-VIII).'
			)
		}

		// N1/N2 [SOFT WARN]: нормативні зауваження до розподілу годин робочого плану.
		// Доти вони писались лише в лог сервера — тобто той, хто підписує наказ, їх
		// не бачив. Тепер вони доходять до нього разом з рештою попереджень.
		warnings.push(...(await this.collectNormWarnings(workingCurriculumId)))

		// Жорсткі перевірки (C0/C1), запис і синхронізація teacherId — в одній серіалізованій
		// транзакції. Serializable закриває check-to-write вікно: якщо між перевіркою ліміту
		// 720×rate і записом хтось конкурентно змінить навантаження цього року — одна з
		// транзакцій відхиляється (P2034 → 409), наказ не підтвердиться з порушенням.
		let confirmedCount: number
		try {
			confirmedCount = await this.prisma.$transaction(
				async tx => {
					// Записи дипломних компонентів, згенеровані до того, як їхні години
					// перестали вважатися викладацьким навантаженням (потокові 270/90 год,
					// залік, консультація), лишилися в DRAFT без викладача й блокували наказ.
					// Знімаємо лише невиконані (без викладача) — призначені не чіпаємо.
					const staleDiploma =
						await tx.teacherLoadSubjectAssignment.deleteMany({
							where: {
								workingCurriculumId,
								status: 'DRAFT',
								primaryTeacherId: null,
								curriculumComponentTerm: {
									component: {
										componentType: {
											in: [
												'DIPLOMA_PROJECT',
												'QUALIFICATION_WORK_DEFENSE'
											]
										}
									}
								},
								// Комісію й нормоконтроль не чіпаємо — вони теж без
								// основного викладача, але є навантаженням.
								lessonAssignments: {
									none: {
										lessonType: {
											in: OPTIONAL_LESSON_TYPES
										}
									}
								}
							}
						})
					// Записи, згенеровані до того, як СПРС і семестрові консультації РНП
					// перестали вважатися навантаженням викладача: прибираємо ці lesson rows
					// з DRAFT, а потім — DRAFT-записи, у яких не лишилося жодного заняття
					// (інакше C0 вважав би їх «без викладача»).
					const staleStudentHours =
						await tx.teacherLoadLessonAssignment.deleteMany({
							where: {
								lessonType: { in: NON_TEACHER_LESSON_TYPES },
								subjectAssignment: {
									workingCurriculumId,
									status: 'DRAFT'
								}
							}
						})
					if (staleStudentHours.count > 0) {
						await tx.teacherLoadSubjectAssignment.deleteMany({
							where: {
								workingCurriculumId,
								status: 'DRAFT',
								lessonAssignments: { none: {} }
							}
						})
					}

					if (staleDiploma.count > 0) {
						warnings.push(
							`Прибрано ${staleDiploma.count} застарілих записів дипломних компонентів без викладача: ` +
								'їхні години покриває керівництво дипломами (п.20 Наказу №686), а не викладацьке навантаження.'
						)
					}

					// C0 [HARD BLOCK]: усі DRAFT мають призначеного основного викладача.
					// Виняток — записи лише з OPTIONAL_LESSON_TYPES (комісія захисту диплома,
					// другий перевіряючий КР, нормоконтроль): склад комісії формується
					// навесні, решту можна призначити пізніше — це SOFT WARN нижче.
					const unassignedCount =
						await tx.teacherLoadSubjectAssignment.count({
							where: {
								workingCurriculumId,
								status: 'DRAFT',
								primaryTeacherId: null,
								OR: [
									{ lessonAssignments: { none: {} } },
									{
										lessonAssignments: {
											some: {
												lessonType: {
													notIn: OPTIONAL_LESSON_TYPES
												}
											}
										}
									}
								]
							}
						})
					if (unassignedCount > 0) {
						throw new BadRequestException(
							`Неможливо підтвердити наказ: ${unassignedCount} освітніх компонентів не мають призначеного викладача.`
						)
					}

					const unfilledCommittees =
						await tx.teacherLoadSubjectAssignment.count({
							where: {
								workingCurriculumId,
								status: 'DRAFT',
								primaryTeacherId: null,
								lessonAssignments: {
									some: {
										lessonType: 'DIPLOMA_COMMITTEE',
										overrideTeacherId: null
									}
								}
							}
						})
					if (unfilledCommittees > 0) {
						warnings.push(
							`Склад комісій захисту кваліфікаційних робіт не визначено (груп: ${unfilledCommittees}). ` +
								'Години комісії не враховано в навантаженні викладачів, доки не призначено членів комісії.'
						)
					}

					const countUnfilled = (
						lessonType: LessonType
					): Promise<number> =>
						tx.teacherLoadSubjectAssignment.count({
							where: {
								workingCurriculumId,
								status: 'DRAFT',
								primaryTeacherId: null,
								lessonAssignments: {
									some: {
										lessonType,
										overrideTeacherId: null
									}
								}
							}
						})
					const unfilledDefense = await countUnfilled(
						'COURSE_WORK_DEFENSE'
					)
					if (unfilledDefense > 0) {
						warnings.push(
							`Не призначено другого викладача для перевірки курсових робіт (записів: ${unfilledDefense}). ` +
								'Ці години не враховано в навантаженні, доки викладача не призначено.'
						)
					}
					const unfilledNormControl =
						await countUnfilled('NORM_CONTROL')
					if (unfilledNormControl > 0) {
						warnings.push(
							`Не призначено нормоконтролера дипломних робіт (груп: ${unfilledNormControl}). ` +
								'Ці години не враховано в навантаженні, доки викладача не призначено.'
						)
					}

					// C1 [SOFT WARN]: ліміт 720 × rate по effectiveTeacher (за весь рік).
					// Не блокує: за тарифікацією коледжу викладачі мають 1000–1080 год
					// (держзамовлення + контракт), а ставка в картці не завжди актуальна.
					const exceeded = await this.assertTeacherHoursWithinLimit(
						wc.academicYear,
						true,
						tx
					)
					if (exceeded.length > 0) {
						warnings.push(
							`Перевищено ліміт ${NORM_TEACHING_HOURS_PER_RATE} год × ставка (Ст. 60 №2745-VIII) — ` +
								`перевірте ставки викладачів:\n${exceeded.join('\n')}`
						)
					}

					// Записи, що підтверджуються — для D1 (перелік викладачів) і синхронізації teacherId
					const drafts =
						await tx.teacherLoadSubjectAssignment.findMany({
							where: {
								workingCurriculumId,
								status: 'DRAFT',
								primaryTeacherId: { not: null }
							},
							select: {
								primaryTeacherId: true,
								curriculumComponentTermId: true
							}
						})

					// D1 [SOFT WARN]: кількість різних дисциплін викладача ЗА ВЕСЬ РІК (симетрично з C1/D2)
					const wcTeacherIds = [
						...new Set(
							drafts
								.map(d => d.primaryTeacherId)
								.filter((id): id is string => id !== null)
						)
					]
					if (wcTeacherIds.length > 0) {
						const yearAssignments =
							await tx.teacherLoadSubjectAssignment.findMany({
								where: {
									academicYear: wc.academicYear,
									primaryTeacherId: { in: wcTeacherIds }
								},
								select: {
									primaryTeacherId: true,
									curriculumComponentTerm: {
										select: {
											component: { select: { id: true } }
										}
									},
									primaryTeacher: {
										select: {
											lastName: true,
											firstName: true
										}
									}
								}
							})
						const disciplinesByTeacher = new Map<
							string,
							Set<string>
						>()
						const nameByTeacher = new Map<string, string>()
						for (const sa of yearAssignments) {
							if (sa.primaryTeacherId === null) continue
							if (
								!disciplinesByTeacher.has(sa.primaryTeacherId)
							) {
								disciplinesByTeacher.set(
									sa.primaryTeacherId,
									new Set()
								)
							}
							disciplinesByTeacher
								.get(sa.primaryTeacherId)!
								.add(sa.curriculumComponentTerm.component.id)
							if (sa.primaryTeacher) {
								nameByTeacher.set(
									sa.primaryTeacherId,
									`${sa.primaryTeacher.lastName} ${sa.primaryTeacher.firstName}`
								)
							}
						}
						for (const [tid, disciplines] of disciplinesByTeacher) {
							if (disciplines.size > NORM_MAX_DISCIPLINES) {
								warnings.push(
									`Викладач ${nameByTeacher.get(tid) ?? tid} веде ${disciplines.size} дисциплін ` +
										`(рекомендований максимум — ${NORM_MAX_DISCIPLINES}, Наказ МОН №686).`
								)
							}
						}
					}

					// D2 [SOFT WARN]: керівник веде більше NORM_MAX_DIPLOMA_WORKS_PER_TEACHER дипломних
					const supervisorCounts =
						await tx.diplomaSupervisionAssignment.groupBy({
							by: ['teacherId'],
							where: {
								academicYear: wc.academicYear,
								role: 'SUPERVISOR'
							},
							_count: { id: true }
						})
					for (const { teacherId, _count } of supervisorCounts) {
						if (_count.id <= NORM_MAX_DIPLOMA_WORKS_PER_TEACHER)
							continue
						const teacher = await tx.teacher.findUnique({
							where: { id: teacherId },
							select: { lastName: true, firstName: true }
						})
						const name = teacher
							? `${teacher.lastName} ${teacher.firstName}`
							: teacherId
						warnings.push(
							`Керівник ${name} веде ${_count.id} дипломних робіт (рекомендований максимум — ` +
								`${NORM_MAX_DIPLOMA_WORKS_PER_TEACHER}, Наказ МОН №686 п.20).`
						)
					}

					// Запис: DRAFT → CONFIRMED
					const updateResult =
						await tx.teacherLoadSubjectAssignment.updateMany({
							where: { workingCurriculumId, status: 'DRAFT' },
							data: {
								status: 'CONFIRMED',
								orderNumber,
								orderDate: new Date(orderDate),
								signedByDirectorId: userId
							}
						})

					// Синхронізація wct.teacherId ← primaryTeacherId (джерело правди = наказ).
					// Один componentTerm може мати кілька subject-рядків (per-group); оновлюємо лише
					// коли викладач однозначний — інакше single-field wct.teacherId не може виразити split.
					const teachersByTerm = new Map<string, Set<string>>()
					for (const d of drafts) {
						if (d.primaryTeacherId === null) continue
						if (!teachersByTerm.has(d.curriculumComponentTermId)) {
							teachersByTerm.set(
								d.curriculumComponentTermId,
								new Set()
							)
						}
						teachersByTerm
							.get(d.curriculumComponentTermId)!
							.add(d.primaryTeacherId)
					}
					for (const [termId, teacherSet] of teachersByTerm) {
						if (teacherSet.size !== 1) continue
						const [teacherId] = [...teacherSet]
						await tx.workingCurriculumComponentTerm.updateMany({
							where: {
								workingCurriculumId,
								componentTermId: termId
							},
							data: { teacherId }
						})
					}

					return updateResult.count
				},
				{
					isolationLevel:
						Prisma.TransactionIsolationLevel.Serializable,
					timeout: 15_000
				}
			)
		} catch (err) {
			if (
				err instanceof Prisma.PrismaClientKnownRequestError &&
				err.code === 'P2034'
			) {
				throw new ConflictException(
					'Паралельна зміна навантаження під час підтвердження. Повторіть спробу.'
				)
			}
			throw err
		}

		this.logger.log(
			`Confirmed ${confirmedCount} subject assignments for WC id=${workingCurriculumId}, order=${orderNumber}`
		)
		return { confirmed: confirmedCount, warnings }
	}

	/**
	 * Нормативні зауваження до розподілу годин робочого плану:
	 *  • перевищення ліміту консультацій — Наказ МОН №686, п.9 (2 % денна, 6 % заочна);
	 *  • поділ на підгрупи без зазначеної підстави — п.5–6 у редакції Наказу №472
	 *    (поділ допустимий лише з огляду на особливості вивчення дисципліни або
	 *    вимоги нормативно-правових актів щодо безпечних умов навчання).
	 */
	private async collectNormWarnings(
		workingCurriculumId: string
	): Promise<string[]> {
		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id: workingCurriculumId },
			select: {
				componentTerms: {
					select: {
						componentTerm: {
							select: {
								hours: true,
								semesterNumber: true,
								subgroupCount: true,
								subgroupJustification: true,
								component: {
									select: { code: true, name: true }
								}
							}
						},
						displayName: true
					}
				}
			}
		})
		if (!wc) return []

		const warnings: string[] = []

		for (const term of wc.componentTerms) {
			const { componentTerm } = term
			const name = effectiveSubjectName(componentTerm.component.name, [
				term
			])
			const label = componentTerm.component.code
				? `${componentTerm.component.code} «${name}»`
				: `«${name}»`
			const where = `${label}, семестр ${componentTerm.semesterNumber}`

			// Перевірку «консультації РНП ≤ 2 % обсягу (п.9)» прибрано: консультації з
			// РНП — обсяг роботи здобувача й у навантаження викладача не входять.

			if (
				componentTerm.subgroupCount >= 2 &&
				(componentTerm.subgroupJustification === null ||
					componentTerm.subgroupJustification.trim().length === 0)
			) {
				warnings.push(
					`${where}: поділ на ${componentTerm.subgroupCount} підгрупи без зазначеної ` +
						'підстави — Наказ МОН №686, п.5–6 (ред. Наказу №472).'
				)
			}
		}

		return warnings
	}

	/**
	 * Скасовує наказ: повертає всі CONFIRMED записи WC у статус DRAFT,
	 * очищає номер/дату наказу і підпис директора. Фіксує дію в AuditLog.
	 *
	 * Юридично значуща операція — лише DIRECTOR/ADMINISTRATOR (гард на контролері).
	 */
	public async revoke(
		dto: RevokeSubjectAssignmentsDto,
		userId: string,
		req: Request
	): Promise<RevokeSubjectAssignmentsResultDto> {
		const { workingCurriculumId, reason } = dto

		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id: workingCurriculumId },
			select: { id: true }
		})
		if (!wc)
			throw new NotFoundException('Робочий навчальний план не знайдено.')

		const confirmedCount =
			await this.prisma.teacherLoadSubjectAssignment.count({
				where: { workingCurriculumId, status: 'CONFIRMED' }
			})
		if (confirmedCount === 0) {
			throw new BadRequestException(
				'Немає підтверджених наказом записів для скасування.'
			)
		}

		const reverted = await this.prisma.$transaction(async tx => {
			const result = await tx.teacherLoadSubjectAssignment.updateMany({
				where: { workingCurriculumId, status: 'CONFIRMED' },
				data: {
					status: 'DRAFT',
					orderNumber: null,
					orderDate: null,
					signedByDirectorId: null
				}
			})

			await tx.auditLog.create({
				data: {
					userId,
					action: 'REVOKE_TEACHER_LOAD_ORDER',
					targetId: workingCurriculumId,
					targetType: 'WorkingCurriculum',
					ipAddress: req.ip ?? null,
					metadata: { reverted: result.count, reason: reason ?? null }
				}
			})

			return result.count
		})

		this.logger.log(
			`Revoked teacher-load order for WC id=${workingCurriculumId}: ${reverted} records → DRAFT (userId=${userId})`
		)
		return { reverted }
	}

	/**
	 * Змінює режим розподілу практик/лаб (STREAM ↔ PER_GROUP) для ОК-семестру
	 * робочого плану та перегенеровує DRAFT-призначення під новий режим.
	 *
	 * [HARD BLOCK] якщо для цього ОК у плані вже є CONFIRMED-записи.
	 */
	public async setDistributionMode(
		dto: SetDistributionModeDto,
		userId: string
	): Promise<SubjectAssignmentDto[]> {
		const {
			workingCurriculumId,
			curriculumComponentTermId,
			practiceMode,
			labMode,
			subgroupCount
		} = dto

		const wct = await this.prisma.workingCurriculumComponentTerm.findUnique(
			{
				where: {
					workingCurriculumId_componentTermId: {
						workingCurriculumId,
						componentTermId: curriculumComponentTermId
					}
				},
				select: { id: true }
			}
		)
		if (!wct)
			throw new NotFoundException('Компонент робочого плану не знайдено.')

		const confirmed = await this.prisma.teacherLoadSubjectAssignment.count({
			where: {
				workingCurriculumId,
				curriculumComponentTermId,
				status: 'CONFIRMED'
			}
		})
		if (confirmed > 0) {
			throw new BadRequestException(
				'Навантаження підтверджено наказом — змінити режим розподілу не можна. Спочатку скасуйте наказ.'
			)
		}

		await this.prisma.workingCurriculumComponentTerm.update({
			where: { id: wct.id },
			data: {
				...(practiceMode !== undefined && { practiceMode }),
				...(labMode !== undefined && { labMode }),
				...(subgroupCount !== undefined && { subgroupCount })
			}
		})

		// Перегенеровуємо DRAFT, щоб структура subject'ів відповідала новому режиму
		// (призначення викладачів зберігаються там, де ключі збігаються).
		return this.generate(workingCurriculumId, userId)
	}

	// ── Private helpers ────────────────────────────────────────────────────────

	/**
	 * C1 [HARD BLOCK, можна обійти через force]: перевіряє, що жоден effectiveTeacher
	 * не перевищує ліміт 720 × rate год/рік з урахуванням УСІХ WC за навчальний рік.
	 *
	 * effectiveTeacherId per lesson = overrideTeacherId ?? parent.primaryTeacherId
	 *
	 * @param academicYear Навчальний рік.
	 * @param force        true — не кидати виняток, а лише залогувати перевищення.
	 * @param db           Транзакційний клієнт Prisma.
	 * @returns            Список перевищень (порожній, якщо все в межах ліміту).
	 */
	private async assertTeacherHoursWithinLimit(
		academicYear: string,
		force = false,
		db: Prisma.TransactionClient = this.prisma
	): Promise<string[]> {
		const lessons = await db.teacherLoadLessonAssignment.findMany({
			where: {
				subjectAssignment: { academicYear },
				// Старі записи (зокрема вже затверджені) можуть містити СПРС/консультації
				// РНП — у ліміті викладача їх не рахуємо.
				lessonType: { notIn: NON_TEACHER_LESSON_TYPES }
			},
			select: {
				hours: true,
				overrideTeacherId: true,
				subjectAssignment: { select: { primaryTeacherId: true } }
			}
		})

		const hoursByTeacher = new Map<string, number>()
		for (const lesson of lessons) {
			const effectiveId =
				lesson.overrideTeacherId ??
				lesson.subjectAssignment.primaryTeacherId
			if (effectiveId === null) continue
			hoursByTeacher.set(
				effectiveId,
				(hoursByTeacher.get(effectiveId) ?? 0) + lesson.hours.toNumber()
			)
		}

		// Персональне керівництво дипломами (Наказ МОН №686, п.20) — окрема таблиця,
		// поза TeacherLoadLessonAssignment, але враховується в тому самому 720-годинному
		// ліміті (Ст. 60 №2745-VIII охоплює повне навчальне навантаження за рік).
		// До реального розподілу студентів (березень) рахуємо заплановану квоту
		// (DiplomaSupervisionQuota × 16 год) — інакше наказ, підписаний у вересні,
		// «тихо» порушиться навесні, коли з'являться реальні призначення. Беремо
		// max(факт, план), щоб не применшити вже наявні реальні призначення.
		// Без явного teacherIds-фільтра — щоб не пропустити викладача, який має ЛИШЕ
		// дипломне керівництво (реальне чи заплановане), без жодного звичайного заняття.
		const diplomaLoadByTeacher =
			await this.diplomaSupervisionService.getDiplomaYearlyLoadByAcademicYear(
				academicYear,
				undefined,
				db
			)
		for (const [teacherId, load] of diplomaLoadByTeacher) {
			hoursByTeacher.set(
				teacherId,
				(hoursByTeacher.get(teacherId) ?? 0) + load.effectiveHours
			)
		}

		if (hoursByTeacher.size === 0) return []

		const teachers = await db.teacher.findMany({
			where: { id: { in: [...hoursByTeacher.keys()] } },
			select: { id: true, firstName: true, lastName: true, rate: true }
		})
		const byId = new Map(teachers.map(t => [t.id, t]))

		const exceeded: string[] = []
		for (const [tid, totalHours] of hoursByTeacher) {
			const t = byId.get(tid)
			const rate = t?.rate.toNumber() ?? 1.0
			const limit = teachingHoursLimit(rate)
			// захист від похибок плаваючої точки при сумуванні дробових годин
			const total = Math.round(totalHours * 100) / 100
			if (total > limit) {
				const name = t ? `${t.lastName} ${t.firstName}` : tid
				exceeded.push(
					`${name}: ${total} год` +
						` (ліміт ${limit} = ${NORM_TEACHING_HOURS_PER_RATE} × ${rate})`
				)
			}
		}

		if (exceeded.length === 0) return []

		if (!force) {
			throw new BadRequestException(
				`Перевищено ліміт навчального навантаження (Ст. 60 №2745-VIII):\n` +
					exceeded.join('\n')
			)
		}

		this.logger.warn(
			`Затверджено з перевищенням ліміту навчального навантаження ` +
				`(${academicYear}):\n${exceeded.join('\n')}`
		)
		return exceeded
	}

	// ── Mappers ────────────────────────────────────────────────────────────────

	private mapSubjectToDto(
		row: SubjectRow,
		warnings: string[],
		modes?: {
			practiceMode: LoadDistributionMode
			labMode: LoadDistributionMode
			subgroupCount: number
		}
	): SubjectAssignmentDto {
		const ct = row.curriculumComponentTerm
		const primaryTeacher =
			row.primaryTeacher !== null
				? this.mapTeacherRef(row.primaryTeacher)
				: null

		const lessons = row.lessonAssignments.map(la =>
			this.mapLessonToDto(la, row.primaryTeacher, [])
		)

		return {
			id: row.id,
			workingCurriculumId: row.workingCurriculumId,
			curriculumComponentTermId: row.curriculumComponentTermId,
			componentId: ct.component.id,
			componentCode: ct.component.code,
			componentName: effectiveSubjectName(
				ct.component.name,
				ct.workingTerms
			),
			semesterNumber: ct.semesterNumber,
			groupId: row.groupId,
			groupName: row.group?.name ?? null,
			academicYear: row.academicYear,
			primaryTeacher,
			status: row.status,
			orderNumber: row.orderNumber,
			orderDate: row.orderDate?.toISOString() ?? null,
			assignedById: row.assignedById,
			signedByDirectorId: row.signedByDirectorId,
			practiceMode: modes?.practiceMode ?? 'STREAM',
			labMode: modes?.labMode ?? 'STREAM',
			subgroupCount: modes?.subgroupCount ?? 1,
			totalHours: roundHours(lessons.reduce((s, l) => s + l.hours, 0)),
			lessons,
			warnings,
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString()
		}
	}

	private mapLessonToDto(
		la: {
			id: string
			lessonType: LessonType
			subgroupNumber: number | null
			hours: Prisma.Decimal
			overrideTeacher: TeacherSelectResult | null
			createdAt: Date
			updatedAt: Date
		},
		primaryTeacher: TeacherSelectResult | null,
		warnings: string[]
	): LessonAssignmentDto {
		const overrideTeacher =
			la.overrideTeacher !== null
				? this.mapTeacherRef(la.overrideTeacher)
				: null

		const effectiveRaw = la.overrideTeacher ?? primaryTeacher
		const effectiveTeacher =
			effectiveRaw !== null ? this.mapTeacherRef(effectiveRaw) : null

		return {
			id: la.id,
			lessonType: la.lessonType,
			subgroupNumber: la.subgroupNumber,
			hours: la.hours.toNumber(),
			overrideTeacher,
			effectiveTeacher,
			createdAt: la.createdAt.toISOString(),
			updatedAt: la.updatedAt.toISOString(),
			// warnings attached at call site
			...(warnings.length > 0 && { warnings })
		}
	}

	private mapTeacherRef(t: TeacherSelectResult): TeacherRefDto {
		return {
			id: t.id,
			lastName: t.lastName,
			firstName: t.firstName,
			middleName: t.middleName,
			fullName: `${t.lastName} ${t.firstName}${t.middleName ? ` ${t.middleName}` : ''}`,
			positionName: t.positionName,
			departmentName:
				t.universityFacultyChairShortName ??
				t.universityFacultyChairFullName ??
				null,
			rate: t.rate.toNumber()
		}
	}
}
