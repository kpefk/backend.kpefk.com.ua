import {
	BadRequestException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import { LessonType, LoadDistributionMode } from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

import { DiplomaSupervisionService } from '../diploma-supervision.service'
import { SubjectAssignmentsService } from '../subject-assignments.service'

import {
	CommitTeacherLoadImportDto,
	CommitTeacherLoadImportResultDto,
	TeacherLoadImportSplitDto
} from './dto/teacher-load-import.dto'
import { normalizeSubjectName, scoreSubjectName } from './tariff-name-match'
import {
	classifyDiplomaRow,
	DiplomaPlanRowInput,
	planDiplomaLoads
} from './teacher-load-import.diploma'
import {
	ParsedTariffRow,
	TARIFF_MATCH_STATUSES,
	TariffCandidate,
	TariffDiplomaKind,
	TariffDiplomaPlan,
	TariffImportSummary,
	TariffLessonOverride,
	TariffMatchStatus,
	TariffOverrideLessonType,
	TariffPreviewRow,
	TariffSplitPlan,
	TariffSplitTeacher,
	TariffTeacherRole
} from './teacher-load-import.types'
import {
	normalizeGroupToken,
	parseTariffWorkbook
} from './teacher-load-xls.parser'

/** Відповідь кроку preview (ще нічого не записано, крім ensure-generate DRAFT-бази). */
export interface TeacherLoadImportPreview {
	academicYear: string
	sourceFile: string
	rows: TariffPreviewRow[]
	/** Розкладки дисциплін між кількома викладачами по підгрупах/групах. */
	splits: TariffSplitPlan[]
	/** Квоти керівництва й години рецензування кваліфікаційних робіт по викладачах. */
	diplomaPlans: TariffDiplomaPlan[]
	warnings: string[]
	summary: TariffImportSummary
}

/** Згорнуте представлення викладача для пошуку за ПІБ. */
interface TeacherIndexEntry {
	id: string
	lastName: string
	firstName: string
	middleName: string | null
	/**
	 * Код фіз. особи в ЄДЕБО. Одна людина може мати декілька Teacher-записів
	 * (різні staffId за різними посадами/наказами) — для дизамбігуації такого
	 * «дубля» порівнюємо саме personId, а не ввесь запис.
	 */
	personId: number
	positionName: string | null
}

/** Згорнуте представлення групи для пошуку за нормалізованим кодом. */
interface GroupIndexEntry {
	id: string
	name: string
	/** Літера форми навчання з лапок у назві («271 "Д"» → "Д"); null якщо немає. */
	formSuffix: string | null
}

/** Subject assignment навчального року, підготовлений до зіставлення. */
interface AssignmentEntry {
	assignmentId: string
	workingCurriculumId: string
	componentTermId: string
	componentId: string
	semesterNumber: number
	/** Назва ОК у навчальному плані. */
	planName: string
	/** Назва з урахуванням перейменування в РНП (може збігатися з planName). */
	effectiveName: string
	/** null = потоковий запис на всі групи РНП. */
	groupId: string | null
	currentTeacherId: string | null
	currentTeacherName: string | null
	isConfirmed: boolean
	subgroupCount: number
	/**
	 * REGULAR — звичайний запис; COURSE_WORK_DEFENSE — друге місце перевірки КР;
	 * NORM_CONTROL — нормоконтроль (лише з рядка «Нормоконтроль»);
	 * OPTIONAL — комісія захисту (основний викладач ОК її не отримує).
	 */
	kind: AssignmentKind
	lessons: {
		lessonType: LessonType
		subgroupNumber: number | null
		overrideTeacherId: string | null
	}[]
}

type AssignmentKind =
	'REGULAR' | 'COURSE_WORK_DEFENSE' | 'NORM_CONTROL' | 'OPTIONAL'

function assignmentKind(lessonTypes: readonly LessonType[]): AssignmentKind {
	if (lessonTypes.length === 0) return 'REGULAR'
	if (lessonTypes.every(t => t === 'COURSE_WORK_DEFENSE'))
		return 'COURSE_WORK_DEFENSE'
	if (lessonTypes.every(t => t === 'NORM_CONTROL')) return 'NORM_CONTROL'
	if (lessonTypes.every(t => t === 'DIPLOMA_COMMITTEE')) return 'OPTIONAL'
	return 'REGULAR'
}

/** Рядок тарифікації «Нормоконтроль» — призначається на запис нормоконтролю групи. */
const NORM_CONTROL_PATTERN = /нормоконтрол/

/** Рядок, де викладач лише перевіряє КР (без консультацій і аудиторних) — другий член. */
function isCourseWorkCheckerOnly(row: ParsedTariffRow): boolean {
	const h = row.hours
	return (
		h.courseWorkCheck > 0 &&
		h.courseWorkConsultation === 0 &&
		h.auditory === 0
	)
}

/** Усе, що потрібно для зіставлення рядків одного файлу (завантажується один раз). */
interface MatchContext {
	teacherIndex: Map<string, TeacherIndexEntry[]>
	groupIndex: Map<string, GroupIndexEntry[]>
	groupsById: Map<string, GroupIndexEntry>
	workingCurriculaByGroup: Map<string, Set<string>>
	groupsByWorkingCurriculum: Map<string, Set<string>>
	assignmentsByWorkingCurriculum: Map<string, AssignmentEntry[]>
	/** `${workingCurriculumId}:${componentTermId}` → режим розподілу ОК-семестру в РНП. */
	workingTermByKey: Map<string, WorkingTermMode>
	/** sourceRow → розпізнані групи рядка (заповнює matchRow). */
	rowGroups: Map<number, Set<string>>
}

interface WorkingTermMode {
	practiceMode: LoadDistributionMode
	labMode: LoadDistributionMode
	practicalHours: number
	labHours: number
	subgroupCount: number
}

/** Межа, яку допускає режим розподілу РНП (SetDistributionModeDto.subgroupCount). */
const MAX_SUBGROUPS = 4

const termKey = (
	workingCurriculumId: string,
	componentTermId: string
): string => `${workingCurriculumId}:${componentTermId}`

/** Рядки тарифікації, що не є дисципліною РНП і не належать до дипломних (див. classifyDiplomaRow). */
const NON_CURRICULUM_PATTERNS: readonly RegExp[] = [
	/рецензування/,
	/кваліфікаційн\S* комісі/,
	/екзаменаційн\S* комісі/,
	/керівник/,
	/керівництво/,
	/нормоконтроль/,
	/консультаці\S* з /
]

/** Дипломні рядки: статус зіставлення й пояснення в preview (Наказ МОН №686, п.20). */
const DIPLOMA_ROW_META: Record<
	TariffDiplomaKind,
	{ status: TariffMatchStatus; note: string }
> = {
	SUPERVISION: {
		status: 'DIPLOMA_SUPERVISION',
		note: 'Керівництво кваліфікаційною роботою: до 16 год на студента (п.20). Квоту керівника буде встановлено за підсумком годин викладача.'
	},
	GENERAL_SUPERVISION: {
		status: 'DIPLOMA_SUPERVISION',
		note: 'Загальне керівництво ДП: години буде додано до планового дипломного навантаження викладача (без зміни кількості робіт).'
	},
	REVIEW: {
		status: 'DIPLOMA_REVIEW',
		note: 'Рецензування: до 2 год на студента (п.20). Години буде збережено як окреме річне навантаження викладача.'
	},
	COMMITTEE: {
		status: 'DIPLOMA_COMMITTEE',
		note: 'Години комісії (0,5 год на студента на кожного члена комісії) система рахує сама з РНП — з тарифікації вони не імпортуються.'
	},
	CONSULTATION: {
		status: 'DIPLOMA_CONSULTATION',
		note: 'Консультування ДП: години буде додано до планового дипломного навантаження викладача; по студентах консультантів призначають у березні.'
	}
}

/** «Години, які не розписані» — вакантні години без викладача. */
const VACANCY_PATTERN = /не\s+розписан|ваканс/i

/** Нижче цієї оцінки назву зіставлено нечітко — показуємо пояснення в preview. */
const CONFIDENT_NAME_SCORE = 0.9

/** Пріоритет ролей при визначенні основного викладача запису. */
const ROLE_PRIORITY: readonly TariffTeacherRole[] = [
	'MAIN',
	'PRACTICE',
	'MINOR'
]

const OVERRIDE_LESSON_TYPES: readonly TariffOverrideLessonType[] = [
	'PRACTICE',
	'LAB'
]

/**
 * Роль викладача за годинами рядка. Файл без колонок годин (усі нулі) — кожен
 * рядок вважаємо основним, щоб не втратити призначення.
 */
function teacherRole(row: ParsedTariffRow): TariffTeacherRole {
	const { auditory, practical, lab, total } = row.hours
	if (auditory > 0) return 'MAIN'
	if (practical + lab > 0) return 'PRACTICE'
	if (total > 0) return 'MINOR'
	return 'MAIN'
}

function formatRivals(rivals: Map<string, number>): string {
	return [...rivals]
		.map(([name, sourceRow]) => `${name} (рядок ${sourceRow})`)
		.join(', ')
}

const lower = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()

function fullTeacherKey(
	lastName: string,
	firstName: string,
	middleName: string | null
): string {
	return lower(`${lastName} ${firstName} ${middleName ?? ''}`)
}

function formatTeacherName(t: {
	lastName: string
	firstName: string
	middleName: string | null
}): string {
	return `${t.lastName} ${t.firstName} ${t.middleName ?? ''}`.trim()
}

function pushToMapList<K, V>(map: Map<K, V[]>, key: K, value: V): void {
	const list = map.get(key)
	if (list) list.push(value)
	else map.set(key, [value])
}

function addToMapSet<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
	const set = map.get(key)
	if (set) set.add(value)
	else map.set(key, new Set([value]))
}

