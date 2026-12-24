import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { type AdmissionBasis, type Prisma } from '@prisma/client'

import { admissionBasisFromEdbo } from '@/libs/common/edbo-admission-basis'
import { PrismaService } from '@/prisma/prisma.service'

import {
	type AccreditationFacts,
	type CurriculumFacts,
	type DiplomaContext,
	EMPTY_CONTEXT,
	type InstitutionFacts,
	monthsBetween,
	splitSpeciality
} from './diploma-context'
import {
	birthdayRange,
	calendarDate,
	type DiplomaIdentity,
	matchByCode,
	matchByName,
	type StudentMatchKind
} from './diploma-student-match'

const ASSIGNMENT_SELECT = {
	id: true,
	isActive: true,
	effectiveFrom: true,
	versionId: true,
	curriculum: {
		select: {
			entryYear: true,
			totalEcts: true,
			studyDurationMonths: true,
			admissionBasis: true,
			programId: true
		}
	}
} satisfies Prisma.GroupCurriculumAssignmentSelect

const STUDENT_SELECT = {
	id: true,
	personCodeU: true,
	educationId: true,
	personId: true,
	personFIO: true,
	birthday: true,
	educationDateBegin: true,
	educationDateEnd: true,
	fullSpecialityName: true,
	professionInfo: true,
	specializationName: true,
	baseQualificationName: true,
	universityStudyProgramId: true,
	individualPlans: {
		orderBy: { academicYear: 'desc' },
		select: { assignment: { select: ASSIGNMENT_SELECT } }
	},
	group: {
		select: {
			curriculumAssignments: {
				orderBy: [{ isActive: 'desc' }, { effectiveFrom: 'desc' }],
				select: ASSIGNMENT_SELECT
			}
		}
	},
	academicMobilities: {
		where: { direction: 'OUTBOUND', status: 'CONFIRMED' },
		orderBy: { periodFrom: 'asc' },
		select: {
			partnerInstitutionName: true,
			periodFrom: true,
			periodTo: true
		}
	}
} satisfies Prisma.StudentSelect

export type DiplomaStudent = Prisma.StudentGetPayload<{
	select: typeof STUDENT_SELECT
}>
export type MatchedStudent = DiplomaStudent & { matchedBy: StudentMatchKind }
export type DiplomaAssignment = Prisma.GroupCurriculumAssignmentGetPayload<{
	select: typeof ASSIGNMENT_SELECT
}>

type Program = Prisma.EducationalProgramGetPayload<object>

/** Дані з самого диплома — для випускника, якого немає в системі. */
export interface DiplomaOwnFacts extends DiplomaIdentity {
	programId: string | null
	admissionBasis: AdmissionBasis | null
	programDurationMonths: number | null
	studyDateBegin: Date | null
	studyDateEnd: Date | null
	components: readonly { ects: Prisma.Decimal | null }[]
}

/**
 * Навчальний план, за яким навчався здобувач.
 *
 * Перевага — плану з роком вступу здобувача: назви груп переходять від когорти
 * до когорти, тож активний план групи може належати вже наступному набору.
 * Якщо такого немає (поновлені, переведені) — чинний план групи з позначкою.
 */
export function pickAssignment(student: DiplomaStudent): {
	assignment: DiplomaAssignment | null
	yearMismatch: boolean
} {
	const candidates = [
		...student.individualPlans.map(plan => plan.assignment),
		...(student.group?.curriculumAssignments ?? [])
	]
	const entryYear = student.educationDateBegin?.getUTCFullYear() ?? null
	const exact = candidates.find(a => a.curriculum.entryYear === entryYear)
	if (exact) return { assignment: exact, yearMismatch: false }
	return {
		assignment: candidates[0] ?? null,
		yearMismatch: candidates.length > 0
	}
}

