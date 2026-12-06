import {
	BadRequestException,
	ForbiddenException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import {
	type GoogleClassroomCourse,
	GoogleClassroomCourseState,
	LoadStatus,
	Prisma,
	UserRole
} from '@prisma/client'

import {
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import {
	GROUP_LEADER_FULL_ACCESS_ROLES,
	GroupAccessService
} from '@/group-leader/group-access.service'
import { activeStudentWhere } from '@/libs/common/active-student'
import {
	GoogleClassroomClient,
	googleErrorMessage
} from '@/libs/google-classroom/google-classroom.client'
import { PrismaService } from '@/prisma/prisma.service'

import type {
	ArchiveCoursesResultDto,
	ClassroomCourseRowDto,
	ClassroomCoursesDto,
	ClassroomCourseStateDto,
	ClassroomTeacherDto,
	CreateCourseResultDto
} from './dto/google-classroom.dto'
import {
	courseAlias,
	courseKey,
	courseName,
	diffRoster,
	parseCourseKey,
	pickSubgroupMembers,
	type PlanAssignment,
	planCourses,
	type PlannedCourse
} from './google-classroom.plan'

export interface ClassroomActor {
	userId: string
	role: UserRole
}

interface PlanFilter {
	groupIds?: readonly string[]
	componentId?: string
}

/** Що користувач може бачити та чим керувати. */
interface ActorScope {
	manageAll: boolean
	manageGroupIds: ReadonlySet<string>
	teacherId: string | null
	curatedGroupId: string | null
}

interface RosterSyncResult {
	added: number
	removed: number
	skipped: number
}

/** Корпоративний домен Workspace: лише такі адреси можна додати до курсу. */
const WORKSPACE_DOMAIN = '@kpefk.com.ua'
const SYNC_ERROR_MAX = 1000

/**
 * Курси Google Classroom (фаза 1): створення з навантаження, синхронізація складу,
 * архівація. MyKPEFK — джерело структури; Classroom ніколи не змінює наших даних.
 *
 * Керують курсами заступник директора / директор / адміністратор (будь-які групи)
 * і завідувач відділення (групи своїх спеціальностей). Викладач бачить курси,
 * у яких викладає, і може запустити синхронізацію складу.
 */
@Injectable()
export class GoogleClassroomService {
	private readonly logger = new Logger(GoogleClassroomService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly groupAccess: GroupAccessService,
		private readonly client: GoogleClassroomClient
	) {}

	// ── Перелік ──────────────────────────────────────────────────────────────

	/**
	 * Курси навчального року: заплановані за навантаженням (створені чи ні)
	 * плюс уже створені, яких у чинному навантаженні більше немає.
	 */
	public async listCourses(
		actor: ClassroomActor,
		query: {
			academicYear: string
			groupId?: string
			componentTermId?: string
		}
	): Promise<ClassroomCoursesDto> {
		const scope = await this.resolveScope(actor)
		const componentId = query.componentTermId
			? await this.componentIdOfTerm(query.componentTermId)
			: undefined
		const filter: PlanFilter = {
			groupIds: query.groupId ? [query.groupId] : undefined,
			componentId
		}

		const [planned, courses] = await Promise.all([
			this.loadPlan(query.academicYear, filter),
			this.prisma.googleClassroomCourse.findMany({
				where: {
					academicYear: query.academicYear,
					...(filter.groupIds
						? { groupId: { in: [...filter.groupIds] } }
						: {}),
					...(componentId ? { componentId } : {})
				},
				include: {
					group: { select: { name: true } },
					component: { select: { code: true, name: true } }
				}
			})
		])

		const courseByKey = new Map(courses.map(c => [courseKey(c), c]))
		const plannedKeys = new Set(planned.map(p => p.key))

		const teacherIds = new Set<string>()
		for (const p of planned)
			for (const id of p.teacherIds) teacherIds.add(id)
		for (const c of courses) teacherIds.add(c.ownerTeacherId)
		const teachers = await this.loadTeachers([...teacherIds])

		const rows: ClassroomCourseRowDto[] = []
		for (const p of planned) {
			const course = courseByKey.get(p.key) ?? null
			const involved =
				p.teacherIds.includes(scope.teacherId ?? '') ||
				(course !== null && course.ownerTeacherId === scope.teacherId)
			if (!this.canView(scope, p.groupId, involved)) continue
			const owner = teachers.get(p.ownerTeacherId) ?? null
			rows.push({
				key: p.key,
				groupId: p.groupId,
				groupName: p.groupName,
				componentId: p.componentId,
				componentCode: p.componentCode,
				subjectName: p.componentName,
				academicYear: p.academicYear,
				subgroupNumber: p.subgroupNumber,
				semesterNumbers: p.semesterNumbers,
				owner: owner ? { id: owner.id, name: owner.name } : null,
				teachers: p.teacherIds.flatMap(id => {
					const t = teachers.get(id)
					return t ? [{ id: t.id, name: t.name }] : []
				}),
				planned: true,
				canManage: this.canManage(scope, p.groupId),
				blocker: course ? null : this.ownerBlocker(owner),
				course: course ? this.toCourseState(course) : null
			})
		}

		for (const c of courses) {
			const key = courseKey(c)
			if (plannedKeys.has(key)) continue
			if (
				!this.canView(
					scope,
					c.groupId,
					c.ownerTeacherId === scope.teacherId
				)
			)
				continue
			const owner = teachers.get(c.ownerTeacherId)
			const ownerDto: ClassroomTeacherDto | null = owner
				? { id: owner.id, name: owner.name }
				: null
			rows.push({
				key,
				groupId: c.groupId,
				groupName: c.group.name,
				componentId: c.componentId,
				componentCode: c.component.code,
				subjectName: c.component.name,
				academicYear: c.academicYear,
				subgroupNumber: c.subgroupNumber,
				semesterNumbers: [],
				owner: ownerDto,
				teachers: ownerDto ? [ownerDto] : [],
				planned: false,
				canManage: this.canManage(scope, c.groupId),
				blocker: null,
				course: this.toCourseState(c)
			})
		}

		rows.sort(
			(a, b) =>
				a.groupName.localeCompare(b.groupName, 'uk') ||
				a.subjectName.localeCompare(b.subjectName, 'uk') ||
				a.subgroupNumber - b.subgroupNumber
		)

		return {
			rows,
			writesAllowed: this.client.writesAllowed,
			canManageAny: scope.manageAll || scope.manageGroupIds.size > 0
		}
	}

	// ── Створення ────────────────────────────────────────────────────────────

	/**
	 * Створює курси за ключами з переліку й одразу синхронізує їхній склад.
	 * Курси обробляються послідовно: квоти Classroom API хвилинні, а помилка
	 * одного курсу не зупиняє інших.
	 */
	public async createCourses(
		actor: ClassroomActor,
		academicYear: string,
		keys: readonly string[]
	): Promise<CreateCourseResultDto[]> {
		const parsed = keys.map(key => ({ key, parts: parseCourseKey(key) }))
		const invalid = parsed.find(
			p => p.parts === null || p.parts.academicYear !== academicYear
		)
		if (invalid)
			throw new BadRequestException(
				`Некоректний ключ курсу: ${invalid.key}`
			)

		this.assertWritesAllowed()
		const scope = await this.resolveScope(actor)
		const groupIds = [
			...new Set(parsed.flatMap(p => (p.parts ? [p.parts.groupId] : [])))
		]
		const forbidden = groupIds.find(id => !this.canManage(scope, id))
		if (forbidden)
			throw new ForbiddenException(
				'Немає права створювати курси для цієї групи'
			)

		const planned = new Map(
			(await this.loadPlan(academicYear, { groupIds })).map(p => [
				p.key,
				p
			])
		)
		const results: CreateCourseResultDto[] = []
		for (const { key } of parsed) {
			const plan = planned.get(key)
			if (!plan) {
				results.push({
					key,
					outcome: 'ERROR',
					courseId: null,
					message: 'Курсу немає в підтвердженому навантаженні'
				})
				continue
			}
			results.push(await this.createOne(actor, plan))
		}
		return results
	}

	private async createOne(
		actor: ClassroomActor,
		plan: PlannedCourse
	): Promise<CreateCourseResultDto> {
		const existing = await this.prisma.googleClassroomCourse.findUnique({
			where: {
				groupId_componentId_academicYear_subgroupNumber: {
					groupId: plan.groupId,
					componentId: plan.componentId,
					academicYear: plan.academicYear,
					subgroupNumber: plan.subgroupNumber
				}
			},
			select: { id: true }
		})
		if (existing)
			return {
				key: plan.key,
				outcome: 'EXISTS',
				courseId: existing.id,
				message: null
			}

		// Власник курсу — службовий користувач коледжу; основний викладач стає
		// співвикладачем, тож без його корпоративної пошти курс був би без викладача.
		const primaryEmails = await this.teacherEmails([plan.ownerTeacherId])
		if (!primaryEmails.has(plan.ownerTeacherId)) {
			return {
				key: plan.key,
				outcome: 'ERROR',
				courseId: null,
				message:
					'Основний викладач не має облікового запису з корпоративною поштою'
			}
		}

		try {
			const ref = await this.client.createCourse({
				alias: courseAlias(plan.key),
				name: courseName(plan),
				section:
					plan.subgroupNumber > 0
						? `Підгрупа ${plan.subgroupNumber}`
						: null
			})
			const course = await this.saveCourse(actor, plan, ref)
			await this.audit(
				actor.userId,
				'GOOGLE_CLASSROOM_COURSE_CREATE',
				course.id,
				{
					googleCourseId: ref.id,
					name: course.name
				}
			)
			await this.syncCourseSafely(course)
			return {
				key: plan.key,
				outcome: 'CREATED',
				courseId: course.id,
				message: null
			}
		} catch (error) {
			if (error instanceof ForbiddenException) throw error
			this.logger.error(
				`Не вдалося створити курс ${plan.key}: ${googleErrorMessage(error)}`
			)
			return {
				key: plan.key,
				outcome: 'ERROR',
				courseId: null,
				message: googleErrorMessage(error)
			}
		}
	}

	/** Запис у БД; паралельне створення того самого курсу повертає вже збережений. */
	private async saveCourse(
		actor: ClassroomActor,
		plan: PlannedCourse,
		ref: { id: string; alternateLink: string | null }
	): Promise<GoogleClassroomCourse> {
		try {
			return await this.prisma.googleClassroomCourse.create({
				data: {
					googleCourseId: ref.id,
					alternateLink: ref.alternateLink,
					name: courseName(plan),
					groupId: plan.groupId,
					componentId: plan.componentId,
					academicYear: plan.academicYear,
					subgroupNumber: plan.subgroupNumber,
					ownerTeacherId: plan.ownerTeacherId,
					createdById: actor.userId
				}
			})
		} catch (error) {
			if (
				error instanceof Prisma.PrismaClientKnownRequestError &&
				error.code === 'P2002'
			) {
				return this.prisma.googleClassroomCourse.findUniqueOrThrow({
					where: { googleCourseId: ref.id }
				})
			}
			throw error
		}
	}

	// ── Синхронізація ────────────────────────────────────────────────────────

	/** Ручна синхронізація складу одного курсу (кнопка «Синхронізувати»). */
	public async syncCourse(
		actor: ClassroomActor,
		courseId: string
	): Promise<ClassroomCourseStateDto> {
		const course = await this.prisma.googleClassroomCourse.findUnique({
			where: { id: courseId }
		})
		if (!course) throw new NotFoundException('Курс не знайдено')

		const scope = await this.resolveScope(actor)
		if (
			!this.canManage(scope, course.groupId) &&
			!(await this.isCourseTeacher(scope, course))
		) {
			throw new ForbiddenException('Немає доступу до цього курсу')
		}
		if (course.state === GoogleClassroomCourseState.ARCHIVED) {
			throw new BadRequestException(
				'Курс заархівовано — склад більше не синхронізується'
			)
		}
		this.assertWritesAllowed()

		return this.toCourseState(await this.syncCourseSafely(course))
	}

	/**
	 * Щоночі після ЄДЕБО-sync (02:00): склад усіх активних курсів підтягується
	 * до актуальних груп — відраховані та переведені зникають із курсів.
	 */
	@Cron('30 3 * * *', { name: 'google-classroom-roster-sync' })
	public async scheduledRosterSync(): Promise<void> {
		if (!this.client.writesAllowed) return

		const courses = await this.prisma.googleClassroomCourse.findMany({
			where: { state: GoogleClassroomCourseState.ACTIVE }
		})
		let failed = 0
		for (const course of courses) {
			const updated = await this.syncCourseSafely(course)
			if (updated.lastSyncError !== null) failed++
		}
		this.logger.log(
			`Classroom roster sync: ${courses.length} курсів, з помилками: ${failed}`
		)
	}

	/** Синхронізація зі збереженням результату; помилка пишеться в курс, а не кидається. */
	private async syncCourseSafely(
		course: GoogleClassroomCourse
	): Promise<GoogleClassroomCourse> {
		try {
			const result = await this.syncRoster(course)
			return await this.prisma.googleClassroomCourse.update({
				where: { id: course.id },
				data: {
					lastSyncedAt: new Date(),
					lastSyncError: null,
					skippedStudents: result.skipped
				}
			})
		} catch (error) {
			const message = googleErrorMessage(error).slice(0, SYNC_ERROR_MAX)
			this.logger.warn(
				`Синхронізація курсу ${course.id} не вдалася: ${message}`
			)
			return this.prisma.googleClassroomCourse.update({
				where: { id: course.id },
				data: { lastSyncedAt: new Date(), lastSyncError: message }
			})
		}
	}

	private async syncRoster(
		course: GoogleClassroomCourse
	): Promise<RosterSyncResult> {
		const plan = await this.planFor(course)
		// Спершу викладачі: без них курс, яким володіє службовий користувач,
		// нікому вести, а збій зі студентами не має їх блокувати.
		await this.ensureTeachers(
			course,
			plan?.teacherIds ?? [course.ownerTeacherId]
		)
		const desired = await this.desiredStudentEmails(course, plan)

		const current = await this.client.listStudentEmails(
			course.googleCourseId
		)
		const { toAdd, toRemove } = diffRoster(desired.emails, current)

		for (const email of toAdd)
			await this.client.addStudent(course.googleCourseId, email)

		// Порожній склад частіше означає збій даних (sync, підгрупи ще не розподілено),
		// ніж реальне розформування групи — масово нікого не видаляємо.
		if (desired.emails.length === 0 && toRemove.length > 0) {
			throw new Error(
				`Склад групи в MyKPEFK порожній — видалення ${toRemove.length} студентів із курсу пропущено`
			)
		}
		for (const email of toRemove)
			await this.client.removeStudent(course.googleCourseId, email)

		return {
			added: toAdd.length,
			removed: toRemove.length,
			skipped: desired.skipped
		}
	}

	/**
	 * Додає відсутніх викладачів з навантаження співвикладачами (зокрема нового
	 * викладача після заміни). Нікого не прибирає: викладачі могли самі додати колег.
	 */
	private async ensureTeachers(
		course: GoogleClassroomCourse,
		teacherIds: readonly string[]
	): Promise<void> {
		const emails = await this.teacherEmails(teacherIds)
		const current = new Set(
			await this.client.listTeacherEmails(course.googleCourseId)
		)
		for (const email of emails.values()) {
			if (!current.has(email))
				await this.client.addTeacher(course.googleCourseId, email)
		}
	}

	private async desiredStudentEmails(
		course: GoogleClassroomCourse,
		plan: PlannedCourse | null
	): Promise<{ emails: string[]; skipped: number }> {
		let memberIds: Set<string> | null = null
		if (course.subgroupNumber > 0) {
			const termIds = plan?.componentTermIds ?? []
			const records = await this.prisma.studentSubgroup.findMany({
				where: {
					groupId: course.groupId,
					curriculumComponentTermId: { in: termIds }
				},
				select: {
					studentId: true,
					subgroupNumber: true,
					curriculumComponentTerm: {
						select: { semesterNumber: true }
					}
				}
			})
			memberIds = pickSubgroupMembers(
				records.map(r => ({
					studentId: r.studentId,
					subgroupNumber: r.subgroupNumber,
					semesterNumber: r.curriculumComponentTerm.semesterNumber
				})),
				course.subgroupNumber
			)
		}

		const students = await this.prisma.student.findMany({
			where: {
				groupId: course.groupId,
				...activeStudentWhere(),
				...(memberIds ? { id: { in: [...memberIds] } } : {})
			},
			select: { corporateEmail: true, user: { select: { email: true } } }
		})

		const emails: string[] = []
		let skipped = 0
		for (const s of students) {
			const email =
				this.workspaceEmail(s.corporateEmail) ??
				this.workspaceEmail(s.user?.email ?? null)
			if (email) emails.push(email)
			else skipped++
		}
		return { emails, skipped }
	}

	// ── Архівація ────────────────────────────────────────────────────────────

	public async archiveCourses(
		actor: ClassroomActor,
		courseIds: readonly string[]
	): Promise<ArchiveCoursesResultDto> {
		this.assertWritesAllowed()
		const scope = await this.resolveScope(actor)
		const courses = await this.prisma.googleClassroomCourse.findMany({
			where: { id: { in: [...courseIds] } }
		})
		if (courses.length !== new Set(courseIds).size)
			throw new NotFoundException('Частину курсів не знайдено')
		if (courses.some(c => !this.canManage(scope, c.groupId))) {
			throw new ForbiddenException(
				'Немає права архівувати курси цих груп'
			)
		}

		const result: ArchiveCoursesResultDto = { archived: 0, failed: [] }
		for (const course of courses) {
			if (course.state === GoogleClassroomCourseState.ARCHIVED) continue
			try {
				await this.client.archiveCourse(course.googleCourseId)
				await this.prisma.googleClassroomCourse.update({
					where: { id: course.id },
					data: { state: GoogleClassroomCourseState.ARCHIVED }
				})
				await this.audit(
					actor.userId,
					'GOOGLE_CLASSROOM_COURSE_ARCHIVE',
					course.id,
					{
						googleCourseId: course.googleCourseId
					}
				)
				result.archived++
			} catch (error) {
				if (error instanceof ForbiddenException) throw error
				result.failed.push({
					courseId: course.id,
					message: googleErrorMessage(error)
				})
			}
		}
		return result
	}

	// ── Планування ───────────────────────────────────────────────────────────

	/** Курси за підтвердженим навантаженням навчального року. */
	private async loadPlan(
		academicYear: string,
		filter: PlanFilter
	): Promise<PlannedCourse[]> {
		const rows = await this.prisma.teacherLoadSubjectAssignment.findMany({
			where: {
				academicYear,
				status: LoadStatus.CONFIRMED,
				groupId: filter.groupIds
					? { in: [...filter.groupIds] }
					: { not: null },
				group: { is: { archivedAt: null } },
				...(filter.componentId
					? {
							curriculumComponentTerm: {
								componentId: filter.componentId
							}
						}
					: {})
			},
			select: {
				groupId: true,
				academicYear: true,
				curriculumComponentTermId: true,
				primaryTeacherId: true,
				group: { select: { name: true } },
				curriculumComponentTerm: {
					select: {
						semesterNumber: true,
						component: {
							select: { id: true, code: true, name: true }
						},
						workingTerms: WORKING_OVERRIDES_ARGS
					}
				},
				lessonAssignments: {
					select: { subgroupNumber: true, overrideTeacherId: true }
				}
			}
		})

		const assignments: PlanAssignment[] = rows.flatMap(r =>
			r.groupId === null || r.group === null
				? []
				: [
						{
							groupId: r.groupId,
							groupName: r.group.name,
							academicYear: r.academicYear,
							componentId: r.curriculumComponentTerm.component.id,
							componentCode:
								r.curriculumComponentTerm.component.code,
							componentName: effectiveSubjectName(
								r.curriculumComponentTerm.component.name,
								r.curriculumComponentTerm.workingTerms
							),
							componentTermId: r.curriculumComponentTermId,
							semesterNumber:
								r.curriculumComponentTerm.semesterNumber,
							primaryTeacherId: r.primaryTeacherId,
							lessons: r.lessonAssignments
						}
					]
		)
		return planCourses(assignments)
	}

	/** План для наявного курсу (null — дисципліни вже немає в навантаженні). */
	private async planFor(
		course: GoogleClassroomCourse
	): Promise<PlannedCourse | null> {
		const plans = await this.loadPlan(course.academicYear, {
			groupIds: [course.groupId],
			componentId: course.componentId
		})
		return plans.find(p => p.key === courseKey(course)) ?? null
	}

	private async componentIdOfTerm(componentTermId: string): Promise<string> {
		const term = await this.prisma.curriculumComponentTerm.findUnique({
			where: { id: componentTermId },
			select: { componentId: true }
		})
		if (!term) throw new NotFoundException('Семестр дисципліни не знайдено')
		return term.componentId
	}

	// ── Доступ ───────────────────────────────────────────────────────────────

	private async resolveScope(actor: ClassroomActor): Promise<ActorScope> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { userId: actor.userId },
			select: { id: true, group: { select: { id: true } } }
		})
		const manageAll = GROUP_LEADER_FULL_ACCESS_ROLES.includes(actor.role)
		const manageGroupIds =
			!manageAll && actor.role === UserRole.HEAD_OF_DEPARTMENT
				? new Set(
						await this.groupAccess.departmentGroupIds(actor.userId)
					)
				: new Set<string>()
		return {
			manageAll,
			manageGroupIds,
			teacherId: teacher?.id ?? null,
			curatedGroupId: teacher?.group?.id ?? null
		}
	}

	private canManage(scope: ActorScope, groupId: string): boolean {
		return scope.manageAll || scope.manageGroupIds.has(groupId)
	}

	private canView(
		scope: ActorScope,
		groupId: string,
		involved: boolean
	): boolean {
		return (
			this.canManage(scope, groupId) ||
			scope.curatedGroupId === groupId ||
			involved
		)
	}

	private async isCourseTeacher(
		scope: ActorScope,
		course: GoogleClassroomCourse
	): Promise<boolean> {
		if (scope.teacherId === null) return false
		if (course.ownerTeacherId === scope.teacherId) return true
		const plan = await this.planFor(course)
		return plan?.teacherIds.includes(scope.teacherId) ?? false
	}

	// ── Helpers ──────────────────────────────────────────────────────────────

	/** Рання відмова до будь-яких звернень до Google (див. allowGoogleClassroomWrites). */
	private assertWritesAllowed(): void {
		if (!this.client.writesAllowed) {
			throw new ForbiddenException(
				'Зміни в Google Classroom дозволені лише в production: Workspace спільний для всіх тірів'
			)
		}
	}

	private workspaceEmail(email: string | null): string | null {
		if (email === null) return null
		const normalized = email.trim().toLowerCase()
		return normalized.endsWith(WORKSPACE_DOMAIN) ? normalized : null
	}

	/** Корпоративні пошти викладачів (через їхні облікові записи MyKPEFK). */
	private async teacherEmails(
		teacherIds: readonly string[]
	): Promise<Map<string, string>> {
		const teachers = await this.prisma.teacher.findMany({
			where: { id: { in: [...teacherIds] } },
			select: { id: true, user: { select: { email: true } } }
		})
		const result = new Map<string, string>()
		for (const t of teachers) {
			const email = this.workspaceEmail(t.user?.email ?? null)
			if (email) result.set(t.id, email)
		}
		return result
	}

	private async loadTeachers(
		ids: readonly string[]
	): Promise<Map<string, ClassroomTeacherDto & { email: string | null }>> {
		const teachers = await this.prisma.teacher.findMany({
			where: { id: { in: [...ids] } },
			select: {
				id: true,
				lastName: true,
				firstName: true,
				middleName: true,
				user: { select: { email: true } }
			}
		})
		return new Map(
			teachers.map(t => [
				t.id,
				{
					id: t.id,
					name: `${t.lastName} ${t.firstName.charAt(0)}.${t.middleName ? ` ${t.middleName.charAt(0)}.` : ''}`,
					email: this.workspaceEmail(t.user?.email ?? null)
				}
			])
		)
	}

	/** Курс можна створити, лише якщо основний викладач має корпоративну пошту. */
	private ownerBlocker(
		owner: { name: string; email: string | null } | null
	): string | null {
		if (owner === null) return 'Не визначено викладача'
		if (owner.email === null) {
			return `${owner.name}: немає облікового запису MyKPEFK з корпоративною поштою`
		}
		return null
	}

	private toCourseState(
		course: GoogleClassroomCourse
	): ClassroomCourseStateDto {
		return {
			id: course.id,
			name: course.name,
			state: course.state,
			alternateLink: course.alternateLink,
			lastSyncedAt: course.lastSyncedAt,
			lastSyncError: course.lastSyncError,
			skippedStudents: course.skippedStudents
		}
	}

	private async audit(
		userId: string,
		action: string,
		courseId: string,
		metadata: Prisma.InputJsonValue
	): Promise<void> {
		try {
			await this.prisma.auditLog.create({
				data: {
					userId,
					action,
					targetId: courseId,
					targetType: 'GoogleClassroomCourse',
					metadata
				}
			})
		} catch {
			// аудит не повинен валити основну дію
		}
	}
}
