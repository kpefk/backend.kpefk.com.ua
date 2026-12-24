import type { Prisma } from '@prisma/client'

import { entryDocumentEn, latinize } from './diploma-english'
import type { DiplomaFieldsDto } from './dto/diploma.dto'

function toDate(value: string | null | undefined): Date | null | undefined {
	return value ? new Date(value) : (value as null | undefined)
}

/** Очищене в формі англійське поле заповнюється з українського. */
function english(
	en: string | null | undefined,
	uk: string | null | undefined,
	translate: (text: string) => string
): string | null | undefined {
	return en === null && uk ? translate(uk) || null : en
}

/**
 * Внесені у формі дані → поля диплома. `undefined` лишається `undefined`:
 * Prisma такі поля не змінює.
 */
export function diplomaFieldsData(
	dto: DiplomaFieldsDto & { lastNameUk?: string; firstNameUk?: string }
) {
	return {
		lastNameEn: english(dto.lastNameEn, dto.lastNameUk, latinize),
		firstNameEn: english(dto.firstNameEn, dto.firstNameUk, latinize),
		birthday: toDate(dto.birthday),
		sexName: dto.sexName,
		personId: dto.personId,
		documentSeries: dto.documentSeries,
		documentNumber: dto.documentNumber,
		supplementId: dto.supplementId,
		graduateDate: toDate(dto.graduateDate),
		issueDate: toDate(dto.issueDate),
		programId: dto.programId,
		specialityName: dto.specialityName,
		specialityNameEn: dto.specialityNameEn,
		studyProgramName: dto.studyProgramName,
		studyProgramNameEn: dto.studyProgramNameEn,
		qualificationName: dto.qualificationName,
		studyGroupName: dto.studyGroupName,
		educationFormName: dto.educationFormName,
		admissionBasis: dto.admissionBasis,
		programDurationMonths: dto.programDurationMonths,
		studyDateBegin: toDate(dto.studyDateBegin),
		studyDateEnd: toDate(dto.studyDateEnd),
		entryDocumentUk: dto.entryDocumentUk,
		entryDocumentEn: english(
			dto.entryDocumentEn,
			dto.entryDocumentUk,
			entryDocumentEn
		),
		universityPrintName: dto.universityPrintName,
		universityPrintNameEn: dto.universityPrintNameEn,
		bossPost: dto.bossPost,
		bossPostEn: dto.bossPostEn,
		bossFio: dto.bossFio,
		bossFioEn: dto.bossFioEn
	} satisfies Prisma.DiplomaUncheckedUpdateInput
}