/** Збирає {@link DiplomaContext} для набору дипломів кількома груповими запитами. */
@Injectable()
export class DiplomaContextService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly config: ConfigService
	) {}

	/**
	 * Картки здобувачів за дипломами (ключ — id диплома): за кодами ЄДЕБО, а
	 * якщо їх немає серед карток — за однозначним збігом ПІБ і дати народження.
	 */
	public async matchStudents(
		diplomas: readonly DiplomaIdentity[]
	): Promise<Map<string, MatchedStudent>> {
		const byCode = await this.findStudents({
			OR: [
				{
					educationId: {
						in: diplomas.flatMap(d => d.personEducationId ?? [])
					}
				},
				{
					personCodeU: {
						in: diplomas.flatMap(d => d.edeboPersonCode ?? []),
						mode: 'insensitive'
					}
				}
			]
		})
		const result = new Map<string, MatchedStudent>()
		const rest: (DiplomaIdentity & { birthday: Date })[] = []
		for (const d of diplomas) {
			const student = matchByCode(d, byCode)
			if (student) result.set(d.id, { ...student, matchedBy: 'CODE' })
			else if (d.birthday && !d.isManual)
				rest.push({ ...d, birthday: d.birthday })
		}
		if (rest.length === 0) return result

		const byBirthday = await this.findStudents({
			OR: rest.map(d => ({ birthday: birthdayRange(d.birthday) }))
		})
		for (const d of rest) {
			const { gte, lte } = birthdayRange(d.birthday)
			const student = matchByName(
				d,
				byBirthday.filter(
					s => s.birthday && s.birthday >= gte && s.birthday <= lte
				)
			)
			if (student) result.set(d.id, { ...student, matchedBy: 'NAME' })
		}
		return result
	}

	public async load(
		diplomas: readonly DiplomaOwnFacts[]
	): Promise<Map<string, DiplomaContext>> {
		const [students, institution] = await Promise.all([
			this.matchStudents(diplomas),
			this.loadInstitution()
		])
		const programs = await this.loadPrograms(
			[...students.values()],
			diplomas.flatMap(d => d.programId ?? [])
		)

		return new Map(
			diplomas.map(d => {
				const student = students.get(d.id)
				return [
					d.id,
					student
						? this.contextFor(student, d, programs, institution)
						: this.ownContext(d, programs, institution)
				]
			})
		)
	}

	// ── Helpers ──────────────────────────────────────────────────────────────

	private async findStudents(
		where: Prisma.StudentWhereInput
	): Promise<DiplomaStudent[]> {
		const students = await this.prisma.student.findMany({
			where,
			select: STUDENT_SELECT
		})
		return students.map(s => ({
			...s,
			educationDateBegin: calendarDate(s.educationDateBegin),
			educationDateEnd: calendarDate(s.educationDateEnd)
		}))
	}

	/** Здобувача немає серед карток: беремо внесене в сам диплом і його ОПП. */
	private ownContext(
		diploma: DiplomaOwnFacts,
		programs: readonly Program[],
		institution: InstitutionFacts | null
	): DiplomaContext {
		const program = programs.find(p => p.id === diploma.programId)
		return {
			...EMPTY_CONTEXT,
			institution,
			curriculum: ownCurriculum(diploma),
			...programFacts(program),
			specializationUk: program?.specializationName?.trim() || null
		}
	}

	private contextFor(
		student: DiplomaStudent,
		diploma: DiplomaOwnFacts,
		programs: readonly Program[],
		institution: InstitutionFacts | null
	): DiplomaContext {
		const { assignment, yearMismatch } = pickAssignment(student)
		// Програма з картки точніша за програму плану: план може бути спільним.
		const program =
			programs.find(
				p =>
					p.edeboId !== null &&
					p.edeboId === student.universityStudyProgramId
			) ??
			programs.find(
				p =>
					p.id ===
					(assignment?.curriculum.programId ?? diploma.programId)
			)
		const basis = admissionBasisFromEdbo(student.baseQualificationName)

		return {
			studentFound: true,
			curriculum: assignment
				? {
						totalEcts: Number(assignment.curriculum.totalEcts),
						studyDurationMonths:
							assignment.curriculum.studyDurationMonths,
						admissionBasis:
							basis ?? assignment.curriculum.admissionBasis
					}
				: diploma.admissionBasis
					? ownCurriculum(diploma)
					: null,
			curriculumYearMismatch: yearMismatch,
			specialityCode: splitSpeciality(student.fullSpecialityName).code,
			specializationUk:
				student.specializationName?.trim() ||
				program?.specializationName?.trim() ||
				null,
			professionalQualificationUk: student.professionInfo?.trim() || null,
			...programFacts(program),
			institution,
			mobility: student.academicMobilities.map(m => ({
				name: m.partnerInstitutionName,
				from: m.periodFrom,
				to: m.periodTo
			}))
		}
	}

	private async loadPrograms(
		students: readonly DiplomaStudent[],
		ownProgramIds: readonly string[]
	): Promise<Program[]> {
		const edeboIds = students.flatMap(s => s.universityStudyProgramId ?? [])
		const ids = [
			...ownProgramIds,
			...students.flatMap(
				s => pickAssignment(s).assignment?.curriculum.programId ?? []
			)
		]
		if (edeboIds.length === 0 && ids.length === 0) return []
		return this.prisma.educationalProgram.findMany({
			where: { OR: [{ edeboId: { in: edeboIds } }, { id: { in: ids } }] }
		})
	}

	private async loadInstitution(): Promise<InstitutionFacts | null> {
		const university = await this.prisma.university.findUnique({
			where: { universityId: Number(this.config.get('EDEBO_CODE')) }
		})
		if (!university) return null

		const address = [
			university.postIndex,
			university.katottgFullName,
			university.addressStreet,
			university.houseNumber
		]
		const contacts = [
			address.filter(Boolean).join(', '),
			university.phoneNumber && `тел. ${university.phoneNumber}`,
			university.email && `e-mail: ${university.email}`,
			university.webSite
		]
		const status = [
			university.juristicalType,
			university.finansingType &&
				`форма власності: ${university.finansingType.toLowerCase()}`
		]
		return {
			name: university.name,
			statusUk: status.filter(Boolean).join('; ') || null,
			contactsUk: contacts.filter(Boolean).join('; ') || null
		}
	}
}

