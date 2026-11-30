import { BadRequestException, Injectable, Logger } from '@nestjs/common'
import { Prisma } from '@prisma/client'

import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'

import {
	AssignDiplomaSupervisionDto,
	AssignDiplomaSupervisionResultDto,
	DiplomaAssignmentDto,
	DiplomaQuotaRowDto,
	DiplomaStudentRowDto,
	UpsertDiplomaQuotaDto
} from './dto/diploma-supervision.dto'
import {
	NORM_DIPLOMA_SUPERVISION_HOURS_TOTAL,
	NORM_MAX_DIPLOMA_WORKS_PER_TEACHER
} from './teacher-load.constants'
import { computeDiplomaSupervisionHoursPerAssignee } from './teacher-load.formulas'

/**
 * Керівництво дипломними роботами (Наказ МОН №686, п.20).
 *
 * На відміну від решти навантаження (прив'язка «група × компонент»), керівництво
 * дипломом — це персональна прив'язка «студент → викладач»: різні студенти однієї
 * групи часто мають різних керівників/консультантів. Тому призначення живуть в
 * окремій таблиці `DiplomaSupervisionAssignment`, поза DRAFT/CONFIRMED workflow
 * `TeacherLoadSubjectAssignment` — завжди активні, подібно до
 * `WorkingCurriculumComponentTerm.teacherId`.
 *
 * Години НЕ зберігаються статично — обчислюються на льоту як 16 / (кількість
 * призначених цьому студенту), щоб не застарівати при зміні складу керівників.
 *
 * Реальний розподіл «студент → керівник» (`DiplomaSupervisionAssignment`) з'являється
 * лише в березні, коли здобувачі обирають керівника, а наказ про педнавантаження
 * підписується орієнтовно до 1 вересня. До березня відома лише гранична кількість
 * робіт, яку візьме викладач — її фіксує `DiplomaSupervisionQuota` (одна квота на
 * викладача на рік). Квота:
 *   • жорстко обмежує нові призначення ролі SUPERVISOR (assign());
 *   • враховується як планові 16-годинні блоки в hard-block 720×ставка при
 *     підтвердженні наказу (SubjectAssignmentsService.assertTeacherHoursWithinLimit)
 *     і в зведеннях навантаження (TeacherLoadService), доки реальних призначень
 *     немає або їх менше, ніж квота.
 */
/**
 * Дипломне навантаження викладача за навчальний рік.
 * `effectiveHours` = max(факт, план керівництва) + години рецензування.
 */
/** Планові години квоти: з тарифікації, якщо збережено, інакше квота × 16. */
function quotaPlannedHours(q: {
	maxSupervisions: number
	plannedHours: Prisma.Decimal | null
}): number {
	return (
		q.plannedHours?.toNumber() ??
		q.maxSupervisions * NORM_DIPLOMA_SUPERVISION_HOURS_TOTAL
	)
}

export interface DiplomaYearlyLoad {
	actualHours: number
	plannedHours: number
	/** Години рецензування з тарифікації (`DiplomaReviewLoad`). */
	reviewHours: number
	effectiveHours: number
	quota: number | null
	assignedSupervisorCount: number
}

@Injectable()
export class DiplomaSupervisionService {
	private readonly logger = new Logger(DiplomaSupervisionService.name)

	public constructor(private readonly prisma: PrismaService) {}