/**
 * Обирає один конкретний Teacher-запис серед кількох кандидатів з однаковим ПІБ.
 *
 * null — коли кандидати не дублі однієї людини (різні personId), а справжній
 * збіг імен двох різних викладачів; таке потребує ручного вибору, автоматично
 * не вирішуємо.
 *
 * Якщо всі кандидати — один і той самий personId (типовий випадок: у ЄДЕБО
 * одна людина отримує окремий staffId на кожну посаду/наказ), пріоритет:
 *   1. запис із позицією «Викладач» (саме цей staffId веде педагогічне навантаження);
 *   2. інакше — найменший id (детермінований фолбек, щоб результат був стабільним).
 */
function resolveTeacherDuplicate(
	candidates: TeacherIndexEntry[]
): TeacherIndexEntry | null {
	if (candidates.length === 1) return candidates[0]
	const personIds = new Set(candidates.map(c => c.personId))
	if (personIds.size > 1) return null // різні реальні люди з однаковим ПІБ

	const teaching = candidates.filter(c => c.positionName === 'Викладач')
	if (teaching.length === 1) return teaching[0]

	return [...candidates].sort((a, b) => a.id.localeCompare(b.id))[0]
}

@Injectable()
export class TeacherLoadImportService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly subjectAssignmentsService: SubjectAssignmentsService,
		private readonly diplomaSupervisionService: DiplomaSupervisionService
	) {}

	/**
	 * Крок 1: парсить .xlsx і зіставляє рядки з уже існуючими (або щойно
	 * згенерованими — див. `ensureDraftsGenerated`) DRAFT subject assignments.
	 * Нічого з результатів зіставлення в БД не записує.
	 */
	public async preview(
		file: Express.Multer.File,
		userId: string,
		academicYearOverride?: string
	): Promise<TeacherLoadImportPreview> {
		const parsed = parseTariffWorkbook(file.buffer)
		const academicYear = academicYearOverride ?? parsed.academicYear
		if (!academicYear) {
			throw new NotFoundException(
				'Не вдалося визначити навчальний рік з файлу. Вкажіть academicYear явно.'
			)
		}

		await this.ensureDraftsGenerated(academicYear, userId)

		const context = await this.buildMatchContext(academicYear)
		const rows = parsed.rows.map(row => this.matchRow(row, context))
		const splits = this.resolveClaims(rows, context)
		const diplomaPlans = await this.buildDiplomaPlans(rows, academicYear)

		const byStatus = Object.fromEntries(
			TARIFF_MATCH_STATUSES.map(s => [s, 0])
		) as Record<TariffMatchStatus, number>
		for (const row of rows) byStatus[row.status]++

		return {
			academicYear,
			sourceFile: file.originalname,
			rows,
			splits,
			diplomaPlans,
			warnings: parsed.warnings,
			summary: { total: rows.length, byStatus }
		}
	}

	/** Зводить дипломні рядки до плану «квота + години рецензування» на викладача. */
	private async buildDiplomaPlans(
		rows: readonly TariffPreviewRow[],
		academicYear: string
	): Promise<TariffDiplomaPlan[]> {
		const diplomaRows = rows.flatMap((row): DiplomaPlanRowInput[] => {
			if (
				row.matchedTeacherId === null ||
				row.matchedTeacherName === null
			) {
				return []
			}
			const kind = classifyDiplomaRow(
				normalizeSubjectName(row.subjectName)
			)
			if (kind === null) return []
			return [
				{
					teacherId: row.matchedTeacherId,
					teacherName: row.matchedTeacherName,
					sourceRow: row.sourceRow,
					kind,
					hours: row.hours.total
				}
			]
		})
		if (diplomaRows.length === 0) return []

		const existing =
			await this.diplomaSupervisionService.getImportContext(academicYear)
		return planDiplomaLoads(diplomaRows, existing)
	}

	/**
	 * Крок 2: застосовує рішення, підтверджені після перегляду (preview).
	 * Для кожної пари {assignmentId, teacherId} викликає той самий
	 * `SubjectAssignmentsService.updateSubject`, яким керує і ручне
	 * редагування в UI — тож усі бізнес-правила (HARD BLOCK на CONFIRMED тощо)
	 * лишаються в одному місці.
	 */
	public async commit(
		dto: CommitTeacherLoadImportDto,
		userId: string
	): Promise<CommitTeacherLoadImportResultDto> {
		// Один запис — одне рішення: якщо клієнт надіслав дублікати, діє останнє.
		const byAssignment = new Map(
			dto.resolutions.map(r => [r.assignmentId, r])
		)

		let updated = 0
		const skipped: CommitTeacherLoadImportResultDto['skipped'] = []

		for (const resolution of byAssignment.values()) {
			try {
				await this.subjectAssignmentsService.updateSubject(
					resolution.assignmentId,
					{ primaryTeacherId: resolution.teacherId },
					userId
				)
				updated++
			} catch (error) {
				skipped.push({
					sourceRow: resolution.sourceRow,
					assignmentId: resolution.assignmentId,
					reason:
						error instanceof Error
							? error.message
							: 'Невідома помилка.'
				})
			}
		}

		let lessonsOverridden = 0
		for (const override of dto.lessonOverrides ?? []) {
			try {
				lessonsOverridden += await this.applyLessonOverride(
					override.assignmentId,
					override.teacherId,
					override.lessonTypes,
					userId
				)
			} catch (error) {
				skipped.push({
					sourceRow: override.sourceRow,
					assignmentId: override.assignmentId,
					reason:
						error instanceof Error
							? error.message
							: 'Невідома помилка.'
				})
			}
		}

		// Розкладки — останніми: зміна режиму РНП перегенеровує DRAFT-записи
		// (нові id), а вже зроблені вище призначення генератор зберігає за ключами.
		const splitsApplied = await this.applySplits(
			dto.splits ?? [],
			userId,
			skipped
		)

		const { quotas: diplomaQuotasApplied, reviews: diplomaReviewsApplied } =
			await this.applyDiplomaPlans(dto, userId, skipped)

		return {
			updated,
			lessonsOverridden,
			splitsApplied,
			diplomaQuotasApplied,
			diplomaReviewsApplied,
			skipped
		}
	}

	/**
	 * Застосовує дипломне навантаження: квоти керівництва та години рецензування.
	 * Кожен викладач — окремо: помилка (напр. квота нижча за вже призначених
	 * студентів) потрапляє в skipped і не зупиняє решту.
	 */
	private async applyDiplomaPlans(
		dto: CommitTeacherLoadImportDto,
		userId: string,
		skipped: CommitTeacherLoadImportResultDto['skipped']
	): Promise<{ quotas: number; reviews: number }> {
		const plans = dto.diplomaPlans ?? []
		if (plans.length === 0) return { quotas: 0, reviews: 0 }
		if (!dto.academicYear) {
			throw new BadRequestException(
				'Для збереження дипломного навантаження потрібен academicYear.'
			)
		}

		let quotas = 0
		let reviews = 0
		for (const plan of plans) {
			const reportError = (error: unknown): void => {
				skipped.push({
					sourceRow: plan.sourceRows[0] ?? 0,
					assignmentId: null,
					reason:
						error instanceof Error
							? error.message
							: 'Невідома помилка.'
				})
			}
			if (plan.maxSupervisions !== undefined) {
				try {
					await this.diplomaSupervisionService.applyImportedQuota(
						plan.teacherId,
						dto.academicYear,
						plan.maxSupervisions,
						plan.plannedHours ?? null,
						userId
					)
					quotas++
				} catch (error) {
					reportError(error)
				}
			}
			if (plan.reviewHours !== undefined) {
				try {
					await this.diplomaSupervisionService.applyImportedReviewHours(
						plan.teacherId,
						dto.academicYear,
						plan.reviewHours,
						userId
					)
					reviews++
				} catch (error) {
					reportError(error)
				}
			}
		}
		return { quotas, reviews }
	}

	/**
	 * Застосовує розкладки по підгрупах/групах: оновлює режим розподілу й
	 * кількість підгруп ОК-семестру в РНП (як `setDistributionMode`), один раз
	 * перегенеровує навантаження РНП і призначає викладачів підгруп.
	 */
	private async applySplits(
		splits: TeacherLoadImportSplitDto[],
		userId: string,
		skipped: CommitTeacherLoadImportResultDto['skipped']
	): Promise<number> {
		const fail = (
			split: TeacherLoadImportSplitDto,
			error: unknown
		): void => {
			skipped.push({
				sourceRow: split.sourceRows[0] ?? 0,
				assignmentId: split.componentTermId,
				reason:
					error instanceof Error ? error.message : 'Невідома помилка.'
			})
		}

		const byWorkingCurriculum = new Map<
			string,
			TeacherLoadImportSplitDto[]
		>()
		for (const split of splits)
			pushToMapList(byWorkingCurriculum, split.workingCurriculumId, split)

		let applied = 0
		for (const [workingCurriculumId, list] of byWorkingCurriculum) {
			const ready: TeacherLoadImportSplitDto[] = []
			let changed = false
			for (const split of list) {
				try {
					changed =
						(await this.updateWorkingTermForSplit(split)) || changed
					ready.push(split)
				} catch (error) {
					fail(split, error)
				}
			}
			if (changed)
				await this.subjectAssignmentsService.generate(
					workingCurriculumId,
					userId
				)
			for (const split of ready) {
				try {
					await this.assignSplitTeachers(split, userId)
					applied++
				} catch (error) {
					fail(split, error)
				}
			}
		}
		return applied
	}

	/** @returns true, якщо РНП змінено і навантаження треба перегенерувати. */
	private async updateWorkingTermForSplit(
		split: TeacherLoadImportSplitDto
	): Promise<boolean> {
		const wct = await this.prisma.workingCurriculumComponentTerm.findUnique(
			{
				where: {
					workingCurriculumId_componentTermId: {
						workingCurriculumId: split.workingCurriculumId,
						componentTermId: split.componentTermId
					}
				},
				select: {
					id: true,
					practiceMode: true,
					labMode: true,
					practicalHours: true,
					labHours: true,
					subgroupCount: true
				}
			}
		)
		if (!wct)
			throw new NotFoundException('Компонент робочого плану не знайдено.')

		const confirmed = await this.prisma.teacherLoadSubjectAssignment.count({
			where: {
				workingCurriculumId: split.workingCurriculumId,
				curriculumComponentTermId: split.componentTermId,
				status: 'CONFIRMED'
			}
		})
		if (confirmed > 0)
			throw new BadRequestException(
				'Навантаження підтверджено наказом — розкласти по підгрупах не можна.'
			)

		const data: {
			practiceMode?: LoadDistributionMode
			labMode?: LoadDistributionMode
			subgroupCount?: number
		} = {}
		if (split.practicePerGroup) {
			if (wct.practicalHours > 0 && wct.practiceMode !== 'PER_GROUP')
				data.practiceMode = 'PER_GROUP'
			if (wct.labHours > 0 && wct.labMode !== 'PER_GROUP')
				data.labMode = 'PER_GROUP'
		}
		if (split.subgroupCount > wct.subgroupCount)
			data.subgroupCount = split.subgroupCount
		if (Object.keys(data).length === 0) return false

		await this.prisma.workingCurriculumComponentTerm.update({
			where: { id: wct.id },
			data
		})
		return true
	}

	/**
	 * Основний викладач запису = підгрупа 1; заняття підгруп 2…N — override
	 * на відповідного викладача. Потоковий запис у режимі «по групах» отримує
	 * викладача решти занять потоку.
	 */
	private async assignSplitTeachers(
		split: TeacherLoadImportSplitDto,
		userId: string
	): Promise<void> {
		const assignments =
			await this.prisma.teacherLoadSubjectAssignment.findMany({
				where: {
					workingCurriculumId: split.workingCurriculumId,
					curriculumComponentTermId: split.componentTermId,
					status: 'DRAFT'
				},
				select: {
					id: true,
					groupId: true,
					lessonAssignments: {
						select: { id: true, subgroupNumber: true }
					}
				}
			})

		const teachersByGroup = new Map(
			split.groups.map(g => [g.groupId, g.teacherIds])
		)
		const streamTeacherIds =
			split.streamByGroupTeacherIds !== undefined &&
			split.streamByGroupTeacherIds.length > 0
				? split.streamByGroupTeacherIds
				: split.practicePerGroup
					? split.streamTeacherId
						? [split.streamTeacherId]
						: []
					: (split.groups[0]?.teacherIds ?? [])

		for (const a of assignments) {
			const teacherIds =
				a.groupId === null
					? streamTeacherIds
					: (teachersByGroup.get(a.groupId) ?? [])
			const [primaryTeacherId] = teacherIds
			if (!primaryTeacherId) continue

			await this.subjectAssignmentsService.updateSubject(
				a.id,
				{ primaryTeacherId },
				userId
			)
			for (const lesson of a.lessonAssignments) {
				const subgroup = lesson.subgroupNumber
				if (subgroup === null || subgroup < 2) continue
				const overrideTeacherId = teacherIds[subgroup - 1]
				if (!overrideTeacherId) continue
				await this.subjectAssignmentsService.updateLesson(
					lesson.id,
					{ overrideTeacherId },
					userId
				)
			}
		}
	}

	/**
	 * Передає практичні/лабораторні заняття потокового запису іншому викладачу —
	 * через той самий `updateLesson`, що й ручне редагування (блок CONFIRMED,
	 * скидання override, рівного основному викладачу).
	 */
	private async applyLessonOverride(
		assignmentId: string,
		teacherId: string,
		lessonTypes: TariffOverrideLessonType[],
		userId: string
	): Promise<number> {
		const lessons = await this.prisma.teacherLoadLessonAssignment.findMany({
			where: {
				subjectAssignmentId: assignmentId,
				lessonType: { in: lessonTypes }
			},
			select: { id: true }
		})
		for (const lesson of lessons) {
			await this.subjectAssignmentsService.updateLesson(
				lesson.id,
				{ overrideTeacherId: teacherId },
				userId
			)
		}
		return lessons.length
	}

	// ── Підготовка бази для зіставлення ─────────────────────────────────────────

	/**
	 * Генерує DRAFT subject assignments для всіх робочих планів навчального
	 * року, у яких ще немає жодного запису. `generate()` ідемпотентний і не
	 * чіпає CONFIRMED-записи — безпечно викликати як попередній крок перед
	 * зіставленням, щоб не вимагати від адміністратора окремого ручного кроку.
	 */
	private async ensureDraftsGenerated(
		academicYear: string,
		userId: string
	): Promise<void> {
		const workingCurricula = await this.prisma.workingCurriculum.findMany({
			where: { academicYear },
			select: {
				id: true,
				_count: { select: { subjectAssignments: true } }
			}
		})

		for (const wc of workingCurricula) {
			if (wc._count.subjectAssignments === 0) {
				await this.subjectAssignmentsService.generate(wc.id, userId)
			}
		}
	}

	private async buildMatchContext(
		academicYear: string
	): Promise<MatchContext> {
		const [
			teacherIndex,
			groupIndex,
			snapshots,
			{ assignmentsByWorkingCurriculum, workingTermByKey }
		] = await Promise.all([
			this.buildTeacherIndex(),
			this.buildGroupIndex(),
			this.prisma.groupWorkingCurriculumAssignment.findMany({
				where: { academicYear, isActive: true },
				select: { workingCurriculumId: true, groupId: true }
			}),
			this.buildAssignmentIndex(academicYear)
		])

		const workingCurriculaByGroup = new Map<string, Set<string>>()
		const groupsByWorkingCurriculum = new Map<string, Set<string>>()
		for (const s of snapshots) {
			addToMapSet(
				workingCurriculaByGroup,
				s.groupId,
				s.workingCurriculumId
			)
			addToMapSet(
				groupsByWorkingCurriculum,
				s.workingCurriculumId,
				s.groupId
			)
		}

		return {
			teacherIndex,
			groupIndex,
			groupsById: new Map(
				[...groupIndex.values()].flat().map(g => [g.id, g])
			),
			workingCurriculaByGroup,
			groupsByWorkingCurriculum,
			assignmentsByWorkingCurriculum,
			workingTermByKey,
			rowGroups: new Map()
		}
	}

	private async buildTeacherIndex(): Promise<
		Map<string, TeacherIndexEntry[]>
	> {
		const teachers = await this.prisma.teacher.findMany({
			where: { isActive: true },
			select: {
				id: true,
				lastName: true,
				firstName: true,
				middleName: true,
				personId: true,
				positionName: true
			}
		})
		const index = new Map<string, TeacherIndexEntry[]>()
		for (const t of teachers) {
			pushToMapList(
				index,
				fullTeacherKey(t.lastName, t.firstName, t.middleName),
				t
			)
		}
		return index
	}

	private async buildGroupIndex(): Promise<Map<string, GroupIndexEntry[]>> {
		const groups = await this.prisma.group.findMany({
			select: { id: true, name: true }
		})
		const index = new Map<string, GroupIndexEntry[]>()
		for (const g of groups) {
			// «271 "Д"» / «ОО-11 "З"» — лапкова літера позначає форму навчання і
			// НЕ є частиною коду групи; без її відсікання нормалізований токен
			// («271Д») ніколи не збігся б із кодом з Excel («271»).
			const formMatch = g.name.match(/["«]\s*([А-ЯІЇЄҐ])\s*["»]/)
			const nameWithoutSuffix = formMatch
				? g.name.replace(formMatch[0], '')
				: g.name
			pushToMapList(index, normalizeGroupToken(nameWithoutSuffix), {
				id: g.id,
				name: g.name,
				formSuffix: formMatch ? formMatch[1] : null
			})
		}
		return index
	}

	/** workingCurriculumId → subject assignments року з назвами з урахуванням РНП. */
	private async buildAssignmentIndex(academicYear: string): Promise<{
		assignmentsByWorkingCurriculum: Map<string, AssignmentEntry[]>
		workingTermByKey: Map<string, WorkingTermMode>
	}> {
		const [rows, workingTerms] = await Promise.all([
			this.prisma.teacherLoadSubjectAssignment.findMany({
				where: { academicYear },
				select: {
					id: true,
					workingCurriculumId: true,
					curriculumComponentTermId: true,
					groupId: true,
					status: true,
					primaryTeacherId: true,
					primaryTeacher: {
						select: {
							lastName: true,
							firstName: true,
							middleName: true
						}
					},
					lessonAssignments: {
						select: {
							lessonType: true,
							subgroupNumber: true,
							overrideTeacherId: true
						}
					},
					curriculumComponentTerm: {
						select: {
							semesterNumber: true,
							subgroupCount: true,
							component: { select: { id: true, name: true } }
						}
					}
				}
			}),
			this.prisma.workingCurriculumComponentTerm.findMany({
				where: { workingCurriculum: { academicYear } },
				select: {
					workingCurriculumId: true,
					componentTermId: true,
					displayName: true,
					subgroupCount: true,
					practiceMode: true,
					labMode: true,
					practicalHours: true,
					labHours: true
				}
			})
		])

		const workingTermByKey = new Map(
			workingTerms.map(w => [
				`${w.workingCurriculumId}:${w.componentTermId}`,
				w
			])
		)

		const index = new Map<string, AssignmentEntry[]>()
		for (const r of rows) {
			const term = r.curriculumComponentTerm
			const workingTerm = workingTermByKey.get(
				`${r.workingCurriculumId}:${r.curriculumComponentTermId}`
			)
			pushToMapList(index, r.workingCurriculumId, {
				assignmentId: r.id,
				workingCurriculumId: r.workingCurriculumId,
				componentTermId: r.curriculumComponentTermId,
				componentId: term.component.id,
				semesterNumber: term.semesterNumber,
				planName: term.component.name,
				effectiveName: workingTerm?.displayName ?? term.component.name,
				groupId: r.groupId,
				currentTeacherId: r.primaryTeacherId,
				currentTeacherName: r.primaryTeacher
					? formatTeacherName(r.primaryTeacher)
					: null,
				isConfirmed: r.status === 'CONFIRMED',
				subgroupCount: workingTerm?.subgroupCount ?? term.subgroupCount,
				kind: assignmentKind(
					r.lessonAssignments.map(l => l.lessonType)
				),
				lessons: r.lessonAssignments
			})
		}
		return {
			assignmentsByWorkingCurriculum: index,
			workingTermByKey: new Map(
				workingTerms.map(w => [
					termKey(w.workingCurriculumId, w.componentTermId),
					w
				])
			)
		}
	}

	// ── Зіставлення одного рядка ─────────────────────────────────────────────────

	private matchRow(
		row: ParsedTariffRow,
		context: MatchContext
	): TariffPreviewRow {
		const result: TariffPreviewRow = {
			...row,
			status: 'UNMATCHED',
			role: teacherRole(row),
			matchedTeacherId: null,
			matchedTeacherName: null,
			candidates: [],
			selectedAssignmentIds: [],
			lessonOverrides: [],
			splitIds: [],
			notes: []
		}

		if (VACANCY_PATTERN.test(row.rawTeacherName)) {
			return { ...result, status: 'VACANT' }
		}

		// 1. Викладач.
		const teacher = this.resolveTeacher(row, context.teacherIndex)
		if (!teacher) return { ...result, status: 'TEACHER_NOT_FOUND' }
		result.matchedTeacherId = teacher.id
		result.matchedTeacherName = formatTeacherName(teacher)

		const subjectKey = normalizeSubjectName(row.subjectName)
		const diplomaKind = classifyDiplomaRow(subjectKey)
		if (diplomaKind) {
			const meta = DIPLOMA_ROW_META[diplomaKind]
			result.notes.push(meta.note)
			return { ...result, status: meta.status }
		}
		const isNormControl = NORM_CONTROL_PATTERN.test(subjectKey)
		if (
			!isNormControl &&
			NON_CURRICULUM_PATTERNS.some(p => p.test(subjectKey))
		) {
			result.notes.push(
				'Позапланове навантаження — у РНП такої дисципліни немає, з тарифікації не імпортується.'
			)
			return { ...result, status: 'NON_CURRICULUM' }
		}

		// 2. Групи.
		const { groupIds, unresolvedTokens } = this.resolveGroups(
			row,
			context.groupIndex
		)
		if (unresolvedTokens.length > 0) {
			result.notes.push(
				`Групи не знайдено: ${unresolvedTokens.join(', ')}.`
			)
		}
		if (groupIds.size === 0) return { ...result, status: 'GROUP_NOT_FOUND' }
		context.rowGroups.set(row.sourceRow, groupIds)

		// 3. Робочі плани цих груп.
		const workingCurriculumIds = new Set<string>()
		const groupsWithoutPlan: string[] = []
		for (const groupId of groupIds) {
			const plans = context.workingCurriculaByGroup.get(groupId)
			if (plans) for (const id of plans) workingCurriculumIds.add(id)
			else
				groupsWithoutPlan.push(
					context.groupsById.get(groupId)?.name ?? groupId
				)
		}
		if (groupsWithoutPlan.length > 0) {
			result.notes.push(
				`Немає РНП на цей навчальний рік для груп: ${groupsWithoutPlan.join(', ')}.`
			)
		}
		if (workingCurriculumIds.size === 0) {
			return { ...result, status: 'NO_WORKING_CURRICULUM' }
		}

		// Нормоконтроль: кандидати — записи нормоконтролю цих груп (генерує система
		// на «Дипломному проєктуванні», 1 год/здобувача), а не дисципліна за назвою.
		if (isNormControl) {
			const normControl = [...workingCurriculumIds].flatMap(id =>
				this.assignmentsForGroups(id, groupIds, context).filter(
					a => a.kind === 'NORM_CONTROL'
				)
			)
			if (normControl.length === 0) {
				result.notes.push(
					'У РНП цих груп немає запису нормоконтролю — перегенеруйте розподіл навантаження (він створюється на «Дипломному проєктуванні»).'
				)
				return { ...result, status: 'NON_CURRICULUM' }
			}
			result.candidates = normControl.map(a =>
				this.toCandidate(a, context)
			)
			result.notes.push(
				'Нормоконтроль дипломних робіт: 1 год на здобувача, призначається на окремий запис групи.'
			)
			return { ...result, status: 'MATCHED' }
		}

		// 4. Дисципліна в кожному РНП — найкраща за назвою.
		const selected: AssignmentEntry[] = []
		const ambiguous: AssignmentEntry[] = []
		let bestMatchedName: string | null = null
		let bestScore = 0

		for (const workingCurriculumId of workingCurriculumIds) {
			const pool = this.assignmentsForGroups(
				workingCurriculumId,
				groupIds,
				context
			)
			const pick = this.pickBestComponents(row.subjectName, pool)
			if (pick.score === 0) continue
			if (pick.score > bestScore) {
				bestScore = pick.score
				bestMatchedName = pick.name
			}
			if (pick.componentIds.size > 1) ambiguous.push(...pick.assignments)
			else selected.push(...pick.assignments)
		}

		if (selected.length === 0 && ambiguous.length === 0) {
			return { ...result, status: 'UNMATCHED' }
		}

		if (bestScore < CONFIDENT_NAME_SCORE && bestMatchedName !== null) {
			result.notes.push(
				`Назву зіставлено нечітко: «${row.subjectName}» → «${bestMatchedName}».`
			)
		}

		result.candidates = [...selected, ...ambiguous].map(a =>
			this.toCandidate(a, context)
		)

		if (ambiguous.length > 0) {
			result.notes.push(
				'Назва однаково підходить до кількох дисциплін — оберіть потрібні записи вручну.'
			)
			result.selectedAssignmentIds = selected
				.filter(a => !a.isConfirmed)
				.map(a => a.assignmentId)
			return { ...result, status: 'AMBIGUOUS' }
		}

		const confirmedOther = selected.filter(
			a => a.isConfirmed && a.currentTeacherId !== teacher.id
		)
		if (confirmedOther.length > 0) {
			result.notes.push(
				`${confirmedOther.length} запис(ів) уже підтверджено наказом — імпорт їх не змінить.`
			)
		}

		// Остаточний статус і вибір записів — у resolveClaims: на ті самі записи
		// можуть претендувати інші рядки файлу (лектор / викладач практичних).
		return { ...result, status: 'MATCHED' }
	}

	private resolveTeacher(
		row: ParsedTariffRow,
		teacherIndex: Map<string, TeacherIndexEntry[]>
	): TeacherIndexEntry | null {
		if (!row.lastName || !row.firstName) return null
		const exact = teacherIndex.get(
			fullTeacherKey(row.lastName, row.firstName, row.middleName)
		)
		if (exact) return resolveTeacherDuplicate(exact)

		// Фолбек: без по-батькові (на випадок розбіжностей написання).
		const prefix = lower(`${row.lastName} ${row.firstName}`)
		const partial = [...teacherIndex.entries()]
			.filter(([key]) => key === prefix || key.startsWith(`${prefix} `))
			.flatMap(([, list]) => list)
		return partial.length > 0 ? resolveTeacherDuplicate(partial) : null
	}

	private resolveGroups(
		row: ParsedTariffRow,
		groupIndex: Map<string, GroupIndexEntry[]>
	): { groupIds: Set<string>; unresolvedTokens: string[] } {
		const groupIds = new Set<string>()
		const unresolvedTokens: string[] = []
		const suffix = row.studyForm?.toLowerCase().startsWith('заоч')
			? 'З'
			: 'Д'

		for (const token of row.groupTokens) {
			// «0011» — у тарифікації нулі замість літер «О» (група «ОО-11»).
			const candidates =
				groupIndex.get(token) ??
				groupIndex.get(token.replace(/0/g, 'О')) ??
				[]
			if (candidates.length === 1) {
				groupIds.add(candidates[0].id)
				continue
			}
			const bySuffix = candidates.find(c => c.formSuffix === suffix)
			if (bySuffix) groupIds.add(bySuffix.id)
			else unresolvedTokens.push(token)
		}
		return { groupIds, unresolvedTokens }
	}

	/** Записи РНП, що стосуються груп рядка: групові — за groupId, потокові — за складом потоку. */
	private assignmentsForGroups(
		workingCurriculumId: string,
		groupIds: Set<string>,
		context: MatchContext
	): AssignmentEntry[] {
		const all =
			context.assignmentsByWorkingCurriculum.get(workingCurriculumId) ??
			[]
		const streamGroups =
			context.groupsByWorkingCurriculum.get(workingCurriculumId) ??
			new Set<string>()
		const streamCovered = [...groupIds].some(id => streamGroups.has(id))
		return all.filter(a =>
			a.groupId === null ? streamCovered : groupIds.has(a.groupId)
		)
	}

	/**
	 * Обирає ОК, чия назва найкраще відповідає рядку, і повертає всі її записи
	 * (усі семестри року, усі групи). Кілька різних ОК з однаковою найкращою
	 * оцінкою → componentIds.size > 1, рядок стає AMBIGUOUS.
	 */
	private pickBestComponents(
		subjectName: string,
		pool: AssignmentEntry[]
	): {
		score: number
		name: string | null
		componentIds: Set<string>
		assignments: AssignmentEntry[]
	} {
		const scoreByComponent = new Map<string, number>()
		const nameByComponent = new Map<string, string>()
		for (const a of pool) {
			if (scoreByComponent.has(a.componentId)) continue
			const planScore = scoreSubjectName(subjectName, a.planName)
			const workingScore =
				a.effectiveName === a.planName
					? 0
					: scoreSubjectName(subjectName, a.effectiveName)
			scoreByComponent.set(
				a.componentId,
				Math.max(planScore, workingScore)
			)
			nameByComponent.set(
				a.componentId,
				workingScore > planScore ? a.effectiveName : a.planName
			)
		}

		const best = Math.max(0, ...scoreByComponent.values())
		if (best === 0) {
			return {
				score: 0,
				name: null,
				componentIds: new Set(),
				assignments: []
			}
		}
		const componentIds = new Set(
			[...scoreByComponent]
				.filter(([, score]) => score === best)
				.map(([id]) => id)
		)
		const [firstId] = componentIds
		return {
			score: best,
			name: nameByComponent.get(firstId) ?? null,
			componentIds,
			assignments: pool.filter(a => componentIds.has(a.componentId))
		}
	}

	private toCandidate(
		a: AssignmentEntry,
		context: MatchContext
	): TariffCandidate {
		return {
			assignmentId: a.assignmentId,
			workingCurriculumId: a.workingCurriculumId,
			componentName: a.effectiveName,
			semesterNumber: a.semesterNumber,
			groupName: a.groupId
				? (context.groupsById.get(a.groupId)?.name ?? null)
				: null,
			currentTeacherId: a.currentTeacherId,
			currentTeacherName: a.currentTeacherName,
			isConfirmed: a.isConfirmed
		}
	}

	/**
	 * Розподіляє записи між рядками файлу, що на них претендують.
	 *
	 * Тарифікація ділить дисципліну між людьми: лектор потоку («Аудиторні»),
	 * викладач практичних (лише «Практичні»/«Лабораторні»), допоміжні години
	 * (курсові, консультації). Основним викладачем запису стає претендент
	 * найвищої ролі; викладач практичних при іншому лекторові отримує
	 * практичні/лабораторні заняття потокового запису. Кілька різних
	 * претендентів однієї ролі (мови по групах, підгрупи) — SHARED, вирішує людина.
	 */
	private resolveClaims(
		rows: TariffPreviewRow[],
		context: MatchContext
	): TariffSplitPlan[] {
		const claiming = rows.filter(
			(r): r is TariffPreviewRow & { matchedTeacherId: string } =>
				r.status === 'MATCHED' && r.matchedTeacherId !== null
		)

		const assignmentById = new Map<string, AssignmentEntry>()
		for (const list of context.assignmentsByWorkingCurriculum.values())
			for (const a of list) assignmentById.set(a.assignmentId, a)

		const claimsByAssignment = new Map<string, TariffPreviewRow[]>()
		for (const row of claiming)
			for (const c of row.candidates)
				pushToMapList(claimsByAssignment, c.assignmentId, row)

		const winnerByAssignment = new Map<string, TariffPreviewRow>()
		const contested = new Map<string, TariffPreviewRow[]>()
		const overrideByAssignment = new Map<
			string,
			{ teacherId: string; lessonTypes: TariffOverrideLessonType[] }
		>()

		for (const [assignmentId, claimRows] of claimsByAssignment) {
			const kind = assignmentById.get(assignmentId)?.kind ?? 'REGULAR'
			// Комісія — не частина дисципліни: основний викладач ОК її не отримує.
			if (kind === 'OPTIONAL') continue
			// Нормоконтроль — лише рядку «Нормоконтроль» тарифікації.
			if (kind === 'NORM_CONTROL') {
				const controllers = claimRows.filter(r =>
					NORM_CONTROL_PATTERN.test(
						normalizeSubjectName(r.subjectName)
					)
				)
				const controllerIds = new Set(
					controllers.map(r => r.matchedTeacherId)
				)
				const [controller] = controllers
				if (controllerIds.size === 1 && controller !== undefined)
					winnerByAssignment.set(assignmentId, controller)
				continue
			}
			// Друге місце перевірки КР — лише викладачу, який у тарифікації має
			// «КР (перевірка)» без консультацій (керівник КР уже має перше місце).
			if (kind === 'COURSE_WORK_DEFENSE') {
				const checkers = claimRows.filter(isCourseWorkCheckerOnly)
				const checkerIds = new Set(
					checkers.map(r => r.matchedTeacherId)
				)
				const [checker] = checkers
				if (checkerIds.size === 1 && checker !== undefined)
					winnerByAssignment.set(assignmentId, checker)
				continue
			}

			const teachersWithRole = (role: TariffTeacherRole): Set<string> =>
				new Set(
					claimRows
						.filter(r => r.role === role)
						.map(r => r.matchedTeacherId)
						.filter((id): id is string => id !== null)
				)

			const topRole = ROLE_PRIORITY.find(
				role => teachersWithRole(role).size > 0
			)
			if (!topRole) continue
			const topTeachers = teachersWithRole(topRole)
			if (topTeachers.size > 1) {
				contested.set(
					assignmentId,
					claimRows.filter(r => r.role === topRole)
				)
				continue
			}
			const [winnerTeacherId] = topTeachers
			const winnerRow = claimRows.find(
				r =>
					r.role === topRole && r.matchedTeacherId === winnerTeacherId
			)
			if (winnerRow) winnerByAssignment.set(assignmentId, winnerRow)

			// Практичні потоку іншому викладачу — лише коли основний читає лекції.
			const assignment = assignmentById.get(assignmentId)
			if (
				topRole !== 'MAIN' ||
				!assignment ||
				assignment.groupId !== null
			)
				continue
			const practiceTeachers = teachersWithRole('PRACTICE')
			practiceTeachers.delete(winnerTeacherId)
			const lessonTypes = OVERRIDE_LESSON_TYPES.filter(type =>
				assignment.lessons.some(l => l.lessonType === type)
			)
			if (practiceTeachers.size === 1 && lessonTypes.length > 0) {
				const [practiceTeacherId] = practiceTeachers
				overrideByAssignment.set(assignmentId, {
					teacherId: practiceTeacherId,
					lessonTypes
				})
			}
		}

		const { plans, splitByAssignment } = this.planSplits(
			contested,
			assignmentById,
			context
		)
		const planById = new Map(plans.map(p => [p.id, p]))

		for (const row of claiming) {
			const teacherId = row.matchedTeacherId
			const splitIds = new Set<string>()
			const won: AssignmentEntry[] = []
			const lostTo = new Map<string, number>()
			const rivals = new Map<string, number>()
			let maxSubgroups = 1
			const overrides: TariffLessonOverride[] = []
			let overridesPending = false

			for (const c of row.candidates) {
				const assignment = assignmentById.get(c.assignmentId)
				if (!assignment) continue

				const contestRows = contested.get(c.assignmentId)
				const splitId = splitByAssignment.get(c.assignmentId)
				if (contestRows?.includes(row) && splitId !== undefined) {
					splitIds.add(splitId)
					continue
				}
				if (contestRows?.includes(row)) {
					maxSubgroups = Math.max(
						maxSubgroups,
						assignment.subgroupCount
					)
					for (const other of contestRows)
						if (other.matchedTeacherId !== teacherId)
							rivals.set(
								other.matchedTeacherName ?? '—',
								other.sourceRow
							)
					continue
				}

				const winner = winnerByAssignment.get(c.assignmentId)
				if (winner?.matchedTeacherId === teacherId) won.push(assignment)
				else if (winner)
					lostTo.set(
						winner.matchedTeacherName ?? '—',
						winner.sourceRow
					)

				const override = overrideByAssignment.get(c.assignmentId)
				if (
					override?.teacherId === teacherId &&
					!assignment.isConfirmed
				) {
					overrides.push({
						assignmentId: c.assignmentId,
						lessonTypes: override.lessonTypes
					})
					overridesPending ||= assignment.lessons.some(
						l =>
							override.lessonTypes.some(
								t => t === l.lessonType
							) && l.overrideTeacherId !== teacherId
					)
				}
			}

			const editableWon = won.filter(a => !a.isConfirmed)
			row.selectedAssignmentIds = editableWon
				.filter(a => a.currentTeacherId !== teacherId)
				.map(a => a.assignmentId)
			row.lessonOverrides = overrides
			row.splitIds = [...splitIds]
			for (const id of splitIds) {
				const plan = planById.get(id)
				if (plan) row.notes.push(describeSplit(plan, teacherId))
			}

			if (overrides.length > 0) {
				row.notes.push(
					`Практичні/лабораторні заняття в ${overrides.length} потоковому(их) записі(ах) — лекції веде інший викладач.`
				)
			}
			if (lostTo.size > 0 && (won.length > 0 || overrides.length > 0)) {
				row.notes.push(
					`Основний викладач частини записів: ${formatRivals(lostTo)}.`
				)
			}

			if (rivals.size > 0) {
				row.status = 'SHARED'
				row.notes.push(
					`Ті самі записи має й: ${formatRivals(rivals)}. Оберіть, кому призначити, вручну.`
				)
				row.notes.push(
					maxSubgroups > 1
						? `Дисципліна ділиться на ${maxSubgroups} підгрупи — викладачів підгруп призначте в таблиці навантаження.`
						: 'У РНП дисципліна ведеться потоком, а в тарифікації — різними викладачами: для поділу по групах змініть у РНП режим практичних на «по групах» або задайте підгрупи.'
				)
				continue
			}

			if (splitIds.size > 0) {
				const pending =
					[...splitIds].some(id => !planById.get(id)?.isApplied) ||
					row.selectedAssignmentIds.length > 0 ||
					overridesPending
				row.status = pending ? 'SUBGROUPS' : 'ALREADY_ASSIGNED'
				continue
			}

			if (won.length === 0 && overrides.length === 0) {
				row.status = 'SECONDARY'
				const part =
					row.role === 'PRACTICE'
						? 'практичні/лабораторні заняття'
						: 'частину дисципліни (курсові, консультації)'
				const main =
					lostTo.size > 0
						? `основний викладач: ${formatRivals(lostTo)}`
						: 'основного викладача у файлі не визначено однозначно'
				row.notes.push(
					`Веде лише ${part} — ${main}. Окремого запису для цієї частини в РНП немає; за потреби призначте заняття вручну в таблиці навантаження.`
				)
				continue
			}

			if (row.selectedAssignmentIds.length === 0 && !overridesPending) {
				row.status = 'ALREADY_ASSIGNED'
				continue
			}
			const hasOtherTeacher = editableWon.some(
				a =>
					a.currentTeacherId !== null &&
					a.currentTeacherId !== teacherId
			)
			row.status = hasOtherTeacher ? 'CONFLICT' : 'MATCHED'
		}

		return plans
	}

	/**
	 * Кілька викладачів однієї ролі на тих самих записах — це поділ, а не
	 * конфлікт: однакові групи в усіх → підгрупи (перший у файлі — підгрупа 1);
	 * різні групи → практичні/лабораторні «по групах», у групі — свої підгрупи.
	 * Лишається спірним (SHARED) лише те, що РНП не може відобразити: понад
	 * MAX_SUBGROUPS викладачів на групу, поділ по групах без практичних/лаб або
	 * вже підтверджене наказом навантаження.
	 */
	private planSplits(
		contested: Map<string, TariffPreviewRow[]>,
		assignmentById: Map<string, AssignmentEntry>,
		context: MatchContext
	): {
		plans: TariffSplitPlan[]
		splitByAssignment: Map<string, string>
	} {
		const contestedByTerm = new Map<string, AssignmentEntry[]>()
		for (const assignmentId of contested.keys()) {
			const a = assignmentById.get(assignmentId)
			if (a)
				pushToMapList(
					contestedByTerm,
					termKey(a.workingCurriculumId, a.componentTermId),
					a
				)
		}

		const plans: TariffSplitPlan[] = []
		const splitByAssignment = new Map<string, string>()

		for (const [key, assignments] of contestedByTerm) {
			const [first] = assignments
			const mode = context.workingTermByKey.get(key)
			if (!first || !mode) continue
			const termAssignments = (
				context.assignmentsByWorkingCurriculum.get(
					first.workingCurriculumId
				) ?? []
			).filter(a => a.componentTermId === first.componentTermId)
			if (termAssignments.some(a => a.isConfirmed)) continue

			const claimRows = [
				...new Set(
					assignments.flatMap(
						a => contested.get(a.assignmentId) ?? []
					)
				)
			].sort((a, b) => a.sourceRow - b.sourceRow)

			const wcGroups =
				context.groupsByWorkingCurriculum.get(
					first.workingCurriculumId
				) ?? new Set<string>()
			const byTeacher = new Map<
				string,
				{ teacher: TariffSplitTeacher; groups: Set<string> }
			>()
			for (const row of claimRows) {
				if (!row.matchedTeacherId) continue
				const entry = byTeacher.get(row.matchedTeacherId) ?? {
					teacher: {
						teacherId: row.matchedTeacherId,
						teacherName: row.matchedTeacherName ?? '—',
						sourceRow: row.sourceRow
					},
					groups: new Set<string>()
				}
				for (const g of context.rowGroups.get(row.sourceRow) ?? [])
					if (wcGroups.has(g)) entry.groups.add(g)
				byTeacher.set(row.matchedTeacherId, entry)
			}
			const claimers = [...byTeacher.values()].filter(
				c => c.groups.size > 0
			)
			if (claimers.length < 2) continue

			const groups = [...wcGroups]
				.map(groupId => ({
					groupId,
					groupName: context.groupsById.get(groupId)?.name ?? groupId,
					teachers: claimers
						.filter(c => c.groups.has(groupId))
						.map(c => c.teacher)
				}))
				.filter(g => g.teachers.length > 0)
				.sort((a, b) => a.groupName.localeCompare(b.groupName, 'uk'))

			const perGroupMax = Math.max(...groups.map(g => g.teachers.length))
			if (perGroupMax > MAX_SUBGROUPS) continue

			const groupSignature = (c: { groups: Set<string> }): string =>
				[...c.groups].sort().join(',')
			// Підгрупи ділять ГРУПУ, а не потік: при кількох групах навіть з тими
			// самими викладачами (Інформатика ГМ-11..13: Мелещук + Тимченко) кожна
			// група ділиться окремо — інакше години порахувались би на 2 підгрупи
			// потоку замість 2 × к-сть груп. Підгрупи потоку — лише для однієї групи.
			const differentGroups =
				new Set(claimers.map(groupSignature)).size > 1
			const hasPracticeOrLab = mode.practicalHours + mode.labHours > 0

			// Без практичних «по групах» не розкласти — ділимо сам потік за групами,
			// якщо кожну групу плану веде рівно один викладач.
			let streamByGroup: TariffSplitTeacher[] | null = null
			if (differentGroups && !hasPracticeOrLab) {
				if (perGroupMax !== 1 || groups.length !== wcGroups.size)
					continue
				const ordered: TariffSplitTeacher[] = []
				for (const g of groups)
					for (const t of g.teachers)
						if (!ordered.some(o => o.teacherId === t.teacherId))
							ordered.push(t)
				if (ordered.length < 2 || ordered.length > MAX_SUBGROUPS)
					continue
				streamByGroup = ordered
			}
			const practicePerGroup = groups.length > 1 && hasPracticeOrLab

			const subgroupCount = Math.max(
				streamByGroup?.length ?? perGroupMax,
				mode.subgroupCount
			)
			const switchesMode =
				practicePerGroup &&
				((mode.practicalHours > 0 &&
					mode.practiceMode !== 'PER_GROUP') ||
					(mode.labHours > 0 && mode.labMode !== 'PER_GROUP'))

			// Решту занять потоку (лекції, СПРС) веде той, хто охоплює найбільше груп.
			const streamTeacher = practicePerGroup
				? ([...claimers].sort(
						(a, b) =>
							b.groups.size - a.groups.size ||
							a.teacher.sourceRow - b.teacher.sourceRow
					)[0]?.teacher ?? null)
				: null

			const changesWorkingCurriculum =
				switchesMode || subgroupCount > mode.subgroupCount
			const plan: TariffSplitPlan = {
				id: key,
				workingCurriculumId: first.workingCurriculumId,
				componentTermId: first.componentTermId,
				componentName: first.effectiveName,
				semesterNumber: first.semesterNumber,
				practicePerGroup,
				subgroupCount,
				changesWorkingCurriculum,
				isApplied: false,
				streamTeacher,
				streamByGroup,
				groups
			}
			plan.isApplied =
				!changesWorkingCurriculum &&
				isSplitApplied(plan, termAssignments)
			plans.push(plan)
			for (const a of assignments)
				splitByAssignment.set(a.assignmentId, key)
		}

		return { plans, splitByAssignment }
	}
}

