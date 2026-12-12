import { ForbiddenException, Injectable } from '@nestjs/common'
import { AttendanceStatus, type Prisma } from '@prisma/client'

import {
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { SECTION_TO_SCALE } from '@/grades/grades.constants'
import {
	GROUP_LEADER_FULL_ACCESS_ROLES,
	GroupAccessService
} from '@/group-leader/group-access.service'
import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'

import { isCurrentSemester } from './attendance.calendar'
import {
	canViewJournalHistory,
	gradeMaxForScale,
	isElevated
} from './attendance.constants'
import { isAbsence } from './attendance.records'
import type { Actor } from './attendance.service'
import { AttendanceService } from './attendance.service'
import type {
	JournalGridCellDto,
	JournalGridColumnDto,
	JournalGridDto,
	JournalGridOptionDto,
	JournalGridOptionsQueryDto,
	JournalGridQueryDto,
	JournalGridStudentDto,
	JournalGridStudentFinalDto,
	JournalGridStudentStatsDto,
	JournalGridThematicCellDto,
	JournalGridThematicColumnDto,
	SaveGridCellsDto,
	SaveGridCellsResultDto
} from './dto/journal-grid.dto'
import {
	type GridKey,
	JournalAccessService,
	sessionWhere
} from './journal-access.service'
import { JournalColumnsService } from './journal-columns.service'
import { JournalFinalsService } from './journal-finals.service'
import { suggestThematic, thematicRange, type TopicMark } from './thematic'

/**
 * Зведений журнал дисципліни групи: студенти × заняття за семестр.
 * Читає ті самі LessonSession/AttendanceRecord, що й денний журнал
 * («Відвідуваність»), тож відмітки й оцінки однакові в обох місцях.
 *
 * Перегляд: викладач, що веде заняття дисципліни в групі (або закріплений за
 * нею в навантаженні), куратор групи, завідувач відділення (групи своїх
 * спеціальностей), заступник/директор/адміністратор. Редагування клітинки —
 * за правилами заняття (AttendanceService.canEditLesson + isWritable).
 */
@Injectable()
export class JournalGridService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly attendance: AttendanceService,
		private readonly groupAccess: GroupAccessService,
		private readonly access: JournalAccessService,
		private readonly columnsService: JournalColumnsService,
		private readonly finalsService: JournalFinalsService
	) {}

	// ── Options ────────────────────────────────────────────────────────────────

	public async listOptions(
		query: JournalGridOptionsQueryDto,
		actor: Actor
	): Promise<JournalGridOptionDto[]> {
		const teacherId = await this.access.resolveTeacherId(actor.userId)

		const where: Prisma.LessonSessionWhereInput = {
			academicYear: query.academicYear,
			deletedAt: null,
			...(query.groupId ? { groupId: query.groupId } : {})
		}
		if (!GROUP_LEADER_FULL_ACCESS_ROLES.includes(actor.role)) {
			const groupIds = [
				...(
					await this.groupAccess.accessibleGroups(
						actor.userId,
						actor.role
					)
				).keys()
			]
			const or: Prisma.LessonSessionWhereInput[] = []
			if (teacherId) or.push({ teacherId })
			if (groupIds.length > 0) or.push({ groupId: { in: groupIds } })
			if (or.length === 0) return []
			where.OR = or
		}

		const allGrouped = await this.prisma.lessonSession.groupBy({
			by: [
				'groupId',
				'curriculumComponentTermId',
				'academicYear',
				'semesterNumber'
			],
			where,
			_count: { _all: true }
		})
		// Викладач і куратор бачать лише поточний семестр (див. assertPeriodVisible).
		const today = new Date()
		const grouped = canViewJournalHistory(actor.role)
			? allGrouped
			: allGrouped.filter(g =>
					isCurrentSemester(g.academicYear, g.semesterNumber, today)
				)
		if (grouped.length === 0) return []

		const own = teacherId
			? await this.prisma.lessonSession.groupBy({
					by: [
						'groupId',
						'curriculumComponentTermId',
						'semesterNumber'
					],
					where: { ...where, teacherId }
				})
			: []
		const ownKeys = new Set(
			own.map(
				o =>
					`${o.groupId}:${o.curriculumComponentTermId}:${o.semesterNumber}`
			)
		)

		const [groups, terms] = await Promise.all([
			this.prisma.group.findMany({
				where: {
					id: { in: [...new Set(grouped.map(g => g.groupId))] }
				},
				select: { id: true, name: true }
			}),
			this.prisma.curriculumComponentTerm.findMany({
				where: {
					id: {
						in: [
							...new Set(
								grouped.map(g => g.curriculumComponentTermId)
							)
						]
					}
				},
				select: {
					id: true,
					workingTerms: WORKING_OVERRIDES_ARGS,
					component: { select: { name: true, code: true } }
				}
			})
		])
		const groupName = new Map(groups.map(g => [g.id, g.name]))
		const termById = new Map(terms.map(t => [t.id, t]))

		return grouped
			.map((g): JournalGridOptionDto => {
				const term = termById.get(g.curriculumComponentTermId)
				return {
					groupId: g.groupId,
					groupName: groupName.get(g.groupId) ?? '',
					componentTermId: g.curriculumComponentTermId,
					subjectName: term
						? effectiveSubjectName(
								term.component.name,
								term.workingTerms
							)
						: '',
					componentCode: term?.component.code ?? null,
					academicYear: g.academicYear,
					semesterNumber: g.semesterNumber,
					sessionCount: g._count._all,
					isOwn: ownKeys.has(
						`${g.groupId}:${g.curriculumComponentTermId}:${g.semesterNumber}`
					)
				}
			})
			.sort(
				(a, b) =>
					a.groupName.localeCompare(b.groupName, 'uk') ||
					a.semesterNumber - b.semesterNumber ||
					a.subjectName.localeCompare(b.subjectName, 'uk')
			)
	}

	// ── Grid ───────────────────────────────────────────────────────────────────

	public async getGrid(
		query: JournalGridQueryDto,
		actor: Actor
	): Promise<JournalGridDto> {
		const key: GridKey = {
			groupId: query.groupId,
			componentTermId: query.componentTermId,
			academicYear: query.academicYear,
			semesterNumber: query.semesterNumber
		}
		const teacherId = await this.access.resolveTeacherId(actor.userId)
		const access = await this.access.resolveAccess(key, actor, teacherId)
		if (!access) {
			throw new ForbiddenException(
				'Немає доступу до журналу цієї дисципліни групи.'
			)
		}

		const [group, term, sessions, students, subgroups, journalColumns] =
			await Promise.all([
				this.prisma.group.findUniqueOrThrow({
					where: { id: key.groupId },
					select: { name: true }
				}),
				this.prisma.curriculumComponentTerm.findUniqueOrThrow({
					where: { id: key.componentTermId },
					select: {
						workingTerms: WORKING_OVERRIDES_ARGS,
						component: {
							select: {
								name: true,
								code: true,
								section: { select: { sectionType: true } }
							}
						}
					}
				}),
				this.prisma.lessonSession.findMany({
					where: sessionWhere(key),
					orderBy: [{ date: 'asc' }, { slotNumber: 'asc' }],
					select: {
						id: true,
						date: true,
						slotNumber: true,
						subgroupNumber: true,
						lessonType: true,
						topic: true,
						teacherId: true,
						teacher: {
							select: {
								lastName: true,
								firstName: true,
								middleName: true
							}
						},
						records: {
							select: {
								studentId: true,
								status: true,
								grade: true,
								comment: true,
								madeUpAt: true
							}
						}
					}
				}),
				this.prisma.student.findMany({
					where: { groupId: key.groupId, ...activeStudentWhere() },
					select: { id: true, personFIO: true },
					orderBy: { personFIO: 'asc' }
				}),
				this.prisma.studentSubgroup.findMany({
					where: {
						groupId: key.groupId,
						curriculumComponentTermId: key.componentTermId
					},
					select: { studentId: true, subgroupNumber: true }
				}),
				this.prisma.journalColumn.findMany({
					where: {
						groupId: key.groupId,
						curriculumComponentTermId: key.componentTermId,
						academicYear: key.academicYear,
						semesterNumber: key.semesterNumber
					},
					orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
					select: {
						id: true,
						title: true,
						date: true,
						grades: {
							select: {
								studentId: true,
								value: true,
								notAttested: true,
								comment: true
							}
						}
					}
				})
			])

		const gradeScale = SECTION_TO_SCALE[term.component.section.sectionType]
		const subgroupOf = new Map(
			subgroups.map(s => [s.studentId, s.subgroupNumber])
		)

		const columns: JournalGridColumnDto[] = sessions.map(s => ({
			sessionId: s.id,
			date: s.date.toISOString().slice(0, 10),
			slotNumber: s.slotNumber,
			subgroupNumber: s.subgroupNumber,
			lessonType: s.lessonType,
			topic: s.topic,
			teacherId: s.teacherId,
			teacherName: shortName(s.teacher),
			canEdit:
				(isElevated(actor.role) || s.teacherId === teacherId) &&
				this.attendance.isWritable(s.date, actor.role)
		}))

		const recordMaps = sessions.map(
			s => new Map(s.records.map(r => [r.studentId, r]))
		)

		const canManageColumns = this.access.canManage(access)
		const thematicColumns: JournalGridThematicColumnDto[] =
			journalColumns.map(c => ({
				columnId: c.id,
				title: c.title,
				date: c.date.toISOString().slice(0, 10),
				canEdit:
					canManageColumns &&
					this.columnsService.canEditGrades(c.date, actor.role),
				canManage: canManageColumns
			}))
		const columnGradeMaps = journalColumns.map(
			c => new Map(c.grades.map(g => [g.studentId, g]))
		)
		// Заняття кожної теми: дата в (попередня колонка; ця колонка].
		const topicSessionIdx = journalColumns.map((c, ci) => {
			const prev = ci > 0 ? journalColumns[ci - 1].date.getTime() : null
			const to = c.date.getTime()
			return sessions.flatMap((s, si) => {
				const t = s.date.getTime()
				return t <= to && (prev === null || t > prev) ? [si] : []
			})
		})

		const rows: JournalGridStudentDto[] = students.map(st => {
			const subgroupNumber = subgroupOf.get(st.id) ?? 0
			const stats = emptyStats()
			const grades: number[] = []

			const cells = sessions.map((s, i): JournalGridCellDto | null => {
				if (
					s.subgroupNumber > 0 &&
					s.subgroupNumber !== subgroupNumber
				) {
					return null
				}
				stats.lessons++
				const r = recordMaps[i].get(st.id)
				if (!r) {
					return {
						status: null,
						grade: null,
						comment: null,
						madeUp: false
					}
				}
				countStatus(stats, r.status)
				if (isAbsence(r.status) && r.madeUpAt) stats.madeUp++
				if (r.grade !== null) grades.push(r.grade)
				return {
					status: r.status,
					grade: r.grade,
					comment: r.comment,
					madeUp: r.madeUpAt !== null
				}
			})

			stats.gradesCount = grades.length
			stats.averageGrade =
				grades.length > 0
					? Math.round(
							(grades.reduce((a, b) => a + b, 0) /
								grades.length) *
								100
						) / 100
					: null

			const thematic = journalColumns.map(
				(c, ci): JournalGridThematicCellDto => {
					const marks: TopicMark[] = topicSessionIdx[ci].flatMap(
						si => {
							const cell = cells[si]
							return cell && cell.status !== null
								? [
										{
											status: cell.status,
											grade: cell.grade,
											madeUp: cell.madeUp
										}
									]
								: []
						}
					)
					const g = columnGradeMaps[ci].get(st.id)
					return {
						value: g?.value ?? null,
						notAttested: g?.notAttested ?? false,
						comment: g?.comment ?? null,
						suggestion: suggestThematic(marks, gradeScale)
					}
				}
			)

			return {
				studentId: st.id,
				fullName: st.personFIO,
				subgroupNumber,
				cells,
				thematic,
				final: EMPTY_FINAL,
				stats
			}
		})

		// Підсумкові колонки рахуються з виставлених атестацій (не з пропозицій).
		const thematicResults = new Map(
			students.map(st => [
				st.id,
				columnGradeMaps.map(m => {
					const g = m.get(st.id)
					return {
						value: g?.value ?? null,
						notAttested: g?.notAttested ?? false
					}
				})
			])
		)
		const { finals, byStudent } = await this.finalsService.buildForGrid(
			key,
			actor,
			access,
			students.map(st => st.id),
			thematicResults
		)
		for (const row of rows) {
			row.final = byStudent.get(row.studentId) ?? EMPTY_FINAL
		}
		const { min: thematicMin, max: thematicMax } = thematicRange(gradeScale)

		return {
			groupId: key.groupId,
			groupName: group.name,
			componentTermId: key.componentTermId,
			subjectName: effectiveSubjectName(
				term.component.name,
				term.workingTerms
			),
			componentCode: term.component.code,
			academicYear: key.academicYear,
			semesterNumber: key.semesterNumber,
			gradeScale,
			gradeMax: gradeMaxForScale(gradeScale),
			thematicMin,
			thematicMax,
			access,
			canManageColumns,
			columns,
			thematicColumns,
			finals,
			students: rows
		}
	}

	/**
	 * Зберегти журнал: клітинки занять і оцінки атестацій однією транзакцією.
	 * Аудит пишеться після успішного запису.
	 */
	public async save(
		dto: SaveGridCellsDto,
		actor: Actor
	): Promise<SaveGridCellsResultDto> {
		const cells = dto.cells ?? []
		const thematic = dto.thematic ?? []
		const finals = dto.finals ?? []
		const annual = dto.annual ?? []
		const total =
			cells.length + thematic.length + finals.length + annual.length
		if (total === 0) return { updated: 0 }

		const [cellsPrepared, thematicPrepared, finalsPrepared] =
			await Promise.all([
				this.attendance.prepareGridCells(cells, actor),
				this.columnsService.prepareGrades(thematic, actor),
				this.finalsService.prepare(dto.key, finals, annual, actor)
			])
		await this.prisma.$transaction([
			...cellsPrepared.ops,
			...thematicPrepared.ops,
			...finalsPrepared.ops
		])
		await this.attendance.auditGridCells(actor, cellsPrepared.audits)
		await this.columnsService.auditGrades(actor, thematicPrepared.audits)
		await this.finalsService.writeAudits(actor, finalsPrepared.audits)
		return { updated: total }
	}
}