	/**
	 * Повертає студентів груп, прив'язаних до цього робочого плану, разом із поточними
	 * призначеннями керівників/консультантів на заданий дипломний компонент-семестр.
	 */
	public async listAssignableStudents(
		workingCurriculumId: string,
		componentTermId: string
	): Promise<DiplomaStudentRowDto[]> {
		const wc = await this.prisma.workingCurriculum.findUniqueOrThrow({
			where: { id: workingCurriculumId },
			select: { versionId: true }
		})

		const activeGroups =
			await this.prisma.groupCurriculumAssignment.findMany({
				where: { versionId: wc.versionId, isActive: true },
				select: { groupId: true }
			})
		const groupIds = activeGroups.map(g => g.groupId)

		const students =
			groupIds.length > 0
				? await this.prisma.student.findMany({
						where: {
							groupId: { in: groupIds },
							...activeStudentWhere()
						},
						select: { id: true, personFIO: true },
						orderBy: { personFIO: 'asc' }
					})
				: []

		const assignments =
			await this.prisma.diplomaSupervisionAssignment.findMany({
				where: {
					workingCurriculumId,
					curriculumComponentTermId: componentTermId
				},
				include: {
					teacher: {
						select: {
							lastName: true,
							firstName: true,
							middleName: true
						}
					}
				}
			})

		const byStudent = new Map<string, typeof assignments>()
		for (const a of assignments) {
			const list = byStudent.get(a.studentId) ?? []
			list.push(a)
			byStudent.set(a.studentId, list)
		}

		return students.map((s): DiplomaStudentRowDto => {
			const studentAssignments = byStudent.get(s.id) ?? []
			const hours = computeDiplomaSupervisionHoursPerAssignee(
				studentAssignments.length
			)
			const assignmentDtos: DiplomaAssignmentDto[] =
				studentAssignments.map(a => ({
					id: a.id,
					teacherId: a.teacherId,
					teacherName: `${a.teacher.lastName} ${a.teacher.firstName}${a.teacher.middleName ? ` ${a.teacher.middleName}` : ''}`,
					role: a.role,
					hours
				}))
			return {
				studentId: s.id,
				studentName: s.personFIO,
				assignments: assignmentDtos
			}
		})
	}

	/**
	 * Призначає керівника чи консультанта студенту на дипломний компонент-семестр.
	 * [HARD BLOCK] якщо на викладача встановлена квота (`DiplomaSupervisionQuota`) і
	 * нове призначення ролі SUPERVISOR перевищило б її — перевищити без зміни квоти
	 * не можна (погоджено з керівництвом заздалегідь, орієнтовно в серпні).
	 * [SOFT WARN] якщо квота НЕ встановлена, а викладач-керівник уже має
	 * ≥ NORM_MAX_DIPLOMA_WORKS_PER_TEACHER призначень цього навчального року
	 * (Наказ МОН №686 п.20: "до 8 робіт на керівника") — лише орієнтовний норматив.
	 */
	public async assign(
		dto: AssignDiplomaSupervisionDto,
		actorUserId: string
	): Promise<AssignDiplomaSupervisionResultDto> {
		const wc = await this.prisma.workingCurriculum.findUniqueOrThrow({
			where: { id: dto.workingCurriculumId },
			select: { academicYear: true }
		})

		const warnings: string[] = []

		try {
			await this.prisma.$transaction(async tx => {
				// Перевірка квоти — лише для ролі SUPERVISOR (квота рахує кількість
				// робіт, де викладач керівник; консультантів вона не обмежує).
				if (dto.role === 'SUPERVISOR') {
					const quota = await tx.diplomaSupervisionQuota.findUnique({
						where: {
							teacherId_academicYear: {
								teacherId: dto.teacherId,
								academicYear: wc.academicYear
							}
						}
					})
					const countBefore =
						await tx.diplomaSupervisionAssignment.count({
							where: {
								teacherId: dto.teacherId,
								academicYear: wc.academicYear,
								role: 'SUPERVISOR'
							}
						})
					if (
						quota !== null &&
						countBefore >= quota.maxSupervisions
					) {
						throw new BadRequestException(
							`Вичерпано квоту керівництва дипломними роботами на ${wc.academicYear} ` +
								`(${quota.maxSupervisions}). Щоб призначити ще, спочатку збільште квоту.`
						)
					}
					if (
						quota === null &&
						countBefore + 1 > NORM_MAX_DIPLOMA_WORKS_PER_TEACHER
					) {
						warnings.push(
							`Викладач керуватиме ${countBefore + 1} дипломними роботами ` +
								`(рекомендований максимум — ${NORM_MAX_DIPLOMA_WORKS_PER_TEACHER}, ` +
								`Наказ МОН №686 п.20). Квота на рік не встановлена.`
						)
					}
				}

				await tx.diplomaSupervisionAssignment.create({
					data: {
						studentId: dto.studentId,
						curriculumComponentTermId:
							dto.curriculumComponentTermId,
						workingCurriculumId: dto.workingCurriculumId,
						academicYear: wc.academicYear,
						role: dto.role,
						teacherId: dto.teacherId,
						assignedById: actorUserId
					}
				})
			})
		} catch (err) {
			if (
				err instanceof Prisma.PrismaClientKnownRequestError &&
				err.code === 'P2002'
			) {
				throw new BadRequestException(
					'Цей викладач вже призначений цьому студенту.'
				)
			}
			throw err
		}

		this.logger.log(
			`Diploma supervision assigned: student=${dto.studentId} term=${dto.curriculumComponentTermId} ` +
				`teacher=${dto.teacherId} role=${dto.role}`
		)
		return { warnings }
	}

