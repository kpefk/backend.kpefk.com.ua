import {
	BadRequestException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import type { PracticeScheduleMode, Prisma } from '@prisma/client'

import { parseDateOnly } from '@/attendance/attendance.calendar'
import { effectiveSubjectName } from '@/curriculum/working-curricula/working-overrides'
import { PrismaService } from '@/prisma/prisma.service'

import type {
	CreatePracticePeriodsDto,
	PracticeOptionsDto,
	PracticePeriodDto,
	PracticePeriodFieldsDto,
	UpdatePracticePeriodDto
} from './dto/practice-period.dto'
import { toDateOnly } from './schedule-period'
import { ScheduleService } from './schedule.service'

const DAY_MS = 24 * 60 * 60 * 1000

const PERIOD_INCLUDE = {
	group: { select: { name: true } },
	curriculumComponentTerm: {
		select: {
			semesterNumber: true,
			component: {
				select: { code: true, name: true, practiceType: true }
			}
		}
	}
} satisfies Prisma.GroupPracticePeriodInclude

type PeriodRow = Prisma.GroupPracticePeriodGetPayload<{
	include: typeof PERIOD_INCLUDE
}>

/** Нормалізовані поля періоду, готові до запису. */
interface PeriodData {
	curriculumComponentTermId: string
	dateFrom: Date
	dateTo: Date
	mode: PracticeScheduleMode
	daysOfWeek: number[]
	slotFrom: number | null
	slotTo: number | null
	orderNumber: string | null
	orderDate: Date | null
	notes: string | null
}

/**
 * Періоди практики груп (наказ про практику, п. 4.5 Положення про практичну
 * підготовку ФПО). Розклад і журнал не показують заняття в ці дні; генератор
 * віднімає тижні суцільної практики від тижнів навчання.
 */
@Injectable()
export class SchedulePracticeService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly scheduleService: ScheduleService
	) {}

	public async list(
		groupId: string,
		academicYear: string
	): Promise<PracticePeriodDto[]> {
		const rows = await this.prisma.groupPracticePeriod.findMany({
			where: { groupId, academicYear },
			include: PERIOD_INCLUDE,
			orderBy: { dateFrom: 'asc' }
		})
		return this.toDtos(rows)
	}

	/** Практики з РНП групи на рік + групи з тим самим РНП. */
	public async options(
		groupId: string,
		academicYear: string
	): Promise<PracticeOptionsDto> {
		const workingCurriculumId =
			await this.scheduleService.resolveWorkingCurriculumId(
				groupId,
				academicYear
			)
		if (!workingCurriculumId) {
			return {
				workingCurriculumId: null,
				practices: [],
				siblingGroups: []
			}
		}

		const [terms, eligible] = await Promise.all([
			this.prisma.workingCurriculumComponentTerm.findMany({
				where: {
					workingCurriculumId,
					componentTerm: { component: { componentType: 'PRACTICE' } }
				},
				include: {
					componentTerm: {
						select: {
							semesterNumber: true,
							component: {
								select: {
									code: true,
									name: true,
									practiceType: true,
									orderIndex: true
								}
							}
						}
					}
				},
				orderBy: [
					{ componentTerm: { semesterNumber: 'asc' } },
					{ componentTerm: { component: { orderIndex: 'asc' } } }
				]
			}),
			this.scheduleService.getEligibleGroups(academicYear)
		])

		return {
			workingCurriculumId,
			practices: terms.map(t => ({
				curriculumComponentTermId: t.componentTermId,
				componentCode: t.componentTerm.component.code,
				practiceName: effectiveSubjectName(
					t.componentTerm.component.name,
					[t]
				),
				practiceType: t.componentTerm.component.practiceType,
				planSemesterNumber: t.componentTerm.semesterNumber,
				durationWeeks: t.practiceDurationWeeks?.toNumber() ?? null
			})),
			siblingGroups: eligible
				.filter(
					g =>
						g.workingCurriculumId === workingCurriculumId &&
						g.groupId !== groupId
				)
				.map(g => ({ groupId: g.groupId, groupName: g.groupName }))
		}
	}

	public async create(
		dto: CreatePracticePeriodsDto,
		userId: string
	): Promise<PracticePeriodDto[]> {
		const data = this.normalize(dto, dto.academicYear)
		const targets: {
			groupId: string
			workingCurriculumId: string
			semesterNumber: number
		}[] = []

		for (const groupId of dto.groupIds) {
			const { workingCurriculumId, semesterNumber } =
				await this.resolveTarget(
					groupId,
					dto.academicYear,
					data.curriculumComponentTermId
				)
			await this.assertNoFullTimeOverlap(
				groupId,
				dto.academicYear,
				data,
				null
			)
			targets.push({ groupId, workingCurriculumId, semesterNumber })
		}

		const created = await this.prisma.$transaction(
			targets.map(t =>
				this.prisma.groupPracticePeriod.create({
					data: {
						...data,
						groupId: t.groupId,
						workingCurriculumId: t.workingCurriculumId,
						semesterNumber: t.semesterNumber,
						academicYear: dto.academicYear,
						createdById: userId
					},
					include: PERIOD_INCLUDE
				})
			)
		)
		return this.toDtos(created)
	}

	public async update(
		id: string,
		dto: UpdatePracticePeriodDto
	): Promise<PracticePeriodDto> {
		const existing = await this.prisma.groupPracticePeriod.findUnique({
			where: { id },
			select: { groupId: true, academicYear: true }
		})
		if (!existing)
			throw new NotFoundException('Період практики не знайдено.')

		const data = this.normalize(dto, existing.academicYear)
		const { workingCurriculumId, semesterNumber } =
			await this.resolveTarget(
				existing.groupId,
				existing.academicYear,
				data.curriculumComponentTermId
			)
		await this.assertNoFullTimeOverlap(
			existing.groupId,
			existing.academicYear,
			data,
			id
		)

		const row = await this.prisma.groupPracticePeriod.update({
			where: { id },
			data: { ...data, workingCurriculumId, semesterNumber },
			include: PERIOD_INCLUDE
		})
		const [result] = await this.toDtos([row])
		return result
	}

	public async remove(id: string): Promise<{ id: string; groupId: string }> {
		const existing = await this.prisma.groupPracticePeriod.findUnique({
			where: { id },
			select: { id: true, groupId: true }
		})
		if (!existing)
			throw new NotFoundException('Період практики не знайдено.')
		await this.prisma.groupPracticePeriod.delete({ where: { id } })
		return existing
	}

	// ── Validation ───────────────────────────────────────────────────────────

	/** Перевіряє й нормалізує поля: дати в межах навчального року, дні/пари за режимом. */
	private normalize(
		dto: PracticePeriodFieldsDto,
		academicYear: string
	): PeriodData {
		const dateFrom = parseDateOnly(dto.dateFrom)
		const dateTo = parseDateOnly(dto.dateTo)
		if (dateTo < dateFrom) {
			throw new BadRequestException(
				'Дата завершення практики раніша за дату початку.'
			)
		}
		const [startYear] = academicYear.split('-').map(Number)
		const yearFrom = new Date(Date.UTC(startYear, 8, 1))
		const yearTo = new Date(Date.UTC(startYear + 1, 7, 31))
		if (dateFrom < yearFrom || dateTo > yearTo) {
			throw new BadRequestException(
				`Практика має бути в межах навчального року ${academicYear} (01.09–31.08).`
			)
		}

		const days = [...new Set(dto.daysOfWeek ?? [])].sort((a, b) => a - b)
		let slotFrom: number | null = null
		let slotTo: number | null = null
		if (dto.mode === 'FULL_TIME') {
			days.length = 0
		} else if (days.length === 0) {
			throw new BadRequestException(
				'Оберіть дні тижня, у які група на практиці.'
			)
		}
		if (dto.mode === 'PARTIAL_DAY') {
			if (dto.slotFrom == null || dto.slotTo == null) {
				throw new BadRequestException(
					'Для практики на частину дня вкажіть пари «з» і «по».'
				)
			}
			if (dto.slotTo < dto.slotFrom) {
				throw new BadRequestException(
					'Остання пара практики раніша за першу.'
				)
			}
			slotFrom = dto.slotFrom
			slotTo = dto.slotTo
		}

		return {
			curriculumComponentTermId: dto.curriculumComponentTermId,
			dateFrom,
			dateTo,
			mode: dto.mode,
			daysOfWeek: days,
			slotFrom,
			slotTo,
			orderNumber: dto.orderNumber?.trim() || null,
			orderDate: dto.orderDate ? parseDateOnly(dto.orderDate) : null,
			notes: dto.notes?.trim() || null
		}
	}

	/** РНП групи на рік має містити цю практику. */
	private async resolveTarget(
		groupId: string,
		academicYear: string,
		componentTermId: string
	): Promise<{ workingCurriculumId: string; semesterNumber: number }> {
		const workingCurriculumId =
			await this.scheduleService.resolveWorkingCurriculumId(
				groupId,
				academicYear
			)
		if (!workingCurriculumId) {
			throw new BadRequestException(
				'Для групи немає робочого навчального плану на цей рік.'
			)
		}
		const term =
			await this.prisma.workingCurriculumComponentTerm.findUnique({
				where: {
					workingCurriculumId_componentTermId: {
						workingCurriculumId,
						componentTermId
					}
				},
				select: {
					componentTerm: {
						select: {
							semesterNumber: true,
							component: { select: { componentType: true } }
						}
					}
				}
			})
		if (!term) {
			throw new BadRequestException(
				'Цієї практики немає в робочому навчальному плані групи.'
			)
		}
		if (term.componentTerm.component.componentType !== 'PRACTICE') {
			throw new BadRequestException(
				'Обраний компонент РНП не є практикою.'
			)
		}
		return {
			workingCurriculumId,
			semesterNumber: term.componentTerm.semesterNumber
		}
	}

	/** Суцільна практика не може перетинатися з іншим періодом практики групи. */
	private async assertNoFullTimeOverlap(
		groupId: string,
		academicYear: string,
		data: PeriodData,
		excludeId: string | null
	): Promise<void> {
		const overlapping = await this.prisma.groupPracticePeriod.findFirst({
			where: {
				groupId,
				academicYear,
				...(excludeId ? { id: { not: excludeId } } : {}),
				dateFrom: { lte: data.dateTo },
				dateTo: { gte: data.dateFrom },
				...(data.mode === 'FULL_TIME' ? {} : { mode: 'FULL_TIME' })
			},
			include: { group: { select: { name: true } } }
		})
		if (overlapping) {
			throw new BadRequestException(
				`У групи ${overlapping.group.name} вже є практика ` +
					`${toDateOnly(overlapping.dateFrom)} – ${toDateOnly(overlapping.dateTo)}, ` +
					'що перетинається з цими датами.'
			)
		}
	}

	// ── Mapping ──────────────────────────────────────────────────────────────

	private async toDtos(
		rows: readonly PeriodRow[]
	): Promise<PracticePeriodDto[]> {
		if (rows.length === 0) return []
		const workingTerms =
			await this.prisma.workingCurriculumComponentTerm.findMany({
				where: {
					OR: rows.map(r => ({
						workingCurriculumId: r.workingCurriculumId,
						componentTermId: r.curriculumComponentTermId
					}))
				},
				select: {
					workingCurriculumId: true,
					componentTermId: true,
					practiceDurationWeeks: true,
					displayName: true
				}
			})
		const termOf = new Map(
			workingTerms.map(t => [
				`${t.workingCurriculumId}:${t.componentTermId}`,
				t
			])
		)

		return rows.map(r => {
			const wt = termOf.get(
				`${r.workingCurriculumId}:${r.curriculumComponentTermId}`
			)
			const component = r.curriculumComponentTerm.component
			const durationWeeks = wt?.practiceDurationWeeks?.toNumber() ?? null
			return {
				id: r.id,
				groupId: r.groupId,
				groupName: r.group.name,
				academicYear: r.academicYear,
				planSemesterNumber: r.semesterNumber,
				curriculumComponentTermId: r.curriculumComponentTermId,
				componentCode: component.code,
				practiceName: effectiveSubjectName(
					component.name,
					wt ? [wt] : []
				),
				practiceType: component.practiceType,
				durationWeeks,
				dateFrom: toDateOnly(r.dateFrom),
				dateTo: toDateOnly(r.dateTo),
				mode: r.mode,
				daysOfWeek: r.daysOfWeek,
				slotFrom: r.slotFrom,
				slotTo: r.slotTo,
				orderNumber: r.orderNumber,
				orderDate: r.orderDate ? toDateOnly(r.orderDate) : null,
				notes: r.notes,
				warnings: practiceWarnings(r, durationWeeks)
			}
		})
	}
}

