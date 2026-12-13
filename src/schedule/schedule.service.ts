import {
	BadRequestException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import type {
	EducationForm,
	LessonType,
	Prisma,
	WeekParity
} from '@prisma/client'

import { parseDateOnly } from '@/attendance/attendance.calendar'
import {
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { parseGroupName } from '@/groups/group-name'
import {
	NotificationEvents,
	type SchedulesPublishedEvent
} from '@/notifications/notification.events'
import { PrismaService } from '@/prisma/prisma.service'

import type {
	DayScheduleQueryDto,
	PlacementOptionsQueryDto
} from './dto/schedule-query.dto'
import type {
	AutoAssignRoomsResultDto,
	AvailableSubjectDto,
	BlockingConflictDto,
	ClearScheduleResultDto,
	CopyScheduleDto,
	CreateScheduleEntryDto,
	CrossScheduleEntryDto,
	DayScheduleDto,
	DayScheduleGroupDto,
	EligibleGroupDto,
	MassReplaceDto,
	PlacementBlockerDto,
	PlacementOptionDto,
	PlacementOptionsDto,
	PublishManyResultDto,
	ScheduleDto,
	ScheduleEntryDto,
	SchedulePeriodDto,
	ScheduleProgressDto,
	ScheduleResponseDto,
	SetEntryLockDto,
	SetHomeroomDto,
	SetSchedulePeriodDto,
	SwapScheduleEntriesDto,
	UndoGenerationResultDto,
	UpdateScheduleEntryDto
} from './dto/schedule.dto'
import { ClearScheduleMode, CopyWeekSource } from './dto/schedule.dto'
import { resolveSchedulePeriod, toDateOnly } from './schedule-period'
import { fullTimePracticeWeeks, type PracticeWindow } from './schedule-practice'
import { planRoomReassignments } from './schedule-room-assign'
import {
	countSaturdays,
	entryActiveOnDate,
	type EntryDateRange,
	normalizeEntryDates,
	SATURDAY,
	saturdaySpan
} from './schedule-saturday'
import { ScheduleSettingsService } from './schedule-settings.service'
import {
	parseSnapshotEntries,
	reconcileSnapshot,
	reconciliationWarnings,
	type SnapshotEntry,
	type SnapshotReconciliation
} from './schedule-snapshot'
import { buildLessonDemand, type WorkloadTerm } from './schedule-workload'
import {
	DEFAULT_TEACHING_WEEKS,
	MAX_SLOTS_PER_DAY,
	toShift,
	WORKING_DAYS
} from './schedule.constants'
import {
	allocatePlacedAcrossLessonTypes,
	buildConflictIndex,
	concurrentSemesterNumbers,
	countCyclePairs,
	describeBlockingConflict,
	describeOccupants,
	detectConflicts,
	ENTRY_INCLUDE,
	type EntryRow,
	expandParity,
	isBlockingConflict,
	lessonBudgetKey,
	mapEntry,
	PeriodConflictIndex,
	resolveSemesterForTerm,
	resolveTeacher,
	semesterNumbersForTerm,
	SUBJECT_TEACHER_INCLUDE,
	TEACHER_MINI,
	teacherMiniRef,
	termOfSemester
} from './schedule.helpers'

/** Верхня межа періоду дії — захист від помилки в році (2026 → 2062). */
const MAX_PERIOD_MS = 366 * 24 * 60 * 60 * 1000

/** Види занять, що можуть потрапити в розклад, та поле годин у робочому терміні. */
const SCHEDULABLE_TYPES = [
	{ lessonType: 'LECTURE', field: 'lectureHours' },
	{ lessonType: 'PRACTICE', field: 'practicalHours' },
	{ lessonType: 'LAB', field: 'labHours' },
	{ lessonType: 'SEMINAR', field: 'seminarHours' },
	{ lessonType: 'CONSULTATION', field: 'consultationHours' }
] as const

/**
 * Компоненти РНП, що ставляться в сітку парами. Практика — ні: це період за
 * наказом (GroupPracticePeriod), протягом якого аудиторних занять немає
 * (Положення про практичну підготовку ФПО, наказ МОН № 510, пп. 2.3, 4.5).
 */
const LESSON_COMPONENT_WHERE = {
	componentType: { not: 'PRACTICE' }
} satisfies Prisma.CurriculumComponentWhereInput

@Injectable()
export class ScheduleService {
	private readonly logger = new Logger(ScheduleService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly settingsService: ScheduleSettingsService,
		private readonly events: EventEmitter2
	) {}

	/** Ліміт пар на день для форми навчання групи цього РНП (ТЗ §3.4). */
	private async resolveMaxPairsPerDay(
		workingCurriculumId: string
	): Promise<number | null> {
		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id: workingCurriculumId },
			select: {
				version: {
					select: { curriculum: { select: { educationForm: true } } }
				}
			}
		})
		return this.settingsService.maxPairsForForm(
			wc?.version.curriculum.educationForm ?? null
		)
	}

	// ── Resolution ───────────────────────────────────────────────────────────

	/**
	 * РНП групи на навчальний рік.
	 *
	 * Спочатку перевіряє явну операційну прив'язку (GroupWorkingCurriculumAssignment).
	 * Якщо її немає — резолвить через нормативну прив'язку версії плану
	 * (GroupCurriculumAssignment.isActive → versionId) і WorkingCurriculum цього року,
	 * як це робить модуль педагогічного навантаження.
	 */
	/**
	 * Семестр навчального року (1 = осінній, 2 = весняний), яким оперує API
	 * розкладу, → наскрізний семестр групи з її РНП на рік. Без РНП повертає
	 * позицію як є: читання розкладу саме повідомить про відсутність РНП.
	 */
	public async planSemester(
		groupId: string,
		academicYear: string,
		semester: number
	): Promise<number> {
		const workingCurriculumId = await this.resolveWorkingCurriculumId(
			groupId,
			academicYear
		)
		if (!workingCurriculumId) return semester
		const wc = await this.prisma.workingCurriculum.findUniqueOrThrow({
			where: { id: workingCurriculumId },
			select: { semesterNumbers: true }
		})
		const term = termOfSemester(semester)
		const resolved = resolveSemesterForTerm(wc.semesterNumbers, term)
		if (resolved === null) {
			throw new BadRequestException(
				`У РНП групи на ${academicYear} немає ${term === 1 ? 'першого (осіннього)' : 'другого (весняного)'} семестру.`
			)
		}
		return resolved
	}

	public async resolveWorkingCurriculumId(
		groupId: string,
		academicYear: string
	): Promise<string | null> {
		const explicit =
			await this.prisma.groupWorkingCurriculumAssignment.findUnique({
				where: { groupId_academicYear: { groupId, academicYear } },
				select: { workingCurriculumId: true, isActive: true }
			})
		// Знята (неактивна) прив'язка ігнорується — падаємо на нормативну.
		if (explicit?.isActive) return explicit.workingCurriculumId

		const assignment =
			await this.prisma.groupCurriculumAssignment.findFirst({
				where: { groupId, isActive: true },
				select: { versionId: true }
			})
		if (!assignment) return null

		const wc = await this.prisma.workingCurriculum.findUnique({
			where: {
				versionId_academicYear: {
					versionId: assignment.versionId,
					academicYear
				}
			},
			select: { id: true }
		})
		return wc?.id ?? null
	}

	/**
	 * Робочі терміни РНП на семестр у формі, придатній для розрахунку норми.
	 * Спільне джерело для генератора й індикатора прогресу (Фаза 5).
	 */
	public async loadWorkloadTerms(
		workingCurriculumId: string,
		semesterNumber: number
	): Promise<WorkloadTerm[]> {
		const rows = await this.prisma.workingCurriculumComponentTerm.findMany({
			where: {
				workingCurriculumId,
				componentTerm: {
					semesterNumber,
					component: LESSON_COMPONENT_WHERE
				}
			},
			include: {
				componentTerm: {
					include: {
						component: {
							select: {
								code: true,
								name: true,
								orderIndex: true
							}
						}
					}
				}
			},
			orderBy: { componentTerm: { component: { orderIndex: 'asc' } } }
		})

		return rows.map(r => ({
			componentTermId: r.componentTermId,
			componentCode: r.componentTerm.component.code,
			subjectName: effectiveSubjectName(r.componentTerm.component.name, [
				r
			]),
			subgroupCount: r.subgroupCount,
			lectureHours: r.lectureHours,
			practicalHours: r.practicalHours,
			labHours: r.labHours,
			seminarHours: r.seminarHours,
			consultationHours: r.consultationHours,
			weeklyLectureHours: r.weeklyLectureHours,
			weeklyPracticalHours: r.weeklyPracticalHours
		}))
	}

	/**
	 * Тижнів теоретичного навчання в семестрі за академічним календарем версії
	 * плану; якщо календар не заповнено — орієнтовний fallback.
	 */
	public async resolveTeachingWeeks(
		versionId: string,
		semesterNumber: number
	): Promise<number> {
		const count = await this.prisma.academicCalendarEntry.count({
			where: { versionId, semesterNumber, weekType: 'INSTRUCTION' }
		})
		return count > 0 ? count : DEFAULT_TEACHING_WEEKS
	}

	/**
	 * Тижні теоретичного навчання для норми пар групи в семестрі.
	 *
	 * Якщо графік навчального процесу заповнено, а період розкладу не задано —
	 * беремо тижні INSTRUCTION з графіка: практика там уже окремими тижнями.
	 * Інакше — тижні періоду дії розкладу (збереженого або типового) мінус тижні
	 * суцільної практики групи в цьому періоді (Типове положення, п. 9.2).
	 * Не менше одного тижня, щоб норма не ділилась на нуль.
	 */
	public async resolveLessonWeeks(
		groupId: string,
		academicYear: string,
		semesterNumber: number,
		versionId: string
	): Promise<number> {
		const [calendarWeeks, stored, practices] = await Promise.all([
			this.prisma.academicCalendarEntry.count({
				where: { versionId, semesterNumber, weekType: 'INSTRUCTION' }
			}),
			this.prisma.schedule.findUnique({
				where: {
					groupId_academicYear_semesterNumber: {
						groupId,
						academicYear,
						semesterNumber
					}
				},
				select: { validFrom: true, validTo: true }
			}),
			this.loadPracticeWindows(groupId, academicYear)
		])
		const storedPeriod = stored ?? { validFrom: null, validTo: null }
		const hasStored =
			storedPeriod.validFrom !== null || storedPeriod.validTo !== null
		if (calendarWeeks > 0 && !hasStored) return calendarWeeks

		const period = resolveSchedulePeriod(
			storedPeriod,
			academicYear,
			semesterNumber,
			calendarWeeks > 0 ? calendarWeeks : DEFAULT_TEACHING_WEEKS
		)
		const practiceWeeks = fullTimePracticeWeeks(
			practices,
			period.validFrom,
			period.validTo
		)
		return Math.max(1, period.weeks - practiceWeeks)
	}

	/** Періоди практики групи за навчальний рік — для розрахунків розкладу/журналу. */
	public loadPracticeWindows(
		groupId: string,
		academicYear: string
	): Promise<PracticeWindow[]> {
		return this.prisma.groupPracticePeriod.findMany({
			where: { groupId, academicYear },
			select: {
				dateFrom: true,
				dateTo: true,
				mode: true,
				daysOfWeek: true,
				slotFrom: true,
				slotTo: true
			},
			orderBy: { dateFrom: 'asc' }
		})
	}

	/**
	 * Періоди дії для набору розкладів: збережений або типовий (від початку
	 * семестру на тижні навчання за графіком). Тижні навчання рахуються одним
	 * groupBy на всі версії планів, а не запитом на кожен розклад.
	 */
	public async resolvePeriods(
		schedules: readonly {
			id: string
			workingCurriculumId: string
			academicYear: string
			semesterNumber: number
			validFrom: Date | null
			validTo: Date | null
		}[]
	): Promise<Map<string, SchedulePeriodDto>> {
		if (schedules.length === 0) return new Map()

		const curricula = await this.prisma.workingCurriculum.findMany({
			where: {
				id: {
					in: [...new Set(schedules.map(s => s.workingCurriculumId))]
				}
			},
			select: { id: true, versionId: true }
		})
		const versionOf = new Map(curricula.map(c => [c.id, c.versionId]))

		const counts = await this.prisma.academicCalendarEntry.groupBy({
			by: ['versionId', 'semesterNumber'],
			where: {
				versionId: { in: [...new Set(versionOf.values())] },
				weekType: 'INSTRUCTION'
			},
			_count: { _all: true }
		})
		const weeksOf = new Map(
			counts.map(c => [
				`${c.versionId}:${c.semesterNumber}`,
				c._count._all
			])
		)

		const result = new Map<string, SchedulePeriodDto>()
		for (const s of schedules) {
			const versionId = versionOf.get(s.workingCurriculumId)
			const teachingWeeks =
				(versionId &&
					weeksOf.get(`${versionId}:${s.semesterNumber}`)) ||
				DEFAULT_TEACHING_WEEKS
			const period = resolveSchedulePeriod(
				s,
				s.academicYear,
				s.semesterNumber,
				teachingWeeks
			)
			result.set(s.id, {
				validFrom: toDateOnly(period.validFrom),
				validTo: toDateOnly(period.validTo),
				weeks: period.weeks,
				teachingWeeks,
				isCustom: period.isCustom
			})
		}
		return result
	}

	/** Період дії розкладу як дати (UTC-північ) — межі для суботніх пар. */
	public async periodBoundsOf(
		scheduleId: string
	): Promise<{ validFrom: Date; validTo: Date }> {
		const schedule = await this.prisma.schedule.findUniqueOrThrow({
			where: { id: scheduleId },
			select: {
				id: true,
				workingCurriculumId: true,
				academicYear: true,
				semesterNumber: true,
				validFrom: true,
				validTo: true
			}
		})
		const period = (await this.resolvePeriods([schedule])).get(
			schedule.id
		) as SchedulePeriodDto
		return {
			validFrom: parseDateOnly(period.validFrom),
			validTo: parseDateOnly(period.validTo)
		}
	}

	/**
	 * Межі дат заняття для його дня. Період розкладу потрібен лише суботі —
	 * для Пн–Пт його не вантажимо.
	 */
	private async entryDatesFor(
		scheduleId: string,
		dayOfWeek: number,
		dateFrom: string | null | undefined,
		dateTo: string | null | undefined
	): Promise<EntryDateRange> {
		if (dayOfWeek !== SATURDAY) return { dateFrom: null, dateTo: null }
		return normalizeEntryDates(
			dayOfWeek,
			dateFrom,
			dateTo,
			await this.periodBoundsOf(scheduleId)
		)
	}

	/** Усі записи розкладів цього (рік + семестр) по всіх групах — для конфліктів. */
	private async loadPeriodEntries(
		academicYear: string,
		semesterNumber: number
	): Promise<EntryRow[]> {
		return this.prisma.scheduleEntry.findMany({
			where: {
				schedule: {
					academicYear,
					semesterNumber: {
						in: concurrentSemesterNumbers(semesterNumber)
					}
				}
			},
			include: ENTRY_INCLUDE
		})
	}

	/**
	 * scheduleId → зміна й назва групи для розкладів (Фаза 6).
	 * Зміна потрібна розрахунку конфліктів (різні зміни = різний реальний час),
	 * назва — щоб у конфлікті було видно, КИМ зайнятий викладач/аудиторія.
	 */
	private async loadScheduleMeta(where: Prisma.ScheduleWhereInput): Promise<{
		shifts: Map<string, number>
		groupNames: Map<string, string>
	}> {
		const schedules = await this.prisma.schedule.findMany({
			where,
			select: { id: true, group: { select: { shift: true, name: true } } }
		})
		return {
			shifts: new Map(schedules.map(s => [s.id, s.group.shift])),
			groupNames: new Map(schedules.map(s => [s.id, s.group.name]))
		}
	}

	/** Індекс конфліктів періоду разом зі змінами й назвами груп. */
	private async buildPeriodIndex(
		academicYear: string,
		semesterNumber: number
	): Promise<PeriodConflictIndex> {
		const [entries, meta] = await Promise.all([
			this.loadPeriodEntries(academicYear, semesterNumber),
			this.loadScheduleMeta({
				academicYear,
				semesterNumber: {
					in: concurrentSemesterNumbers(semesterNumber)
				}
			})
		])
		return buildConflictIndex(entries, meta.shifts, meta.groupNames)
	}

	// ── Read ─────────────────────────────────────────────────────────────────

	public async getSchedule(
		groupId: string,
		academicYear: string,
		semesterNumber: number
	): Promise<ScheduleResponseDto> {
		const workingCurriculumId = await this.resolveWorkingCurriculumId(
			groupId,
			academicYear
		)
		if (!workingCurriculumId) {
			return {
				hasWorkingCurriculum: false,
				workingCurriculumId: null,
				schedule: null,
				warnings: [
					'Для цієї групи не заповнено робочий навчальний план на обраний рік. ' +
						'Спочатку прив’яжіть РНП, потім згенеруйте розклад.'
				]
			}
		}

		const schedule = await this.prisma.schedule.findUnique({
			where: {
				groupId_academicYear_semesterNumber: {
					groupId,
					academicYear,
					semesterNumber
				}
			},
			include: {
				group: {
					include: { _count: { select: { students: true } } }
				},
				generationSnapshot: { select: { createdAt: true } },
				entries: { include: ENTRY_INCLUDE }
			}
		})

		if (!schedule) {
			return {
				hasWorkingCurriculum: true,
				workingCurriculumId,
				schedule: null,
				warnings: []
			}
		}

		const conflictIndex = await this.buildPeriodIndex(
			academicYear,
			semesterNumber
		)
		const groupSize = schedule.group._count.students
		const maxPairsPerDay = await this.resolveMaxPairsPerDay(
			schedule.workingCurriculumId
		)
		const periods = await this.resolvePeriods([schedule])

		return {
			hasWorkingCurriculum: true,
			workingCurriculumId,
			schedule: {
				id: schedule.id,
				groupId: schedule.groupId,
				groupName: schedule.group.name,
				workingCurriculumId: schedule.workingCurriculumId,
				academicYear: schedule.academicYear,
				semesterNumber: termOfSemester(schedule.semesterNumber),
				planSemesterNumber: schedule.semesterNumber,
				status: schedule.status,
				generatedAt: schedule.generatedAt?.toISOString() ?? null,
				shift: schedule.group.shift,
				homeroomDayOfWeek: schedule.homeroomDayOfWeek,
				undoAvailableAt:
					schedule.generationSnapshot?.createdAt.toISOString() ??
					null,
				period: periods.get(schedule.id) as SchedulePeriodDto,
				entries: schedule.entries.map(e =>
					mapEntry(e, schedule.id, conflictIndex, {
						groupSize,
						maxPairsPerDay: maxPairsPerDay ?? undefined
					})
				)
			},
			warnings: []
		}
	}

	/** Серіалізує Schedule у DTO, перерахувавши конфлікти по періоду. */
	public async toScheduleDto(scheduleId: string): Promise<ScheduleDto> {
		const schedule = await this.prisma.schedule.findUnique({
			where: { id: scheduleId },
			include: {
				group: {
					include: { _count: { select: { students: true } } }
				},
				generationSnapshot: { select: { createdAt: true } },
				entries: { include: ENTRY_INCLUDE }
			}
		})
		if (!schedule) throw new NotFoundException('Розклад не знайдено.')

		const conflictIndex = await this.buildPeriodIndex(
			schedule.academicYear,
			schedule.semesterNumber
		)
		const groupSize = schedule.group._count.students
		const maxPairsPerDay = await this.resolveMaxPairsPerDay(
			schedule.workingCurriculumId
		)
		const periods = await this.resolvePeriods([schedule])

		return {
			id: schedule.id,
			groupId: schedule.groupId,
			groupName: schedule.group.name,
			workingCurriculumId: schedule.workingCurriculumId,
			academicYear: schedule.academicYear,
			semesterNumber: termOfSemester(schedule.semesterNumber),
			planSemesterNumber: schedule.semesterNumber,
			status: schedule.status,
			generatedAt: schedule.generatedAt?.toISOString() ?? null,
			shift: schedule.group.shift,
			homeroomDayOfWeek: schedule.homeroomDayOfWeek,
			undoAvailableAt:
				schedule.generationSnapshot?.createdAt.toISOString() ?? null,
			period: periods.get(schedule.id) as SchedulePeriodDto,
			entries: schedule.entries.map(e =>
				mapEntry(e, schedule.id, conflictIndex, {
					groupSize,
					maxPairsPerDay: maxPairsPerDay ?? undefined
				})
			)
		}
	}

	// ── Легкий перерахунок підмножини записів ──────────────────────────────────

	/**
	 * Заняття, що можуть конфліктувати з цільовими: ті, що перетинаються з ними
	 * у часі (по всіх групах періоду), плюс усі заняття цього розкладу в ті самі
	 * дні (потрібні для рангу пари в ліміті пар на день).
	 *
	 * Дешевша альтернатива `loadPeriodEntries` для point-мутацій: вантажить
	 * кілька клітинок замість усього періоду.
	 */
	private async loadRelevantEntries(
		scheduleId: string,
		academicYear: string,
		semesterNumber: number,
		targets: { dayOfWeek: number; slotNumber: number }[]
	): Promise<EntryRow[]> {
		if (targets.length === 0) return []
		const days = [...new Set(targets.map(t => t.dayOfWeek))]
		const slots = [...new Set(targets.map(t => t.slotNumber))]

		return this.prisma.scheduleEntry.findMany({
			where: {
				OR: [
					{
						dayOfWeek: { in: days },
						slotNumber: { in: slots },
						schedule: { academicYear, semesterNumber }
					},
					{ scheduleId, dayOfWeek: { in: days } }
				]
			},
			include: ENTRY_INCLUDE
		})
	}

	/**
	 * Перераховує конфлікти лише для заданих занять одного розкладу.
	 * Повертає DTO тільки цих занять — без серіалізації всього розкладу.
	 */
	public async recalcEntries(
		scheduleId: string,
		entryIds: string[]
	): Promise<ScheduleEntryDto[]> {
		if (entryIds.length === 0) return []

		const schedule = await this.prisma.schedule.findUnique({
			where: { id: scheduleId },
			select: {
				academicYear: true,
				semesterNumber: true,
				workingCurriculumId: true,
				group: { select: { _count: { select: { students: true } } } }
			}
		})
		if (!schedule) throw new NotFoundException('Розклад не знайдено.')

		const rows = await this.prisma.scheduleEntry.findMany({
			where: { id: { in: entryIds }, scheduleId },
			include: ENTRY_INCLUDE
		})
		if (rows.length === 0) return []

		const relevant = await this.loadRelevantEntries(
			scheduleId,
			schedule.academicYear,
			schedule.semesterNumber,
			rows
		)
		const meta = await this.loadScheduleMeta({
			id: { in: [...new Set(relevant.map(r => r.scheduleId))] }
		})
		const conflictIndex = buildConflictIndex(
			relevant,
			meta.shifts,
			meta.groupNames
		)
		const maxPairsPerDay = await this.resolveMaxPairsPerDay(
			schedule.workingCurriculumId
		)

		return rows.map(row =>
			mapEntry(row, scheduleId, conflictIndex, {
				groupSize: schedule.group._count.students,
				maxPairsPerDay: maxPairsPerDay ?? undefined
			})
		)
	}

	// ── All groups (зведений перегляд) ─────────────────────────────────────────

	/**
	 * Розклади всіх груп за навчальний рік (для зведеного перегляду «Усі групи»).
	 * Конфлікти не обчислюються (це перегляд) — entries.conflicts завжди порожні.
	 */
	public async getAllSchedules(academicYear: string): Promise<ScheduleDto[]> {
		const schedules = await this.prisma.schedule.findMany({
			where: { academicYear },
			include: {
				group: true,
				generationSnapshot: { select: { createdAt: true } },
				entries: { include: ENTRY_INCLUDE }
			},
			orderBy: { group: { name: 'asc' } }
		})
		const periods = await this.resolvePeriods(schedules)

		return schedules.map(s => ({
			id: s.id,
			groupId: s.groupId,
			groupName: s.group.name,
			workingCurriculumId: s.workingCurriculumId,
			academicYear: s.academicYear,
			semesterNumber: termOfSemester(s.semesterNumber),
			planSemesterNumber: s.semesterNumber,
			status: s.status,
			generatedAt: s.generatedAt?.toISOString() ?? null,
			shift: s.group.shift,
			homeroomDayOfWeek: s.homeroomDayOfWeek,
			undoAvailableAt:
				s.generationSnapshot?.createdAt.toISOString() ?? null,
			period: periods.get(s.id) as SchedulePeriodDto,
			entries: s.entries.map(e => mapEntry(e, s.id, []))
		}))
	}

	// ── Eligible groups (для селектора) ────────────────────────────────────────

	public async getEligibleGroups(
		academicYear: string
	): Promise<EligibleGroupDto[]> {
		// Групи, що мають активну нормативну прив'язку до версії плану.
		// Архівним групам розклад не складають, тож їх одразу відсікаємо.
		const assignments =
			await this.prisma.groupCurriculumAssignment.findMany({
				where: { isActive: true, group: { archivedAt: null } },
				select: {
					groupId: true,
					versionId: true,
					group: { select: { name: true, shift: true } },
					curriculum: { select: { educationForm: true } }
				}
			})

		// Робочі плани цього навчального року: versionId → { wcId, semesterNumbers }.
		const workingCurricula = await this.prisma.workingCurriculum.findMany({
			where: { academicYear },
			select: { id: true, versionId: true, semesterNumbers: true }
		})
		const wcByVersion = new Map(workingCurricula.map(w => [w.versionId, w]))

		// Унікалізуємо по групі (одна активна версія на групу).
		const seen = new Set<string>()
		const rows: {
			groupId: string
			groupName: string
			versionId: string
			shift: number
			educationForm: EducationForm
		}[] = []
		for (const a of assignments) {
			if (seen.has(a.groupId)) continue
			seen.add(a.groupId)
			rows.push({
				groupId: a.groupId,
				groupName: a.group.name,
				versionId: a.versionId,
				shift: a.group.shift,
				educationForm: a.curriculum.educationForm
			})
		}

		const courseByGroup = await this.resolveGroupCourses(rows)

		const result: EligibleGroupDto[] = rows.map(row => {
			const wc = wcByVersion.get(row.versionId) ?? null
			return {
				groupId: row.groupId,
				groupName: row.groupName,
				hasWorkingCurriculum: !!wc,
				workingCurriculumId: wc?.id ?? null,
				planSemesterNumbers: wc?.semesterNumbers ?? [],
				shift: row.shift,
				educationForm: row.educationForm,
				course: courseByGroup.get(row.groupId) ?? null
			}
		})

		return result.sort((x, y) =>
			x.groupName.localeCompare(y.groupName, 'uk')
		)
	}

	/**
	 * Курс (паралель) для набору груп.
	 *
	 * Основне джерело — `Student.courseId` із ЄДЕБО (одним запитом на всі групи,
	 * не N+1). Якщо в групі немає студентів або курс не заповнено, розбираємо
	 * назву групи (`119-Д` → 1), бо назва кодує курс у обох форматах закладу.
	 */
	private async resolveGroupCourses(
		groups: readonly { groupId: string; groupName: string }[]
	): Promise<Map<string, number | null>> {
		const result = new Map<string, number | null>()
		if (groups.length === 0) return result

		const students = await this.prisma.student.findMany({
			where: {
				groupId: { in: groups.map(g => g.groupId) },
				courseId: { not: null }
			},
			distinct: ['groupId'],
			orderBy: { createdAt: 'asc' },
			select: { groupId: true, courseId: true }
		})
		const fromEdbo = new Map(
			students
				.filter(
					(s): s is { groupId: string; courseId: number } =>
						s.groupId !== null && s.courseId !== null
				)
				.map(s => [s.groupId, s.courseId])
		)

		for (const g of groups) {
			result.set(
				g.groupId,
				fromEdbo.get(g.groupId) ??
					parseGroupName(g.groupName)?.course ??
					null
			)
		}
		return result
	}

	// ── Available subjects (для діалогу ручного додавання) ──────────────────────

	public async getAvailableSubjects(
		groupId: string,
		academicYear: string,
		semesterNumber: number
	): Promise<AvailableSubjectDto[]> {
		const workingCurriculumId = await this.resolveWorkingCurriculumId(
			groupId,
			academicYear
		)
		if (!workingCurriculumId) return []

		const workingTerms =
			await this.prisma.workingCurriculumComponentTerm.findMany({
				where: {
					workingCurriculumId,
					componentTerm: {
						semesterNumber,
						component: LESSON_COMPONENT_WHERE
					}
				},
				include: {
					componentTerm: {
						include: {
							component: {
								select: {
									code: true,
									name: true,
									orderIndex: true
								}
							}
						}
					}
				}
			})

		const subjects =
			await this.prisma.teacherLoadSubjectAssignment.findMany({
				where: { workingCurriculumId },
				include: SUBJECT_TEACHER_INCLUDE
			})

		return workingTerms
			.map((wt): AvailableSubjectDto => {
				const lessonOptions = SCHEDULABLE_TYPES.filter(
					({ field }) => (wt[field] ?? 0) > 0
				).map(({ lessonType }) => ({
					lessonType,
					defaultTeacher: teacherMiniRef(
						resolveTeacher(
							subjects,
							wt.componentTermId,
							groupId,
							lessonType,
							wt.subgroupCount >= 2 ? 1 : null
						)
					)
				}))
				return {
					curriculumComponentTermId: wt.componentTermId,
					componentCode: wt.componentTerm.component.code,
					componentName: effectiveSubjectName(
						wt.componentTerm.component.name,
						[wt]
					),
					planSemesterNumber: wt.componentTerm.semesterNumber,
					subgroupCount: wt.subgroupCount,
					lessonOptions
				}
			})
			.filter(s => s.lessonOptions.length > 0)
	}

	// ── Денна сітка всіх груп (Фаза 7) ─────────────────────────────────────────

	/**
	 * Розклад УСІХ груп на конкретний день тижня — рядки-групи × колонки-пари.
	 *
	 * На відміну від `/schedule/all` тут рахуються конфлікти: це той екран, де
	 * видно, що викладач стоїть одночасно у двох групах.
	 */
	public async getDaySchedule(
		query: DayScheduleQueryDto
	): Promise<DayScheduleDto> {
		const { academicYear, dayOfWeek, weekParity } = query
		const term = query.term as 1 | 2
		const semesterNumbers = semesterNumbersForTerm(term)

		const schedules = await this.prisma.schedule.findMany({
			where: {
				academicYear,
				semesterNumber: { in: semesterNumbers },
				group: { archivedAt: null }
			},
			include: {
				group: {
					select: {
						name: true,
						shift: true,
						_count: { select: { students: true } }
					}
				},
				entries: { where: { dayOfWeek }, include: ENTRY_INCLUDE }
			},
			orderBy: { group: { name: 'asc' } }
		})

		// Індекс будуємо по ВСЬОМУ періоду, а не лише по цьому дню: конфлікт
		// визначається перетином у часі, і він завжди в межах одного дня, але
		// ліміт пар на день рахує всі слоти дня — тож повний зріз безпечніший.
		const conflictIndex = await this.buildPeriodIndex(
			academicYear,
			semesterNumbers[0]
		)

		const wantedWeeks = expandParity(weekParity)
		const groups: DayScheduleGroupDto[] = []
		let maxSlotNumber = MAX_SLOTS_PER_DAY
		// Субота: лише пари, що діють у вибрану суботу.
		const saturdayDate =
			dayOfWeek === SATURDAY && query.date
				? parseDateOnly(query.date)
				: null

		for (const schedule of schedules) {
			const visible = schedule.entries.filter(
				e =>
					expandParity(e.weekParity).some(w =>
						wantedWeeks.includes(w)
					) &&
					(!saturdayDate || entryActiveOnDate(e, saturdayDate))
			)
			const maxPairsPerDay = await this.resolveMaxPairsPerDay(
				schedule.workingCurriculumId
			)
			if (maxPairsPerDay != null && maxPairsPerDay > maxSlotNumber) {
				maxSlotNumber = maxPairsPerDay
			}
			for (const e of visible) {
				if (e.slotNumber > maxSlotNumber) maxSlotNumber = e.slotNumber
			}

			groups.push({
				groupId: schedule.groupId,
				groupName: schedule.group.name,
				scheduleId: schedule.id,
				status: schedule.status,
				planSemesterNumber: schedule.semesterNumber,
				shift: schedule.group.shift,
				entries: visible.map(e =>
					mapEntry(e, schedule.id, conflictIndex, {
						groupSize: schedule.group._count.students,
						maxPairsPerDay: maxPairsPerDay ?? undefined
					})
				)
			})
		}

		return {
			academicYear,
			term,
			dayOfWeek,
			weekParity,
			maxSlotNumber,
			mixedShifts: new Set(groups.map(g => g.shift)).size > 1,
			groups
		}
	}

	// ── Масове очищення розкладу (Фаза 7) ──────────────────────────────────────

	/**
	 * Видаляє заняття групи. `KEEP_LOCKED` лишає закріплені — а оскільки ручне
	 * створення й редагування закріплюють автоматично (Фаза 1), це те саме, що
	 * «видалити лише згенероване».
	 */
	public async clearSchedule(
		scheduleId: string,
		mode: ClearScheduleMode
	): Promise<ClearScheduleResultDto> {
		const schedule = await this.prisma.schedule.findUnique({
			where: { id: scheduleId },
			select: { id: true }
		})
		if (!schedule) throw new NotFoundException('Розклад не знайдено.')

		const keepLocked = mode === ClearScheduleMode.KEEP_LOCKED
		const where = keepLocked
			? { scheduleId, isLocked: false }
			: { scheduleId }

		const [deleted, keptLockedCount] = await this.prisma.$transaction([
			this.prisma.scheduleEntry.deleteMany({ where }),
			this.prisma.scheduleEntry.count({
				where: { scheduleId, isLocked: true }
			})
		])

		return {
			schedule: await this.toScheduleDto(scheduleId),
			deletedCount: deleted.count,
			keptLockedCount: keepLocked ? keptLockedCount : 0
		}
	}

	// ── Копіювання тижня (непарний ↔ парний) ────────────────────────────────────

	/**
	 * Робить протилежний тиждень копією обраного: заняття лише цільового тижня
	 * видаляються, заняття лише тижня-джерела дублюються з протилежною парністю.
	 * Заняття «щотижня» вже стоять в обох тижнях — їх не чіпаємо.
	 *
	 * Одна транзакція: тиждень не може лишитися наполовину скопійованим.
	 * Копії закріплені — це ручна дія диспетчера, як і створення заняття.
	 */
	public async copyWeek(
		scheduleId: string,
		from: CopyWeekSource
	): Promise<{
		scheduleId: string
		copiedCount: number
		replacedCount: number
	}> {
		const schedule = await this.prisma.schedule.findUnique({
			where: { id: scheduleId },
			select: { id: true }
		})
		if (!schedule) throw new NotFoundException('Розклад не знайдено.')

		const source: WeekParity = from === CopyWeekSource.ODD ? 'ODD' : 'EVEN'
		const target: WeekParity = source === 'ODD' ? 'EVEN' : 'ODD'

		const sourceEntries = await this.prisma.scheduleEntry.findMany({
			where: { scheduleId, weekParity: source }
		})

		const [replaced, created] = await this.prisma.$transaction([
			this.prisma.scheduleEntry.deleteMany({
				where: { scheduleId, weekParity: target }
			}),
			this.prisma.scheduleEntry.createMany({
				data: sourceEntries.map(e => ({
					scheduleId,
					dayOfWeek: e.dayOfWeek,
					slotNumber: e.slotNumber,
					weekParity: target,
					lessonType: e.lessonType,
					subgroupNumber: e.subgroupNumber,
					curriculumComponentTermId: e.curriculumComponentTermId,
					teacherId: e.teacherId,
					classroomId: e.classroomId,
					onlineUrl: e.onlineUrl,
					isLocked: true
				}))
			})
		])

		return {
			scheduleId,
			copiedCount: created.count,
			replacedCount: replaced.count
		}
	}

	// ── Прогрес і пул нерозставлених пар (Фаза 5) ──────────────────────────────

	/**
	 * Скільки пар кожної (дисципліна × вид заняття) треба за РНП і скільки вже
	 * стоїть у сітці. Пул нерозставлених — це позиції з `remainingPairs > 0`.
	 *
	 * Норму рахує те саме ядро, що й генератор (`buildLessonDemand`), інакше
	 * пул розійшовся б із тим, що генератор реально ставить.
	 */
	public async getProgress(
		groupId: string,
		academicYear: string,
		semesterNumber: number
	): Promise<ScheduleProgressDto> {
		const workingCurriculumId = await this.resolveWorkingCurriculumId(
			groupId,
			academicYear
		)
		if (!workingCurriculumId) {
			return {
				hasWorkingCurriculum: false,
				totalRequiredPairs: 0,
				totalPlacedPairs: 0,
				totalRemainingPairs: 0,
				items: []
			}
		}

		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id: workingCurriculumId },
			select: { versionId: true }
		})

		const [terms, subjects, entries] = await Promise.all([
			this.loadWorkloadTerms(workingCurriculumId, semesterNumber),
			this.prisma.teacherLoadSubjectAssignment.findMany({
				where: { workingCurriculumId },
				include: SUBJECT_TEACHER_INCLUDE
			}),
			this.prisma.scheduleEntry.findMany({
				where: {
					schedule: { groupId, academicYear, semesterNumber }
				},
				select: {
					scheduleId: true,
					dayOfWeek: true,
					slotNumber: true,
					weekParity: true,
					curriculumComponentTermId: true,
					lessonType: true,
					dateFrom: true,
					dateTo: true
				}
			})
		])

		const teachingWeeks = wc
			? await this.resolveLessonWeeks(
					groupId,
					academicYear,
					semesterNumber,
					wc.versionId
				)
			: DEFAULT_TEACHING_WEEKS

		const placed = countCyclePairs(
			entries.filter(e => e.dayOfWeek !== SATURDAY)
		)
		const saturdayEntries = entries.filter(e => e.dayOfWeek === SATURDAY)
		if (saturdayEntries.length > 0) {
			const period = await this.periodBoundsOf(
				saturdayEntries[0].scheduleId
			)
			for (const [key, pairs] of countSaturdayCyclePairs(
				saturdayEntries,
				period.validTo,
				teachingWeeks
			)) {
				placed.set(key, (placed.get(key) ?? 0) + pairs)
			}
		}

		let totalRequiredPairs = 0
		let totalPlacedPairs = 0
		let totalRemainingPairs = 0

		const demands = buildLessonDemand(terms, teachingWeeks)
		// Тип заняття в конструкторі не обирається — розставлені пари дисципліни
		// зараховуються в її норму незалежно від виду заняття.
		const allocated = allocatePlacedAcrossLessonTypes(demands, placed)

		const items = demands.map(demand => {
			const placedPairs =
				allocated.get(
					lessonBudgetKey(demand.componentTermId, demand.lessonType)
				) ?? 0
			const remainingPairs = Math.max(
				0,
				demand.requiredPairs - placedPairs
			)

			totalRequiredPairs += demand.requiredPairs
			// Понад норму розставлене в підсумок не роздуваємо: «Заплановано
			// 34 з 30» виглядало б помилкою, а не перевиконанням.
			totalPlacedPairs += Math.min(placedPairs, demand.requiredPairs)
			totalRemainingPairs += remainingPairs

			return {
				curriculumComponentTermId: demand.componentTermId,
				componentCode: demand.componentCode,
				subjectName: demand.subjectName,
				lessonType: demand.lessonType,
				subgroupCount: demand.subgroupCount,
				requiredPairs: demand.requiredPairs,
				placedPairs,
				remainingPairs,
				defaultTeacher: teacherMiniRef(
					resolveTeacher(
						subjects,
						demand.componentTermId,
						groupId,
						demand.lessonType,
						demand.subgroupCount >= 2 ? 1 : null
					)
				)
			}
		})

		return {
			hasWorkingCurriculum: true,
			totalRequiredPairs,
			totalPlacedPairs,
			totalRemainingPairs,
			items
		}
	}

	/**
	 * Куди можна поставити конкретну пару: доступність КОЖНОЇ клітинки сітки
	 * з причинами недоступності — щоб конструктор підсвітив валідні зони одразу
	 * на старті перетягування, а не перевіряв ціль після кидка.
	 *
	 * ЗАУВАГА: зміна групи (`Group.shift`) тут ще не враховується — поля немає
	 * в схемі. Фаза 6 додає до перевірки аудиторії один предикат «різні зміни —
	 * не конфлікт», не переписуючи решту.
	 */
	public async getPlacementOptions(
		query: PlacementOptionsQueryDto
	): Promise<PlacementOptionsDto> {
		const {
			groupId,
			academicYear,
			semesterNumber,
			weekParity,
			subgroupNumber,
			teacherId,
			classroomId,
			excludeEntryId
		} = query
		const saturdayDate = query.saturdayDate
			? parseDateOnly(query.saturdayDate)
			: null

		const workingCurriculumId = await this.resolveWorkingCurriculumId(
			groupId,
			academicYear
		)
		const maxSlotNumber = workingCurriculumId
			? ((await this.resolveMaxPairsPerDay(workingCurriculumId)) ??
				MAX_SLOTS_PER_DAY)
			: MAX_SLOTS_PER_DAY

		const periodEntries = await this.prisma.scheduleEntry.findMany({
			where: {
				schedule: {
					academicYear,
					semesterNumber: {
						in: concurrentSemesterNumbers(semesterNumber)
					}
				},
				...(excludeEntryId ? { id: { not: excludeEntryId } } : {})
			},
			select: {
				dayOfWeek: true,
				slotNumber: true,
				weekParity: true,
				dateFrom: true,
				dateTo: true,
				subgroupNumber: true,
				lessonType: true,
				teacherId: true,
				classroomId: true,
				teacher: { select: TEACHER_MINI },
				curriculumComponentTerm: {
					select: {
						component: { select: { name: true } },
						workingTerms: WORKING_OVERRIDES_ARGS
					}
				},
				schedule: {
					select: {
						groupId: true,
						group: { select: { shift: true, name: true } }
					}
				}
			}
		})

		// Зміна групи, для якої шукаємо місце: ресурси конкурують лише в межах
		// однієї зміни, бо пари різних змін не перетинаються в часі (Фаза 6).
		const ownGroup = await this.prisma.group.findUnique({
			where: { id: groupId },
			select: { shift: true }
		})
		const ownShift = toShift(ownGroup?.shift)

		const withGroupName = <
			T extends { schedule: { group: { name: string } } }
		>(
			e: T
		): T & { groupName: string } => ({
			...e,
			groupName: e.schedule.group.name
		})

		const wantedWeeks = expandParity(weekParity)
		// Субота діє лише у свої дати: у варіантах враховуємо пари саме тієї
		// суботи, що відкрита в конструкторі.
		const activeThisSaturday = (e: {
			dateFrom: Date | null
			dateTo: Date | null
		}): boolean => !!saturdayDate && entryActiveOnDate(e, saturdayDate)
		const overlaps = (e: {
			dayOfWeek: number
			weekParity: WeekParity
			dateFrom: Date | null
			dateTo: Date | null
		}): boolean =>
			e.dayOfWeek === SATURDAY
				? activeThisSaturday(e)
				: expandParity(e.weekParity).some(w => wantedWeeks.includes(w))

		const ownDaySlots = new Map<number, Set<number>>()
		for (const e of periodEntries) {
			if (e.schedule.groupId !== groupId) continue
			if (e.dayOfWeek === SATURDAY && !activeThisSaturday(e)) continue
			const slots = ownDaySlots.get(e.dayOfWeek)
			if (slots) slots.add(e.slotNumber)
			else ownDaySlots.set(e.dayOfWeek, new Set([e.slotNumber]))
		}

		const options: PlacementOptionDto[] = []
		const days: number[] = saturdayDate
			? [...WORKING_DAYS, SATURDAY]
			: [...WORKING_DAYS]
		for (const dayOfWeek of days) {
			for (
				let slotNumber = 1;
				slotNumber <= maxSlotNumber;
				slotNumber++
			) {
				const inCell = periodEntries.filter(
					e =>
						e.dayOfWeek === dayOfWeek &&
						e.slotNumber === slotNumber &&
						overlaps(e)
				)
				const blockers: PlacementBlockerDto[] = []

				// Клітинка групи зайнята — крім випадку паралельних підгруп.
				const ownInCell = inCell.filter(
					e => e.schedule.groupId === groupId
				)
				const blocksGroup = ownInCell.some(e => {
					const parallel =
						subgroupNumber != null &&
						e.subgroupNumber !== null &&
						e.subgroupNumber !== subgroupNumber
					return !parallel
				})
				if (blocksGroup) {
					blockers.push({
						kind: 'GROUP_BUSY',
						message: 'У групи вже є заняття в цій клітинці'
					})
				}

				// Ресурси конкурують лише в межах однієї зміни.
				const sameShift = inCell.filter(
					e => toShift(e.schedule.group.shift) === ownShift
				)

				// Пишемо, КИМ зайнятий ресурс, — щоб було видно, де шукати конфлікт.
				const teacherBusyBy = teacherId
					? sameShift.filter(e => e.teacherId === teacherId)
					: []
				if (teacherBusyBy.length > 0) {
					blockers.push({
						kind: 'TEACHER_BUSY',
						message: `Викладач у цей час зайнятий: ${describeOccupants(teacherBusyBy.map(withGroupName))}`
					})
				}

				const classroomBusyBy = classroomId
					? sameShift.filter(e => e.classroomId === classroomId)
					: []
				if (classroomBusyBy.length > 0) {
					blockers.push({
						kind: 'CLASSROOM_BUSY',
						message: `Аудиторія в цей час зайнята: ${describeOccupants(classroomBusyBy.map(withGroupName), true)}`
					})
				}

				// Ліміт пар на день рахуємо як «чи додасть ця пара новий слот».
				const daySlots = ownDaySlots.get(dayOfWeek) ?? new Set<number>()
				if (
					!daySlots.has(slotNumber) &&
					daySlots.size >= maxSlotNumber
				) {
					blockers.push({
						kind: 'DAILY_LIMIT',
						message: `Перевищено ліміт пар на день (${maxSlotNumber})`
					})
				}

				options.push({
					dayOfWeek,
					slotNumber,
					available: blockers.length === 0,
					blockers
				})
			}
		}

		return { weekParity, maxSlotNumber, options }
	}

	// ── Manual CRUD ────────────────────────────────────────────────────────────

	/** Find-or-create порожній Schedule для (група × рік × семестр). */
	private async ensureSchedule(
		groupId: string,
		academicYear: string,
		semesterNumber: number
	): Promise<string> {
		const existing = await this.prisma.schedule.findUnique({
			where: {
				groupId_academicYear_semesterNumber: {
					groupId,
					academicYear,
					semesterNumber
				}
			},
			select: { id: true }
		})
		if (existing) return existing.id

		const workingCurriculumId = await this.resolveWorkingCurriculumId(
			groupId,
			academicYear
		)
		if (!workingCurriculumId) {
			throw new NotFoundException(
				'Для цієї групи немає робочого навчального плану на обраний рік.'
			)
		}

		// Без цієї перевірки, напр., період дії «семестру 1» для групи 2 курсу
		// (РНП — семестри 3, 4) мовчки створював порожній розклад, якого
		// генератор ніколи не заповнить.
		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id: workingCurriculumId },
			select: { semesterNumbers: true }
		})
		if (!wc?.semesterNumbers.includes(semesterNumber)) {
			throw new BadRequestException(
				`Семестр ${semesterNumber} не входить до робочого навчального плану групи на ${academicYear} ` +
					`(семестри: ${wc?.semesterNumbers.join(', ') ?? '—'}).`
			)
		}

		const created = await this.prisma.schedule.create({
			data: {
				groupId,
				workingCurriculumId,
				academicYear,
				semesterNumber
			},
			select: { id: true }
		})
		return created.id
	}

	// ── Валідація вмісту заняття ───────────────────────────────────────────────

	/**
	 * Робочий термін РНП для дисципліни цього семестру. Дзеркалить вибірку
	 * `getAvailableSubjects` — диспетчер може поставити в розклад лише те, що
	 * пропонується у списку доступних дисциплін.
	 */
	private async findWorkingTerm(
		workingCurriculumId: string,
		componentTermId: string,
		semesterNumber: number
	): Promise<{ subgroupCount: number; isPractice: boolean } | null> {
		const row = await this.prisma.workingCurriculumComponentTerm.findFirst({
			where: {
				workingCurriculumId,
				componentTermId,
				componentTerm: { semesterNumber }
			},
			select: {
				subgroupCount: true,
				componentTerm: {
					select: { component: { select: { componentType: true } } }
				}
			}
		})
		if (!row) return null
		return {
			subgroupCount: row.subgroupCount,
			isPractice: row.componentTerm.component.componentType === 'PRACTICE'
		}
	}

	/**
	 * Номер пари не може виходити за ліміт форми навчання (ТЗ §3.4), а якщо
	 * ліміту немає — за кількість визначених дзвінків.
	 */
	private async assertSlotWithinLimit(
		workingCurriculumId: string,
		slotNumber: number
	): Promise<void> {
		const formLimit = await this.resolveMaxPairsPerDay(workingCurriculumId)
		const max = formLimit ?? MAX_SLOTS_PER_DAY
		if (slotNumber > max) {
			throw new BadRequestException(
				`Номер пари ${slotNumber} виходить за межу ${max} для цієї форми навчання.`
			)
		}
	}

	/**
	 * Номер підгрупи в межах поділу. Диспетчеру дозволено ділити дисципліну
	 * на 2-3 підгрупи навіть коли РНП поділу не передбачає (subgroupCount = 1) —
	 * тому нижня межа завжди 3, а РНП може лише підняти її вище.
	 */
	private assertSubgroupWithinSplit(
		subgroupNumber: number,
		subgroupCount: number
	): void {
		const max = Math.max(subgroupCount, 3)
		if (subgroupNumber > max) {
			throw new BadRequestException(
				`Номер підгрупи ${subgroupNumber} виходить за межу поділу (${max}).`
			)
		}
	}

	public async createEntry(
		dto: CreateScheduleEntryDto
	): Promise<ScheduleDto> {
		const scheduleId = await this.ensureSchedule(
			dto.groupId,
			dto.academicYear,
			dto.semesterNumber
		)

		const schedule = await this.prisma.schedule.findUniqueOrThrow({
			where: { id: scheduleId },
			select: { workingCurriculumId: true }
		})

		const workingTerm = await this.findWorkingTerm(
			schedule.workingCurriculumId,
			dto.curriculumComponentTermId,
			dto.semesterNumber
		)
		if (!workingTerm) {
			throw new BadRequestException(
				'Дисципліни немає в робочому навчальному плані цієї групи на обраний семестр.'
			)
		}
		if (workingTerm.isPractice) {
			throw new BadRequestException(
				'Практика не ставиться парами: задайте для групи період практики.'
			)
		}

		await this.assertSlotWithinLimit(
			schedule.workingCurriculumId,
			dto.slotNumber
		)
		if (dto.subgroupNumber != null) {
			this.assertSubgroupWithinSplit(
				dto.subgroupNumber,
				workingTerm.subgroupCount
			)
		}
		const dates = await this.entryDatesFor(
			scheduleId,
			dto.dayOfWeek,
			dto.dateFrom,
			dto.dateTo
		)

		await this.prisma.scheduleEntry.create({
			data: {
				scheduleId,
				dayOfWeek: dto.dayOfWeek,
				slotNumber: dto.slotNumber,
				// Суботня пара діє в кожну свою дату — парність до неї не застосовна.
				weekParity:
					dto.dayOfWeek === SATURDAY ? 'EVERY' : dto.weekParity,
				dateFrom: dates.dateFrom,
				dateTo: dates.dateTo,
				lessonType: dto.lessonType,
				subgroupNumber: dto.subgroupNumber ?? null,
				curriculumComponentTermId: dto.curriculumComponentTermId,
				teacherId: dto.teacherId ?? null,
				classroomId: dto.classroomId ?? null,
				onlineUrl: dto.onlineUrl ?? null,
				// Ручне додавання = закріплення: перегенерація не має стерти те,
				// що диспетчер поставив свідомо (Фаза 1).
				isLocked: true
			}
		})

		return this.toScheduleDto(scheduleId)
	}

	public async updateEntry(
		id: string,
		dto: UpdateScheduleEntryDto
	): Promise<ScheduleDto> {
		const entry = await this.prisma.scheduleEntry.findUnique({
			where: { id },
			select: {
				scheduleId: true,
				curriculumComponentTermId: true,
				dayOfWeek: true,
				dateFrom: true,
				dateTo: true,
				schedule: {
					select: {
						workingCurriculumId: true,
						semesterNumber: true
					}
				}
			}
		})
		if (!entry) throw new NotFoundException('Заняття не знайдено.')

		// Дисципліну заняття змінити не можна (UpdateScheduleEntryDto її не містить),
		// тож перевіряємо лише координати в сітці та поділ на підгрупи.
		if (dto.slotNumber !== undefined) {
			await this.assertSlotWithinLimit(
				entry.schedule.workingCurriculumId,
				dto.slotNumber
			)
		}
		if (dto.subgroupNumber != null) {
			const workingTerm = await this.findWorkingTerm(
				entry.schedule.workingCurriculumId,
				entry.curriculumComponentTermId,
				entry.schedule.semesterNumber
			)
			this.assertSubgroupWithinSplit(
				dto.subgroupNumber,
				workingTerm?.subgroupCount ?? 1
			)
		}

		// Межі дат залежать від підсумкового дня: перенесення на суботу вимагає
		// дати, перенесення з суботи на Пн–Пт їх скидає.
		const day = dto.dayOfWeek ?? entry.dayOfWeek
		const keepOwnDates = day === SATURDAY && entry.dayOfWeek === SATURDAY
		const ownDate = (d: Date | null): string | null =>
			keepOwnDates && d ? toDateOnly(d) : null
		const dates = await this.entryDatesFor(
			entry.scheduleId,
			day,
			dto.dateFrom !== undefined ? dto.dateFrom : ownDate(entry.dateFrom),
			dto.dateTo !== undefined ? dto.dateTo : ownDate(entry.dateTo)
		)
		const weekParity: WeekParity | undefined =
			day === SATURDAY ? 'EVERY' : dto.weekParity

		await this.prisma.scheduleEntry.update({
			where: { id },
			data: {
				dayOfWeek: dto.dayOfWeek,
				slotNumber: dto.slotNumber,
				weekParity,
				dateFrom: dates.dateFrom,
				dateTo: dates.dateTo,
				lessonType: dto.lessonType,
				subgroupNumber: dto.subgroupNumber,
				teacherId: dto.teacherId,
				classroomId: dto.classroomId,
				onlineUrl: dto.onlineUrl,
				// Ручне редагування закріплює заняття (Фаза 1). Зняти закріплення
				// можна окремою дією — POST /schedule/entries/lock.
				isLocked: true
			}
		})

		return this.toScheduleDto(entry.scheduleId)
	}

	public async swapEntries(
		dto: SwapScheduleEntriesDto
	): Promise<ScheduleDto> {
		const [a, b] = await Promise.all([
			this.prisma.scheduleEntry.findUnique({
				where: { id: dto.entryAId },
				select: {
					id: true,
					scheduleId: true,
					dayOfWeek: true,
					slotNumber: true,
					weekParity: true,
					dateFrom: true,
					dateTo: true
				}
			}),
			this.prisma.scheduleEntry.findUnique({
				where: { id: dto.entryBId },
				select: {
					id: true,
					scheduleId: true,
					dayOfWeek: true,
					slotNumber: true,
					weekParity: true,
					dateFrom: true,
					dateTo: true
				}
			})
		])
		if (!a || !b) throw new NotFoundException('Одне із занять не знайдено.')
		if (a.scheduleId !== b.scheduleId) {
			throw new BadRequestException(
				'Обмін підтримується лише в межах одного розкладу.'
			)
		}

		// Перетягування — таке саме ручне розміщення, як і редагування в діалозі,
		// тож обидва заняття закріплюються (Фаза 1).
		await this.prisma.$transaction([
			this.prisma.scheduleEntry.update({
				where: { id: a.id },
				data: {
					dayOfWeek: b.dayOfWeek,
					slotNumber: b.slotNumber,
					weekParity: b.weekParity,
					dateFrom: b.dateFrom,
					dateTo: b.dateTo,
					isLocked: true
				}
			}),
			this.prisma.scheduleEntry.update({
				where: { id: b.id },
				data: {
					dayOfWeek: a.dayOfWeek,
					slotNumber: a.slotNumber,
					weekParity: a.weekParity,
					dateFrom: a.dateFrom,
					dateTo: a.dateTo,
					isLocked: true
				}
			})
		])

		return this.toScheduleDto(a.scheduleId)
	}

	public async deleteEntry(id: string): Promise<ScheduleDto> {
		const entry = await this.prisma.scheduleEntry.findUnique({
			where: { id },
			select: { scheduleId: true }
		})
		if (!entry) throw new NotFoundException('Заняття не знайдено.')

		await this.prisma.scheduleEntry.delete({ where: { id } })
		return this.toScheduleDto(entry.scheduleId)
	}

	// ── Homeroom (ТЗ §3.5) ──────────────────────────────────────────────────────

	/** Призначає/прибирає день виховної години для групи (dayOfWeek=null прибирає). */
	public async setHomeroom(dto: SetHomeroomDto): Promise<ScheduleDto> {
		const scheduleId = await this.ensureSchedule(
			dto.groupId,
			dto.academicYear,
			dto.semesterNumber
		)
		await this.prisma.schedule.update({
			where: { id: scheduleId },
			data: { homeroomDayOfWeek: dto.dayOfWeek }
		})
		return this.toScheduleDto(scheduleId)
	}

	// ── Період дії ──────────────────────────────────────────────────────────────

	/** Задає період дії розкладу; обидві дати null — повернути типовий. */
	public async setPeriod(dto: SetSchedulePeriodDto): Promise<ScheduleDto> {
		if ((dto.validFrom === null) !== (dto.validTo === null)) {
			throw new BadRequestException(
				'Вкажіть обидві дати періоду або жодної (типовий період).'
			)
		}
		const validFrom = dto.validFrom ? parseDateOnly(dto.validFrom) : null
		const validTo = dto.validTo ? parseDateOnly(dto.validTo) : null
		if (validFrom && validTo) {
			if (validFrom > validTo) {
				throw new BadRequestException(
					'Дата початку дії розкладу пізніша за дату завершення.'
				)
			}
			if (validTo.getTime() - validFrom.getTime() > MAX_PERIOD_MS) {
				throw new BadRequestException(
					'Період дії розкладу не може перевищувати 12 місяців.'
				)
			}
		}

		const scheduleId = await this.ensureSchedule(
			dto.groupId,
			dto.academicYear,
			dto.semesterNumber
		)
		await this.prisma.schedule.update({
			where: { id: scheduleId },
			data: { validFrom, validTo }
		})
		return this.toScheduleDto(scheduleId)
	}

	// ── Copy schedule as template (ТЗ §3.8) ─────────────────────────────────────

	/** Копіює заняття з одного розкладу-джерела у цільову (група × рік × семестр). */
	public async copySchedule(dto: CopyScheduleDto): Promise<ScheduleDto> {
		const source = await this.prisma.schedule.findUnique({
			where: { id: dto.fromScheduleId },
			include: { entries: true }
		})
		if (!source) throw new NotFoundException('Розклад-джерело не знайдено.')

		const targetId = await this.ensureSchedule(
			dto.toGroupId,
			dto.toAcademicYear,
			dto.toSemesterNumber
		)

		const existing = await this.prisma.scheduleEntry.count({
			where: { scheduleId: targetId }
		})
		if (existing > 0) {
			if (!dto.overwrite) {
				throw new BadRequestException(
					'Цільовий розклад не порожній. Увімкніть overwrite, щоб перезаписати.'
				)
			}
			await this.prisma.scheduleEntry.deleteMany({
				where: { scheduleId: targetId }
			})
		}

		// Суботні пари прив'язані до дат, тож переносяться лише в той самий
		// навчальний рік і сезон семестру — в іншому семестрі їхніх субот немає.
		const sameDates =
			source.academicYear === dto.toAcademicYear &&
			termOfSemester(source.semesterNumber) ===
				termOfSemester(dto.toSemesterNumber)
		const entriesToCopy = source.entries.filter(
			e => e.dayOfWeek !== SATURDAY || sameDates
		)

		if (entriesToCopy.length > 0) {
			await this.prisma.scheduleEntry.createMany({
				data: entriesToCopy.map(e => ({
					scheduleId: targetId,
					dayOfWeek: e.dayOfWeek,
					slotNumber: e.slotNumber,
					weekParity: e.weekParity,
					dateFrom: e.dateFrom,
					dateTo: e.dateTo,
					lessonType: e.lessonType,
					subgroupNumber: e.subgroupNumber,
					curriculumComponentTermId: e.curriculumComponentTermId,
					teacherId: e.teacherId,
					classroomId: e.classroomId,
					onlineUrl: e.onlineUrl,
					// Скопійований шаблон — чернетка для доопрацювання, тож копії
					// не успадковують закріплення джерела (Фаза 1).
					isLocked: false
				}))
			})
		}
		if (source.homeroomDayOfWeek !== null) {
			await this.prisma.schedule.update({
				where: { id: targetId },
				data: { homeroomDayOfWeek: source.homeroomDayOfWeek }
			})
		}

		return this.toScheduleDto(targetId)
	}

	// ── Mass replace teacher/classroom (ТЗ §3.8) ────────────────────────────────

	/**
	 * Перевіряє, що всі заняття існують і належать одному розкладу.
	 * Повертає цей scheduleId — масові операції віддають розклад цілком.
	 */
	private async resolveSingleSchedule(
		entryIds: string[],
		operation: string
	): Promise<string> {
		if (entryIds.length === 0) {
			throw new BadRequestException('Не передано жодного заняття.')
		}
		const entries = await this.prisma.scheduleEntry.findMany({
			where: { id: { in: entryIds } },
			select: { scheduleId: true }
		})
		if (entries.length !== entryIds.length) {
			throw new NotFoundException('Деякі заняття не знайдено.')
		}
		const scheduleIds = new Set(entries.map(e => e.scheduleId))
		if (scheduleIds.size !== 1) {
			throw new BadRequestException(
				`${operation} підтримується лише в межах одного розкладу.`
			)
		}
		return [...scheduleIds][0]
	}

	/** Масово замінює викладача/аудиторію для набору занять одного розкладу. */
	public async massReplace(dto: MassReplaceDto): Promise<ScheduleDto> {
		const scheduleId = await this.resolveSingleSchedule(
			dto.entryIds,
			'Масова заміна'
		)

		const data: { teacherId?: string | null; classroomId?: string | null } =
			{}
		if (dto.teacherId !== undefined) data.teacherId = dto.teacherId
		if (dto.classroomId !== undefined) data.classroomId = dto.classroomId
		if (Object.keys(data).length === 0) {
			throw new BadRequestException(
				'Нічого замінювати: не задано викладача чи аудиторію.'
			)
		}

		await this.prisma.scheduleEntry.updateMany({
			where: { id: { in: dto.entryIds } },
			data
		})

		return this.toScheduleDto(scheduleId)
	}

	// ── Lock / unlock (Фаза 1) ──────────────────────────────────────────────────

	/**
	 * Закріплює або знімає закріплення з набору занять одного розкладу.
	 * Закріплене заняття переживає перегенерацію і не звільняє свій слот.
	 */
	public async setEntryLock(dto: SetEntryLockDto): Promise<ScheduleDto> {
		const scheduleId = await this.resolveSingleSchedule(
			dto.entryIds,
			'Закріплення'
		)

		await this.prisma.scheduleEntry.updateMany({
			where: { id: { in: dto.entryIds } },
			data: { isLocked: dto.isLocked }
		})

		return this.toScheduleDto(scheduleId)
	}

	// ── Undo generation (Фаза 2) ────────────────────────────────────────────────

	/**
	 * Повертає розклад у стан ПЕРЕД останньою генерацією.
	 *
	 * Знімок містить і закріплені заняття (генерація їх не видаляла), тож
	 * відкат спершу чистить розклад ПОВНІСТЮ, а потім відтворює знімок —
	 * інакше закріплені подвоїлися б.
	 *
	 * Посилання в знімку могли протухнути (аудиторію видалили, дисципліну
	 * прибрали з плану), тому перед відновленням звіряємо їх із БД.
	 */
	public async undoGeneration(
		scheduleId: string
	): Promise<UndoGenerationResultDto> {
		const snapshot =
			await this.prisma.scheduleGenerationSnapshot.findUnique({
				where: { scheduleId }
			})
		if (!snapshot) {
			throw new NotFoundException(
				'Немає знімка для відкату: розклад цієї групи ще не генерували ' +
					'або відкат уже виконано.'
			)
		}

		const { entries: snapshotEntries, malformed } = parseSnapshotEntries(
			snapshot.entries
		)
		const reconciliation = await this.reconcileAgainstDb(snapshotEntries)

		await this.prisma.$transaction([
			this.prisma.scheduleEntry.deleteMany({ where: { scheduleId } }),
			this.prisma.scheduleEntry.createMany({
				data: reconciliation.entries.map(e => ({ ...e, scheduleId }))
			}),
			this.prisma.schedule.update({
				where: { id: scheduleId },
				data: {
					homeroomDayOfWeek: snapshot.homeroomDayOfWeek,
					generatedAt: snapshot.previousGeneratedAt
				}
			}),
			this.prisma.scheduleGenerationSnapshot.delete({
				where: { scheduleId }
			})
		])

		return {
			schedule: await this.toScheduleDto(scheduleId),
			restoredEntries: reconciliation.entries.length,
			warnings: reconciliationWarnings(reconciliation, malformed)
		}
	}

	/** Звіряє посилання знімка з поточним станом довідників. */
	private async reconcileAgainstDb(
		entries: SnapshotEntry[]
	): Promise<SnapshotReconciliation> {
		const termIds = [
			...new Set(entries.map(e => e.curriculumComponentTermId))
		]
		const teacherIds = [
			...new Set(
				entries
					.map(e => e.teacherId)
					.filter((id): id is string => id !== null)
			)
		]
		const classroomIds = [
			...new Set(
				entries
					.map(e => e.classroomId)
					.filter((id): id is string => id !== null)
			)
		]

		const [terms, teachers, classrooms] = await Promise.all([
			termIds.length === 0
				? []
				: this.prisma.curriculumComponentTerm.findMany({
						where: { id: { in: termIds } },
						select: { id: true }
					}),
			teacherIds.length === 0
				? []
				: this.prisma.teacher.findMany({
						where: { id: { in: teacherIds } },
						select: { id: true }
					}),
			classroomIds.length === 0
				? []
				: this.prisma.classroom.findMany({
						where: { id: { in: classroomIds } },
						select: { id: true }
					})
		])

		return reconcileSnapshot(entries, {
			componentTermIds: new Set(terms.map(t => t.id)),
			teacherIds: new Set(teachers.map(t => t.id)),
			classroomIds: new Set(classrooms.map(c => c.id))
		})
	}

	// ── Teacher / classroom views (ТЗ §3.10) ────────────────────────────────────

	private async crossView(
		where: { teacherId: string } | { classroomId: string },
		academicYear: string,
		semesterNumber: number
	): Promise<CrossScheduleEntryDto[]> {
		const conflictIndex = await this.buildPeriodIndex(
			academicYear,
			semesterNumber
		)

		const rows = await this.prisma.scheduleEntry.findMany({
			where: {
				...where,
				schedule: {
					academicYear,
					semesterNumber: {
						in: concurrentSemesterNumbers(semesterNumber)
					}
				}
			},
			include: {
				...ENTRY_INCLUDE,
				schedule: {
					select: {
						id: true,
						groupId: true,
						group: { select: { name: true } }
					}
				}
			},
			orderBy: [{ dayOfWeek: 'asc' }, { slotNumber: 'asc' }]
		})

		return rows.map(r => ({
			...mapEntry(r, r.schedule.id, conflictIndex),
			groupId: r.schedule.groupId,
			groupName: r.schedule.group.name
		}))
	}

	public getByTeacher(
		teacherId: string,
		academicYear: string,
		semesterNumber: number
	): Promise<CrossScheduleEntryDto[]> {
		return this.crossView({ teacherId }, academicYear, semesterNumber)
	}

	public getByClassroom(
		classroomId: string,
		academicYear: string,
		semesterNumber: number
	): Promise<CrossScheduleEntryDto[]> {
		return this.crossView({ classroomId }, academicYear, semesterNumber)
	}

	// ── Publish / unpublish ────────────────────────────────────────────────────

	/**
	 * Конфлікти розкладу, що роблять його фізично нездійсненним: зайнятий
	 * викладач або зайнята аудиторія (Фаза 4). Решта конфліктів — попередження.
	 */
	public async collectBlockingConflicts(
		scheduleId: string
	): Promise<BlockingConflictDto[]> {
		const schedule = await this.prisma.schedule.findUnique({
			where: { id: scheduleId },
			include: {
				group: {
					include: { _count: { select: { students: true } } }
				},
				entries: { include: ENTRY_INCLUDE }
			}
		})
		if (!schedule) throw new NotFoundException('Розклад не знайдено.')

		// Зі змінами груп, як і в сітці: інакше пари різних змін, що не
		// перетинаються в часі, блокували б публікацію (Фаза 6).
		const conflictIndex = await this.buildPeriodIndex(
			schedule.academicYear,
			schedule.semesterNumber
		)
		const maxPairsPerDay = await this.resolveMaxPairsPerDay(
			schedule.workingCurriculumId
		)

		const blocking: BlockingConflictDto[] = []
		for (const entry of schedule.entries) {
			const detected = detectConflicts(entry, scheduleId, conflictIndex, {
				groupSize: schedule.group._count.students,
				maxPairsPerDay: maxPairsPerDay ?? undefined
			})
			for (const conflict of detected) {
				if (!isBlockingConflict(conflict.kind)) continue
				blocking.push({
					entryId: entry.id,
					dayOfWeek: entry.dayOfWeek,
					slotNumber: entry.slotNumber,
					weekParity: entry.weekParity,
					subjectName: effectiveSubjectName(
						entry.curriculumComponentTerm.component.name,
						entry.curriculumComponentTerm.workingTerms
					),
					lessonType: entry.lessonType,
					subgroupNumber: entry.subgroupNumber,
					kind: conflict.kind,
					message: describeBlockingConflict(entry, conflict)
				})
			}
		}

		return blocking.sort(
			(a, b) =>
				a.dayOfWeek - b.dayOfWeek ||
				a.slotNumber - b.slotNumber ||
				a.subjectName.localeCompare(b.subjectName, 'uk')
		)
	}

	public async setStatus(
		scheduleId: string,
		publish: boolean
	): Promise<ScheduleDto> {
		const schedule = await this.prisma.schedule.findUnique({
			where: { id: scheduleId },
			select: { id: true, status: true }
		})
		if (!schedule) throw new NotFoundException('Розклад не знайдено.')

		// Повернення в чернетку не перевіряємо ніколи: диспетчер має мати змогу
		// зняти публікацію саме тоді, коли зі розкладом щось не так.
		if (publish) {
			const blockingConflicts =
				await this.collectBlockingConflicts(scheduleId)
			if (blockingConflicts.length > 0) {
				throw new BadRequestException({
					message: blockingConflicts.map(c => c.message),
					blockingConflicts
				})
			}
		}

		await this.prisma.schedule.update({
			where: { id: scheduleId },
			data: { status: publish ? 'PUBLISHED' : 'DRAFT' }
		})
		// Повторне «опублікувати» вже опублікованого — не новина для студентів.
		if (publish && schedule.status !== 'PUBLISHED') {
			this.emitPublished([scheduleId])
		}
		return this.toScheduleDto(scheduleId)
	}

	/**
	 * Автоматично замінює зайняті аудиторії в розкладах `scheduleIds`
	 * (пріоритети — у `planRoomReassignments`: спершу кабінет завідувача).
	 * Змінені заняття закріплюються, як і при ручному редагуванні, щоб
	 * перегенерація не повернула конфлікт.
	 */
	public async autoAssignRooms(
		scheduleIds: string[]
	): Promise<AutoAssignRoomsResultDto> {
		const targets = await this.prisma.schedule.findMany({
			where: { id: { in: [...new Set(scheduleIds)] } },
			select: { id: true, academicYear: true, semesterNumber: true }
		})
		const classrooms = await this.prisma.classroom.findMany({
			select: { id: true, number: true, teacherId: true },
			orderBy: { number: 'asc' }
		})
		const roomNumber = new Map(classrooms.map(c => [c.id, c.number]))

		// Розклади одного періоду ділять аудиторії — опрацьовуємо їх разом.
		const periods = new Map<string, typeof targets>()
		for (const t of targets) {
			const key = `${t.academicYear}:${concurrentSemesterNumbers(t.semesterNumber).join(',')}`
			periods.set(key, [...(periods.get(key) ?? []), t])
		}

		const result: AutoAssignRoomsResultDto = {
			reassigned: 0,
			ownRoom: 0,
			unresolved: 0,
			changes: []
		}
		for (const group of periods.values()) {
			const { academicYear, semesterNumber } = group[0]
			const [entries, { shifts }, names] = await Promise.all([
				this.loadPeriodEntries(academicYear, semesterNumber),
				this.loadScheduleMeta({
					academicYear,
					semesterNumber: {
						in: concurrentSemesterNumbers(semesterNumber)
					}
				}),
				this.prisma.schedule.findMany({
					where: { id: { in: group.map(g => g.id) } },
					select: { id: true, group: { select: { name: true } } }
				})
			])
			const groupName = new Map(names.map(n => [n.id, n.group.name]))
			const byId = new Map(entries.map(e => [e.id, e]))

			const plan = planRoomReassignments(
				entries.map(e => ({
					id: e.id,
					scheduleId: e.scheduleId,
					dayOfWeek: e.dayOfWeek,
					slotNumber: e.slotNumber,
					weekParity: e.weekParity,
					dateFrom: e.dateFrom,
					dateTo: e.dateTo,
					teacherId: e.teacherId,
					classroomId: e.classroomId
				})),
				shifts,
				new Set(group.map(g => g.id)),
				classrooms
			)

			const moves = plan.filter(
				(p): p is typeof p & { toClassroomId: string } =>
					p.toClassroomId !== null
			)
			if (moves.length > 0) {
				await this.prisma.$transaction(
					moves.map(m =>
						this.prisma.scheduleEntry.update({
							where: { id: m.entryId },
							data: {
								classroomId: m.toClassroomId,
								isLocked: true
							}
						})
					)
				)
			}

			for (const p of plan) {
				const entry = byId.get(p.entryId)
				if (!entry) continue
				result.changes.push({
					entryId: p.entryId,
					groupName: groupName.get(entry.scheduleId) ?? '',
					subjectName: effectiveSubjectName(
						entry.curriculumComponentTerm.component.name,
						entry.curriculumComponentTerm.workingTerms
					),
					dayOfWeek: entry.dayOfWeek,
					slotNumber: entry.slotNumber,
					fromRoom: roomNumber.get(p.fromClassroomId) ?? '',
					toRoom: p.toClassroomId
						? (roomNumber.get(p.toClassroomId) ?? null)
						: null,
					ownRoom: p.ownRoom
				})
				if (p.toClassroomId) result.reassigned++
				else result.unresolved++
				if (p.ownRoom) result.ownRoom++
			}
		}
		return result
	}

	/**
	 * Масове затвердження (режим «Всі групи»). Кожен розклад перевіряється
	 * окремо, як і в `setStatus`: розклади з блокуючими конфліктами лишаються
	 * чернетками й повертаються в `skipped`, решта публікуються. Порожні
	 * розклади (без занять) не публікуємо — затверджувати там нічого.
	 */
	public async publishMany(
		scheduleIds: string[]
	): Promise<PublishManyResultDto> {
		const schedules = await this.prisma.schedule.findMany({
			where: { id: { in: [...new Set(scheduleIds)] } },
			select: {
				id: true,
				status: true,
				group: { select: { name: true } },
				_count: { select: { entries: true } }
			},
			orderBy: { group: { name: 'asc' } }
		})

		const result: PublishManyResultDto = {
			published: 0,
			alreadyPublished: 0,
			skipped: []
		}
		const toPublish: string[] = []

		for (const s of schedules) {
			if (s.status === 'PUBLISHED') {
				result.alreadyPublished++
				continue
			}
			if (s._count.entries === 0) continue

			const blockingConflicts = await this.collectBlockingConflicts(s.id)
			if (blockingConflicts.length > 0) {
				result.skipped.push({
					scheduleId: s.id,
					groupName: s.group.name,
					blockingConflicts
				})
				continue
			}
			toPublish.push(s.id)
		}

		if (toPublish.length > 0) {
			const { count } = await this.prisma.schedule.updateMany({
				where: { id: { in: toPublish } },
				data: { status: 'PUBLISHED' }
			})
			result.published = count
			this.emitPublished(toPublish)
		}
		return result
	}

	/** Подія для модуля сповіщень (SCHEDULE_PUBLISHED студентам і викладачам). */
	private emitPublished(scheduleIds: string[]): void {
		this.events.emit(NotificationEvents.SCHEDULES_PUBLISHED, {
			scheduleIds
		} satisfies SchedulesPublishedEvent)
	}
}