	/** Знімає персональне призначення керівника/консультанта. */
	public async unassign(id: string): Promise<void> {
		await this.prisma.diplomaSupervisionAssignment.delete({ where: { id } })
	}

	/**
	 * Сумарні години керівництва дипломами для викладачів **у межах одного робочого
	 * плану** (для звітного шару `TeacherLoadService` — саме так уникаємо подвійного
	 * підрахунку, коли викладач фігурує в кількох робочих планах того самого року).
	 *
	 * Якщо `teacherIds` не передано — рахує ДЛЯ ВСІХ викладачів з призначеннями в
	 * цьому плані (інакше викладач, який ЛИШЕ керує дипломами — без жодного іншого
	 * компонента — ніколи не потрапить у вже зібраний список і «зникне» зі зведення).
	 */
	public async getTeachersDiplomaHoursByWorkingCurriculum(
		workingCurriculumId: string,
		teacherIds?: string[]
	): Promise<Map<string, number>> {
		if (teacherIds === undefined) {
			const distinct =
				await this.prisma.diplomaSupervisionAssignment.findMany({
					where: { workingCurriculumId },
					distinct: ['teacherId'],
					select: { teacherId: true }
				})
			teacherIds = distinct.map(d => d.teacherId)
		}
		return this.aggregateDiplomaHours(teacherIds, { workingCurriculumId })
	}

