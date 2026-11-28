import { Injectable } from '@nestjs/common'
import {
	AttendanceStatus,
	GradeSheetKind,
	GradeSheetStatus,
	SemesterGradeStatus
} from '@prisma/client'

import {
	effectiveControlForm,
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { SECTION_TO_SCALE } from '@/grades/grades.constants'
import { resolveOwnStudentId } from '@/libs/common/own-student'
import { PrismaService } from '@/prisma/prisma.service'

import { isAbsence } from './attendance.records'
import type {
	MyJournalDisciplineDto,
	MyJournalDto,
	MyJournalSheetDto
} from './dto/my-journal.dto'

const KIND_ORDER: GradeSheetKind[] = [
	GradeSheetKind.REGULAR,
	GradeSheetKind.RETAKE,
	GradeSheetKind.COMMISSION
]

/**
 * «Мої оцінки» студента за навчальний рік: по дисциплінах — відмітки й
 * поточні оцінки занять, атестації, результати закритих відомостей і чинна
 * семестрова. Лише власні дані (studentId — з облікового запису, IDOR-захист);
 * оцінок одногрупників і чернеток відкритих відомостей студент не бачить.
 */
@Injectable()
export class StudentJournalService {
	public constructor(private readonly prisma: PrismaService) {}

	public async getMyJournal(
		userId: string,
		academicYear: string
	): Promise<MyJournalDto> {
		const studentId = await resolveOwnStudentId(this.prisma, userId)
		const student = await this.prisma.student.findUniqueOrThrow({
			where: { id: studentId },
			select: { groupId: true, group: { select: { name: true } } }
		})
		if (!student.groupId) {
			return {
				academicYear,
				groupName: null,
				semesters: [],
				disciplines: []
			}
		}
		const groupId = student.groupId

		const [sessions, subgroups, columns, sheets, grades] =
			await Promise.all([
				this.prisma.lessonSession.findMany({
					where: { groupId, academicYear, deletedAt: null },
					orderBy: [{ date: 'asc' }, { slotNumber: 'asc' }],
					select: {
						date: true,
						semesterNumber: true,
						subgroupNumber: true,
						lessonType: true,
						topic: true,
						curriculumComponentTermId: true,
						records: {
							where: { studentId },
							select: {
								status: true,
								grade: true,
								madeUpAt: true
							}
						}
					}
				}),
				this.prisma.studentSubgroup.findMany({
					where: { studentId, groupId },
					select: {
						curriculumComponentTermId: true,
						subgroupNumber: true
					}
				}),
				this.prisma.journalColumn.findMany({
					where: { groupId, academicYear },
					orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
					select: {
						curriculumComponentTermId: true,
						semesterNumber: true,
						title: true,
						date: true,
						grades: {
							where: { studentId },
							select: { value: true, notAttested: true }
						}
					}
				}),
				this.prisma.gradeSheet.findMany({
					where: {
						groupId,
						academicYear,
						status: GradeSheetStatus.CLOSED
					},
					select: {
						curriculumComponentTermId: true,
						kind: true,
						controlDate: true,
						entries: {
							where: { studentId },
							select: {
								currentGrade: true,
								admitted: true,
								outcome: true,
								finalGrade: true,
								nationalGrade: true
							}
						}
					}
				}),
				this.prisma.semesterGrade.findMany({
					where: {
						studentId,
						academicYear,
						status: SemesterGradeStatus.ACTIVE
					},
					select: {
						curriculumComponentTermId: true,
						finalGrade: true,
						nationalGrade: true,
						attempt: true,
						isAdjusted: true
					}
				})
			])

		const subgroupOf = new Map(
			subgroups.map(s => [s.curriculumComponentTermId, s.subgroupNumber])
		)
		const termIds = [
			...new Set([
				...sessions.map(s => s.curriculumComponentTermId),
				...grades.map(g => g.curriculumComponentTermId)
			])
		]
		const terms = await this.prisma.curriculumComponentTerm.findMany({
			where: { id: { in: termIds } },
			select: {
				id: true,
				semesterNumber: true,
				controlForm: true,
				workingTerms: WORKING_OVERRIDES_ARGS,
				component: {
					select: {
						name: true,
						code: true,
						section: { select: { sectionType: true } }
					}
				}
			}
		})

		const disciplines: MyJournalDisciplineDto[] = terms.map(term => {
			const mine = sessions.filter(
				s =>
					s.curriculumComponentTermId === term.id &&
					(s.subgroupNumber === 0 ||
						s.subgroupNumber === (subgroupOf.get(term.id) ?? 0))
			)
			const stats = {
				lessons: mine.length,
				present: 0,
				late: 0,
				absent: 0,
				excused: 0,
				madeUp: 0,
				averageGrade: null as number | null
			}
			const gradeValues: number[] = []
			const lessons = mine.map(s => {
				const r = s.records[0]
				if (r) {
					if (r.status === AttendanceStatus.PRESENT) stats.present++
					else if (r.status === AttendanceStatus.LATE) stats.late++
					else if (r.status === AttendanceStatus.ABSENT)
						stats.absent++
					else if (r.status === AttendanceStatus.EXCUSED)
						stats.excused++
					if (isAbsence(r.status) && r.madeUpAt) stats.madeUp++
					if (r.grade !== null) gradeValues.push(r.grade)
				}
				return {
					date: s.date.toISOString().slice(0, 10),
					lessonType: s.lessonType,
					topic: s.topic,
					status: r?.status ?? null,
					grade: r?.grade ?? null,
					madeUp: !!r?.madeUpAt
				}
			})
			stats.averageGrade =
				gradeValues.length > 0
					? Math.round(
							(gradeValues.reduce((a, b) => a + b, 0) /
								gradeValues.length) *
								100
						) / 100
					: null

			const termSheets = sheets
				.filter(sh => sh.curriculumComponentTermId === term.id)
				.sort(
					(a, b) =>
						KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
				)
			const sheetDtos: MyJournalSheetDto[] = termSheets.flatMap(sh => {
				const e = sh.entries[0]
				return e
					? [
							{
								kind: sh.kind,
								admitted: e.admitted,
								outcome: e.outcome,
								finalGrade: e.finalGrade,
								nationalGrade: e.nationalGrade,
								controlDate:
									sh.controlDate
										?.toISOString()
										.slice(0, 10) ?? null
							}
						]
					: []
			})
			const regular = termSheets.find(
				sh => sh.kind === GradeSheetKind.REGULAR
			)
			const result = grades.find(
				g => g.curriculumComponentTermId === term.id
			)

			return {
				componentTermId: term.id,
				subjectName: effectiveSubjectName(
					term.component.name,
					term.workingTerms
				),
				componentCode: term.component.code,
				semesterNumber: term.semesterNumber,
				gradeScale:
					SECTION_TO_SCALE[term.component.section.sectionType],
				controlForm: effectiveControlForm(
					term.controlForm,
					term.workingTerms
				),
				lessons,
				thematic: columns
					.filter(c => c.curriculumComponentTermId === term.id)
					.map(c => ({
						title: c.title,
						date: c.date.toISOString().slice(0, 10),
						value: c.grades[0]?.value ?? null,
						notAttested: c.grades[0]?.notAttested ?? false
					})),
				stats,
				currentGrade: regular?.entries[0]?.currentGrade ?? null,
				sheets: sheetDtos,
				result: result
					? {
							finalGrade: result.finalGrade,
							nationalGrade: result.nationalGrade,
							attempt: result.attempt,
							isAdjusted: result.isAdjusted
						}
					: null
			}
		})

		disciplines.sort(
			(a, b) =>
				a.semesterNumber - b.semesterNumber ||
				a.subjectName.localeCompare(b.subjectName, 'uk')
		)

		return {
			academicYear,
			groupName: student.group?.name ?? null,
			semesters: [
				...new Set(disciplines.map(d => d.semesterNumber))
			].sort((a, b) => a - b),
			disciplines
		}
	}
}