/** Те, що додаток бере з ОПП, незалежно від того, звідки відома програма. */
function programFacts(
	program: Program | undefined
): Pick<
	DiplomaContext,
	| 'studyProgramNameUk'
	| 'studyProgramNameEn'
	| 'learningOutcomesUk'
	| 'learningOutcomesEn'
	| 'occupationsUk'
	| 'occupationsEn'
	| 'accreditation'
> {
	return {
		studyProgramNameUk: program?.name ?? null,
		studyProgramNameEn: program?.studyProgramNameEn ?? null,
		learningOutcomesUk: program?.learningOutcomes ?? null,
		learningOutcomesEn: program?.learningOutcomesEn ?? null,
		occupationsUk: program?.occupationsUk ?? null,
		occupationsEn: program?.occupationsEn ?? null,
		accreditation: program ? accreditationOf(program) : null
	}
}

/**
 * Обсяг програми без навчального плану: кредити — сума відомості, тривалість —
 * внесена або за періодом навчання.
 */
function ownCurriculum(d: DiplomaOwnFacts): CurriculumFacts {
	return {
		totalEcts: d.components.reduce(
			(sum, c) => sum + Number(c.ects ?? 0),
			0
		),
		studyDurationMonths:
			d.programDurationMonths ??
			(d.studyDateBegin && d.studyDateEnd
				? monthsBetween(d.studyDateBegin, d.studyDateEnd)
				: 0),
		admissionBasis: d.admissionBasis
	}
}

/** Акредитація ОПП або null, якщо сертифіката чи рішення немає. */
function accreditationOf(program: Program): AccreditationFacts | null {
	if (
		!program.accrCertNumber &&
		!program.accrProtocolNumber &&
		!program.accrInstitutionName
	) {
		return null
	}
	return {
		series: program.accrCertSeries,
		number: program.accrCertNumber,
		certDate: program.accrCertDate?.toISOString() ?? null,
		endDate: program.accrCertEndDate?.toISOString() ?? null,
		protocol: program.accrProtocolNumber,
		decisionDate: program.accrDecisionDate?.toISOString() ?? null,
		institution: program.accrInstitutionName,
		institutionEn: program.accrInstitutionNameEn
	}
}