/**
 * Розкладка вже діє, якщо кожен запис ОК-семестру має очікуваного основного
 * викладача, а заняття підгруп 2…N — очікуваний override. Повторний імпорт
 * того самого файлу тоді показує «Вже призначено», а не нову розкладку.
 */
function isSplitApplied(
	plan: TariffSplitPlan,
	termAssignments: AssignmentEntry[]
): boolean {
	const teachersByGroup = new Map(
		plan.groups.map(g => [g.groupId, g.teachers.map(t => t.teacherId)])
	)
	const streamTeacherIds = plan.streamByGroup
		? plan.streamByGroup.map(t => t.teacherId)
		: plan.practicePerGroup
			? plan.streamTeacher
				? [plan.streamTeacher.teacherId]
				: []
			: (plan.groups[0]?.teachers.map(t => t.teacherId) ?? [])

	return termAssignments.every(a => {
		const expected =
			a.groupId === null
				? streamTeacherIds
				: (teachersByGroup.get(a.groupId) ?? [])
		const [primary] = expected
		if (!primary) return true
		if (a.currentTeacherId !== primary) return false
		return a.lessons.every(l => {
			if (l.subgroupNumber === null || l.subgroupNumber < 2) return true
			const want = expected[l.subgroupNumber - 1]
			if (!want) return true
			return (l.overrideTeacherId ?? primary) === want
		})
	})
}