	/**
	 * Поєднує факт (реальні призначення) і план (квота × 16 год) на рівні навчального
	 * року — для hard-block 720×ставка при підтвердженні наказу і для зведень
	 * навантаження. До березня (поки немає реальних призначень студентів) `effectiveHours`
	 * дорівнює плану; після — поступово заміщується фактом, щойно він перевищить план.
	 *
	 * Якщо `teacherIds` не передано — охоплює ВСІХ викладачів з реальними призначеннями
	 * АБО квотою цього року (так само важливо для hard-block, як і в сусідніх методах).
	 */
	public async getDiplomaYearlyLoadByAcademicYear(
		academicYear: string,
		teacherIds?: string[],
		db: Prisma.TransactionClient = this.prisma
	): Promise<Map<string, DiplomaYearlyLoad>> {
		const quotas = await db.diplomaSupervisionQuota.findMany({
			where: {
				academicYear,
				...(teacherIds ? { teacherId: { in: teacherIds } } : {})
			},
			select: {
				teacherId: true,
				maxSupervisions: true,
				plannedHours: true
			}
		})
		const quotaByTeacher = new Map(
			quotas.map(q => [q.teacherId, q.maxSupervisions])
		)
		const plannedHoursByTeacher = new Map(
			quotas.map(q => [q.teacherId, quotaPlannedHours(q)])
		)

		const reviewLoads = await db.diplomaReviewLoad.findMany({
			where: {
				academicYear,
				...(teacherIds ? { teacherId: { in: teacherIds } } : {})
			},
			select: { teacherId: true, hours: true }
		})
		const reviewHoursByTeacher = new Map(
			reviewLoads.map(r => [r.teacherId, r.hours.toNumber()])
		)

		const effectiveTeacherIds = teacherIds ?? [
			...new Set([
				...(
					await db.diplomaSupervisionAssignment.findMany({
						where: { academicYear },
						distinct: ['teacherId'],
						select: { teacherId: true }
					})
				).map(d => d.teacherId),
				...quotaByTeacher.keys(),
				...reviewHoursByTeacher.keys()
			])
		]

		const actualHoursByTeacher = await this.aggregateDiplomaHours(
			effectiveTeacherIds,
			{ academicYear },
			db
		)

		const supervisorCounts =
			effectiveTeacherIds.length > 0
				? await db.diplomaSupervisionAssignment.groupBy({
						by: ['teacherId'],
						where: {
							teacherId: { in: effectiveTeacherIds },
							academicYear,
							role: 'SUPERVISOR'
						},
						_count: { id: true }
					})
				: []
		const supervisorCountByTeacher = new Map(
			supervisorCounts.map(s => [s.teacherId, s._count.id])
		)

		const result = new Map<string, DiplomaYearlyLoad>()
		for (const teacherId of effectiveTeacherIds) {
			const quota = quotaByTeacher.get(teacherId) ?? null
			const actualHours = actualHoursByTeacher.get(teacherId) ?? 0
			const reviewHours = reviewHoursByTeacher.get(teacherId) ?? 0
			const plannedHours = plannedHoursByTeacher.get(teacherId) ?? 0
			result.set(teacherId, {
				actualHours,
				plannedHours,
				reviewHours,
				effectiveHours:
					Math.max(actualHours, plannedHours) + reviewHours,
				quota,
				assignedSupervisorCount:
					supervisorCountByTeacher.get(teacherId) ?? 0
			})
		}
		return result
	}

	// ── Diploma supervision quotas (заздалегідь, до реального розподілу в березні) ──

	/** Повертає всі квоти, встановлені на заданий навчальний рік. */
	public async listQuotas(
		academicYear: string
	): Promise<DiplomaQuotaRowDto[]> {
		const quotas = await this.prisma.diplomaSupervisionQuota.findMany({
			where: { academicYear },
			include: {
				teacher: {
					select: {
						lastName: true,
						firstName: true,
						middleName: true,
						rate: true
					}
				}
			},
			orderBy: { teacher: { lastName: 'asc' } }
		})
		if (quotas.length === 0) return []

		const supervisorCounts =
			await this.prisma.diplomaSupervisionAssignment.groupBy({
				by: ['teacherId'],
				where: {
					teacherId: { in: quotas.map(q => q.teacherId) },
					academicYear,
					role: 'SUPERVISOR'
				},
				_count: { id: true }
			})
		const countByTeacher = new Map(
			supervisorCounts.map(s => [s.teacherId, s._count.id])
		)

		return quotas.map((q): DiplomaQuotaRowDto => ({
			id: q.id,
			teacherId: q.teacherId,
			teacherName: `${q.teacher.lastName} ${q.teacher.firstName}${q.teacher.middleName ? ` ${q.teacher.middleName}` : ''}`,
			rate: q.teacher.rate.toNumber(),
			academicYear: q.academicYear,
			maxSupervisions: q.maxSupervisions,
			plannedHours: quotaPlannedHours(q),
			plannedHoursFromTariff: q.plannedHours !== null,
			assignedCount: countByTeacher.get(q.teacherId) ?? 0,
			notes: q.notes,
			updatedAt: q.updatedAt.toISOString()
		}))
	}