/**
 * Суботні пари в одиницях бюджету РНП (пари 2-тижневого циклу).
 *
 * Норма РНП — пари на цикл, тобто за семестр їх `норма × тижні / 2`. Кожна
 * фактична субота — одна пара семестру, отже в циклі вона важить `2 / тижні`.
 * Паралельні підгрупи однієї суботньої клітинки рахуються один раз.
 */
export function countSaturdayCyclePairs(
	entries: readonly {
		curriculumComponentTermId: string
		lessonType: LessonType
		slotNumber: number
		dateFrom: Date | null
		dateTo: Date | null
	}[],
	periodValidTo: Date,
	teachingWeeks: number
): Map<string, number> {
	const seen = new Set<string>()
	const result = new Map<string, number>()
	const weeks = Math.max(1, teachingWeeks)
	for (const e of entries) {
		const span = saturdaySpan(e, periodValidTo)
		if (!span) continue
		const key = lessonBudgetKey(e.curriculumComponentTermId, e.lessonType)
		const cell = `${key}|${e.slotNumber}|${span.from.getTime()}|${span.to.getTime()}`
		if (seen.has(cell)) continue
		seen.add(cell)
		const pairs = (countSaturdays(span.from, span.to) * 2) / weeks
		result.set(key, (result.get(key) ?? 0) + pairs)
	}
	for (const [key, pairs] of result) {
		result.set(key, Math.round(pairs * 100) / 100)
	}
	return result
}