/** Пояснення для рядка: яку частину розкладки веде викладач. */
function describeSplit(plan: TariffSplitPlan, teacherId: string): string {
	const title = `${plan.componentName}, ${plan.semesterNumber} сем.`
	if (plan.streamByGroup) {
		const parts = plan.groups
			.map(g => `${g.groupName} — ${g.teachers[0]?.teacherName ?? '—'}`)
			.join('; ')
		const own = plan.groups
			.filter(g => g.teachers.some(t => t.teacherId === teacherId))
			.map(g => g.groupName)
		const rnp = plan.changesWorkingCurriculum
			? ` У РНП потік буде поділено на ${plan.subgroupCount} частини за групами (навантаження РНП перегенерується, призначення збережуться).`
			: ''
		return `${title}: веде ${own.join(', ') || '—'}. Кожну групу веде свій викладач — ${parts}.${rnp}`
	}
	const parts = plan.groups.map(g => {
		const who = g.teachers
			.map((t, i) =>
				plan.subgroupCount > 1
					? `п.${i + 1} — ${t.teacherName}`
					: t.teacherName
			)
			.join(', ')
		return `${g.groupName}: ${who}`
	})
	const own = plan.groups
		.flatMap(g =>
			g.teachers
				.map((t, i) => ({ g, t, i }))
				.filter(x => x.t.teacherId === teacherId)
		)
		.map(x =>
			plan.subgroupCount > 1
				? `${x.g.groupName} (підгрупа ${x.i + 1})`
				: x.g.groupName
		)
	const changes: string[] = []
	if (plan.practicePerGroup) changes.push('практичні/лабораторні «по групах»')
	if (plan.subgroupCount > 1) changes.push(`${plan.subgroupCount} підгрупи`)
	const stream =
		plan.practicePerGroup && plan.streamTeacher
			? ` Лекції/СПРС потоку — ${plan.streamTeacher.teacherName}.`
			: ''
	const rnp = plan.changesWorkingCurriculum
		? ` У РНП буде встановлено: ${changes.join(', ')} (навантаження РНП перегенерується, призначення збережуться).`
		: ''
	return `${title}: веде ${own.join(', ') || '—'}. Розподіл — ${parts.join('; ')}.${stream}${rnp}`
}
