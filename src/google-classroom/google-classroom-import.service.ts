import {
	BadRequestException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import type { LessonSession } from '@prisma/client'

import { isElevated } from '@/attendance/attendance.constants'
import { AttendanceService } from '@/attendance/attendance.service'
import { JournalGridService } from '@/attendance/journal-grid.service'
import {
	type ClassroomCourseWork,
	GoogleClassroomClient,
	googleErrorStatus
} from '@/libs/google-classroom/google-classroom.client'
import { PrismaService } from '@/prisma/prisma.service'

import type {
	ClassroomCourseWorkDto,
	ClassroomLessonDto,
	GradeImportPreviewResultDto,
	GradeImportResultDto
} from './dto/google-classroom.dto'
import { buildPreviewRows } from './google-classroom.grades'
import type { ClassroomActor } from './google-classroom.service'

const WORKSPACE_DOMAIN = '@kpefk.com.ua'

interface CourseContext {
	id: string
	googleCourseId: string
	groupId: string
	componentId: string
	academicYear: string
	subgroupNumber: number
}

/**
 * Імпорт оцінок Classroom у е-журнал (фаза 2).
 *
 * Оцінка за завдання стає поточною оцінкою обраного заняття — тією самою
 * клітинкою, що викладач заповнює вручну. Запис іде лише через
 * `JournalGridService.save`: права на заняття, вікно редагування, шкала
 * дисципліни й аудит — ті самі, що й для ручного введення. Відмітку
 * присутності імпорт не змінює. Google лише читається.
 */
@Injectable()
export class GoogleClassroomImportService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly client: GoogleClassroomClient,
		private readonly attendance: AttendanceService,
		private readonly grid: JournalGridService
	) {}

	/** Опубліковані завдання курсу (з балами і без — без балів не імпортуються). */
	public async listCourseWork(
		actor: ClassroomActor,
		courseId: string
	): Promise<ClassroomCourseWorkDto[]> {
		const course = await this.loadCourse(actor, courseId)
		const works = await this.readGoogle(() =>
			this.client.listCourseWork(course.googleCourseId)
		)
		return works.sort((a, b) =>
			(b.dueDate ?? b.createdAt ?? '').localeCompare(
				a.dueDate ?? a.createdAt ?? ''
			)
		)
	}

	/** Заняття журналу дисципліни за семестр, куди можна поставити оцінку. */
	public async listLessons(
		actor: ClassroomActor,
		courseId: string,
		componentTermId: string,
		semesterNumber: number
	): Promise<ClassroomLessonDto[]> {
		const course = await this.loadCourse(actor, courseId)
		const term = await this.prisma.curriculumComponentTerm.findUnique({
			where: { id: componentTermId },
			select: { componentId: true }
		})
		if (term?.componentId !== course.componentId) {
			throw new BadRequestException(
				'Семестр не належить до дисципліни цього курсу'
			)
		}

		const sessions = await this.prisma.lessonSession.findMany({
			where: {
				groupId: course.groupId,
				curriculumComponentTermId: componentTermId,
				academicYear: course.academicYear,
				semesterNumber,
				deletedAt: null,
				...(course.subgroupNumber > 0
					? { subgroupNumber: { in: [0, course.subgroupNumber] } }
					: {})
			},
			orderBy: [{ date: 'desc' }, { slotNumber: 'asc' }]
		})
		return Promise.all(sessions.map(s => this.toLesson(s, actor)))
	}

	public async preview(
		actor: ClassroomActor,
		courseId: string,
		courseWorkId: string,
		sessionId: string
	): Promise<GradeImportPreviewResultDto> {
		const course = await this.loadCourse(actor, courseId)
		const session = await this.loadSession(course, sessionId)

		const courseWork = await this.readGoogle(() =>
			this.client.getCourseWork(course.googleCourseId, courseWorkId)
		)
		const maxPoints = this.requireMaxPoints(courseWork)

		const [submissions, profiles, roster, records, gradeMax, lesson] =
			await Promise.all([
				this.readGoogle(() =>
					this.client.listSubmissions(
						course.googleCourseId,
						courseWorkId
					)
				),
				this.readGoogle(() =>
					this.client.listStudentProfiles(course.googleCourseId)
				),
				this.rosterWithEmails(session),
				this.prisma.attendanceRecord.findMany({
					where: { lessonSessionId: session.id },
					select: { studentId: true, status: true, grade: true }
				}),
				this.attendance.gradeMaxForTerm(
					session.curriculumComponentTermId
				),
				this.toLesson(session, actor)
			])

		return {
			courseWork,
			lesson,
			gradeMax,
			rows: buildPreviewRows({
				maxPoints,
				gradeMax,
				roster,
				records: new Map(records.map(r => [r.studentId, r])),
				profiles,
				submissions
			})
		}
	}

	/**
	 * Записує підтверджені викладачем оцінки. Перегляд перераховується заново:
	 * імпортувати можна лише студентів, які в ньому без проблем.
	 */
	public async importGrades(
		actor: ClassroomActor,
		courseId: string,
		courseWorkId: string,
		sessionId: string,
		grades: ReadonlyArray<{ studentId: string; grade: number }>
	): Promise<GradeImportResultDto> {
		if (new Set(grades.map(g => g.studentId)).size !== grades.length) {
			throw new BadRequestException(
				'Оцінку одного студента передано двічі'
			)
		}
		const preview = await this.preview(
			actor,
			courseId,
			courseWorkId,
			sessionId
		)
		if (!preview.lesson.editable) {
			throw new ForbiddenException('Це заняття зараз не можна редагувати')
		}

		const importable = new Set(
			preview.rows.flatMap(r =>
				r.issue === null && r.studentId ? [r.studentId] : []
			)
		)
		const rejected = grades.find(g => !importable.has(g.studentId))
		if (rejected) {
			throw new BadRequestException(
				'Частину студентів не можна імпортувати — оновіть попередній перегляд'
			)
		}
		const outOfScale = grades.find(g => g.grade > preview.gradeMax)
		if (outOfScale) {
			throw new BadRequestException(
				`Поточна оцінка з цієї дисципліни — від 1 до ${preview.gradeMax} балів`
			)
		}

		const records = await this.prisma.attendanceRecord.findMany({
			where: {
				lessonSessionId: sessionId,
				studentId: { in: grades.map(g => g.studentId) }
			},
			select: { studentId: true, status: true, comment: true }
		})
		const recordByStudent = new Map(records.map(r => [r.studentId, r]))

		const cells = grades.flatMap(g => {
			const record = recordByStudent.get(g.studentId)
			// Відмітка й коментар лишаються як були — змінюється лише оцінка.
			return record
				? [
						{
							sessionId,
							studentId: g.studentId,
							status: record.status,
							grade: g.grade,
							comment: record.comment
						}
					]
				: []
		})
		const result = await this.grid.save({ cells }, actor)

		try {
			await this.prisma.auditLog.create({
				data: {
					userId: actor.userId,
					action: 'GOOGLE_CLASSROOM_GRADES_IMPORT',
					targetId: sessionId,
					targetType: 'LessonSession',
					metadata: {
						courseId,
						courseWorkId,
						courseWorkTitle: preview.courseWork.title,
						count: cells.length
					}
				}
			})
		} catch {
			// аудит не повинен валити основну дію
		}
		return { updated: result.updated }
	}

	// ── Internal ─────────────────────────────────────────────────────────────

	/**
	 * Курс і перевірка доступу: керівництво, основний викладач курсу або викладач, що
	 * веде заняття цієї дисципліни в групі. Право на конкретне заняття
	 * перевіряється окремо (editable / JournalGridService.save).
	 */
	private async loadCourse(
		actor: ClassroomActor,
		courseId: string
	): Promise<CourseContext> {
		const course = await this.prisma.googleClassroomCourse.findUnique({
			where: { id: courseId }
		})
		if (!course) throw new NotFoundException('Курс не знайдено')

		if (!isElevated(actor.role)) {
			const teacher = await this.prisma.teacher.findUnique({
				where: { userId: actor.userId },
				select: { id: true }
			})
			const teaches =
				teacher !== null &&
				(course.ownerTeacherId === teacher.id ||
					(await this.prisma.lessonSession.findFirst({
						where: {
							groupId: course.groupId,
							academicYear: course.academicYear,
							teacherId: teacher.id,
							deletedAt: null,
							curriculumComponentTerm: {
								componentId: course.componentId
							}
						},
						select: { id: true }
					})) !== null)
			if (!teaches)
				throw new ForbiddenException('Ви не викладаєте в цьому курсі')
		}

		return {
			id: course.id,
			googleCourseId: course.googleCourseId,
			groupId: course.groupId,
			componentId: course.componentId,
			academicYear: course.academicYear,
			subgroupNumber: course.subgroupNumber
		}
	}

	private async loadSession(
		course: CourseContext,
		sessionId: string
	): Promise<LessonSession> {
		const session = await this.prisma.lessonSession.findFirst({
			where: { id: sessionId, deletedAt: null },
			include: {
				curriculumComponentTerm: { select: { componentId: true } }
			}
		})
		const belongs =
			session !== null &&
			session.groupId === course.groupId &&
			session.academicYear === course.academicYear &&
			session.curriculumComponentTerm.componentId ===
				course.componentId &&
			(course.subgroupNumber === 0 ||
				session.subgroupNumber === 0 ||
				session.subgroupNumber === course.subgroupNumber)
		if (!session || !belongs)
			throw new NotFoundException('Заняття цього курсу не знайдено')
		return session
	}

	private async rosterWithEmails(
		session: LessonSession
	): Promise<
		Array<{ studentId: string; name: string; email: string | null }>
	> {
		const roster = await this.attendance.buildRoster(
			session.groupId,
			session.curriculumComponentTermId,
			session.subgroupNumber
		)
		const students = await this.prisma.student.findMany({
			where: { id: { in: roster.map(r => r.studentId) } },
			select: {
				id: true,
				corporateEmail: true,
				user: { select: { email: true } }
			}
		})
		const emailById = new Map(
			students.map(s => [
				s.id,
				workspaceEmail(s.corporateEmail) ??
					workspaceEmail(s.user?.email ?? null)
			])
		)
		return roster.map(r => ({
			studentId: r.studentId,
			name: r.fullName,
			email: emailById.get(r.studentId) ?? null
		}))
	}

	private async toLesson(
		session: LessonSession,
		actor: ClassroomActor
	): Promise<ClassroomLessonDto> {
		const editable =
			(await this.attendance.canEditLesson(session.teacherId, actor)) &&
			this.attendance.isWritable(session.date, actor.role)
		return {
			id: session.id,
			date: session.date.toISOString().slice(0, 10),
			slotNumber: session.slotNumber,
			lessonType: session.lessonType,
			subgroupNumber: session.subgroupNumber,
			topic: session.topic,
			editable
		}
	}

	private requireMaxPoints(work: ClassroomCourseWork): number {
		if (work.maxPoints === null || work.maxPoints <= 0) {
			throw new BadRequestException(
				'Завдання без балів — імпортувати нічого'
			)
		}
		return work.maxPoints
	}

	/** Зрозуміла помилка, якщо delegation не дає доступу до завдань курсу. */
	private async readGoogle<T>(call: () => Promise<T>): Promise<T> {
		try {
			return await call()
		} catch (error) {
			const status = googleErrorStatus(error)
			if (status === 401 || status === 403) {
				throw new ForbiddenException(
					'Google Classroom відмовив у доступі. Перевірте, що в domain-wide delegation додано дозвіл classroom.coursework.students.readonly'
				)
			}
			if (status === 404)
				throw new NotFoundException(
					'Курс або завдання не знайдено в Google Classroom'
				)
			throw error
		}
	}
}

function workspaceEmail(email: string | null): string | null {
	if (email === null) return null
	const normalized = email.trim().toLowerCase()
	return normalized.endsWith(WORKSPACE_DOMAIN) ? normalized : null
}
