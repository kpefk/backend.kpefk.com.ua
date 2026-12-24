import type { Prisma } from '@prisma/client'

/**
 * Поля акредитації, які `POST /api/universityStudyPrograms/list` віддає разом з
 * ОПП. Окремих запитів до ЄДЕБО вони не потребують.
 */
export interface EdboStudyProgramAccreditation {
	isGetAccreditation?: boolean | null
	certificateSeries?: string | null
	certificateNumber?: string | null
	certificateGrantDate?: string | null
	certificateExpireDate?: string | null
	accreditationDateGet?: string | null
	rishenDate?: string | null
	protocolNumber?: string | null
	accreditationInstitutionName?: string | null
	accreditationInstitutionNameEn?: string | null
}

type AccreditationColumns = Pick<
	Prisma.EducationalProgramUncheckedCreateInput,
	| 'accrCertSeries'
	| 'accrCertNumber'
	| 'accrCertDate'
	| 'accrCertEndDate'
	| 'accrProtocolNumber'
	| 'accrDecisionDate'
	| 'accrInstitutionName'
	| 'accrInstitutionNameEn'
>

/**
 * Календарна дата ЄДЕБО як опівніч UTC. Час і зону відкидаємо навмисно:
 * «2021-04-21T00:00:00+03:00» через `new Date()` став би 20 квітня.
 */
export function parseEdboDateOnly(raw: string | null | undefined): Date | null {
	if (!raw) return null
	const iso = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
	if (iso) {
		return new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3]))
	}
	const local = raw.trim().match(/^(\d{2})[./](\d{2})[./](\d{4})/)
	if (local) {
		return new Date(Date.UTC(+local[3], +local[2] - 1, +local[1]))
	}
	return null
}

/**
 * Акредитація ОПП для запису в `EducationalProgram`.
 *
 * Якщо у відповіді немає жодного з полів акредитації, повертає порожній об'єкт:
 * зміна форми відповіді ЄДЕБО не має стирати вже збережений сертифікат.
 */
export function mapStudyProgramAccreditation(
	record: EdboStudyProgramAccreditation
): AccreditationColumns {
	const hasFields =
		record.isGetAccreditation !== undefined ||
		record.certificateNumber !== undefined
	if (!hasFields) return {}

	return {
		accrCertSeries: text(record.certificateSeries),
		accrCertNumber: text(record.certificateNumber),
		accrCertDate: parseEdboDateOnly(
			record.certificateGrantDate ?? record.accreditationDateGet
		),
		accrCertEndDate: parseEdboDateOnly(record.certificateExpireDate),
		accrProtocolNumber: text(record.protocolNumber),
		accrDecisionDate: parseEdboDateOnly(record.rishenDate),
		accrInstitutionName: text(record.accreditationInstitutionName),
		accrInstitutionNameEn: text(record.accreditationInstitutionNameEn)
	}
}

function text(value: string | null | undefined): string | null {
	return value?.trim() || null
}