/** Заглушка до підрахунку підсумкових колонок. */
const EMPTY_FINAL: JournalGridStudentFinalDto = {
	currentGrade: null,
	currentSuggestion: { value: null, incomplete: false },
	admissionSuggestion: true,
	finalSuggestion: { finalGrade: null, nationalGrade: null },
	entries: [],
	result: null,
	recognized: false,
	annual: null
}

function emptyStats(): JournalGridStudentStatsDto {
	return {
		lessons: 0,
		present: 0,
		late: 0,
		absent: 0,
		excused: 0,
		madeUp: 0,
		gradesCount: 0,
		averageGrade: null
	}
}

function countStatus(
	stats: JournalGridStudentStatsDto,
	status: AttendanceStatus
): void {
	switch (status) {
		case AttendanceStatus.PRESENT:
			stats.present++
			break
		case AttendanceStatus.LATE:
			stats.late++
			break
		case AttendanceStatus.ABSENT:
			stats.absent++
			break
		case AttendanceStatus.EXCUSED:
			stats.excused++
			break
	}
}

/** «Прізвище І. П.» */
function shortName(t: {
	lastName: string
	firstName: string
	middleName: string | null
}): string {
	const initials = [t.firstName, t.middleName]
		.filter((p): p is string => !!p)
		.map(p => `${p.charAt(0)}.`)
		.join(' ')
	return initials ? `${t.lastName} ${initials}` : t.lastName
}
