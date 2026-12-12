import {
	BadRequestException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import { AttendanceStatus, type Prisma, UserRole } from '@prisma/client'

import { SECTION_TO_SCALE } from '@/grades/grades.constants'
import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'
import { bellForSlot } from '@/schedule/schedule.constants'

import {
	AttendanceScheduleService,
	type PracticeNotice,
	type ResolvedLesson
} from './attendance-schedule.service'
import { academicYearOf, parseDateOnly, termOf } from './attendance.calendar'
import {
	canViewJournalHistory,
	gradeMaxForScale,
	isElevated,
	isSystemAdmin,
	TEACHER_BACKFILL_DAYS
} from './attendance.constants'
import { resolveMadeUpAt } from './attendance.records'
import type {
	AttendanceRecordInputDto,
	AttendanceRowDto,
	LessonSessionDto,
	LessonSlotDto,
	ListLessonsQueryDto,
	OpenSessionDto,
	PracticeNoticeDto,
	SaveRecordsDto,
	UpdateSessionDto
} from './dto/attendance.dto'
import type { GridCellUpdateDto } from './dto/journal-grid.dto'

/** Хто виконує дію (з гарду авторизації). */
export interface Actor {
	userId: string
	role: UserRole
}

export interface RosterStudent {
	studentId: string
	fullName: string
	userId: string | null
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Зміни клітинок одного заняття — для аудиту. */
export interface GridCellsAudit {
	sessionId: string
	changes: RecordChange[]
}

/** Зміна відмітки студента — для аудиту правок керівництва/адміністратора. */
interface RecordChange {
	studentId: string
	before: {
		status: AttendanceStatus
		grade: number | null
		madeUp: boolean
	} | null
	after: { status: AttendanceStatus; grade: number | null; madeUp: boolean }
}

@Injectable()
export class AttendanceService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly scheduleResolver: AttendanceScheduleService
	) {}

	// ── Lessons of the day ──────────────────────────────────────────────────────

	public async listLessons(
		query: ListLessonsQueryDto,
		actor: Actor
	): Promise<LessonSlotDto[]> {
		const date = parseDateOnly(query.date)
		this.assertReadable(date, actor.role)

		const lessons = await this.resolveLessons(query, actor, date)
		if (lessons.length === 0) return []

		// Наявні сторінки журналу для цих занять на дату.
		const sessions = await this.prisma.lessonSession.findMany({
			where: {
				date,
				deletedAt: null,
				groupId: { in: [...new Set(lessons.map(l => l.groupId))] }
			},
			select: {
				id: true,
				groupId: true,
				slotNumber: true,
				subgroupNumber: true,
				topic: true
			}
		})
		const sessionByKey = new Map(
			sessions.map(s => [
				this.sessionKey(s.groupId, s.slotNumber, s.subgroupNumber),
				s
			])
		)

		return lessons.map((l): LessonSlotDto => {
			const time = this.slotTime(l.slotNumber, l.shift)
			const session = sessionByKey.get(
				this.sessionKey(l.groupId, l.slotNumber, l.subgroupNumber ?? 0)
			)
			return {
				scheduleEntryId: l.scheduleEntryId,
				groupId: l.groupId,
				groupName: l.groupName,
				curriculumComponentTermId: l.curriculumComponentTermId,
				componentCode: l.componentCode,
				subjectName: l.subjectName,
				slotNumber: l.slotNumber,
				startTime: time.start,
				endTime: time.end,
				subgroupNumber: l.subgroupNumber,
				classroomNumber: l.classroom?.number ?? null,
				isSubstituteTeacher: l.isSubstituteTeacher,
				hasSession: !!session,
				sessionId: session?.id ?? null,
				topic: session?.topic ?? null
			}
		})
	}

	/**
	 * Групи на практиці в цю дату: журнал показує позначку «Практика» замість
	 * занять (у дні практики аудиторних занять і відміток немає). Ті самі
	 * правила видимості, що й для списку занять.
	 */
	public async listPracticeNotices(
		query: ListLessonsQueryDto,
		actor: Actor
	): Promise<PracticeNoticeDto[]> {
		const date = parseDateOnly(query.date)
		this.assertReadable(date, actor.role)

		let notices: PracticeNotice[]
		if (this.seesOnlyOwnLessons(actor.role)) {
			const teacherId = await this.resolveTeacherId(actor.userId)
			notices = teacherId
				? await this.scheduleResolver.practiceNoticesForTeacher(
						teacherId,
						date
					)
				: []
		} else if (query.groupId) {
			notices = await this.scheduleResolver.practiceNoticesForGroup(
				query.groupId,
				date
			)
		} else {
			const teacherId =
				query.teacherId ?? (await this.resolveTeacherId(actor.userId))
			notices = teacherId
				? await this.scheduleResolver.practiceNoticesForTeacher(
						teacherId,
						date
					)
				: []
		}

		return notices.map(n => ({
			groupId: n.groupId,
			groupName: n.groupName,
			practiceName: n.practiceName,
			mode: n.mode,
			dateFrom: n.dateFrom.toISOString().slice(0, 10),
			dateTo: n.dateTo.toISOString().slice(0, 10),
			slotFrom: n.slotFrom,
			slotTo: n.slotTo
		}))
	}

	// ── Open (get-or-create) a journal page ────────────────────────────────────

	public async openSession(
		dto: OpenSessionDto,
		actor: Actor
	): Promise<LessonSessionDto> {
		const date = parseDateOnly(dto.date)
		this.assertWritable(date, actor.role)

		const entry = await this.prisma.scheduleEntry.findUnique({
			where: { id: dto.scheduleEntryId },
			select: {
				lessonType: true,
				schedule: { select: { groupId: true } }
			}
		})
		if (!entry) throw new NotFoundException('Заняття розкладу не знайдено.')

		// Підтверджуємо, що заняття справді відбувається в цей день (парність/заміни).
		const dayLessons = await this.scheduleResolver.resolveForGroup(
			entry.schedule.groupId,
			date
		)
		const lesson = dayLessons.find(
			l => l.scheduleEntryId === dto.scheduleEntryId
		)
		if (!lesson) {
			throw new BadRequestException(
				'Це заняття не відбувається в обрану дату (інша парність тижня або скасовано).'
			)
		}

		await this.assertCanEditLesson(lesson.teacherId, actor)

		const subgroupNumber = lesson.subgroupNumber ?? 0
		const existing = await this.prisma.lessonSession.findUnique({
			where: {
				groupId_date_slotNumber_subgroupNumber: {
					groupId: lesson.groupId,
					date,
					slotNumber: lesson.slotNumber,
					subgroupNumber
				}
			},
			select: { id: true, deletedAt: true }
		})

		let sessionId: string
		if (existing) {
			sessionId = existing.id
			if (existing.deletedAt) {
				await this.prisma.lessonSession.update({
					where: { id: sessionId },
					data: { deletedAt: null }
				})
			}
		} else {
			const created = await this.prisma.lessonSession.create({
				data: {
					date,
					academicYear: lesson.academicYear,
					semesterNumber: lesson.semesterNumber,
					groupId: lesson.groupId,
					curriculumComponentTermId: lesson.curriculumComponentTermId,
					subjectName: lesson.subjectName,
					teacherId: lesson.teacherId,
					slotNumber: lesson.slotNumber,
					weekParity: lesson.weekParity,
					lessonType: dto.lessonType ?? entry.lessonType,
					subgroupNumber,
					topic: dto.topic ?? null,
					scheduleEntryId: lesson.scheduleEntryId,
					recordedById: actor.userId
				},
				select: { id: true }
			})
			sessionId = created.id
		}

		return this.loadAndMap(sessionId, actor)
	}

	// ── Read / update a session ─────────────────────────────────────────────────

	public getSession(id: string, actor: Actor): Promise<LessonSessionDto> {
		return this.loadAndMap(id, actor)
	}

	public async updateSession(
		id: string,
		dto: UpdateSessionDto,
		actor: Actor
	): Promise<LessonSessionDto> {
		const session = await this.loadSessionOrThrow(id)
		await this.assertCanEditLesson(session.teacherId, actor)
		this.assertWritable(session.date, actor.role)

		await this.prisma.lessonSession.update({
			where: { id },
			data: { topic: dto.topic, lessonType: dto.lessonType }
		})
		await this.auditIfElevated(actor, 'ATTENDANCE_SESSION_UPDATE', id)
		return this.loadAndMap(id, actor)
	}

	// ── Save attendance + grades ────────────────────────────────────────────────

	public async saveRecords(
		id: string,
		dto: SaveRecordsDto,
		actor: Actor
	): Promise<LessonSessionDto> {
		const session = await this.loadSessionOrThrow(id)
		await this.assertCanEditLesson(session.teacherId, actor)
		this.assertWritable(session.date, actor.role)

		const prepared = await this.prepareRecords(session, dto.records)
		await this.prisma.$transaction(prepared.ops)
		await this.auditIfElevated(actor, 'ATTENDANCE_RECORDS_SAVE', id, {
			records: dto.records.length,
			changes: prepared.changes as unknown as Prisma.InputJsonValue
		})
		return this.loadAndMap(id, actor)
	}

	/**
	 * Готує збереження клітинок зведеного журналу (студенти × заняття).
	 * Ті самі правила, що й для сторінки заняття: редагує викладач заняття у
	 * вікні 30 днів, керівництво — у межах семестру, адміністратор — завжди.
	 * Лише перевіряє й будує операції — транзакцію виконує JournalGridService
	 * разом з оцінками атестацій (усе або нічого).
	 */
	public async prepareGridCells(
		cells: GridCellUpdateDto[],
		actor: Actor
	): Promise<{
		ops: Prisma.PrismaPromise<unknown>[]
		audits: GridCellsAudit[]
	}> {
		const bySession = new Map<string, GridCellUpdateDto[]>()
		for (const c of cells) {
			const list = bySession.get(c.sessionId) ?? []
			list.push(c)
			bySession.set(c.sessionId, list)
		}
		if (bySession.size === 0) return { ops: [], audits: [] }

		const sessions = await this.prisma.lessonSession.findMany({
			where: { id: { in: [...bySession.keys()] }, deletedAt: null }
		})
		if (sessions.length !== bySession.size) {
			throw new NotFoundException('Одне із занять журналу не знайдено.')
		}

		const ops: Prisma.PrismaPromise<unknown>[] = []
		const audits: GridCellsAudit[] = []
		for (const session of sessions) {
			await this.assertCanEditLesson(session.teacherId, actor)
			this.assertWritable(session.date, actor.role)
			const list = bySession.get(session.id) ?? []
			if (new Set(list.map(c => c.studentId)).size !== list.length) {
				throw new BadRequestException(
					'Клітинку одного студента на занятті передано двічі.'
				)
			}
			const prepared = await this.prepareRecords(session, list)
			ops.push(...prepared.ops)
			if (prepared.changes.length > 0) {
				audits.push({
					sessionId: session.id,
					changes: prepared.changes
				})
			}
		}
		return { ops, audits }
	}

	/** Аудит правок клітинок керівництвом/адміністратором (після транзакції). */
	public async auditGridCells(
		actor: Actor,
		audits: GridCellsAudit[]
	): Promise<void> {
		for (const a of audits) {
			await this.auditIfElevated(
				actor,
				'ATTENDANCE_GRID_SAVE',
				a.sessionId,
				{ changes: a.changes as unknown as Prisma.InputJsonValue }
			)
		}
	}

	/**
	 * Валідує записи заняття (студент належить до заняття, оцінка в межах шкали
	 * дисципліни) і готує upsert-и + перелік змін «було → стало» для аудиту.
	 */
	private async prepareRecords(
		session: {
			id: string
			groupId: string
			curriculumComponentTermId: string
			subgroupNumber: number
		},
		records: AttendanceRecordInputDto[]
	): Promise<{
		ops: Prisma.PrismaPromise<unknown>[]
		changes: RecordChange[]
	}> {
		const roster = await this.buildRoster(
			session.groupId,
			session.curriculumComponentTermId,
			session.subgroupNumber
		)
		const nameById = new Map(roster.map(r => [r.studentId, r.fullName]))

		for (const r of records) {
			if (!nameById.has(r.studentId)) {
				throw new BadRequestException(
					'Один зі студентів не належить до цього заняття.'
				)
			}
		}

		const gradeMax = await this.gradeMaxForTerm(
			session.curriculumComponentTermId
		)
		for (const r of records) {
			if (r.grade != null && r.grade > gradeMax) {
				throw new BadRequestException(
					`Поточна оцінка з цієї дисципліни — від 1 до ${gradeMax} балів.`
				)
			}
		}

		const existing = await this.prisma.attendanceRecord.findMany({
			where: {
				lessonSessionId: session.id,
				studentId: { in: records.map(r => r.studentId) }
			},
			select: {
				studentId: true,
				status: true,
				grade: true,
				comment: true,
				madeUpAt: true
			}
		})
		const before = new Map(existing.map(e => [e.studentId, e]))

		const now = new Date()
		const changes: RecordChange[] = []
		const ops = records.map(r => {
			const prev = before.get(r.studentId)
			const madeUpAt = resolveMadeUpAt(
				r.status,
				r.madeUp,
				prev?.madeUpAt ?? null,
				now
			)
			const grade = r.grade ?? null
			const comment = r.comment ?? null

			if (
				!prev ||
				prev.status !== r.status ||
				prev.grade !== grade ||
				prev.comment !== comment ||
				(prev.madeUpAt === null) !== (madeUpAt === null)
			) {
				changes.push({
					studentId: r.studentId,
					before: prev
						? {
								status: prev.status,
								grade: prev.grade,
								madeUp: prev.madeUpAt !== null
							}
						: null,
					after: {
						status: r.status,
						grade,
						madeUp: madeUpAt !== null
					}
				})
			}

			return this.prisma.attendanceRecord.upsert({
				where: {
					lessonSessionId_studentId: {
						lessonSessionId: session.id,
						studentId: r.studentId
					}
				},
				create: {
					lessonSessionId: session.id,
					studentId: r.studentId,
					studentName: nameById.get(r.studentId) as string,
					status: r.status,
					grade,
					comment,
					madeUpAt
				},
				update: { status: r.status, grade, comment, madeUpAt }
			})
		})

		return { ops, changes }
	}

	/** Максимальна поточна оцінка за шкалою дисципліни (ЗСО — 12, ОПП — 5). */
	public async gradeMaxForTerm(componentTermId: string): Promise<number> {
		const term =
			await this.prisma.curriculumComponentTerm.findUniqueOrThrow({
				where: { id: componentTermId },
				select: {
					component: {
						select: { section: { select: { sectionType: true } } }
					}
				}
			})
		return gradeMaxForScale(
			SECTION_TO_SCALE[term.component.section.sectionType]
		)
	}

	// ── Carry over attendance from earlier lesson of same group today ───────────

	public async carryOver(
		id: string,
		actor: Actor
	): Promise<LessonSessionDto> {
		const session = await this.loadSessionOrThrow(id)
		await this.assertCanEditLesson(session.teacherId, actor)
		this.assertWritable(session.date, actor.role)

		const prev = await this.findPreviousSession(session)
		if (!prev) {
			throw new BadRequestException(
				'Немає попереднього заняття цієї групи сьогодні для перенесення.'
			)
		}
		const prevStatus = new Map(
			prev.records.map(r => [r.studentId, r.status])
		)

		const roster = await this.buildRoster(
			session.groupId,
			session.curriculumComponentTermId,
			session.subgroupNumber
		)

		await this.prisma.$transaction(
			roster
				.filter(s => prevStatus.has(s.studentId))
				.map(s =>
					this.prisma.attendanceRecord.upsert({
						where: {
							lessonSessionId_studentId: {
								lessonSessionId: id,
								studentId: s.studentId
							}
						},
						create: {
							lessonSessionId: id,
							studentId: s.studentId,
							studentName: s.fullName,
							status: prevStatus.get(
								s.studentId
							) as AttendanceStatus
						},
						update: {
							status: prevStatus.get(
								s.studentId
							) as AttendanceStatus
						}
					})
				)
		)

		return this.loadAndMap(id, actor)
	}

	/**
	 * Найближче попереднє заняття групи того ж дня — джерело для перенесення
	 * відвідуваності. Будь-якого викладача: студенти ті самі.
	 */
	private findPreviousSession(session: {
		groupId: string
		date: Date
		slotNumber: number
	}): Promise<{
		records: { studentId: string; status: AttendanceStatus }[]
	} | null> {
		return this.prisma.lessonSession.findFirst({
			where: {
				groupId: session.groupId,
				date: session.date,
				slotNumber: { lt: session.slotNumber },
				deletedAt: null
			},
			orderBy: { slotNumber: 'desc' },
			select: { records: { select: { studentId: true, status: true } } }
		})
	}

	// ── Internal: resolution ────────────────────────────────────────────────────

	private async resolveLessons(
		query: ListLessonsQueryDto,
		actor: Actor,
		date: Date
	): Promise<ResolvedLesson[]> {
		if (this.seesOnlyOwnLessons(actor.role)) {
			const teacherId = await this.resolveTeacherId(actor.userId)
			return teacherId
				? this.scheduleResolver.resolveForTeacher(teacherId, date)
				: []
		}
		// Керівництво.
		if (query.groupId)
			return this.scheduleResolver.resolveForGroup(query.groupId, date)
		if (query.teacherId)
			return this.scheduleResolver.resolveForTeacher(
				query.teacherId,
				date
			)

		const ownTeacherId = await this.resolveTeacherId(actor.userId)
		if (ownTeacherId)
			return this.scheduleResolver.resolveForTeacher(ownTeacherId, date)
		throw new BadRequestException('Вкажіть teacherId або groupId.')
	}

	// ── Internal: load + map ────────────────────────────────────────────────────

	private async loadSessionOrThrow(id: string) {
		const session = await this.prisma.lessonSession.findUnique({
			where: { id }
		})
		if (!session || session.deletedAt)
			throw new NotFoundException('Сторінку журналу не знайдено.')
		return session
	}

	private async loadAndMap(
		id: string,
		actor: Actor
	): Promise<LessonSessionDto> {
		const session = await this.prisma.lessonSession.findUnique({
			where: { id },
			include: {
				group: { select: { name: true, shift: true } },
				curriculumComponentTerm: {
					select: { component: { select: { code: true } } }
				},
				records: true
			}
		})
		if (!session || session.deletedAt)
			throw new NotFoundException('Сторінку журналу не знайдено.')

		this.assertReadable(session.date, actor.role)
		await this.assertCanViewLesson(session.teacherId, actor)

		const roster = await this.buildRoster(
			session.groupId,
			session.curriculumComponentTermId,
			session.subgroupNumber
		)
		const recByStudent = new Map(session.records.map(r => [r.studentId, r]))

		const rows: AttendanceRowDto[] = roster.map(s => {
			const r = recByStudent.get(s.studentId)
			return {
				studentId: s.studentId,
				fullName: s.fullName,
				userId: s.userId,
				status: r?.status ?? AttendanceStatus.ABSENT,
				grade: r?.grade ?? null,
				comment: r?.comment ?? null,
				madeUp: !!r?.madeUpAt
			}
		})

		const time = this.slotTime(session.slotNumber, session.group.shift)
		const canEdit =
			(await this.canEditLesson(session.teacherId, actor)) &&
			this.isWritable(session.date, actor.role)

		// Перенесення має сенс, лише якщо попереднє заняття вже має відмітки
		// хоча б для когось зі студентів цього заняття (напр. тієї ж підгрупи).
		let canCarryOver = false
		if (canEdit) {
			const prev = await this.findPreviousSession(session)
			const rosterIds = new Set(roster.map(s => s.studentId))
			canCarryOver =
				prev?.records.some(r => rosterIds.has(r.studentId)) ?? false
		}

		return {
			id: session.id,
			date: this.toDateString(session.date),
			academicYear: session.academicYear,
			semesterNumber: session.semesterNumber,
			groupId: session.groupId,
			groupName: session.group.name,
			curriculumComponentTermId: session.curriculumComponentTermId,
			subjectName: session.subjectName,
			componentCode: session.curriculumComponentTerm.component.code,
			slotNumber: session.slotNumber,
			startTime: time.start,
			endTime: time.end,
			subgroupNumber: session.subgroupNumber,
			lessonType: session.lessonType,
			topic: session.topic,
			teacherId: session.teacherId,
			canEdit,
			canCarryOver,
			gradeMax: await this.gradeMaxForTerm(
				session.curriculumComponentTermId
			),
			rows
		}
	}

	// ── Internal: roster ────────────────────────────────────────────────────────

	/** Склад заняття: активні студенти групи (або підгрупи дисципліни). */
	public async buildRoster(
		groupId: string,
		componentTermId: string,
		subgroupNumber: number
	): Promise<RosterStudent[]> {
		const students = await this.prisma.student.findMany({
			where: { groupId, ...activeStudentWhere() },
			select: { id: true, personFIO: true, userId: true },
			orderBy: { personFIO: 'asc' }
		})

		if (subgroupNumber <= 0) {
			return students.map(s => ({
				studentId: s.id,
				fullName: s.personFIO,
				userId: s.userId
			}))
		}

		const members = await this.prisma.studentSubgroup.findMany({
			where: {
				curriculumComponentTermId: componentTermId,
				groupId,
				subgroupNumber
			},
			select: { studentId: true }
		})
		const memberIds = new Set(members.map(m => m.studentId))
		return students
			.filter(s => memberIds.has(s.id))
			.map(s => ({
				studentId: s.id,
				fullName: s.personFIO,
				userId: s.userId
			}))
	}

	// ── Internal: access + date windows ─────────────────────────────────────────

	private resolveTeacherId(userId: string): Promise<string | null> {
		return this.prisma.teacher
			.findUnique({ where: { userId }, select: { id: true } })
			.then(t => t?.id ?? null)
	}

	/**
	 * Викладач і завідувач відділення в денному журналі бачать лише власні
	 * заняття (журнал груп своїх спеціальностей завідувач переглядає у зведеній
	 * таблиці). Керівництво — будь-яку групу/викладача.
	 */
	private seesOnlyOwnLessons(role: UserRole): boolean {
		return role === UserRole.TEACHER || role === UserRole.HEAD_OF_DEPARTMENT
	}

	public async canEditLesson(
		lessonTeacherId: string,
		actor: Actor
	): Promise<boolean> {
		if (isElevated(actor.role)) return true
		const teacherId = await this.resolveTeacherId(actor.userId)
		return teacherId === lessonTeacherId
	}

	private async assertCanEditLesson(
		lessonTeacherId: string,
		actor: Actor
	): Promise<void> {
		if (!(await this.canEditLesson(lessonTeacherId, actor))) {
			throw new ForbiddenException('Ви не ведете це заняття.')
		}
	}

	/** Перегляд: викладач заняття або керівництво. */
	private async assertCanViewLesson(
		lessonTeacherId: string,
		actor: Actor
	): Promise<void> {
		await this.assertCanEditLesson(lessonTeacherId, actor)
	}

	/**
	 * Перегляд: завідувач відділення і вище — за будь-який період, викладач —
	 * лише поточний семестр. Майбутні дати закриті для всіх.
	 */
	private assertReadable(date: Date, role: UserRole): void {
		const today = this.todayUtc()
		this.assertNotFuture(date, today)
		if (canViewJournalHistory(role)) return
		if (!this.sameSemester(date, today)) {
			throw new ForbiddenException('Дата поза межами поточного семестру.')
		}
	}

	/**
	 * Редагування поза поточним семестром — лише адміністратор системи (з
	 * аудитом); ширший перегляд історії (assertReadable) його не відкриває.
	 */
	private assertWritable(date: Date, role: UserRole): void {
		const today = this.todayUtc()
		this.assertNotFuture(date, today)
		if (isSystemAdmin(role)) return
		if (!this.sameSemester(date, today)) {
			throw new ForbiddenException(
				'Редагувати журнал минулого семестру може лише адміністратор.'
			)
		}
		if (isElevated(role)) return
		const days = Math.floor((today.getTime() - date.getTime()) / DAY_MS)
		if (days > TEACHER_BACKFILL_DAYS) {
			throw new ForbiddenException(
				`Викладач може заповнювати журнал не далі ${TEACHER_BACKFILL_DAYS} днів у минуле.`
			)
		}
	}

	public isWritable(date: Date, role: UserRole): boolean {
		try {
			this.assertWritable(date, role)
			return true
		} catch {
			return false
		}
	}

	private assertNotFuture(date: Date, today: Date): void {
		if (date.getTime() > today.getTime()) {
			throw new ForbiddenException('Майбутні дати недоступні.')
		}
	}

	private sameSemester(a: Date, b: Date): boolean {
		return (
			academicYearOf(a) === academicYearOf(b) && termOf(a) === termOf(b)
		)
	}

	private todayUtc(): Date {
		const n = new Date()
		return new Date(
			Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())
		)
	}

	// ── Internal: misc ──────────────────────────────────────────────────────────

	private async auditIfElevated(
		actor: Actor,
		action: string,
		sessionId: string,
		metadata?: Prisma.InputJsonValue
	): Promise<void> {
		if (!isElevated(actor.role)) return
		try {
			await this.prisma.auditLog.create({
				data: {
					userId: actor.userId,
					action,
					targetId: sessionId,
					targetType: 'LessonSession',
					metadata
				}
			})
		} catch {
			// аудит не повинен валити основну дію
		}
	}

	/** Час пари залежить від зміни групи: дзвінки 1-ї та 2-ї різні (Фаза 6). */
	private slotTime(
		slot: number,
		shift: number
	): { start: string; end: string } {
		const bell = bellForSlot(shift, slot)
		return bell
			? { start: bell.start, end: bell.end }
			: { start: '', end: '' }
	}

	private sessionKey(
		groupId: string,
		slot: number,
		subgroup: number
	): string {
		return `${groupId}:${slot}:${subgroup}`
	}

	private toDateString(date: Date): string {
		return date.toISOString().slice(0, 10)
	}
}
