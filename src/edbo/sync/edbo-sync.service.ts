import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Cron, CronExpression } from '@nestjs/schedule'
import type { Prisma } from '@prisma/client'

import {
	EdboPersonDocument,
	EdboService,
	EdboStudentRecord
} from '@/edbo/core/edbo.service'
import { GroupsService } from '@/groups/groups.service'
import {
	EDBO_HISTORY_FILTER,
	EDBO_LEFT_STATUSES,
	hasLeftEducation
} from '@/libs/common/edbo-education-status'
import { PrismaService } from '@/prisma/prisma.service'
import { parseCoursesInfo } from '@/staff/courses-info-parser'
import {
	formatQualificationUpgradeLine,
	stripCoursesInfoLines
} from '@/staff/qualification-upgrade-format'

import { buildUpgradeUrlLookup } from './qualification-urls'
import { isSpecialtyCodeCompatible } from './specialty-code'
import {
	type EdboStudyProgramAccreditation,
	mapStudyProgramAccreditation
} from './study-program-accreditation'
import { SYNC_KEYS, SyncStateService } from './sync-state.service'
import { TeacherSlugService } from './teacher-slug.service'

// ── Типи відповіді ЄДЕБО API: освітні програми ───────────────────

interface EdboStudyProgramRecord extends EdboStudyProgramAccreditation {
	universityStudyProgramId: number
	studyProgramName: string
	studyProgramNameEn: string | null
	qualificationGroupId: number | null
	qualificationGroupName: string | null
	specialityId: number | null
	specialityName: string | null
	universitySpecializationId: number | null
	specializationName: string | null
	isBlocked: boolean
	dateLastChange: string | null
	accreditationExistsType: number | null
	accreditationExistsTypeName: string | null
}

interface EdboStudyProgramListParams {
	universityId: number
	pageNo: number
	pageSize: number
}

// ── Типи відповіді ЄДЕБО API ──────────────────────────────────────

interface EdboStaffRecord {
	staffId: number
	positionName: string
	adminPositionName: string
	scientificPositionName: string
	universityFacultyId: number
	universityFacultyShortName: string
	universityFacultyFullName: string
	universityFacultyChairId: number
	universityFacultyChairShortName: string
	universityFacultyChairFullName: string
	positionPluralityName: string
	staffRate: number
	personFio: string
	personBirthday: string
	personCountry: string
	personSex: string
	personId: number
	personCode: string
	personInfo: string
	dateRecruit: string | null
	dateFire: string | null
	startDate: string | null
	stageTypeId: number | null
	stageTypeName: string | null
	stage: number | null
	isStageSolid: boolean | null
	positionPlace: string | null
	coursesInfo: string | null
	profession: string | null
	dignityIdsStr: string | null
	dignityIds: number[]
	dignityNames: string | null
	skillId: number | null
	skillName: string | null
	rang: string | null
	educationInfo: string | null
	academicTitleAndDegree: string | null
	infoScience: string | null
	infoIndicator: string | null
	isActive: number
	dateLastChange: string | null
	personLastName: string
	personFirstName: string
	personMiddleName: string | null
}

/** Запис історії картки: POST /api/studentEducations/history/list */
interface EdboStudentHistoryRecord {
	educationId: number
	educationHistoryId: number
	isBlocked: boolean | null
	historyTypeId: number
	personEducationHistoryTypeName: string | null
	dateBegin: string | null
	dateEnd: string | null
	educationFormName: string | null
	personEducationPaymentTypeName: string | null
	specialityName: string | null
	studyProgramName: string | null
	cancelEducationTypeId: number | null
	expelEducationTypeName: string | null
	academicLeaveTypeId: number | null
	academicLeaveTypeName: string | null
	description: string | null
	reinstatementReason: string | null
	modifyDate: string | null
}

// ── Параметри запитів ─────────────────────────────────────────────

interface EdboStudentListParams {
	universityId: number
	qualificationGroupId?: number
	historyFilterId: number
	/** Додатковий фільтр: код картки */
	educationId?: number
	pageNo: number
	pageSize: number
}

interface EdboStaffListParams {
	universityId: number
	activeId: number
	pageNo: number
	pageSize: number
}

// ── Тип відповіді ЄДЕБО API: інформація про заклад (university/get) ─

/** Підмножина полів UniversityInfo, що зберігаються в окремих колонках. */
interface EdboUniversityInfo {
	universityId: number
	code: string | null
	name: string | null
	shortName: string | null
	nameEn: string | null
	shortNameEn: string | null
	// Жива відповідь ЄДЕБО віддає `edrpo` / `universityType`
	// (документований приклад показує `edrpou`/`universityTypeName`) — читаємо обидва.
	edrpo?: string | null
	edrpou?: string | null
	registrationDate: string | null
	universityType?: string | null
	universityTypeName?: string | null
	educationType: string | null
	juristicalType: string | null
	finansingType: string | null
	governanceType: string | null
	universityOrgPravFormName: string | null
	riskRank: string | null
	isClosed: boolean
	closeStatusTypeName: string | null
	closeReason: string | null
	closeDate: string | null
	isMilitaryChair: boolean
	postIndex: string | null
	katottgFullName: string | null
	streetTypeName: string | null
	addressFull: string | null
	houseNumber: string | null
	postIndexLegal: string | null
	katottgFullNameU: string | null
	streetTypeNameL: string | null
	addressFullL: string | null
	houseNumberL: string | null
	phoneNumber: string | null
	email: string | null
	webSite: string | null
	rectorFullName: string | null
	bossLastName: string | null
	bossFirstName: string | null
	bossMiddleName: string | null
	rectorFullNameGenCase: string | null
	rectorPosition: string | null
	rectorPhone: string | null
	rectorEmail: string | null
	rectorWorkDateStart: string | null
	rectorWorkDateFinish: string | null
}

// ── Результат синхронізації ───────────────────────────────────────

export interface SyncResult {
	created: number
	updated: number
	/** Пропущено: modifyDate не змінився з часу останнього sync */
	skipped: number
	total: number
}

export interface StudentSyncResult extends SyncResult {
	/** Карток, що вибули з контингенту (відрахування/випуск), стан яких оновлено */
	departed: number
}

