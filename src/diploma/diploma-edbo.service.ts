import { Injectable, Logger, NotFoundException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { EdboService, type EdboStudentRecord } from '@/edbo/core/edbo.service'
import { parseEdboDateOnly } from '@/edbo/sync/study-program-accreditation'
import { admissionBasisFromEdbo } from '@/libs/common/edbo-admission-basis'
import { EDBO_HISTORY_FILTER } from '@/libs/common/edbo-education-status'
import { PrismaService } from '@/prisma/prisma.service'

import { DiplomaContextService } from './diploma-context.service'
import { documentTypeEn } from './diploma-english'

/**
 * Підтягування з ЄДЕБО документа про освіту, що був підставою для вступу (§6.2.2 додатка),
 * через `POST api/physPersons/documents`. Заповнює `entryDocumentUk/En` та `entryYearEnd`
 * (рік закінчення попередньої освіти → старт навчання для §7.1 «Період навчання»).
 */

/** Підмножина полів PhysPersonDocumentsEntity, які нас цікавлять. */
interface EdboPhysPersonDocument {
	/// Довідка API подає ключ як `id_PersonDocument`, приклади — без «_».
	id_PersonDocument?: number | null
	idPersonDocument?: number | null
	isForeignEntrantDocument?: boolean | null
	certificateNumbers?: string | null // свідоцтва про визнання іноземного документа
	personDocumentTypeName: string | null
	documentSeries: string | null
	documentNumbers: string | null
	documentDateGet: string | null // дата видачі документа (DD.MM.YYYY)
	documentIssued: string | null // ким видано документ (заклад)
	documentIssuedUniversityFullName: string | null // історична назва закладу в ЄДЕБО
	isCancelled: boolean | null
	isDeleted: boolean | null
	isEntrantDocument: number | boolean | null
	yearEnd: number | null
	specClasifierName: string | null
}

/** Відповідь ЄДЕБО API `POST /api/accreditationSpecialities/list`. */
export interface EdboAccreditationRecord {
	certificateSpecialityId: number
	qualificationGroupId: number
	qualificationGroupName: string | null
	redactionId: number
	specialityId: number
	specialityName: string | null
	isBadSpecialization: boolean
	specializationId: number | null
	specializationName: string | null
	isCertificateExist: boolean
	certificateNumber: string | null
	certificateSeries: string | null
	certificateEndDate: string | null
	certificateAccrReason: string | null
	certificateAccrLevel: string | null
	certificateIssueDate: string | null
	certificateBlankNumber: string | null
	certificateReceiveDate: string | null
	certificatePrevDocument: string | null
	certificateSigner: string | null
	accreditationInstitutionId: number
	accreditationInstitutionName: string | null
	certificateProlongInfo: string | null
	isBadMark: boolean
}

/** Освітній ступінь «фаховий молодший бакалавр» у довіднику ЄДЕБО. */
const PROFESSIONAL_JUNIOR_BACHELOR_GROUP_ID = 9

@Injectable()
export class DiplomaEdboService {
	private readonly logger = new Logger(DiplomaEdboService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly edbo: EdboService,
		private readonly configService: ConfigService,
		private readonly contexts: DiplomaContextService
	) {}

	/**
	 * Випускники, яких немає серед здобувачів (закінчили до появи системи): дані
	 * з картки навчання в ЄДЕБО записуємо в сам диплом. Здобувача не створюємо —
	 * контингент веде лише sync. Заповнює тільки порожні поля.
	 *
	 * Навантаження на ЄДЕБО — 1 запит на диплом, де чогось із цього бракує.
	 */
	public async fillFromCards(
		diplomaIds: readonly string[]
	): Promise<{ filled: number; failed: number }> {
		const diplomas = await this.prisma.diploma.findMany({
			where: {
				id: { in: [...diplomaIds] },
				personEducationId: { not: null },
				OR: [
					{ personId: null },
					{ studyDateBegin: null },
					{ studyDateEnd: null },
					{ programId: null },
					{ admissionBasis: null }
				]
			}
		})
		let filled = 0
		let failed = 0
		for (const d of diplomas) {
			try {
				const card = await this.fetchCard(d.personEducationId!)
				if (!card) continue
				const program = card.universityStudyProgramId
					? await this.prisma.educationalProgram.findUnique({
							where: { edeboId: card.universityStudyProgramId },
							select: { id: true }
						})
					: null
				await this.prisma.diploma.update({
					where: { id: d.id },
					data: {
						personId: d.personId ?? card.personId,
						edeboPersonCode: d.edeboPersonCode || card.personCodeU,
						studyDateBegin:
							d.studyDateBegin ??
							parseEdboDateOnly(card.educationDateBegin),
						studyDateEnd:
							d.studyDateEnd ??
							parseEdboDateOnly(card.educationDateEnd),
						programId: d.programId ?? program?.id ?? null,
						admissionBasis:
							d.admissionBasis ??
							admissionBasisFromEdbo(card.baseQualificationName),
						studyProgramName:
							d.studyProgramName || card.studyProgramName || null,
						studyProgramNameEn:
							d.studyProgramNameEn ||
							card.studyProgramNameEn ||
							null,
						studyGroupName:
							d.studyGroupName || card.groupName || null,
						educationFormName:
							d.educationFormName ||
							card.educationFormName ||
							null
					}
				})
				filled++
			} catch (e) {
				failed++
				this.logger.warn(
					`Не вдалося отримати картку навчання ${d.personEducationId}: ${String(e)}`
				)
			}
		}
		return { filled, failed }
	}

	/**
	 * Для кожного диплома партії з `edeboPersonCode` тягне документи особи з ЄДЕБО,
	 * визначає документ-підставу для вступу та зберігає `entryDocumentUk/En`, `entryYearEnd`.
	 *
	 * Навантаження на ЄДЕБО — 2 запити на диплом (картка здобувача + документи
	 * особи); `onlyMissing` обмежує їх дипломами, де документа ще немає.
	 */
	public async syncEntryDocuments(
		batchId: string,
		onlyMissing = false
	): Promise<{ updated: number; skipped: number; failed: number }> {
		const batch = await this.prisma.diplomaBatch.findUnique({
			where: { id: batchId }
		})
		if (!batch) throw new NotFoundException('Партію не знайдено.')

		const diplomas = await this.prisma.diploma.findMany({
			where: {
				batchId,
				...(onlyMissing && {
					OR: [{ entryDocumentUk: null }, { entryDocumentUk: '' }]
				})
			},
			select: {
				id: true,
				edeboPersonCode: true,
				documentNumber: true,
				personEducationId: true,
				lastNameUk: true,
				firstNameUk: true,
				birthday: true,
				isManual: true
			}
		})

		const students = await this.contexts.matchStudents(diplomas)

		let updated = 0
		let skipped = 0
		let failed = 0

		for (const d of diplomas) {
			const student = students.get(d.id)
			const personCode = d.edeboPersonCode || student?.personCodeU

			const data: {
				entryDocumentUk?: string
				entryDocumentEn?: string
				entryYearEnd?: number | null
				personId?: number | null
				studyDateBegin?: Date | null
				studyDateEnd?: Date | null
			} = {}

			if (student) {
				data.personId = student.personId
				data.studyDateBegin = student.educationDateBegin
				data.studyDateEnd = student.educationDateEnd
			}

			if (personCode) {
				try {
					const docs = (await this.edbo.getPersonDocumentsSync(
						personCode
					)) as unknown as EdboPhysPersonDocument[]
					const entryDocumentId = await this.fetchEntryDocumentId(
						d.personEducationId ?? student?.educationId ?? null
					)
					const entry =
						docs.find(
							doc =>
								entryDocumentId !== null &&
								(doc.id_PersonDocument ??
									doc.idPersonDocument) === entryDocumentId
						) ?? this.pickEntryDocument(docs, d.documentNumber)
					if (entry) {
						data.entryDocumentUk = this.formatUk(entry)
						data.entryDocumentEn = this.formatEn(entry)
						data.entryYearEnd = entry.yearEnd ?? null
					}
				} catch (e) {
					failed++
					this.logger.warn(
						`Не вдалося отримати документи для ${personCode}: ${String(e)}`
					)
				}
			}

			if (Object.keys(data).length === 0) {
				skipped++
				continue
			}
			await this.prisma.diploma.update({ where: { id: d.id }, data })
			updated++
		}

		this.logger.log(
			`Diploma batch ${batchId}: entry documents synced (updated=${updated}, skipped=${skipped}, failed=${failed})`
		)
		return { updated, skipped, failed }
	}

	// ── Accreditation sync ─────────────────────────────────────────────────────

	/**
	 * Підтягує дані акредитації з ЄДЕБО для всіх активних шаблонів дипломів
	 * та оновлює поля accredit* на `DiplomaTemplate`.
	 *
	 * Викликає `POST /api/accreditationSpecialities/list` для кожного унікального
	 * коду спеціальності серед шаблонів і матчить за `specialityId` (код спеціальності).
	 */
	public async syncAccreditationData(): Promise<{
		updated: number
		skipped: number
		notFound: number
	}> {
		const templates = await this.prisma.diplomaTemplate.findMany({
			where: { isActive: true },
			select: { id: true, specialtyCode: true, specialtyName: true }
		})

		if (templates.length === 0) {
			this.logger.log(
				'Немає активних шаблонів для синхронізації акредитації'
			)
			return { updated: 0, skipped: 0, notFound: 0 }
		}

		// Запитуємо всі акредитації закладу (max 500 записів).
		let allAccreditations: EdboAccreditationRecord[]
		try {
			allAccreditations = await this.fetchAccreditations()
		} catch (e) {
			this.logger.error(
				`Помилка отримання акредитацій з ЄДЕБО: ${String(e)}`
			)
			return { updated: 0, skipped: 0, notFound: templates.length }
		}

		this.logger.log(
			`Отримано ${allAccreditations.length} записів акредитації з ЄДЕБО`
		)

		let updated = 0
		let notFound = 0

		for (const t of templates) {
			const accred = this.findAccreditation(
				{
					specialtyCode: t.specialtyCode,
					specialtyName: t.specialtyName
				},
				allAccreditations
			)
			if (!accred) {
				notFound++
				this.logger.warn(
					`Акредитацію для шаблону ${t.id} (${t.specialtyCode ?? t.specialtyName ?? '—'}) не знайдено в ЄДЕБО`
				)
				continue
			}

			await this.prisma.diplomaTemplate.update({
				where: { id: t.id },
				data: {
					accrCertSeries: accred.certificateSeries ?? null,
					accrCertNumber: accred.certificateNumber ?? null,
					accrCertDate: accred.certificateIssueDate ?? null,
					accrCertEndDate: accred.certificateEndDate ?? null,
					accrProtocolNumber: accred.certificateAccrReason ?? null,
					accrInstitutionName:
						accred.accreditationInstitutionName ?? null,
					accrInstitutionNameEn: null // ЄДЕБО не повертає англійську назву органу акредитації
				}
			})
			updated++
		}

		this.logger.log(
			`Акредитацію оновлено: ${updated} шаблонів, не знайдено: ${notFound}`
		)
		return { updated, skipped: 0, notFound }
	}

	/**
	 * Пошук акредитації ЄДЕБО для спеціальності за `search` (код або назва).
	 * Використовується frontend-ом для перегляду наявних сертифікатів закладу.
	 * Без `search` повертає всі діючі сертифікати.
	 */
	public async lookupAccreditation(
		search?: string
	): Promise<EdboAccreditationRecord[]> {
		const valid = (await this.fetchAccreditations()).filter(
			a => a.isCertificateExist
		)

		const q = search?.trim()
		if (!q) return valid

		const normalized = this.normalizeSpecName(q)
		return valid.filter(a => {
			const byCode = String(a.specialityId) === q
			const byName = a.specialityName
				? this.normalizeSpecName(a.specialityName).includes(normalized)
				: false
			return byCode || byName
		})
	}

	/**
	 * Матч акредитації для шаблону: спершу за кодом спеціальності (`specialityId`),
	 * далі — за назвою (з нормалізацією: нижній регістр, без апострофів/зайвих пробілів).
	 * Враховуються лише записи з діючим сертифікатом (`isCertificateExist`).
	 */
	public findAccreditation(
		template: {
			specialtyCode: string | null
			specialtyName: string | null
		},
		records: EdboAccreditationRecord[]
	): EdboAccreditationRecord | undefined {
		const valid = records.filter(r => r.isCertificateExist)

		const code = template.specialtyCode?.trim()
		if (code) {
			const byCode = valid.find(r => String(r.specialityId) === code)
			if (byCode) return byCode
		}

		const name = template.specialtyName?.trim()
		if (name) {
			const target = this.normalizeSpecName(name)
			return valid.find(r => {
				if (!r.specialityName) return false
				const recName = this.normalizeSpecName(r.specialityName)
				return (
					recName === target ||
					recName.includes(target) ||
					target.includes(recName)
				)
			})
		}

		return undefined
	}

	/** Запит усіх акредитацій закладу з ЄДЕБО (max 500 записів). */
	private async fetchAccreditations(): Promise<EdboAccreditationRecord[]> {
		const universityId = Number(
			this.configService.getOrThrow<string>('EDEBO_CODE')
		)
		const result = await this.edbo.post<unknown>(
			'/api/accreditationSpecialities/list',
			{
				UniversityId: universityId,
				pageSize: 500
			}
		)
		return Array.isArray(result)
			? (result as EdboAccreditationRecord[])
			: []
	}

	/** Нормалізація назви спеціальності для нечіткого матчингу (регістр, апострофи, пробіли). */
	private normalizeSpecName(s: string): string {
		return s
			.toLowerCase()
			.replace(/['’ʼ`‘]/g, '')
			.replace(/\s+/g, ' ')
			.trim()
	}

	// ── Helpers ────────────────────────────────────────────────────────────────

	/** Картка навчання за її кодом, у будь-якому статусі. */
	private async fetchCard(
		educationId: number
	): Promise<EdboStudentRecord | null> {
		const records = await this.edbo.post<EdboStudentRecord[] | null>(
			'/api/studentEducations/list',
			{
				universityId: Number(
					this.configService.getOrThrow<string>('EDEBO_CODE')
				),
				qualificationGroupId: PROFESSIONAL_JUNIOR_BACHELOR_GROUP_ID,
				historyFilterId: EDBO_HISTORY_FILTER.ANY,
				educationId,
				pageNo: 0,
				pageSize: 1
			}
		)
		// Звіряємо код: дані чужої картки в дипломі гірші за порожнє поле.
		return records?.find(r => r.educationId === educationId) ?? null
	}

	/**
	 * Документ, указаний у картці здобувача як підстава для вступу. Без нього
	 * лишається евристика {@link pickEntryDocument}, яка помиляється, коли особа
	 * після 9 класу здобула ще й повну середню освіту і вступала за нею.
	 */
	private async fetchEntryDocumentId(
		educationId: number | null
	): Promise<number | null> {
		if (educationId === null) return null
		try {
			const info = await this.edbo.post<{
				documentEducationId?: number | null
			} | null>('/api/studentEducations/info', { educationId })
			return info?.documentEducationId ?? null
		} catch (e) {
			this.logger.warn(
				`Не вдалося отримати картку здобувача ${educationId}: ${String(e)}`
			)
			return null
		}
	}

	/**
	 * Документ-підстава для вступу: серед документів про освіту (isEntrantDocument),
	 * не анульованих, виключаючи диплом, що видається (за номером). Якщо кількох —
	 * беремо з найменшим роком закінчення (фундаментальна попередня освіта).
	 */
	private pickEntryDocument(
		docs: EdboPhysPersonDocument[],
		ownDocumentNumber: string | null
	): EdboPhysPersonDocument | null {
		const candidates = docs.filter(
			x =>
				this.truthy(x.isEntrantDocument) &&
				!x.isCancelled &&
				!x.isDeleted &&
				!!x.personDocumentTypeName &&
				(ownDocumentNumber == null ||
					x.documentNumbers !== ownDocumentNumber)
		)
		if (candidates.length === 0) return null

		return candidates.reduce((best, cur) =>
			(cur.yearEnd ?? Number.MAX_SAFE_INTEGER) <
			(best.yearEnd ?? Number.MAX_SAFE_INTEGER)
				? cur
				: best
		)
	}

	private formatUk(doc: EdboPhysPersonDocument): string {
		const parts: string[] = []
		const typeName = doc.personDocumentTypeName?.trim()
		const sn = [doc.documentSeries, doc.documentNumbers]
			.filter(Boolean)
			.join(' ')
			.trim()

		if (typeName) parts.push(typeName)
		if (sn) parts.push(sn)

		const institution =
			doc.documentIssuedUniversityFullName?.trim() ||
			doc.documentIssued?.trim()
		if (institution) parts.push(institution)

		// Країну іноземного документа API не віддає — лінійка в тексті покаже,
		// що її треба дописати.
		const isForeign = doc.isForeignEntrantDocument === true
		parts.push(isForeign ? 'країна видачі ____________' : 'Україна')

		const dateStr = this.normalizeDate(doc.documentDateGet)
		if (dateStr) parts.push(dateStr)

		const recognition = doc.certificateNumbers?.trim()
		if (isForeign && recognition) {
			parts.push(`свідоцтво про визнання в Україні ${recognition}`)
		}
		return parts.join(', ')
	}

	private formatEn(doc: EdboPhysPersonDocument): string {
		const typeUk = doc.personDocumentTypeName ?? ''
		const en = documentTypeEn(typeUk)
		if (!en) return ''

		const parts: string[] = [en]
		const sn = [doc.documentSeries, doc.documentNumbers]
			.filter(Boolean)
			.join(' ')
			.trim()
		if (sn) parts.push(`No. ${sn}`)

		const institution =
			doc.documentIssuedUniversityFullName?.trim() ||
			doc.documentIssued?.trim()
		if (institution) parts.push(institution)

		const dateStr = this.normalizeDate(doc.documentDateGet)
		if (dateStr) parts.push(dateStr)

		return parts.join(', ')
	}

	/**
	 * Повертає дату у форматі DD.MM.YYYY для додатка.
	 * Підтримує вхідні формати: DD.MM.YYYY, YYYY-MM-DD (також із часом:
	 * «2022-06-17T00:00:00+03:00»), DD/MM/YYYY.
	 * Повертає порожній рядок якщо дата відсутня або не вдалося розпарсити.
	 */
	private normalizeDate(raw: string | null): string {
		if (!raw) return ''
		const s = raw.trim()
		// DD.MM.YYYY — вже правильний формат
		const ddmmyyyy = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/)
		if (ddmmyyyy) return `${ddmmyyyy[1]}.${ddmmyyyy[2]}.${ddmmyyyy[3]}`
		// YYYY-MM-DD → DD.MM.YYYY
		const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/)
		if (iso) return `${iso[3]}.${iso[2]}.${iso[1]}`
		// DD/MM/YYYY → DD.MM.YYYY
		const slash = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
		if (slash) return `${slash[1]}.${slash[2]}.${slash[3]}`
		return ''
	}

	private truthy(v: number | boolean | null): boolean {
		return v === true || (typeof v === 'number' && v > 0)
	}
}