/** М'які зауваження до періоду: не блокують, але підказують диспетчеру. */
export function practiceWarnings(
	period: {
		mode: PracticeScheduleMode
		dateFrom: Date
		dateTo: Date
		curriculumComponentTerm: {
			component: { practiceType: string | null }
		}
	},
	durationWeeks: number | null
): string[] {
	const warnings: string[] = []
	const type = period.curriculumComponentTerm.component.practiceType
	if (period.mode !== 'FULL_TIME' && type !== 'EDUCATIONAL') {
		warnings.push(
			'Паралельно із заняттями нормативно проводиться лише навчальна практика ' +
				'(п. 2.3 Положення про практичну підготовку ФПО).'
		)
	}
	if (period.mode === 'FULL_TIME' && durationWeeks !== null) {
		const weeks = calendarWeeks(period.dateFrom, period.dateTo)
		if (Math.abs(weeks - durationWeeks) >= 0.5) {
			warnings.push(
				`Тривалість періоду (${formatWeeks(weeks)} тиж.) не збігається з РНП (${formatWeeks(durationWeeks)} тиж.).`
			)
		}
	}
	return warnings
}

/** Календарні тижні періоду за робочими днями Пн–Пт. */
function calendarWeeks(from: Date, to: Date): number {
	let workdays = 0
	for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) {
		const wd = new Date(t).getUTCDay()
		if (wd >= 1 && wd <= 5) workdays++
	}
	return workdays / 5
}

function formatWeeks(weeks: number): string {
	return Number.isInteger(weeks) ? String(weeks) : weeks.toFixed(1)
}