export interface UniversitySyncResult {
	universityId: number
	name: string | null
	syncedAt: string
}

// ── Константи пагінації ───────────────────────────────────────────

/** Фіксований розмір сторінки для /api/studentEducations/list */
const STUDENT_PAGE_SIZE = 1000

/**
 * Скільки карток без історії статусів дочитувати за один sync (1 HTTP-запит
 * на картку). Перший прохід по всьому контингенту розтягується на кілька ночей.
 */
const STATUS_HISTORY_BACKFILL_LIMIT = 200

/** Освітній ступінь контингенту коледжу: 9 = фаховий молодший бакалавр */
const STUDENT_QUALIFICATION_GROUP_ID = 9

/** Розмір сторінки для /api/university/staff/list */
const STAFF_PAGE_SIZE = 100

/**
 * Overlap-вікно в мілісекундах, що віднімається від lastSyncDate при порівнянні.
 * Компенсує можливу різницю годинників між нашим сервером і ЄДЕБО,
 * затримки запису на стороні ЄДЕБО і граничні випадки при точному збігу часу.
 */
const SYNC_OVERLAP_MS = 10 * 60 * 1000 // 10 хвилин

// ── Сервіс ────────────────────────────────────────────────────────

@Injectable()
export class EdboSyncService {
	private readonly logger = new Logger(EdboSyncService.name)
	private readonly universityId: number

	public constructor(
		private readonly prisma: PrismaService,
		private readonly edboService: EdboService,
		private readonly configService: ConfigService,
		private readonly groupsService: GroupsService,
		private readonly syncStateService: SyncStateService,
		private readonly teacherSlugService: TeacherSlugService
	) {
		this.universityId = Number(
			this.configService.getOrThrow<string>('EDEBO_CODE')
		)
	}

	// ── Cron ─────────────────────────────────────────────────────────

	@Cron(CronExpression.EVERY_DAY_AT_2AM)
	public async scheduledSync(): Promise<void> {
		this.logger.log('Scheduled ЄДЕБО sync started')

		const [students, staff, docs] = await Promise.allSettled([
			this.syncStudents(),
			this.syncStaff(),
			this.syncStudentDocuments()
		])

		if (students.status === 'fulfilled') {
			const r = students.value
			this.logger.log(
				`Students: created=${r.created} updated=${r.updated} skipped=${r.skipped} total=${r.total} departed=${r.departed}`
			)
		} else {
			this.logger.error('Students sync failed', students.reason)
		}

		if (staff.status === 'fulfilled') {
			const r = staff.value
			this.logger.log(
				`Staff: created=${r.created} updated=${r.updated} skipped=${r.skipped} total=${r.total}`
			)
		} else {
			this.logger.error('Staff sync failed', staff.reason)
		}

		if (docs.status === 'fulfilled') {
			this.logger.log(`Documents: synced=${docs.value}`)
		} else {
			this.logger.error('Documents sync failed', docs.reason)
		}
	}

	/**
	 * Щотижнева синхронізація інформації про заклад освіти (POST /api/university/get).
	 * Запускається щопонеділка о 03:00 (окремо від щоденної о 02:00).
	 */
	@Cron('0 3 * * 1', { name: 'university-weekly-sync' })
	public async scheduledUniversitySync(): Promise<void> {
		this.logger.log('Scheduled weekly university sync started')
		try {
			const r = await this.syncUniversity()
			this.logger.log(
				`University weekly sync done: ${r.name ?? r.universityId}`
			)
		} catch (error) {
			this.logger.error('University weekly sync failed', error)
		}
	}

	// ── Публічні методи синхронізації ────────────────────────────────

	/**
	 * Синхронізує інформацію про заклад освіти з ЄДЕБО (POST /api/university/get).
	 *
	 * Один запис University (universityId = EDEBO_CODE) upsert-иться. Корисні поля
	 * винесено в окремі колонки, повна відповідь зберігається в `raw`.
	 */
	/** Повертає збережену інформацію про заклад (без важкого поля `raw`). */
	public getUniversity() {
		return this.prisma.university.findFirst({ omit: { raw: true } })
	}

	public async syncUniversity(): Promise<UniversitySyncResult> {
		this.logger.log('Syncing university info from ЄДЕБО...')

		const syncStartedAt = new Date()

		const info = await this.edboService.post<EdboUniversityInfo>(
			'/api/university/get',
			{ universityId: this.universityId }
		)
		if (!info) {
			throw new Error('ЄДЕБО не повернув інформацію про заклад')
		}

		const data = this.mapUniversityData(info)
		const saved = await this.prisma.university.upsert({
			where: { universityId: this.universityId },
			create: data,
			update: data,
			select: { name: true, syncedAt: true }
		})

		await this.syncStateService.setDate(SYNC_KEYS.UNIVERSITY, syncStartedAt)

		this.logger.log(
			`University sync done: ${saved.name ?? this.universityId}`
		)
		return {
			universityId: this.universityId,
			name: saved.name,
			syncedAt: saved.syncedAt.toISOString()
		}
	}

