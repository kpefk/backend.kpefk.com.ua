import { Injectable, Logger, NotFoundException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Cron } from '@nestjs/schedule'

import { EdboService } from '@/edbo/core/edbo.service'
import { PrismaService } from '@/prisma/prisma.service'
import {
	type EdboPhysPersonDocument,
	selectEducationDocuments
} from '@/staff/profile/education-documents'

/** Мінімальна проекція запису `university/staff/list` для пошуку personCode. */
interface EdboStaffLookupRecord {
	staffId: number
	personCode: string | null
}

export interface TeacherEducationSyncResult {
	documents: number
	syncedAt: Date
}

/** Пауза між викликами ЄДЕБО у масовому проході — не навантажувати реєстр. */
const BULK_REQUEST_DELAY_MS = 500

/**
 * Документи про освіту / науковий ступінь / вчене звання викладачів з ЄДЕБО
 * (`POST api/physPersons/documents`, лише читання).
 *
 * Навантаження: 1 запит на викладача (+1 разовий пошук personCode, якщо його ще
 * немає). Тому масовий прохід — раз на тиждень, а не в щоденному cron;
 * окремого викладача можна оновити на вимогу з його профілю.
 */
@Injectable()
export class TeacherEducationSyncService {
	private readonly logger = new Logger(TeacherEducationSyncService.name)
	private readonly universityId: number

	public constructor(
		private readonly prisma: PrismaService,
		private readonly edbo: EdboService,
		configService: ConfigService
	) {
		this.universityId = Number(
			configService.getOrThrow<string>('EDEBO_CODE')
		)
	}

	/** Неділя 03:00 — після щоденного sync о 02:00, щоб personCode були свіжі. */
	@Cron('0 3 * * 0')
	public async syncAllActiveTeachers(): Promise<void> {
		const teachers = await this.prisma.teacher.findMany({
			where: { isActive: true },
			select: { id: true }
		})
		let ok = 0
		let failed = 0
		for (const { id } of teachers) {
			try {
				await this.syncTeacher(id)
				ok++
			} catch (error) {
				failed++
				this.logger.warn(
					`Education docs sync failed for teacher ${id}: ${error instanceof Error ? error.message : String(error)}`
				)
			}
			await new Promise(resolve =>
				setTimeout(resolve, BULK_REQUEST_DELAY_MS)
			)
		}
		this.logger.log(
			`Teacher education sync done: ok=${ok}, failed=${failed}`
		)
	}

	/**
	 * Повністю перезаписує документи викладача знімком з ЄДЕБО.
	 * Помилка ЄДЕБО пробивається нагору — наявні документи тоді НЕ стираються
	 * (на відміну від getPersonDocumentsSync, що ковтає помилку і дає []).
	 */
	public async syncTeacher(
		teacherId: string
	): Promise<TeacherEducationSyncResult> {
		const personCode = await this.resolvePersonCode(teacherId)

		const raw = await this.edbo.post<EdboPhysPersonDocument[] | null>(
			'/api/physPersons/documents',
			{ personCode }
		)
		const documents = selectEducationDocuments(
			Array.isArray(raw) ? raw : []
		)
		const syncedAt = new Date()

		await this.prisma.$transaction([
			this.prisma.teacherEducationDocument.deleteMany({
				where: { teacherId }
			}),
			this.prisma.teacherEducationDocument.createMany({
				data: documents.map(doc => ({ ...doc, teacherId, syncedAt }))
			}),
			this.prisma.teacherProfile.upsert({
				where: { teacherId },
				create: { teacherId, educationSyncedAt: syncedAt },
				update: { educationSyncedAt: syncedAt }
			})
		])

		return { documents: documents.length, syncedAt }
	}

	/**
	 * personCode приходить зі staff/list, але інкрементальний sync не торкається
	 * незмінених карток — тож у викладачів, синхронізованих до появи поля, його
	 * немає. Шукаємо картку за прізвищем і зберігаємо код, щоб робити це раз.
	 */
	private async resolvePersonCode(teacherId: string): Promise<string> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id: teacherId },
			select: { staffId: true, lastName: true, personCode: true }
		})
		if (!teacher) throw new NotFoundException('Викладача не знайдено.')
		if (teacher.personCode) return teacher.personCode

		const records = await this.edbo.post<EdboStaffLookupRecord[] | null>(
			'/api/university/staff/list',
			{
				universityId: this.universityId,
				activeId: 3, // усі, зокрема звільнені
				searchString: teacher.lastName,
				pageNo: 0,
				pageSize: 100
			}
		)
		const match = (records ?? []).find(r => r.staffId === teacher.staffId)
		if (!match?.personCode) {
			throw new NotFoundException(
				'Не вдалося знайти картку фізособи викладача в ЄДЕБО.'
			)
		}

		await this.prisma.teacher.update({
			where: { id: teacherId },
			data: { personCode: match.personCode }
		})
		return match.personCode
	}
}
