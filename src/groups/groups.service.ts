import {
	BadRequestException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { GroupChangeReason, Prisma } from '@prisma/client'

import { contingentStudentWhere } from '@/libs/common/active-student'
import { GoogleWorkspaceService } from '@/libs/google-workspace/google-workspace.service'
import { PrismaService } from '@/prisma/prisma.service'

import {
	cohortEntryYearWhere,
	decideCohortTarget,
	dominantEntryYear,
	promotionAcademicYear
} from './cohort-transfer'
import { AssignCuratorDto } from './dto/assign-curator.dto'
import {
	restoreSuffixFromKnownGroups,
	restoreSuffixFromPreviousGroup
} from './group-name'

// ── Типи ─────────────────────────────────────────────────────────

/** Мінімальний зріз студента, необхідний для syncFromStudents */
export interface StudentSyncSnapshot {
	id: string
	educationId: number
	groupName: string | null
	groupId: string | null
	corporateEmail: string | null
}

/** Запис для розрахунку евристики зміни групи */
interface ChangedStudentEntry {
	id: string
	fromGroupId: string | null
	fromGroupName: string | null
	toGroupName: string
}

// ── Спільні select ────────────────────────────────────────────────

/** Select куратора для всіх запитів */
const CURATOR_SELECT = {
	id: true,
	firstName: true,
	lastName: true,
	middleName: true,
	positionName: true
} as const

// ── Агрегація метаданих ───────────────────────────────────────────

/**
 * Агрегує метадані групи зі студентів за groupName.
 * Беремо першого (за датою створення) студента як представника групи.
 * Кількість студентів рахується через відношення Group.students.
 */
async function buildGroupMeta(
	prisma: PrismaService,
	groupName: string
): Promise<{
	course: number | null
	courseId: number | null
	facultyName: string | null
	educationFormName: string | null
	educationFormId: number | null
	qualificationGroupName: string | null
	fullSpecialityName: string | null
	studyProgramName: string | null
	/** Вступ на основі (ЄДЕБО) — визначає, який навчальний план потрібен групі */
	baseQualificationName: string | null
	/** Освітня програма ЄДЕБО — ключ до EducationalProgram.edeboId → спеціальності */
	universityStudyProgramId: number | null
	/** Рік вступу когорти (рік educationDateBegin більшості студентів) = Curriculum.entryYear */
	entryYear: number | null
	studentsCount: number
	modifyDate: Date | null
}> {
	const [representative, cohort] = await Promise.all([
		prisma.student.findFirst({
			where: { groupName, ...contingentStudentWhere() },
			select: {
				courseId: true,
				facultyName: true,
				educationFormId: true,
				educationFormName: true,
				qualificationGroupName: true,
				fullSpecialityName: true,
				studyProgramName: true,
				baseQualificationName: true,
				universityStudyProgramId: true,
				modifyDate: true
			},
			orderBy: { createdAt: 'asc' }
		}),
		// Дати вступу всіх студентів: рік вступу — за більшістю, не за «представником».
		prisma.student.findMany({
			where: { groupName, ...contingentStudentWhere() },
			select: { educationDateBegin: true }
		})
	])

	return {
		course: representative?.courseId ?? null,
		courseId: representative?.courseId ?? null,
		facultyName: representative?.facultyName ?? null,
		educationFormName: representative?.educationFormName ?? null,
		educationFormId: representative?.educationFormId ?? null,
		qualificationGroupName: representative?.qualificationGroupName ?? null,
		fullSpecialityName: representative?.fullSpecialityName ?? null,
		studyProgramName: representative?.studyProgramName ?? null,
		baseQualificationName: representative?.baseQualificationName ?? null,
		universityStudyProgramId:
			representative?.universityStudyProgramId ?? null,
		entryYear: dominantEntryYear(cohort.map(s => s.educationDateBegin)),
		studentsCount: cohort.length,
		modifyDate: representative?.modifyDate ?? null
	}
}

/** ОПП і спеціальність системи, до яких належить група. */
interface GroupProgramRef {
	educationalProgram: { id: string; name: string } | null
	specialty: { id: string; code: string; name: string } | null
}

const NO_PROGRAM: GroupProgramRef = {
	educationalProgram: null,
	specialty: null
}

/**
 * Спеціальність групи: universityStudyProgramId студентів → EducationalProgram.edeboId
 * → Specialty (те саме правило, що й у GroupAccessService для завідувачів).
 * Одним запитом на всі групи — довідник ОПП малий.
 */
async function resolvePrograms(
	prisma: PrismaService,
	edeboIds: Array<number | null>
): Promise<Map<number, GroupProgramRef>> {
	const ids = [...new Set(edeboIds.filter((id): id is number => id !== null))]
	if (ids.length === 0) return new Map()
	const programs = await prisma.educationalProgram.findMany({
		where: { edeboId: { in: ids } },
		select: {
			id: true,
			name: true,
			edeboId: true,
			specialty: { select: { id: true, code: true, name: true } }
		}
	})
	const map = new Map<number, GroupProgramRef>()
	for (const p of programs) {
		if (p.edeboId === null) continue
		map.set(p.edeboId, {
			educationalProgram: { id: p.id, name: p.name },
			specialty: p.specialty
		})
	}
	return map
}

// ── Сервіс ────────────────────────────────────────────────────────

@Injectable()
export class GroupsService {
	private readonly logger = new Logger(GroupsService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly workspace: GoogleWorkspaceService
	) {}

	// ── Публічні методи читання ───────────────────────────────────

	/**
	 * Повертає всі групи з агрегованими метаданими зі студентів.
	 * Метадані (курс, форма, спеціальність) беруться від першого студента групи.
	 */
	public async findAll() {
		const groups = await this.prisma.group.findMany({
			orderBy: { name: 'asc' },
			include: {
				curator: { select: CURATOR_SELECT },
				_count: {
					select: { students: { where: contingentStudentWhere() } }
				}
			}
		})

		const enriched = await Promise.all(
			groups.map(async group => {
				const meta = await buildGroupMeta(this.prisma, group.name)
				const { _count, ...rest } = group
				return {
					...rest,
					...meta,
					// Лише контингент: відраховані й випускники в групі не рахуються.
					studentsCount: _count.students
				}
			})
		)

		const programs = await resolvePrograms(
			this.prisma,
			enriched.map(g => g.universityStudyProgramId)
		)
		return enriched.map(g => ({
			...g,
			...((g.universityStudyProgramId !== null &&
				programs.get(g.universityStudyProgramId)) ||
				NO_PROGRAM)
		}))
	}

	/**
	 * Повертає одну групу з повними метаданими та списком студентів.
	 * @throws NotFoundException — якщо групу не знайдено
	 */
	public async findById(id: string) {
		const archived = await this.prisma.group.findUnique({
			where: { id },
			select: { archivedAt: true }
		})
		// Архівна група складається з вибулих — показуємо всіх, інакше лише контингент.
		const studentWhere =
			archived?.archivedAt != null ? {} : contingentStudentWhere()
		const group = await this.prisma.group.findUnique({
			where: { id },
			include: {
				curator: { select: CURATOR_SELECT },
				students: {
					where: studentWhere,
					orderBy: { personFIO: 'asc' },
					select: {
						id: true,
						personFIO: true,
						groupName: true,
						courseId: true,
						courseName: true,
						userId: true
					}
				},
				_count: { select: { students: { where: studentWhere } } }
			}
		})

		if (!group) throw new NotFoundException('Групу не знайдено.')

		const meta = await buildGroupMeta(this.prisma, group.name)
		const programs = await resolvePrograms(this.prisma, [
			meta.universityStudyProgramId
		])
		const program =
			(meta.universityStudyProgramId !== null &&
				programs.get(meta.universityStudyProgramId)) ||
			NO_PROGRAM
		const { _count, ...rest } = group
		return {
			...rest,
			...meta,
			...program,
			studentsCount: _count.students
		}
	}

	// ── Куратор ───────────────────────────────────────────────────

	/**
	 * Призначає куратора групи.
	 * Один викладач може бути куратором лише однієї групи одночасно.
	 * @throws NotFoundException — групу або викладача не знайдено
	 * @throws BadRequestException — викладач вже є куратором іншої групи
	 */
	public async assignCurator(id: string, dto: AssignCuratorDto) {
		const group = await this.prisma.group.findUnique({ where: { id } })
		if (!group) throw new NotFoundException('Групу не знайдено.')

		if (dto.teacherId) {
			const teacher = await this.prisma.teacher.findUnique({
				where: { id: dto.teacherId }
			})
			if (!teacher)
				throw new BadRequestException('Викладача не знайдено.')

			const existingGroup = await this.prisma.group.findUnique({
				where: { curatorId: dto.teacherId }
			})
			if (existingGroup && existingGroup.id !== id) {
				throw new BadRequestException(
					`Цей викладач вже є куратором групи "${existingGroup.name}". Спочатку зніміть його з тієї групи.`
				)
			}
		}

		const updated = await this.prisma.group.update({
			where: { id },
			data: { curatorId: dto.teacherId ?? null },
			include: { curator: { select: CURATOR_SELECT } }
		})

		const meta = await buildGroupMeta(this.prisma, updated.name)
		return { ...updated, ...meta }
	}

	// ── Трансфери ─────────────────────────────────────────────────

	/**
	 * Повертає записи StudentGroupHistory для студентів,
	 * що ПРИЙШЛИ до групи через TRANSFER.
	 */
	public async getIncomingTransfers(groupId: string) {
		return this.prisma.studentGroupHistory.findMany({
			where: { toGroupId: groupId, reason: GroupChangeReason.TRANSFER },
			include: {
				student: {
					select: { id: true, personFIO: true, groupName: true }
				},
				fromGroup: { select: { id: true, name: true } }
			},
			orderBy: { changedAt: 'desc' }
		})
	}

	/**
	 * Повертає записи StudentGroupHistory для студентів,
	 * що ПІШЛИ з групи через TRANSFER.
	 */
	public async getOutgoingTransfers(groupId: string) {
		return this.prisma.studentGroupHistory.findMany({
			where: { fromGroupId: groupId, reason: GroupChangeReason.TRANSFER },
			include: {
				student: {
					select: { id: true, personFIO: true, groupName: true }
				},
				toGroup: { select: { id: true, name: true } }
			},
			orderBy: { changedAt: 'desc' }
		})
	}

	// ── Синхронізація груп ────────────────────────────────────────

	/**
	 * Синхронізує групи та відстежує переміщення студентів між ними.
	 *
	 * Алгоритм:
	 * 0. Приводить groupName до канонічної назви (відновлює пропущений суфікс Д/З)
	 * 1. Збирає унікальні groupName зі snapshot
	 * 2. Upsert груп (update: {} — curatorId не перезаписується)
	 * 3. Для кожного студента, у якого groupName змінився:
	 *    a. Визначає reason через евристику
	 *    b. Оновлює student.groupId
	 *    c. Створює запис StudentGroupHistory
	 *    d. Переводить акаунт Workspace у OU нової групи
	 *
	 * @param students — знімок студентів після upsert у EdboSyncService
	 * @returns Статистика: кількість нових груп та переміщень
	 */
	public async syncFromStudents(students: StudentSyncSnapshot[]): Promise<{
		created: number
		total: number
		moves: number
		cohortsCarried: number
		archived: number
		reactivated: number
	}> {
		// ── 0. Канонічні назви груп ───────────────────────────────────
		const existingGroups = await this.prisma.group.findMany({
			select: { id: true, name: true }
		})
		const nameByGroupId = new Map(
			existingGroups.map(g => [g.id, g.name] as const)
		)

		const canonicalByStudent = await this.canonicalizeGroupNames(
			students,
			nameByGroupId,
			new Set(existingGroups.map(g => g.name))
		)

		// ── 1. Upsert груп ────────────────────────────────────────────
		const uniqueNames = [...new Set(canonicalByStudent.values())]

		let created = 0
		const groupByName = new Map<string, string>() // name → id

		for (const name of uniqueNames) {
			const group = await this.prisma.group.upsert({
				where: { name },
				create: { name },
				update: {} // curatorId не перезаписується
			})
			groupByName.set(name, group.id)
			if (!group.id) created++ // upsert завжди повертає запис; відстежуємо новостворені
		}

		// ── 2. Визначаємо студентів зі зміненою групою ────────────────
		const changedStudents: ChangedStudentEntry[] = []

		for (const student of students) {
			const canonicalName = canonicalByStudent.get(student.id)
			if (!canonicalName) continue

			const newGroupId = groupByName.get(canonicalName)
			if (!newGroupId) continue

			// Якщо groupId вже збігається — нічого не змінилось
			if (student.groupId === newGroupId) continue

			changedStudents.push({
				id: student.id,
				fromGroupId: student.groupId,
				fromGroupName: student.groupId
					? (nameByGroupId.get(student.groupId) ?? null)
					: null,
				toGroupName: canonicalName
			})
		}

		if (changedStudents.length === 0) {
			// Звірка за станом: могла звільнитись група, на яку чекав план.
			const cohortsCarried = await this.reconcileCohortAssignments(
				new Date()
			)
			const archival = await this.syncGroupArchival(new Date())
			return {
				created,
				total: uniqueNames.length,
				moves: 0,
				cohortsCarried,
				...archival
			}
		}

		// ── 3. Евристика причини переміщення ─────────────────────────
		// Знімок: скільки студентів було у кожній старій групі ДО цієї sync.
		// Рахуємо всю групу, а не лише тих, хто перейшов: інакше двоє
		// переведених із групи на 25 осіб давали б 2/2 = 100 % і вважались
		// переведенням курсу.
		const oldGroupSnapshot = new Map<string, number>()
		for (const s of students) {
			const name = s.groupId ? nameByGroupId.get(s.groupId) : undefined
			if (name) {
				oldGroupSnapshot.set(
					name,
					(oldGroupSnapshot.get(name) ?? 0) + 1
				)
			}
		}

		const reasonByStudent = this.detectChangeReason(
			changedStudents,
			oldGroupSnapshot
		)

		// ── 4. Оновлюємо studentId та записуємо history ───────────────
		let moves = 0
		const emailByStudent = new Map(
			students.map(s => [s.id, s.corporateEmail] as const)
		)

		for (const entry of changedStudents) {
			const toGroupId = groupByName.get(entry.toGroupName)
			if (!toGroupId) continue

			const reason =
				reasonByStudent.get(entry.id) ?? GroupChangeReason.EDEBO_SYNC

			await this.prisma.student.update({
				where: { id: entry.id },
				data: { groupId: toGroupId }
			})

			await this.prisma.studentGroupHistory.create({
				data: {
					studentId: entry.id,
					fromGroupId: entry.fromGroupId,
					toGroupId,
					reason
				}
			})

			// OU в Workspace має відповідати поточній групі. Помилка Admin API
			// не валить sync — акаунт лишається в попередньому OU.
			const email = emailByStudent.get(entry.id)
			if (email) {
				await this.workspace.moveAccountToGroupOrgUnit(
					email,
					entry.toGroupName
				)
			}

			moves++
		}

		// ── 5. Атрибути когорти йдуть за нею в нову групу ─────────────
		const cohortsCarried = await this.reconcileCohortAssignments(new Date())

		const archival = await this.syncGroupArchival(new Date())
		return {
			created,
			total: uniqueNames.length,
			moves,
			cohortsCarried,
			...archival
		}
	}

	// ── Канонізація назв груп ─────────────────────────────────────

	/**
	 * Будує Map<studentId, канонічна назва групи> і приводить `student.groupName`
	 * у БД до цієї назви.
	 *
	 * Відновлення пропущеного суфікса йде у дві фази, щоб результат не залежав
	 * від порядку студентів у знімку: спершу для всіх пробуємо стару групу студента
	 * (надійне джерело), і аж потім — для решти — шукаємо збіг серед назв,
	 * відомих після першої фази.
	 *
	 * `groupName` переписується навмисно: `buildGroupMeta`, журнал і розклад
	 * шукають студентів саме за цим рядком, тож розбіжність з `Group.name`
	 * зробила б групу порожньою для решти системи.
	 */
	private async canonicalizeGroupNames(
		students: StudentSyncSnapshot[],
		nameByGroupId: ReadonlyMap<string, string>,
		existingNames: ReadonlySet<string>
	): Promise<Map<string, string>> {
		const rawByStudent = new Map<string, string>()
		const canonicalByStudent = new Map<string, string>()

		for (const student of students) {
			const raw = student.groupName?.trim()
			if (!raw) continue

			rawByStudent.set(student.id, raw)
			canonicalByStudent.set(
				student.id,
				restoreSuffixFromPreviousGroup(
					raw,
					student.groupId
						? (nameByGroupId.get(student.groupId) ?? null)
						: null
				)
			)
		}

		const knownNames = new Set([
			...existingNames,
			...canonicalByStudent.values()
		])

		for (const [studentId, raw] of rawByStudent) {
			if (canonicalByStudent.get(studentId) !== raw) continue // вже відновлено зі старої групи
			canonicalByStudent.set(
				studentId,
				restoreSuffixFromKnownGroups(raw, knownNames)
			)
		}

		// Групуємо по канонічній назві, щоб не робити update на кожного студента окремо
		const idsByCanonical = new Map<string, string[]>()
		for (const [studentId, raw] of rawByStudent) {
			const canonical = canonicalByStudent.get(studentId)
			if (canonical === undefined || canonical === raw) continue

			const ids = idsByCanonical.get(canonical)
			if (ids) ids.push(studentId)
			else idsByCanonical.set(canonical, [studentId])
		}

		for (const [canonical, ids] of idsByCanonical) {
			await this.prisma.student.updateMany({
				where: { id: { in: ids } },
				data: { groupName: canonical }
			})
			this.logger.log(
				`Restored group name suffix for ${ids.length} student(s): → ${canonical}`
			)
		}

		return canonicalByStudent
	}

	// ── Архівація груп ────────────────────────────────────────────

	/**
	 * Архівує групи, у яких не лишилось активних студентів (усі завершили навчання чи
	 * відраховані), і відкріплює від них куратора. Академвідпустка лишає групу активною.
	 * Якщо в архівній групі знову зʼявляються активні студенти — знімає архів (куратор — вручну).
	 */
	private async syncGroupArchival(
		now: Date
	): Promise<{ archived: number; reactivated: number }> {
		// «Живі» студенти: ще не завершили навчання (educationDateEnd порожній або в майбутньому)
		// і не відраховані.
		const keepAlive = await this.prisma.student.groupBy({
			by: ['groupId'],
			where: {
				groupId: { not: null },
				expelEducationTypeName: null,
				OR: [
					{ educationDateEnd: null },
					{ educationDateEnd: { gte: now } }
				]
			},
			_count: { _all: true }
		})
		const aliveByGroup = new Map<string, number>()
		for (const r of keepAlive) {
			if (r.groupId !== null) aliveByGroup.set(r.groupId, r._count._all)
		}

		const withStudents = await this.prisma.student.groupBy({
			by: ['groupId'],
			where: { groupId: { not: null } },
			_count: { _all: true }
		})
		const totalByGroup = new Map<string, number>()
		for (const r of withStudents) {
			if (r.groupId !== null) totalByGroup.set(r.groupId, r._count._all)
		}

		const groups = await this.prisma.group.findMany({
			select: { id: true, archivedAt: true }
		})

		const toArchive: string[] = []
		const toReactivate: string[] = []
		for (const g of groups) {
			const total = totalByGroup.get(g.id) ?? 0
			const alive = aliveByGroup.get(g.id) ?? 0
			if (total > 0 && alive === 0 && g.archivedAt === null) {
				toArchive.push(g.id)
			} else if (alive > 0 && g.archivedAt !== null) {
				toReactivate.push(g.id)
			}
		}

		// Архів: ставимо archivedAt і відкріплюємо куратора.
		if (toArchive.length > 0) {
			await this.prisma.group.updateMany({
				where: { id: { in: toArchive } },
				data: { archivedAt: now, curatorId: null }
			})
		}
		if (toReactivate.length > 0) {
			await this.prisma.group.updateMany({
				where: { id: { in: toReactivate } },
				data: { archivedAt: null }
			})
		}

		return { archived: toArchive.length, reactivated: toReactivate.length }
	}

	// ── Перенесення атрибутів когорти ─────────────────────────────

	/**
	 * Переносить на нову групу те, що належить когорті, а не назві групи:
	 * активну прив'язку до навчального плану (з нею — вибір ВК та ІНП),
	 * прив'язки РНП з року переведення, куратора і зміну. Розклад, журнал,
	 * відомості й РНП минулих років лишаються на старій групі під тодішньою назвою.
	 *
	 * Когорта плану — живі студенти з роком початку навчання = `entryYear`
	 * плану (план унікальний на рік вступу). Звірка йде за станом, тож вона
	 * ідемпотентна й доводить справу до кінця за кілька синхронізацій:
	 * - когорта переходить частинами → перенос, щойно в новій групі більшість;
	 * - молодший курс зайшов у групу, де ще сидить старший → чекає, доки старший
	 *   не піде і його план не переїде (кілька проходів в одній синхронізації).
	 * У зайняту групу (там уже є чинна прив'язка) нічого не переноситься.
	 */
	private async reconcileCohortAssignments(now: Date): Promise<number> {
		const fromYear = promotionAcademicYear(now)
		let carried = 0
		let waiting = new Map<string, string>() // groupId плану → зайнята ціль
		// Кожен прохід може звільнити групу для наступного; ланцюг курсів короткий.
		for (let pass = 0; pass < 8; pass++) {
			const assignments =
				await this.prisma.groupCurriculumAssignment.findMany({
					where: { isActive: true, effectiveUntil: null },
					select: {
						id: true,
						groupId: true,
						curriculum: { select: { entryYear: true } }
					}
				})
			const busy = new Set(assignments.map(a => a.groupId))
			waiting = new Map()
			let progressed = false
			for (const assignment of assignments) {
				const target = await this.findCohortTarget(
					assignment.groupId,
					assignment.curriculum.entryYear,
					now
				)
				if (target === null) continue
				if (busy.has(target)) {
					waiting.set(assignment.groupId, target)
					continue
				}
				await this.carryCohort(
					assignment.id,
					assignment.groupId,
					target,
					fromYear
				)
				busy.delete(assignment.groupId)
				busy.add(target)
				carried++
				progressed = true
			}
			if (!progressed) break
		}

		if (waiting.size > 0) {
			const ids = [...waiting.keys(), ...waiting.values()]
			const names = new Map(
				(
					await this.prisma.group.findMany({
						where: { id: { in: ids } },
						select: { id: true, name: true }
					})
				).map(g => [g.id, g.name] as const)
			)
			for (const [from, to] of waiting) {
				this.logger.warn(
					`[cohort] план групи ${names.get(from) ?? from} чекає: когорта вже в ${names.get(to) ?? to}, ` +
						'але там ще чинний план попередньої когорти'
				)
			}
		}
		return carried
	}

	/** Група, куди перейшла більшість когорти плану, або null. */
	private async findCohortTarget(
		groupId: string,
		entryYear: number,
		now: Date
	): Promise<string | null> {
		const cohort: Prisma.StudentWhereInput = {
			expelEducationTypeName: null,
			AND: [
				cohortEntryYearWhere(entryYear),
				{
					OR: [
						{ educationDateEnd: null },
						{ educationDateEnd: { gte: now } }
					]
				}
			]
		}
		const [inGroup, moved] = await Promise.all([
			this.prisma.student.count({ where: { ...cohort, groupId } }),
			this.prisma.student.groupBy({
				by: ['groupId'],
				where: {
					...cohort,
					groupId: { not: groupId },
					groupHistory: { some: { fromGroupId: groupId } }
				},
				_count: { _all: true }
			})
		])
		const movedTo = new Map<string, number>()
		for (const row of moved) {
			if (row.groupId !== null) movedTo.set(row.groupId, row._count._all)
		}
		return decideCohortTarget(inGroup, movedTo)
	}

	/** Переносить одну прив'язку плану з атрибутами когорти в нову групу. */
	private async carryCohort(
		assignmentId: string,
		fromGroupId: string,
		toGroupId: string,
		fromYear: string
	): Promise<void> {
		await this.prisma.$transaction(async tx => {
			const [source, target] = await Promise.all([
				tx.group.findUniqueOrThrow({
					where: { id: fromGroupId },
					select: { name: true, curatorId: true, shift: true }
				}),
				tx.group.findUniqueOrThrow({
					where: { id: toGroupId },
					select: { name: true, curatorId: true }
				})
			])

			await tx.groupCurriculumAssignment.update({
				where: { id: assignmentId },
				data: { groupId: toGroupId }
			})
			// РНП з року переведення; якщо на цей рік у новій групі вже є своя
			// прив'язка (unique groupId+academicYear) — лишаємо її, РНП когорти
			// прив'язується вручну.
			const carriedWc =
				await tx.groupWorkingCurriculumAssignment.findMany({
					where: {
						assignmentId,
						groupId: fromGroupId,
						academicYear: { gte: fromYear }
					},
					select: { id: true, academicYear: true }
				})
			const taken = new Set(
				(
					await tx.groupWorkingCurriculumAssignment.findMany({
						where: {
							groupId: toGroupId,
							academicYear: {
								in: carriedWc.map(w => w.academicYear)
							}
						},
						select: { academicYear: true }
					})
				).map(w => w.academicYear)
			)
			const movable = carriedWc.filter(w => !taken.has(w.academicYear))
			if (movable.length > 0) {
				await tx.groupWorkingCurriculumAssignment.updateMany({
					where: { id: { in: movable.map(w => w.id) } },
					data: { groupId: toGroupId }
				})
			}

			// Куратор — 1:1 (unique), тому спершу знімаємо зі старої групи.
			const curatorId =
				source.curatorId !== null && target.curatorId === null
					? source.curatorId
					: null
			if (curatorId !== null) {
				await tx.group.update({
					where: { id: fromGroupId },
					data: { curatorId: null }
				})
			}
			await tx.group.update({
				where: { id: toGroupId },
				data: {
					shift: source.shift,
					...(curatorId !== null && { curatorId })
				}
			})

			this.logger.log(
				`[cohort] ${source.name} → ${target.name}: перенесено план` +
					(movable.length > 0
						? `, РНП ${movable.map(w => w.academicYear).join(', ')}`
						: '') +
					(curatorId !== null ? ', куратора' : '')
			)
			if (taken.size > 0) {
				this.logger.warn(
					`[cohort] ${target.name}: РНП на ${[...taken].join(', ')} уже прив'язано — ` +
						"РНП когорти треба прив'язати вручну"
				)
			}
		})
	}

	// ── Евристика ─────────────────────────────────────────────────

	/**
	 * Визначає причину переміщення студента між групами.
	 *
	 * Логіка:
	 * Для кожної старої групи рахуємо:
	 *   — totalInOldGroup: скільки студентів мали цю групу до синхронізації
	 *   — movedTogether: скільки з них перейшли в ОДНУ й ту саму нову групу
	 *
	 * Якщо movedTogether / totalInOldGroup >= 0.75 → COURSE_PROMOTION (масове переведення)
	 * Якщо старої групи не було (null) → EDEBO_SYNC (перше призначення)
	 * Інакше → TRANSFER (індивідуальне переведення)
	 *
	 * @param changedStudents — студенти зі зміненою групою
	 * @param oldGroupSnapshot — Map<fromGroupName, totalCount>
	 * @returns Map<studentId, GroupChangeReason>
	 */
	private detectChangeReason(
		changedStudents: ChangedStudentEntry[],
		oldGroupSnapshot: Map<string, number>
	): Map<string, GroupChangeReason> {
		const result = new Map<string, GroupChangeReason>()

		// Для кожної старої групи рахуємо розподіл потоків: fromGroupName → toGroupName → count
		const flowCount = new Map<string, Map<string, number>>()

		for (const s of changedStudents) {
			if (!s.fromGroupName) continue
			if (!flowCount.has(s.fromGroupName)) {
				flowCount.set(s.fromGroupName, new Map())
			}
			const destinations = flowCount.get(s.fromGroupName)!
			destinations.set(
				s.toGroupName,
				(destinations.get(s.toGroupName) ?? 0) + 1
			)
		}

		for (const student of changedStudents) {
			// Нове призначення (раніше групи не було)
			if (!student.fromGroupName) {
				result.set(student.id, GroupChangeReason.EDEBO_SYNC)
				continue
			}

			const totalInOldGroup =
				oldGroupSnapshot.get(student.fromGroupName) ?? 0
			const destinations = flowCount.get(student.fromGroupName)

			if (destinations && totalInOldGroup > 0) {
				// Найбільший потік з цієї старої групи
				const maxFlow = Math.max(...destinations.values())
				const ratio = maxFlow / totalInOldGroup

				if (ratio >= 0.75) {
					result.set(student.id, GroupChangeReason.COURSE_PROMOTION)
					continue
				}
			}

			result.set(student.id, GroupChangeReason.TRANSFER)
		}

		return result
	}
}