	/**
	 * Синхронізує студентів з ЄДЕБО з підтримкою інкрементального оновлення.
	 *
	 * Контингент — картки зі статусами «навчаються» (`historyFilterId` 1) і
	 * «призупинено» (2: академ./декретна відпустка). Картки, що вибули
	 * (відраховані — 110, завершили — 100/101), у цих фільтрах уже не
	 * повертаються, тому після основного проходу виконується звірка вибулих
	 * (див. `reconcileDepartedStudents`).
	 *
	 * Інкрементальна логіка:
	 * - Читає `students_last_sync_at` з таблиці sync_state
	 * - Записи, у яких `modifyDate <= (lastSyncDate - 10хв)`, оновлюються без
	 *   виклику `getPersonDocumentsSync()`
	 * - `students_last_sync_at` оновлюється лише після повністю успішного завершення
	 * - При помилці дата не оновлюється — наступний запуск повторить обробку
	 *
	 * HTTP-навантаження: сторінки двох фільтрів (зазвичай по одній) + по
	 * одному запиту на кожну картку, що вибула з контингенту з часу
	 * попереднього sync. Після звірки картка отримує фінальний статус і більше
	 * не запитується.
	 *
	 * @param fromDate — опціональний ручний override дати (для адмін-панелі)
	 */
	public async syncStudents(fromDate?: string): Promise<StudentSyncResult> {
		this.logger.log('Syncing students from ЄДЕБО...')

		// Зберігаємо час початку обробки — це буде нова lastSyncDate після успіху
		const syncStartedAt = new Date()
		const thresholdDate = this.resolveThreshold(
			fromDate ?? null,
			await this.syncStateService.getDate(SYNC_KEYS.STUDENTS)
		)

		const result: StudentSyncResult = {
			created: 0,
			updated: 0,
			skipped: 0,
			total: 0,
			departed: 0
		}
		const seenEducationIds = new Set<number>()

		for (const historyFilterId of [
			EDBO_HISTORY_FILTER.STUDYING,
			EDBO_HISTORY_FILTER.SUSPENDED
		]) {
			let pageNo = 0
			while (true) {
				const records = await this.edboService.post<
					EdboStudentRecord[]
				>('/api/studentEducations/list', {
					universityId: this.universityId,
					qualificationGroupId: STUDENT_QUALIFICATION_GROUP_ID,
					historyFilterId,
					pageNo,
					pageSize: STUDENT_PAGE_SIZE
				} satisfies EdboStudentListParams)

				if (!records?.length) break

				for (const record of records) {
					seenEducationIds.add(record.educationId)
					await this.upsertStudentRecord(
						record,
						thresholdDate,
						result
					)
				}

				result.total += records.length

				if (records.length < STUDENT_PAGE_SIZE) break
				pageNo++
			}
		}

		result.departed = await this.reconcileDepartedStudents(seenEducationIds)
		const historyBackfilled = await this.backfillStatusHistory()
		if (historyBackfilled > 0) {
			this.logger.log(
				`Status history backfilled for ${historyBackfilled} students`
			)
		}

		this.logger.log(
			`Students sync done: total=${result.total}, created=${result.created}, updated=${result.updated}, skipped=${result.skipped}, departed=${result.departed}`
		)

		// Синхронізуємо групи на основі оновленого знімку студентів
		const studentsSnapshot = await this.prisma.student.findMany({
			where: { universityId: this.universityId },
			select: {
				id: true,
				educationId: true,
				groupName: true,
				groupId: true,
				corporateEmail: true
			}
		})

		const groupsResult =
			await this.groupsService.syncFromStudents(studentsSnapshot)
		this.logger.log(
			`Groups sync done: total=${groupsResult.total}, new=${groupsResult.created}, moves=${groupsResult.moves}, cohorts=${groupsResult.cohortsCarried}, archived=${groupsResult.archived}, reactivated=${groupsResult.reactivated}`
		)

		// Оновлюємо lastSyncDate тільки після повністю успішного завершення.
		// Використовуємо syncStartedAt, а не "зараз", щоб не пропустити записи,
		// змінені у ЄДЕБО під час тривалої обробки поточного sync.
		await this.syncStateService.setDate(SYNC_KEYS.STUDENTS, syncStartedAt)

		return result
	}

	/**
	 * Записує одну картку контингенту: створює студента або оновлює наявного.
	 *
	 * Core-поля (курс/група/статус) оновлюємо завжди — ЄДЕБО змінює їх (курс за
	 * календарем, випуск/переведення) без зміни modifyDate. Дорогий fetch
	 * документів робимо лише для нових або змінених записів.
	 */
	private async upsertStudentRecord(
		record: EdboStudentRecord,
		thresholdDate: Date | null,
		result: SyncResult
	): Promise<void> {
		const existing = await this.prisma.student.findFirst({
			where: {
				personId: record.personId,
				universityId: this.universityId
			},
			select: { id: true }
		})

		const studentData = this.mapStudentData(record)

		if (
			existing &&
			thresholdDate &&
			record.modifyDate &&
			new Date(record.modifyDate) <= thresholdDate
		) {
			await this.prisma.student.update({
				where: { id: existing.id },
				data: studentData
			})
			result.updated++
			result.skipped++
			return
		}

		const documents = await this.edboService.getPersonDocumentsSync(
			record.personCodeU
		)
		const dataWithDocuments = {
			...studentData,
			...this.extractDocumentFields(documents)
		}

		let studentId: string
		if (existing) {
			await this.prisma.student.update({
				where: { id: existing.id },
				data: dataWithDocuments
			})
			studentId = existing.id
			result.updated++
		} else {
			const created = await this.prisma.student.create({
				data: { ...dataWithDocuments, userId: undefined },
				select: { id: true }
			})
			studentId = created.id
			result.created++
		}

		// Картка нова або змінилась — її історія статусів теж могла змінитись.
		await this.syncStatusHistory(studentId, record.educationId)
	}

	/**
	 * Перечитує історію статусів картки з ЄДЕБО (1 HTTP-запит) і дзеркалить
	 * її в `StudentEducationStatus`: upsert за `educationHistoryId`, записи,
	 * яких у ЄДЕБО вже немає (видалені помилкові статуси), прибираються.
	 *
	 * Помилка не валить sync студентів: історія — допоміжні дані, а
	 * `statusHistorySyncedAt` лишається старим, тож картку буде дочитано пізніше.
	 */
	private async syncStatusHistory(
		studentId: string,
		educationId: number
	): Promise<boolean> {
		let records: EdboStudentHistoryRecord[]
		try {
			records =
				(await this.edboService.post<EdboStudentHistoryRecord[]>(
					'/api/studentEducations/history/list',
					{ educationId }
				)) ?? []
		} catch (error) {
			this.logger.warn(
				`Історію статусів картки ${educationId} не отримано: ${error instanceof Error ? error.message : String(error)}`
			)
			return false
		}

		const toDate = (v: string | null | undefined): Date | null =>
			v ? new Date(v) : null

		await this.prisma.$transaction([
			this.prisma.studentEducationStatus.deleteMany({
				where: {
					studentId,
					educationHistoryId: {
						notIn: records.map(r => r.educationHistoryId)
					}
				}
			}),
			...records.map(r => {
				const data = {
					studentId,
					historyTypeId: r.historyTypeId,
					historyTypeName: r.personEducationHistoryTypeName ?? null,
					dateBegin: toDate(r.dateBegin),
					dateEnd: toDate(r.dateEnd),
					isBlocked: r.isBlocked ?? false,
					educationFormName: r.educationFormName ?? null,
					paymentTypeName: r.personEducationPaymentTypeName ?? null,
					specialityName: r.specialityName ?? null,
					studyProgramName: r.studyProgramName ?? null,
					cancelEducationTypeId: r.cancelEducationTypeId ?? null,
					expelEducationTypeName: r.expelEducationTypeName ?? null,
					academicLeaveTypeId: r.academicLeaveTypeId ?? null,
					academicLeaveTypeName: r.academicLeaveTypeName ?? null,
					description: r.description ?? null,
					reinstatementReason: r.reinstatementReason ?? null,
					modifyDate: toDate(r.modifyDate)
				}
				return this.prisma.studentEducationStatus.upsert({
					where: { educationHistoryId: r.educationHistoryId },
					create: {
						educationHistoryId: r.educationHistoryId,
						...data
					},
					update: data
				})
			}),
			this.prisma.student.update({
				where: { id: studentId },
				data: { statusHistorySyncedAt: new Date() }
			})
		])
		return true
	}

