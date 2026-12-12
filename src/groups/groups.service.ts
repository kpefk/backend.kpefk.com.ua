import {
	BadRequestException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { GroupChangeReason } from '@prisma/client'

import { GoogleWorkspaceService } from '@/libs/google-workspace/google-workspace.service'
import { PrismaService } from '@/prisma/prisma.service'

import {
	type CohortMove,
	type CohortTransfer,
	detectCohortTransfers,
	orderCohortTransfers,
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
	studentsCount: number
	modifyDate: Date | null
}> {
	const [representative, studentsCount] = await Promise.all([
		prisma.student.findFirst({
			where: { groupName },
			select: {
				courseId: true,
				facultyName: true,
				educationFormId: true,
				educationFormName: true,
				qualificationGroupName: true,
				fullSpecialityName: true,
				studyProgramName: true,
				modifyDate: true
			},
			orderBy: { createdAt: 'asc' }
		}),
		prisma.student.count({ where: { groupName } })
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
		studentsCount,
		modifyDate: representative?.modifyDate ?? null
	}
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
				_count: { select: { students: true } }
			}
		})

		const enriched = await Promise.all(
			groups.map(async group => {
				const meta = await buildGroupMeta(this.prisma, group.name)
				const { _count, ...rest } = group
				return {
					...rest,
					...meta,
					studentsCount: _count.students
				}
			})
		)

		return enriched
	}

	/**
	 * Повертає одну групу з повними метаданими та списком студентів.
	 * @throws NotFoundException — якщо групу не знайдено
	 */
	public async findById(id: string) {
		const group = await this.prisma.group.findUnique({
			where: { id },
			include: {
				curator: { select: CURATOR_SELECT },
				students: {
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
				_count: { select: { students: true } }
			}
		})

		if (!group) throw new NotFoundException('Групу не знайдено.')

		const meta = await buildGroupMeta(this.prisma, group.name)
		const { _count, ...rest } = group
		return { ...rest, ...meta, studentsCount: _count.students }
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
			const archival = await this.syncGroupArchival(new Date())
			return {
				created,
				total: uniqueNames.length,
				moves: 0,
				cohortsCarried: 0,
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
		const cohortMoves: CohortMove[] = []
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

			cohortMoves.push({
				fromGroupId: entry.fromGroupId,
				toGroupId,
				reason
			})
			moves++
		}

		// ── 5. Атрибути когорти йдуть за нею в нову групу ─────────────
		const cohorts = await this.carryCohortAttributes(
			detectCohortTransfers(cohortMoves),
			new Date()
		)

		const archival = await this.syncGroupArchival(new Date())
		return {
			created,
			total: uniqueNames.length,
			moves,
			cohortsCarried: cohorts.carried,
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
	 * Переносить на нову групу те, що належить когорті, а не назві:
	 * активну прив'язку до навчального плану (разом із нею — підсумки вибору ВК
	 * та ІНП), прив'язки до РНП з року переведення, куратора і зміну.
	 * Розклад, журнал, відомості минулих років лишаються на старій групі —
	 * там вони й мають показуватись під тодішньою назвою.
	 *
	 * Порядок — від старшого курсу (orderCohortTransfers). Якщо в цільовій
	 * групі ще є своя активна прив'язка плану (стара когорта не перейшла),
	 * нічого не переноситься: це конфлікт для ручного розбору, а не перезапис.
	 */
	private async carryCohortAttributes(
		transfers: CohortTransfer[],
		now: Date
	): Promise<{ carried: number; skipped: number }> {
		if (transfers.length === 0) return { carried: 0, skipped: 0 }
		const { ordered, cyclic } = orderCohortTransfers(transfers)
		for (const t of cyclic) {
			this.logger.warn(
				`[cohort] ${t.fromGroupId} → ${t.toGroupId}: циклічне переведення, атрибути не перенесено`
			)
		}

		const fromYear = promotionAcademicYear(now)
		let carried = 0
		let skipped = cyclic.length
		for (const transfer of ordered) {
			const ok = await this.carryCohort(transfer, fromYear)
			if (ok) carried++
			else skipped++
		}
		return { carried, skipped }
	}

	/** Переносить атрибути однієї когорти. false — конфлікт, нічого не змінено. */
	private async carryCohort(
		{ fromGroupId, toGroupId }: CohortTransfer,
		fromYear: string
	): Promise<boolean> {
		return this.prisma.$transaction(async tx => {
			const activeWhere = { isActive: true, effectiveUntil: null }
			const [source, target, assignments] = await Promise.all([
				tx.group.findUnique({
					where: { id: fromGroupId },
					select: { name: true, curatorId: true, shift: true }
				}),
				tx.group.findUnique({
					where: { id: toGroupId },
					select: { name: true, curatorId: true }
				}),
				tx.groupCurriculumAssignment.findMany({
					where: { groupId: fromGroupId, ...activeWhere },
					select: { id: true }
				})
			])
			if (!source || !target) return false
			const label = `${source.name} → ${target.name}`

			const assignmentIds = assignments.map(a => a.id)
			if (assignmentIds.length > 0) {
				const targetBusy = await tx.groupCurriculumAssignment.count({
					where: { groupId: toGroupId, ...activeWhere }
				})
				if (targetBusy > 0) {
					this.logger.warn(
						`[cohort] ${label}: у групі ${target.name} ще є чинна прив'язка плану — ` +
							'атрибути когорти не перенесено, потрібне ручне рішення'
					)
					return false
				}

				const carriedYears =
					await tx.groupWorkingCurriculumAssignment.findMany({
						where: {
							assignmentId: { in: assignmentIds },
							groupId: fromGroupId,
							academicYear: { gte: fromYear }
						},
						select: { academicYear: true }
					})
				const years = carriedYears.map(r => r.academicYear)
				if (years.length > 0) {
					const clash =
						await tx.groupWorkingCurriculumAssignment.count({
							where: {
								groupId: toGroupId,
								academicYear: { in: years }
							}
						})
					if (clash > 0) {
						this.logger.warn(
							`[cohort] ${label}: у групі ${target.name} уже є РНП на ${years.join(', ')} — ` +
								'атрибути когорти не перенесено, потрібне ручне рішення'
						)
						return false
					}
				}

				await tx.groupCurriculumAssignment.updateMany({
					where: { id: { in: assignmentIds } },
					data: { groupId: toGroupId }
				})
				await tx.groupWorkingCurriculumAssignment.updateMany({
					where: {
						assignmentId: { in: assignmentIds },
						groupId: fromGroupId,
						academicYear: { gte: fromYear }
					},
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
				`[cohort] ${label}: перенесено прив'язок плану ${assignmentIds.length}` +
					(curatorId !== null ? ', куратора' : '') +
					`, РНП з ${fromYear}`
			)
			return true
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
