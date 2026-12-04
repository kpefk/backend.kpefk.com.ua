import { ForbiddenException, Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { classroom_v1, google } from 'googleapis'

import { APP_POLICY } from '@/config/environment'

export interface ClassroomCourseRef {
	id: string
	alternateLink: string | null
	courseState: string | null
}

export interface CreateClassroomCourseInput {
	/**
	 * Доменний псевдонім курсу (без префікса `d:`). Робить створення ідемпотентним:
	 * повторний виклик з тим самим псевдонімом повертає вже наявний курс, а не дублікат.
	 */
	alias: string
	name: string
	section: string | null
}

export interface ClassroomCourseWork {
	id: string
	title: string
	/** null — завдання без балів (не імпортується). */
	maxPoints: number | null
	/** Термін здачі YYYY-MM-DD або null. */
	dueDate: string | null
	createdAt: string | null
	alternateLink: string | null
}

export interface ClassroomSubmission {
	userId: string
	/** Оцінка, повернена студентові (чернетки викладача не беремо). */
	assignedGrade: number | null
	state: string | null
	late: boolean
}

function formatGoogleDate(
	date: classroom_v1.Schema$Date | undefined
): string | null {
	if (!date?.year || !date.month || !date.day) return null
	const pad = (n: number): string => String(n).padStart(2, '0')
	return `${date.year}-${pad(date.month)}-${pad(date.day)}`
}

const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([
	429, 500, 502, 503, 504
])
const MAX_RETRIES = 3

/** HTTP-статус помилки googleapis (GaxiosError) або null. */
export function googleErrorStatus(error: unknown): number | null {
	if (typeof error !== 'object' || error === null) return null
	const withStatus = error as {
		status?: unknown
		code?: unknown
		response?: { status?: unknown }
	}
	for (const value of [
		withStatus.response?.status,
		withStatus.status,
		withStatus.code
	]) {
		if (typeof value === 'number') return value
		if (typeof value === 'string' && /^\d{3}$/.test(value))
			return Number(value)
	}
	return null
}

/** Коротке повідомлення помилки Google для журналу синхронізації. */
export function googleErrorMessage(error: unknown): string {
	if (error instanceof Error) return error.message
	return String(error)
}

/**
 * Тонкий клієнт Google Classroom API.
 *
 * Один сервісний акаунт (domain-wide delegation, той самий ключ, що й для
 * GoogleWorkspaceService) діє від імені двох користувачів Workspace:
 *  - адміністратора — створює курси, керує складом (лише адміністратор додає
 *    студентів напряму, без запрошень) і архівує;
 *  - власника курсів (`GOOGLE_CLASSROOM_OWNER`) — читає завдання та здачі.
 *    Власник — користувач коледжу, а не викладач: курс переживає заміну чи
 *    звільнення викладача, викладачі в ньому — співвикладачі.
 *
 * Усі зміни проходять через `assertWritesAllowed()` — єдину точку тірового
 * запобіжника (див. `EnvironmentPolicy.allowGoogleClassroomWrites`).
 */
@Injectable()
export class GoogleClassroomClient {
	private readonly logger = new Logger(GoogleClassroomClient.name)
	private readonly clientEmail: string
	private readonly privateKey: string
	private readonly classroom: classroom_v1.Classroom
	/** Від імені власника курсів — читання завдань і здач. */
	private readonly ownerClassroom: classroom_v1.Classroom
	/** Власник усіх курсів MyKPEFK (користувач Workspace). */
	public readonly ownerEmail: string

	public constructor(configService: ConfigService) {
		this.clientEmail = configService.getOrThrow<string>(
			'GOOGLE_DRIVE_CLIENT_EMAIL'
		)
		this.privateKey = configService
			.getOrThrow<string>('GOOGLE_DRIVE_PRIVATE_KEY')
			.replace(/\\n/g, '\n')
		this.classroom = this.createApi(
			configService.getOrThrow<string>('GOOGLE_WORKSPACE_ADMIN'),
			[
				'https://www.googleapis.com/auth/classroom.courses',
				'https://www.googleapis.com/auth/classroom.rosters',
				'https://www.googleapis.com/auth/classroom.profile.emails'
			]
		)
		this.ownerEmail = configService
			.getOrThrow<string>('GOOGLE_CLASSROOM_OWNER')
			.trim()
			.toLowerCase()
		this.ownerClassroom = this.createApi(this.ownerEmail, [
			'https://www.googleapis.com/auth/classroom.coursework.students.readonly'
		])
	}

	public get writesAllowed(): boolean {
		return APP_POLICY.allowGoogleClassroomWrites
	}

	// ── Курси ────────────────────────────────────────────────────────────────

	/**
	 * Створює курс (стан ACTIVE) або повертає вже наявний за псевдонімом —
	 * так збій між створенням у Google і записом у БД не лишає курсів-сиріт.
	 */
	public async createCourse(
		input: CreateClassroomCourseInput
	): Promise<ClassroomCourseRef> {
		this.assertWritesAllowed()
		const aliasId = `d:${input.alias}`

		let course: classroom_v1.Schema$Course
		try {
			course = await this.withRetry(
				async () =>
					(
						await this.classroom.courses.create({
							requestBody: {
								id: aliasId,
								name: input.name,
								section: input.section ?? undefined,
								ownerId: this.ownerEmail,
								courseState: 'ACTIVE'
							}
						})
					).data
			)
		} catch (error) {
			if (googleErrorStatus(error) !== 409) throw error
			course = await this.withRetry(
				async () =>
					(await this.classroom.courses.get({ id: aliasId })).data
			)
		}

		const ref = this.toRef(course)
		if (ref.courseState !== 'ACTIVE' && ref.courseState !== 'ARCHIVED') {
			await this.setCourseState(ref.id, 'ACTIVE')
			return { ...ref, courseState: 'ACTIVE' }
		}
		return ref
	}

	public async archiveCourse(courseId: string): Promise<void> {
		this.assertWritesAllowed()
		await this.setCourseState(courseId, 'ARCHIVED')
	}

	// ── Склад ────────────────────────────────────────────────────────────────

	/** Пошти студентів курсу в нижньому регістрі. */
	public async listStudentEmails(courseId: string): Promise<string[]> {
		const emails: string[] = []
		let pageToken: string | undefined
		do {
			const page = await this.withRetry(
				async () =>
					(
						await this.classroom.courses.students.list({
							courseId,
							pageSize: 100,
							pageToken
						})
					).data
			)
			for (const s of page.students ?? []) {
				const email = s.profile?.emailAddress
				if (email) emails.push(email.toLowerCase())
			}
			pageToken = page.nextPageToken ?? undefined
		} while (pageToken)
		return emails
	}

	/** Пошти викладачів курсу в нижньому регістрі. */
	public async listTeacherEmails(courseId: string): Promise<string[]> {
		const emails: string[] = []
		let pageToken: string | undefined
		do {
			const page = await this.withRetry(
				async () =>
					(
						await this.classroom.courses.teachers.list({
							courseId,
							pageSize: 100,
							pageToken
						})
					).data
			)
			for (const t of page.teachers ?? []) {
				const email = t.profile?.emailAddress
				if (email) emails.push(email.toLowerCase())
			}
			pageToken = page.nextPageToken ?? undefined
		} while (pageToken)
		return emails
	}

	/** Додає студента напряму (без запрошення). Уже доданий — не помилка. */
	public async addStudent(courseId: string, email: string): Promise<void> {
		this.assertWritesAllowed()
		await this.ignoreStatus(409, () =>
			this.classroom.courses.students.create({
				courseId,
				requestBody: { userId: email }
			})
		)
	}

	/** Прибирає студента з курсу. Уже відсутній — не помилка. */
	public async removeStudent(courseId: string, email: string): Promise<void> {
		this.assertWritesAllowed()
		await this.ignoreStatus(404, () =>
			this.classroom.courses.students.delete({ courseId, userId: email })
		)
	}

	/** Додає співвикладача. Уже доданий — не помилка. */
	public async addTeacher(courseId: string, email: string): Promise<void> {
		this.assertWritesAllowed()
		await this.ignoreStatus(409, () =>
			this.classroom.courses.teachers.create({
				courseId,
				requestBody: { userId: email }
			})
		)
	}

	// ── Завдання та оцінки (читання від імені власника курсів) ─────────────

	/** Опубліковані завдання курсу. */
	public async listCourseWork(
		courseId: string
	): Promise<ClassroomCourseWork[]> {
		const api = this.ownerClassroom
		const result: ClassroomCourseWork[] = []
		let pageToken: string | undefined
		do {
			const page = await this.withRetry(
				async () =>
					(
						await api.courses.courseWork.list({
							courseId,
							courseWorkStates: ['PUBLISHED'],
							pageSize: 100,
							pageToken
						})
					).data
			)
			for (const w of page.courseWork ?? []) {
				if (!w.id) continue
				result.push({
					id: w.id,
					title: w.title ?? 'Без назви',
					maxPoints: w.maxPoints ?? null,
					dueDate: formatGoogleDate(w.dueDate),
					createdAt: w.creationTime ?? null,
					alternateLink: w.alternateLink ?? null
				})
			}
			pageToken = page.nextPageToken ?? undefined
		} while (pageToken)
		return result
	}

	public async getCourseWork(
		courseId: string,
		courseWorkId: string
	): Promise<ClassroomCourseWork> {
		const w = await this.withRetry(
			async () =>
				(
					await this.ownerClassroom.courses.courseWork.get({
						courseId,
						id: courseWorkId
					})
				).data
		)
		return {
			id: w.id ?? courseWorkId,
			title: w.title ?? 'Без назви',
			maxPoints: w.maxPoints ?? null,
			dueDate: formatGoogleDate(w.dueDate),
			createdAt: w.creationTime ?? null,
			alternateLink: w.alternateLink ?? null
		}
	}

	/** Здачі студентів за завданням. */
	public async listSubmissions(
		courseId: string,
		courseWorkId: string
	): Promise<ClassroomSubmission[]> {
		const api = this.ownerClassroom
		const result: ClassroomSubmission[] = []
		let pageToken: string | undefined
		do {
			const page = await this.withRetry(
				async () =>
					(
						await api.courses.courseWork.studentSubmissions.list({
							courseId,
							courseWorkId,
							pageSize: 100,
							pageToken
						})
					).data
			)
			for (const s of page.studentSubmissions ?? []) {
				if (!s.userId) continue
				result.push({
					userId: s.userId,
					assignedGrade: s.assignedGrade ?? null,
					state: s.state ?? null,
					late: s.late === true
				})
			}
			pageToken = page.nextPageToken ?? undefined
		} while (pageToken)
		return result
	}

	/** Студенти курсу: Google userId → пошта (нижній регістр). */
	public async listStudentProfiles(
		courseId: string
	): Promise<Map<string, string>> {
		const result = new Map<string, string>()
		let pageToken: string | undefined
		do {
			const page = await this.withRetry(
				async () =>
					(
						await this.classroom.courses.students.list({
							courseId,
							pageSize: 100,
							pageToken
						})
					).data
			)
			for (const s of page.students ?? []) {
				const email = s.profile?.emailAddress
				if (s.userId && email) result.set(s.userId, email.toLowerCase())
			}
			pageToken = page.nextPageToken ?? undefined
		} while (pageToken)
		return result
	}

	// ── Internal ─────────────────────────────────────────────────────────────

	private createApi(
		subject: string,
		scopes: string[]
	): classroom_v1.Classroom {
		const auth = new google.auth.GoogleAuth({
			credentials: {
				client_email: this.clientEmail,
				private_key: this.privateKey
			},
			clientOptions: { subject },
			scopes
		})
		return google.classroom({ version: 'v1', auth })
	}

	private assertWritesAllowed(): void {
		if (!this.writesAllowed) {
			throw new ForbiddenException(
				'Зміни в Google Classroom дозволені лише в production: Workspace спільний для всіх тірів'
			)
		}
	}

	private async setCourseState(
		courseId: string,
		courseState: 'ACTIVE' | 'ARCHIVED'
	): Promise<void> {
		await this.withRetry(() =>
			this.classroom.courses.patch({
				id: courseId,
				updateMask: 'courseState',
				requestBody: { courseState }
			})
		)
	}

	private toRef(course: classroom_v1.Schema$Course): ClassroomCourseRef {
		if (!course.id) throw new Error('Google Classroom повернув курс без id')
		return {
			id: course.id,
			alternateLink: course.alternateLink ?? null,
			courseState: course.courseState ?? null
		}
	}

	private async ignoreStatus(
		status: number,
		call: () => Promise<unknown>
	): Promise<void> {
		try {
			await this.withRetry(call)
		} catch (error) {
			if (googleErrorStatus(error) !== status) throw error
		}
	}

	/** Повтор на 429/5xx з експоненційною затримкою: квоти Classroom API хвилинні. */
	private async withRetry<T>(call: () => Promise<T>): Promise<T> {
		for (let attempt = 0; ; attempt++) {
			try {
				return await call()
			} catch (error) {
				const status = googleErrorStatus(error)
				if (
					attempt >= MAX_RETRIES ||
					status === null ||
					!RETRYABLE_STATUSES.has(status)
				) {
					throw error
				}
				const delayMs = 1000 * 2 ** attempt
				this.logger.warn(
					`Classroom API ${status}, повтор через ${delayMs} мс`
				)
				await new Promise(resolve => setTimeout(resolve, delayMs))
			}
		}
	}
}