	/**
	 * Дочитує історію статусів карток, для яких її ще не отримано (перший
	 * запуск після появи таблиці, нові поля). Обмежено
	 * `STATUS_HISTORY_BACKFILL_LIMIT` запитами за sync.
	 */
	private async backfillStatusHistory(): Promise<number> {
		const pending = await this.prisma.student.findMany({
			where: {
				universityId: this.universityId,
				statusHistorySyncedAt: null
			},
			select: { id: true, educationId: true },
			orderBy: { createdAt: 'asc' },
			take: STATUS_HISTORY_BACKFILL_LIMIT
		})
		let synced = 0
		for (const s of pending) {
			if (await this.syncStatusHistory(s.id, s.educationId)) synced++
		}
		return synced
	}

	/**
	 * Звірка вибулих: локальні студенти, яких ще не позначено вибулими, але
	 * яких не повернув жоден фільтр контингенту, — відраховані, завершили
	 * навчання або їхню картку перенесено. Для кожного запитуємо актуальну
	 * картку за `educationId` без фільтра статусу і записуємо її стан: статус
	 * (`historyTypeId`, дата набуття — `dateBegin`), причину відрахування,
	 * дату закінчення навчання.
	 *
	 * Без цього кроку вибулі назавжди лишались зі статусом «навчається» і
	 * рахувались у групах, журналах і когортах.
	 *
	 * @returns кількість карток, стан яких оновлено
	 */
	private async reconcileDepartedStudents(
		seenEducationIds: ReadonlySet<number>
	): Promise<number> {
		// Порожня відповідь обох фільтрів — найімовірніше збій ЄДЕБО, а не
		// відрахування всього закладу. Не робимо сотні зайвих запитів.
		if (seenEducationIds.size === 0) {
			this.logger.warn(
				'ЄДЕБО не повернув жодної картки контингенту — звірку вибулих пропущено'
			)
			return 0
		}

		const candidates = await this.prisma.student.findMany({
			where: {
				universityId: this.universityId,
				historyTypeId: { notIn: [...EDBO_LEFT_STATUSES] },
				educationId: { notIn: [...seenEducationIds] }
			},
			select: {
				id: true,
				educationId: true,
				personFIO: true,
				qualificationGroupId: true
			}
		})

		let updated = 0
		for (const student of candidates) {
			const [record] =
				(await this.edboService.post<EdboStudentRecord[]>(
					'/api/studentEducations/list',
					{
						universityId: this.universityId,
						qualificationGroupId:
							student.qualificationGroupId ??
							STUDENT_QUALIFICATION_GROUP_ID,
						historyFilterId: EDBO_HISTORY_FILTER.ANY,
						educationId: student.educationId,
						pageNo: 0,
						pageSize: 1
					} satisfies EdboStudentListParams
				)) ?? []

			if (!record) {
				this.logger.warn(
					`Картку ${student.educationId} (${student.personFIO}) не знайдено в ЄДЕБО — стан не змінено`
				)
				continue
			}

			await this.prisma.student.update({
				where: { id: student.id },
				data: this.mapStudentData(record)
			})
			await this.syncStatusHistory(student.id, record.educationId)
			updated++

			if (!hasLeftEducation(record.historyTypeId)) {
				// Напр. змінився освітній рівень — картка поза фільтром sync.
				this.logger.warn(
					`Картка ${student.educationId} поза контингентом зі статусом ${record.historyTypeId} (${record.personEducationHistoryTypeName})`
				)
			}
		}
		return updated
	}