	/** Встановлює/оновлює квоту викладача на рік (upsert за [teacherId, academicYear]). */
	public async upsertQuota(
		dto: UpsertDiplomaQuotaDto,
		actorUserId: string
	): Promise<DiplomaQuotaRowDto> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id: dto.teacherId },
			select: {
				lastName: true,
				firstName: true,
				middleName: true,
				rate: true
			}
		})
		if (!teacher) throw new BadRequestException('Викладача не знайдено.')

		const existing = await this.prisma.diplomaSupervisionQuota.findUnique({
			where: {
				teacherId_academicYear: {
					teacherId: dto.teacherId,
					academicYear: dto.academicYear
				}
			},
			select: { maxSupervisions: true }
		})
		const q = await this.prisma.diplomaSupervisionQuota.upsert({
			where: {
				teacherId_academicYear: {
					teacherId: dto.teacherId,
					academicYear: dto.academicYear
				}
			},
			create: {
				teacherId: dto.teacherId,
				academicYear: dto.academicYear,
				maxSupervisions: dto.maxSupervisions,
				notes: dto.notes ?? null,
				createdById: actorUserId
			},
			update: {
				maxSupervisions: dto.maxSupervisions,
				notes: dto.notes ?? null,
				// Ручна зміна кількості робіт — планові години знову quota × 16.
				...(existing !== null &&
				existing.maxSupervisions !== dto.maxSupervisions
					? { plannedHours: null }
					: {})
			}
		})

		const assignedCount =
			await this.prisma.diplomaSupervisionAssignment.count({
				where: {
					teacherId: dto.teacherId,
					academicYear: dto.academicYear,
					role: 'SUPERVISOR'
				}
			})

		this.logger.log(
			`Diploma quota upserted: teacher=${dto.teacherId} year=${dto.academicYear} max=${dto.maxSupervisions}`
		)

		return {
			id: q.id,
			teacherId: q.teacherId,
			teacherName: `${teacher.lastName} ${teacher.firstName}${teacher.middleName ? ` ${teacher.middleName}` : ''}`,
			rate: teacher.rate.toNumber(),
			academicYear: q.academicYear,
			maxSupervisions: q.maxSupervisions,
			plannedHours: quotaPlannedHours(q),
			plannedHoursFromTariff: q.plannedHours !== null,
			assignedCount,
			notes: q.notes,
			updatedAt: q.updatedAt.toISOString()
		}
	}

	/** Видаляє квоту (повертає викладача до орієнтовного нормативу без hard-block). */
	public async deleteQuota(id: string): Promise<void> {
		await this.prisma.diplomaSupervisionQuota.delete({ where: { id } })
	}

	/**
	 * Встановлює квоту з імпорту тарифікації. На відміну від `upsertQuota` не чіпає
	 * примітки й не дозволяє опуститися нижче вже призначених керівників.
	 */
	public async applyImportedQuota(
		teacherId: string,
		academicYear: string,
		maxSupervisions: number,
		plannedHours: number | null,
		actorUserId: string
	): Promise<void> {
		const assignedCount =
			await this.prisma.diplomaSupervisionAssignment.count({
				where: { teacherId, academicYear, role: 'SUPERVISOR' }
			})
		if (maxSupervisions < assignedCount) {
			throw new BadRequestException(
				`Уже призначено ${assignedCount} студентів — квоту не можна встановити нижче (${maxSupervisions}).`
			)
		}
		await this.prisma.diplomaSupervisionQuota.upsert({
			where: { teacherId_academicYear: { teacherId, academicYear } },
			create: {
				teacherId,
				academicYear,
				maxSupervisions,
				plannedHours,
				notes: 'Імпорт тарифікації',
				createdById: actorUserId
			},
			update: { maxSupervisions, plannedHours }
		})
		this.logger.log(
			`Diploma quota imported: teacher=${teacherId} year=${academicYear} max=${maxSupervisions} hours=${plannedHours ?? 'quota×16'}`
		)
	}

	/** Зберігає річні години рецензування з імпорту тарифікації (upsert за викладач × рік). */
	public async applyImportedReviewHours(
		teacherId: string,
		academicYear: string,
		hours: number,
		actorUserId: string
	): Promise<void> {
		await this.prisma.diplomaReviewLoad.upsert({
			where: { teacherId_academicYear: { teacherId, academicYear } },
			create: {
				teacherId,
				academicYear,
				hours,
				notes: 'Імпорт тарифікації',
				createdById: actorUserId
			},
			update: { hours }
		})
		this.logger.log(
			`Diploma review hours imported: teacher=${teacherId} year=${academicYear} hours=${hours}`
		)
	}

	/** Поточні квоти, призначені керівники й години рецензування року — для preview імпорту. */
	public async getImportContext(academicYear: string): Promise<{
		quotaByTeacher: Map<string, number>
		assignedSupervisorsByTeacher: Map<string, number>
		reviewHoursByTeacher: Map<string, number>
		plannedHoursByTeacher: Map<string, number>
	}> {
		const [quotas, supervisors, reviews] = await Promise.all([
			this.prisma.diplomaSupervisionQuota.findMany({
				where: { academicYear },
				select: {
					teacherId: true,
					maxSupervisions: true,
					plannedHours: true
				}
			}),
			this.prisma.diplomaSupervisionAssignment.groupBy({
				by: ['teacherId'],
				where: { academicYear, role: 'SUPERVISOR' },
				_count: { id: true }
			}),
			this.prisma.diplomaReviewLoad.findMany({
				where: { academicYear },
				select: { teacherId: true, hours: true }
			})
		])
		return {
			quotaByTeacher: new Map(
				quotas.map(q => [q.teacherId, q.maxSupervisions])
			),
			assignedSupervisorsByTeacher: new Map(
				supervisors.map(s => [s.teacherId, s._count.id])
			),
			reviewHoursByTeacher: new Map(
				reviews.map(r => [r.teacherId, r.hours.toNumber()])
			),
			plannedHoursByTeacher: new Map(
				quotas.map(q => [q.teacherId, quotaPlannedHours(q)])
			)
		}
	}

	/**
	 * Спільна логіка агрегації: для кожного призначення викладача рахує 16 / (кількість
	 * усіх призначених тому самому студенту+терміну в межах того самого scope) і сумує.
	 */
	private async aggregateDiplomaHours(
		teacherIds: string[],
		scope: { workingCurriculumId: string } | { academicYear: string },
		db: Prisma.TransactionClient = this.prisma
	): Promise<Map<string, number>> {
		const result = new Map<string, number>()
		if (teacherIds.length === 0) return result

		const teacherAssignments =
			await db.diplomaSupervisionAssignment.findMany({
				where: { teacherId: { in: teacherIds }, ...scope },
				select: {
					teacherId: true,
					studentId: true,
					curriculumComponentTermId: true
				}
			})
		if (teacherAssignments.length === 0) return result

		// Скільки всього людей призначено на кожен (studentId, componentTermId) — для формули 16/N.
		const allForPairs = await db.diplomaSupervisionAssignment.findMany({
			where: {
				...scope,
				OR: teacherAssignments.map(a => ({
					studentId: a.studentId,
					curriculumComponentTermId: a.curriculumComponentTermId
				}))
			},
			select: { studentId: true, curriculumComponentTermId: true }
		})

		const assigneeCountByPair = new Map<string, number>()
		for (const r of allForPairs) {
			const key = `${r.studentId}:${r.curriculumComponentTermId}`
			assigneeCountByPair.set(
				key,
				(assigneeCountByPair.get(key) ?? 0) + 1
			)
		}

		for (const a of teacherAssignments) {
			const key = `${a.studentId}:${a.curriculumComponentTermId}`
			const hours = computeDiplomaSupervisionHoursPerAssignee(
				assigneeCountByPair.get(key) ?? 1
			)
			result.set(a.teacherId, (result.get(a.teacherId) ?? 0) + hours)
		}

		return result
	}
}