	/**
	 * Синхронізує викладачів (staff) з ЄДЕБО з підтримкою інкрементального оновлення.
	 *
	 * Інкрементальна логіка аналогічна syncStudents, але використовує
	 * `dateLastChange` замість `modifyDate` та ключ `staff_last_sync_at`.
	 *
	 * @param fromDate — опціональний ручний override дати (для адмін-панелі)
	 */
	public async syncStaff(fromDate?: string): Promise<SyncResult> {
		this.logger.log('Syncing staff from ЄДЕБО...')

		const syncStartedAt = new Date()
		const thresholdDate = this.resolveThreshold(
			fromDate ?? null,
			await this.syncStateService.getDate(SYNC_KEYS.STAFF)
		)

		const result: SyncResult = {
			created: 0,
			updated: 0,
			skipped: 0,
			total: 0
		}
		let pageNo = 0

		while (true) {
			const records = await this.edboService.post<EdboStaffRecord[]>(
				'/api/university/staff/list',
				{
					universityId: this.universityId,
					activeId: 1, // 1 = лише працюючі
					pageNo,
					pageSize: STAFF_PAGE_SIZE
				} satisfies EdboStaffListParams
			)

			if (!records?.length) break

			for (const record of records) {
				// ── Інкрементальний skip ───────────────────────────────────
				if (thresholdDate && record.dateLastChange) {
					if (new Date(record.dateLastChange) <= thresholdDate) {
						// Незмінна картка: лише одноразово дописуємо ставку ЄДЕБО
						// тим, кому її ще не переносили (без зайвих запитів до ЄДЕБО).
						if (await this.backfillEdboStaffRate(record)) {
							result.updated++
						} else {
							result.skipped++
						}
						continue
					}
				}

				const existing = await this.prisma.teacher.findFirst({
					where: { staffId: record.staffId }
				})

				let teacherId: string

				if (existing) {
					await this.prisma.teacher.update({
						where: { id: existing.id },
						data: this.mapStaffData(record)
					})
					teacherId = existing.id
					result.updated++
				} else {
					// Нова картка стартує зі ставки ЄДЕБО; далі ставку веде коледж.
					const edboRate = this.mapStaffRate(record.staffRate)
					const created = await this.prisma.teacher.create({
						data: {
							...this.mapStaffData(record),
							...(edboRate !== null && { rate: edboRate })
						}
					})
					teacherId = created.id
					result.created++
				}

				// Синхронізуємо записи підвищення кваліфікації з coursesInfo
				await this.syncQualificationUpgrades(
					teacherId,
					record.coursesInfo
				)
			}

			result.total += records.length

			if (records.length < STAFF_PAGE_SIZE) break
			pageNo++
		}

		this.logger.log(
			`Staff sync done: total=${result.total}, created=${result.created}, updated=${result.updated}, skipped=${result.skipped}`
		)

		await this.syncStateService.setDate(SYNC_KEYS.STAFF, syncStartedAt)

		// Нові викладачі й зміни ПІБ → адреси публічних профілів. Збій тут не
		// має валити синк: дані вже збережено, slug доберуться наступного разу.
		await this.teacherSlugService
			.assignSlugs()
			.catch((error: unknown) =>
				this.logger.error(
					`Slug викладачів не оновлено: ${String(error)}`
				)
			)

		return result
	}

	/**
	 * Синхронізує документи студентів, що не мають їх у БД.
	 * Обробляє до 100 студентів за один запуск, щоб не перевантажувати ЄДЕБО API.
	 */
	public async syncStudentDocuments(): Promise<number> {
		this.logger.log('Syncing student documents from ЄДЕБО...')

		const allStudents = await this.prisma.student.findMany({
			select: {
				id: true,
				personCodeU: true,
				rnokpp: true,
				passportSeries: true,
				passportNumbers: true,
				studentTicketSeries: true,
				studentTicketNumbers: true
			},
			take: 100 // Обмежуємо до 100 за раз щоб не перевантажувати API
		})

		// Фільтруємо студентів без документів (всі поля null/empty)
		const studentsWithoutDocs = allStudents.filter(
			s =>
				!s.rnokpp &&
				!s.passportSeries &&
				!s.passportNumbers &&
				!s.studentTicketSeries &&
				!s.studentTicketNumbers
		)

		if (studentsWithoutDocs.length === 0) {
			this.logger.log('No students without documents found')
			return 0
		}

		this.logger.log(
			`Found ${studentsWithoutDocs.length} students without documents`
		)

		let synced = 0

		for (const student of studentsWithoutDocs) {
			try {
				const documents = await this.edboService.getPersonDocumentsSync(
					student.personCodeU
				)

				if (documents && documents.length > 0) {
					const documentData = this.extractDocumentFields(documents)

					if (
						documentData.rnokpp ||
						documentData.passportSeries ||
						documentData.passportNumbers ||
						documentData.studentTicketSeries ||
						documentData.studentTicketNumbers
					) {
						await this.prisma.student.update({
							where: { id: student.id },
							data: documentData
						})
						synced++
					}
				}
			} catch (error) {
				this.logger.warn(
					`Failed to sync documents for student ${student.id}:`,
					error
				)
			}
		}

		this.logger.log(
			`Student documents sync done: ${synced}/${studentsWithoutDocs.length}`
		)
		return synced
	}

	// ── Синхронізація освітніх програм ──────────────────────────────

	/** Розмір сторінки для universityStudyPrograms/list */
	private static readonly STUDY_PROGRAM_PAGE_SIZE = 100

	/**
	 * Синхронізує освітні програми з ЄДЕБО до локальної БД.
	 *
	 * Логіка:
	 * - Запитує `POST /api/universityStudyPrograms/list` з universityId з EDEBO_CODE
	 * - Для кожного запису визначає або створює відповідну локальну Specialty
	 *   (за edeboSpecialityId → за назвою → новий запис)
	 * - Upsert EducationalProgram за стабільним ЄДЕБО-ключем universityStudyProgramId
	 * - Помічає syncedAt після кожного запису
	 */
	public async syncStudyPrograms(): Promise<SyncResult> {
		this.logger.log('Syncing study programs (ОПП) from ЄДЕБО...')

		const result: SyncResult = {
			created: 0,
			updated: 0,
			skipped: 0,
			total: 0
		}
		let pageNo = 0

		while (true) {
			const records = await this.edboService.post<
				EdboStudyProgramRecord[]
			>('/api/universityStudyPrograms/list', {
				universityId: this.universityId,
				pageNo,
				pageSize: EdboSyncService.STUDY_PROGRAM_PAGE_SIZE
			} satisfies EdboStudyProgramListParams)

			if (!records?.length) break

			for (const record of records) {
				// Resolve or create matching Specialty
				const specialtyId =
					await this.resolveSpecialtyForStudyProgram(record)

				if (!specialtyId) {
					this.logger.warn(
						`Cannot resolve specialty for program ${record.universityStudyProgramId} ` +
							`(specialityId=${record.specialityId}, name="${record.specialityName}") — skipping.`
					)
					result.skipped++
					continue
				}

				const programData = {
					specialtyId,
					name: record.studyProgramName,
					studyProgramNameEn: record.studyProgramNameEn ?? null,
					qualificationName:
						record.qualificationGroupName ??
						record.studyProgramName,
					qualificationLevel: record.qualificationGroupName ?? null,
					qualificationGroupId: record.qualificationGroupId ?? null,
					qualificationGroupName:
						record.qualificationGroupName ?? null,
					universitySpecializationId:
						record.universitySpecializationId ?? null,
					specializationName: record.specializationName ?? null,
					accreditationExistsType:
						record.accreditationExistsType ?? null,
					accreditationExistsTypeName:
						record.accreditationExistsTypeName ?? null,
					edeboDateLastChange: record.dateLastChange
						? new Date(record.dateLastChange)
						: null,
					...mapStudyProgramAccreditation(record),
					isActive: !record.isBlocked,
					syncedAt: new Date()
				}

				const existing =
					await this.prisma.educationalProgram.findUnique({
						where: { edeboId: record.universityStudyProgramId }
					})

				if (existing) {
					await this.prisma.educationalProgram.update({
						where: { id: existing.id },
						data: programData
					})
					result.updated++
				} else {
					await this.prisma.educationalProgram.create({
						data: {
							...programData,
							edeboId: record.universityStudyProgramId
						}
					})
					result.created++
				}
			}

			result.total += records.length
			if (records.length < EdboSyncService.STUDY_PROGRAM_PAGE_SIZE) break
			pageNo++
		}

		this.logger.log(
			`Study programs sync done: total=${result.total}, created=${result.created}, ` +
				`updated=${result.updated}, skipped=${result.skipped}`
		)

		return result
	}

	/**
	 * Розбирає `specialityName` ЄДЕБО на код і чисту назву.
	 * ЄДЕБО віддає назву з кодом-префіксом: "F3 Комп'ютерні науки",
	 * "122 Комп'ютерні науки", "073 Менеджмент", "G11 Машинобудування".
	 * Код — перший токен (літери+цифри або лише цифри), решта — назва.
	 */
	private parseSpecialtyCode(specialityName: string): {
		code: string | null
		name: string
	} {
		const trimmed = specialityName.trim()
		const match = trimmed.match(/^([A-Za-zА-Яа-я]{0,2}\d+)\s+(.+)$/)
		if (match) {
			return { code: match[1].toUpperCase(), name: match[2].trim() }
		}
		return { code: null, name: trimmed }
	}

	/**
	 * Підбирає унікальний код спеціальності.
	 * Перше входження отримує чистий код ("122"), наступні колізії (інші
	 * specialityId з тим самим кодом, напр. legacy-редакції) — суфікс "122/2".
	 */
	private async buildUniqueSpecialtyCode(
		desiredCode: string,
		excludeId?: string
	): Promise<string> {
		let candidate = desiredCode
		let n = 1

		while (true) {
			const clash = await this.prisma.specialty.findFirst({
				where: {
					code: candidate,
					...(excludeId ? { NOT: { id: excludeId } } : {})
				},
				select: { id: true }
			})
			if (!clash) return candidate
			n += 1
			candidate = `${desiredCode}/${n}`
		}
	}

	/**
	 * Знаходить або створює запис Specialty для освітньої програми з ЄДЕБО.
	 *
	 * Пріоритети:
	 * 1. Точний збіг за edeboSpecialityId (+ самовиправлення коду EDEBO-* → реальний)
	 * 2. Точний збіг за реальним кодом (F3, 122, 073 …)
	 * 3. Точний збіг за чистою назвою (case-insensitive)
	 * 4. Створення нового запису з реальним кодом
	 * 5. null — якщо немає достатньо даних для ідентифікації
	 */
	private async resolveSpecialtyForStudyProgram(
		record: EdboStudyProgramRecord
	): Promise<string | null> {
		const { specialityId, specialityName } = record
		const parsed = specialityName
			? this.parseSpecialtyCode(specialityName)
			: null

		// 1. За ЄДЕБО-id (найнадійніший ключ)
		if (specialityId !== null && specialityId !== undefined) {
			const byEdeboId = await this.prisma.specialty.findFirst({
				where: { edeboSpecialityId: specialityId }
			})
			if (
				byEdeboId &&
				!isSpecialtyCodeCompatible(byEdeboId.code, parsed?.code ?? null)
			) {
				// edeboSpecialityId колись присвоєно хибно — збігом лише за назвою
				// (122 і F3 обидві «Комп'ютерні науки»). Скидаємо і шукаємо за кодом.
				this.logger.warn(
					`Specialty ${byEdeboId.code} had edeboSpecialityId=${specialityId} of ` +
						`"${specialityName}" — mapping reset.`
				)
				await this.prisma.specialty.update({
					where: { id: byEdeboId.id },
					data: { edeboSpecialityId: null }
				})
			} else if (byEdeboId) {
				// Самовиправлення: замінюємо плейсхолдер EDEBO-* на реальний код.
				if (parsed?.code && byEdeboId.code.startsWith('EDEBO-')) {
					const code = await this.buildUniqueSpecialtyCode(
						parsed.code,
						byEdeboId.id
					)
					await this.prisma.specialty.update({
						where: { id: byEdeboId.id },
						data: { code, name: parsed.name }
					})
				}
				return byEdeboId.id
			}
		}

		// 2. За реальним кодом
		if (parsed?.code) {
			const byCode = await this.prisma.specialty.findFirst({
				where: { code: parsed.code }
			})
			if (byCode) {
				if (
					specialityId !== null &&
					specialityId !== undefined &&
					!byCode.edeboSpecialityId
				) {
					await this.prisma.specialty.update({
						where: { id: byCode.id },
						data: { edeboSpecialityId: specialityId }
					})
				}
				return byCode.id
			}
		}

		// 3. За чистою назвою (для вже засіяних спеціальностей) — лише за сумісного
		// коду: «122 Комп'ютерні науки» не повинна потрапити в засіяну F3.
		if (parsed?.name) {
			const byName = await this.prisma.specialty.findFirst({
				where: { name: { equals: parsed.name, mode: 'insensitive' } }
			})
			if (byName && isSpecialtyCodeCompatible(byName.code, parsed.code)) {
				if (
					specialityId !== null &&
					specialityId !== undefined &&
					!byName.edeboSpecialityId
				) {
					await this.prisma.specialty.update({
						where: { id: byName.id },
						data: { edeboSpecialityId: specialityId }
					})
				}
				return byName.id
			}
		}

		// 4. Створюємо новий запис
		if (specialityId !== null && specialityId !== undefined && parsed) {
			const desired = parsed.code ?? `EDEBO-${specialityId}`
			const code = await this.buildUniqueSpecialtyCode(desired)
			const created = await this.prisma.specialty.create({
				data: {
					code,
					name: parsed.name,
					edeboSpecialityId: specialityId,
					isActive: true
				}
			})
			return created.id
		}

		return null
	}

	// ── Маппінг ───────────────────────────────────────────────────────

	private extractDocumentFields(documents: EdboPersonDocument[]): {
		rnokpp?: string
		passportSeries?: string
		passportNumbers?: string
		studentTicketSeries?: string
		studentTicketNumbers?: string
	} {
		const result: {
			rnokpp?: string
			passportSeries?: string
			passportNumbers?: string
			studentTicketSeries?: string
			studentTicketNumbers?: string
		} = {}

		for (const doc of documents) {
			// 5 = РНОКПП
			if (doc.idPersonDocumentType === 5 && doc.documentNumbers) {
				result.rnokpp = doc.documentNumbers
			}

			// 16 = Студентський квиток
			if (doc.idPersonDocumentType === 16) {
				if (doc.documentSeries)
					result.studentTicketSeries = doc.documentSeries
				if (doc.documentNumbers)
					result.studentTicketNumbers = doc.documentNumbers
			}

			// 36 = Паспорт громадянина України
			if (doc.idPersonDocumentType === 36) {
				if (doc.documentSeries)
					result.passportSeries = doc.documentSeries
				if (doc.documentNumbers)
					result.passportNumbers = doc.documentNumbers
			}
		}

		return result
	}

	private mapStudentData(r: EdboStudentRecord) {
		return {
			personId: r.personId,
			universityId: this.universityId,
			educationId: r.educationId,
			personCodeU: r.personCodeU,
			personNameEn: r.personNameEn || null,
			educationHistoryActualId: r.educationHistoryActualId,
			dateBegin: r.dateBegin ? new Date(r.dateBegin) : null,
			dateEnd: r.dateEnd ? new Date(r.dateEnd) : null,
			historyTypeId: r.historyTypeId,
			historyTypeName: r.personEducationHistoryTypeName ?? null,
			personFIO: r.personFIO,
			birthday: r.birthday ? new Date(r.birthday) : null,
			personSexName: r.personSexName,
			licenseYear: r.licenseYear,
			educationDateBegin: r.educationDateBegin
				? new Date(r.educationDateBegin)
				: null,
			educationDateEnd: r.educationDateEnd
				? new Date(r.educationDateEnd)
				: null,
			facultyName: r.facultyName,
			qualificationGroupId: r.qualificationGroupId,
			qualificationGroupName: r.qualificationGroupName,
			educationFormId: r.educationFormId,
			educationFormName: r.educationFormName,
			personEducationPaymentTypeName:
				r.personEducationPaymentTypeName ??
				r.PersonEducationPaymentTypeName ??
				null,
			isDualForm: r.isDualForm,
			isSecondHigher: r.isSecondHigher,
			isShortTerm: r.isShortTerm,
			fullSpecialityName: r.fullSpecialityName,
			universityStudyProgramId: r.universityStudyProgramId,
			studyProgramName: r.studyProgramName,
			professionInfo: r.professionInfo,
			baseQualificationName: r.baseQualificationName ?? null,
			specializationName: r.specializationName ?? null,
			eduProgramChooseDate: r.eduProgramChooseDate
				? new Date(r.eduProgramChooseDate)
				: null,
			isLegalEntityPayment: r.isLegalEntityPayment ?? null,
			budgetYear: r.budgetYear ?? null,
			enrollInfo: r.enrollInfo ?? null,
			orderOfEnrollmentId: r.orderOfEnrollmentId ?? null,
			sourceTypeName: r.sourceTypeName ?? null,
			courseId: r.courseId,
			courseName: r.courseName,
			groupName: r.groupName,
			// `?? null`: після поновлення/виходу з академвідпустки ЄДЕБО може не
			// віддати поле зовсім — undefined лишив би в БД стару причину.
			expelEducationTypeName: r.expelEducationTypeName ?? null,
			academicLeaveTypeName: r.academicLeaveTypeName ?? null,
			modifyDate: r.modifyDate ? new Date(r.modifyDate) : null,
			foreignTypeId: r.foreignTypeId,
			foreignTypeName: r.foreignTypeName,
			budgetTransferCategoryId: r.budgetTransferCategoryId,
			budgetTransferCategoryName: r.budgetTransferCategoryName,
			isForPhdRenewal: r.isForPhdRenewal
		}
	}

	private mapStaffData(r: EdboStaffRecord) {
		return {
			staffId: r.staffId,
			personId: r.personId,
			personCode: r.personCode ?? null,
			lastName: r.personLastName,
			firstName: r.personFirstName,
			middleName: r.personMiddleName,
			birthday: r.personBirthday ? new Date(r.personBirthday) : null,
			countryName: r.personCountry,
			personSexName: r.personSex,
			isActive: r.isActive === 1,
			positionName: r.positionName,
			positionPluralityName: r.positionPluralityName,
			positionPlace: r.positionPlace,
			universityFacultyId: r.universityFacultyId,
			universityFacultyFullName: r.universityFacultyFullName,
			universityFacultyShortName: r.universityFacultyShortName,
			universityFacultyChairId: r.universityFacultyChairId,
			universityFacultyChairFullName: r.universityFacultyChairFullName,
			universityFacultyChairShortName: r.universityFacultyChairShortName,
			profession: r.profession,
			rang: r.rang,
			// Педагогічні звання: ЄДЕБО віддає поля, раніше не переносились (звання = NULL).
			dignityIdsStr: r.dignityIdsStr,
			dignityNames: r.dignityNames,
			skillId: r.skillId,
			skillName: r.skillName,
			stageTypeId: r.stageTypeId,
			stageTypeName: r.stageTypeName,
			stage: r.stage,
			isStageSolid: r.isStageSolid,
			startDate: r.startDate ? new Date(r.startDate) : null,
			dateRecruit: r.dateRecruit ? new Date(r.dateRecruit) : null,
			dateFire: r.dateFire ? new Date(r.dateFire) : null,
			coursesInfo: r.coursesInfo,
			edboStaffRate: this.mapStaffRate(r.staffRate),
			modifyDate: r.dateLastChange ? new Date(r.dateLastChange) : null
		}
	}

	/** Дописує edboStaffRate картці, де її ще немає; true — якщо дописано. */
	private async backfillEdboStaffRate(
		record: EdboStaffRecord
	): Promise<boolean> {
		const edboStaffRate = this.mapStaffRate(record.staffRate)
		if (edboStaffRate === null) return false
		const { count } = await this.prisma.teacher.updateMany({
			where: { staffId: record.staffId, edboStaffRate: null },
			data: { edboStaffRate }
		})
		return count > 0
	}

	/** staffRate ЄДЕБО → ставка; 0, відсутнє чи поза Decimal(3,2) — null. */
	private mapStaffRate(value: number | null | undefined): number | null {
		if (typeof value !== 'number' || !Number.isFinite(value)) return null
		if (value <= 0 || value >= 10) return null
		return Math.round(value * 100) / 100
	}

	private mapUniversityData(
		r: EdboUniversityInfo
	): Prisma.UniversityCreateInput {
		const street = (
			type: string | null,
			name: string | null
		): string | null => {
			const v = [type, name].filter(Boolean).join(' ').trim()
			return v.length > 0 ? v : null
		}

		return {
			universityId: r.universityId,
			code: r.code ?? null,
			name: r.name ?? null,
			shortName: r.shortName ?? null,
			nameEn: r.nameEn ?? null,
			shortNameEn: r.shortNameEn ?? null,
			edrpou: r.edrpo ?? r.edrpou ?? null,
			registrationDate: r.registrationDate
				? new Date(r.registrationDate)
				: null,
			universityTypeName:
				r.universityType ?? r.universityTypeName ?? null,
			educationType: r.educationType ?? null,
			juristicalType: r.juristicalType ?? null,
			finansingType: r.finansingType ?? null,
			governanceType: r.governanceType ?? null,
			orgPravForm: r.universityOrgPravFormName ?? null,
			riskRank: r.riskRank ?? null,
			isClosed: r.isClosed ?? false,
			closeStatusTypeName: r.closeStatusTypeName ?? null,
			closeReason: r.closeReason ?? null,
			closeDate: r.closeDate ? new Date(r.closeDate) : null,
			isMilitaryChair: r.isMilitaryChair ?? false,
			postIndex: r.postIndex ?? null,
			katottgFullName: r.katottgFullName ?? null,
			addressStreet: street(r.streetTypeName, r.addressFull),
			houseNumber: r.houseNumber ?? null,
			postIndexLegal: r.postIndexLegal ?? null,
			katottgFullNameU: r.katottgFullNameU ?? null,
			addressStreetLegal: street(r.streetTypeNameL, r.addressFullL),
			houseNumberLegal: r.houseNumberL ?? null,
			phoneNumber: r.phoneNumber ?? null,
			email: r.email ?? null,
			webSite: r.webSite ?? null,
			rectorFullName: r.rectorFullName ?? null,
			rectorLastName: r.bossLastName ?? null,
			rectorFirstName: r.bossFirstName ?? null,
			rectorMiddleName: r.bossMiddleName ?? null,
			rectorFullNameGenCase: r.rectorFullNameGenCase ?? null,
			rectorPosition: r.rectorPosition ?? null,
			rectorPhone: r.rectorPhone ?? null,
			rectorEmail: r.rectorEmail ?? null,
			raw: r as unknown as Prisma.InputJsonValue,
			syncedAt: new Date()
		}
	}

	// ── Підвищення кваліфікації ───────────────────────────────────────

	/**
	 * Замінює EDEBO_PARSED записи підвищення кваліфікації для викладача.
	 * MANUAL-записи не чіпаємо. Рядки, дописані в ЄДЕБО з MyKPEFK
	 * (MANUAL + edboPushedAt), вирізаємо з тексту до парсингу — вони вже є
	 * структурованим записом і не мають продублюватися.
	 */
	private async syncQualificationUpgrades(
		teacherId: string,
		coursesInfo: string | null
	): Promise<void> {
		const pushed = await this.prisma.teacherQualificationUpgrade.findMany({
			where: { teacherId, source: 'MANUAL', edboPushedAt: { not: null } }
		})
		const parsed = parseCoursesInfo(
			stripCoursesInfoLines(
				coursesInfo,
				pushed.map(u =>
					formatQualificationUpgradeLine({
						...u,
						ectsCredits:
							u.ectsCredits !== null
								? u.ectsCredits.toNumber()
								: null
					})
				)
			)
		)

		// Посилання з профілю мають пережити перестворення записів.
		const urlOf = buildUpgradeUrlLookup(
			await this.prisma.teacherQualificationUpgrade.findMany({
				where: {
					teacherId,
					source: 'EDEBO_PARSED',
					url: { not: null }
				},
				select: {
					rawText: true,
					courseName: true,
					endDate: true,
					url: true
				}
			})
		)

		// Видаляємо старі авто-розпарсені записи
		await this.prisma.teacherQualificationUpgrade.deleteMany({
			where: { teacherId, source: 'EDEBO_PARSED' }
		})

		if (parsed.length === 0) return

		await this.prisma.teacherQualificationUpgrade.createMany({
			data: parsed.map(p => ({
				teacherId,
				source: 'EDEBO_PARSED' as const,
				rawText: p.rawText,
				courseName: p.courseName,
				organizationName: p.organizationName,
				startDate: p.startDate,
				endDate: p.endDate,
				hours: p.hours,
				certificateNumber: p.certificateNumber,
				documentType: p.documentType,
				ectsCredits: p.ectsCredits,
				url: urlOf(p)
			}))
		})
	}

	// ── Утиліти ───────────────────────────────────────────────────────

	/**
	 * Обчислює поріг для інкрементального skip.
	 *
	 * Пріоритети:
	 * 1. Якщо передано ручний `fromDate` — використовуємо його без overlap
	 *    (адмін свідомо задає діапазон)
	 * 2. Якщо є збережений `lastSyncDate` — віднімаємо SYNC_OVERLAP_MS для надійності
	 * 3. Якщо sync запускається вперше — повертаємо null (обробляємо всі записи)
	 */
	private resolveThreshold(
		fromDate: string | null,
		lastSyncDate: Date | null
	): Date | null {
		if (fromDate) return new Date(fromDate)
		if (lastSyncDate)
			return new Date(lastSyncDate.getTime() - SYNC_OVERLAP_MS)
		return null
	}
}
