import {
	BadRequestException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import {
	ElectiveChooser,
	IndividualPlanDeviationType,
	SelectionMethod,
	SelectionStatus
} from '@prisma/client'

import { academicYearOf } from '@/attendance/attendance.calendar'
import { semestersForAcademicYear } from '@/electives/elective-seasons.service'
import { PrismaService } from '@/prisma/prisma.service'
import { isValidAcademicYear } from '@/schedule/schedule.constants'

import { CreateIndividualPlanDto } from './dto/create-individual-plan.dto'
import { CreatePlanItemDto } from './dto/create-plan-item.dto'
import { UpdatePlanItemDto } from './dto/update-plan-item.dto'

/** Навчальний рік запиту або поточний; формат "2025-2026". */
function resolveAcademicYear(academicYear?: string): string {
	if (academicYear === undefined || academicYear === '')
		return academicYearOf(new Date())
	if (!isValidAcademicYear(academicYear))
		throw new BadRequestException(
			'Навчальний рік має бути у форматі «2025-2026».'
		)
	return academicYear
}

const PLAN_INCLUDE = {
	student: { select: { id: true, personFIO: true } },
	assignment: {
		select: {
			id: true,
			groupId: true,
			group: { select: { id: true, name: true } },
			curriculum: { select: { id: true, totalEcts: true } },
			version: { select: { id: true, versionNumber: true } }
		}
	},
	items: {
		include: {
			component: {
				select: { id: true, code: true, name: true, totalEcts: true }
			}
		},
		orderBy: { semesterNumber: 'asc' as const }
	}
} as const

@Injectable()
export class IndividualPlansService {
	public constructor(private readonly prisma: PrismaService) {}

	/**
	 * ІНП студента на навчальний рік (Наказ МОН № 510, п. 5.12 — ІНП складається
	 * на кожен навчальний рік). Без року — поточний навчальний рік.
	 */
	public async findByStudent(studentId: string, academicYear?: string) {
		return this.prisma.studentIndividualPlan.findUnique({
			where: {
				studentId_academicYear: {
					studentId,
					academicYear: resolveAcademicYear(academicYear)
				}
			},
			include: PLAN_INCLUDE
		})
	}

	/** Усі ІНП студента за роками навчання — від найновішого. */
	public async findHistoryByStudent(studentId: string) {
		return this.prisma.studentIndividualPlan.findMany({
			where: { studentId },
			include: PLAN_INCLUDE,
			orderBy: { academicYear: 'desc' }
		})
	}

	public async findByGroup(groupId: string, academicYear?: string) {
		return this.prisma.studentIndividualPlan.findMany({
			where: {
				assignment: { groupId },
				academicYear: resolveAcademicYear(academicYear)
			},
			include: PLAN_INCLUDE,
			orderBy: { student: { personFIO: 'asc' } }
		})
	}

	/**
	 * Створити ІНП для студента.
	 * Автоматично додає items типу ELECTIVE_SELECTION
	 * з підтверджених виборів ВК студента.
	 */
	public async create(dto: CreateIndividualPlanDto, approvedBy: string) {
		const academicYear = resolveAcademicYear(dto.academicYear)
		const existing = await this.prisma.studentIndividualPlan.findUnique({
			where: {
				studentId_academicYear: {
					studentId: dto.studentId,
					academicYear
				}
			}
		})
		if (existing) {
			throw new BadRequestException(
				`Студент вже має індивідуальний навчальний план на ${academicYear} н.р.`
			)
		}

		const assignment =
			await this.prisma.groupCurriculumAssignment.findUnique({
				where: { id: dto.assignmentId },
				include: {
					group: { select: { id: true } },
					curriculum: { select: { entryYear: true } }
				}
			})
		if (!assignment)
			throw new NotFoundException(
				'Призначення групи до плану не знайдено.'
			)

		const student = await this.prisma.student.findUnique({
			where: { id: dto.studentId }
		})
		if (!student) throw new NotFoundException('Студента не знайдено.')
		// Після переведення на курс призначення плану йде за когортою в нову
		// групу; ІНП за чужим призначенням дав би здобувачу план іншого набору.
		if (student.groupId !== assignment.groupId) {
			throw new BadRequestException(
				'Здобувач не належить до групи, якій призначено цей навчальний план.'
			)
		}

		// До ІНП року потрапляють лише ВК семестрів цього навчального року.
		const yearSemesters = semestersForAcademicYear(
			assignment.curriculum.entryYear,
			academicYear
		)
		const confirmedSelections =
			await this.prisma.studentElectiveSelection.findMany({
				where: {
					studentId: dto.studentId,
					status: SelectionStatus.CONFIRMED,
					season: {
						block: { semesterNumber: { in: yearSemesters } }
					}
				},
				include: {
					component: { select: { id: true, name: true } },
					season: {
						select: { block: { select: { semesterNumber: true } } }
					}
				}
			})

		// Блоки «за вибором закладу»: ОК призначено групі наказом, заяв немає.
		const institutionSelections =
			await this.prisma.groupElectiveSelection.findMany({
				where: {
					assignmentId: dto.assignmentId,
					block: {
						chosenBy: ElectiveChooser.INSTITUTION,
						semesterNumber: { in: yearSemesters }
					}
				},
				select: {
					componentId: true,
					orderNumber: true,
					block: { select: { semesterNumber: true } }
				}
			})

		return this.prisma.studentIndividualPlan.create({
			data: {
				studentId: dto.studentId,
				academicYear,
				assignmentId: dto.assignmentId,
				notes: dto.notes,
				approvedBy,
				approvedAt: new Date(),
				items: {
					create: [
						...confirmedSelections.map(sel => ({
							componentId: sel.componentId,
							semesterNumber: sel.season.block.semesterNumber,
							deviationType:
								IndividualPlanDeviationType.ELECTIVE_SELECTION,
							notes:
								sel.method === SelectionMethod.ASSIGNED
									? 'Призначено наказом'
									: 'Обрано студентом'
						})),
						...institutionSelections.map(sel => ({
							componentId: sel.componentId,
							semesterNumber: sel.block.semesterNumber,
							deviationType:
								IndividualPlanDeviationType.ELECTIVE_SELECTION,
							notes: `Призначено закладом (наказ №${sel.orderNumber ?? '—'})`
						}))
					]
				}
			},
			include: PLAN_INCLUDE
		})
	}

	/**
	 * Масове створення ІНП для всіх студентів групи.
	 * §3.11 Положення: індивідуальні плани формуються до 1 червня.
	 */
	public async generateForGroup(
		groupId: string,
		assignmentId: string,
		approvedBy: string,
		academicYearInput?: string
	) {
		const academicYear = resolveAcademicYear(academicYearInput)
		const assignment =
			await this.prisma.groupCurriculumAssignment.findUnique({
				where: { id: assignmentId }
			})
		if (!assignment)
			throw new NotFoundException(
				'Призначення групи до плану не знайдено.'
			)
		if (assignment.groupId !== groupId) {
			throw new BadRequestException(
				'Це призначення навчального плану належить іншій групі.'
			)
		}

		const students = await this.prisma.student.findMany({
			where: { groupId } as never,
			select: { id: true }
		})

		const existingPlans = await this.prisma.studentIndividualPlan.findMany({
			where: {
				studentId: { in: students.map(s => s.id) },
				academicYear
			},
			select: { studentId: true }
		})
		const existingSet = new Set(existingPlans.map(p => p.studentId))
		const studentsWithoutPlan = students.filter(s => !existingSet.has(s.id))

		let created = 0
		for (const student of studentsWithoutPlan) {
			await this.create(
				{ studentId: student.id, assignmentId, academicYear },
				approvedBy
			)
			created++
		}

		return {
			academicYear,
			created,
			skipped: existingSet.size,
			total: students.length
		}
	}

	public async addItem(planId: string, dto: CreatePlanItemDto) {
		const plan = await this.prisma.studentIndividualPlan.findUnique({
			where: { id: planId }
		})
		if (!plan) throw new NotFoundException('ІНП не знайдено.')

		return this.prisma.studentIndividualPlanItem.create({
			data: {
				planId,
				componentId: dto.componentId,
				semesterNumber: dto.semesterNumber,
				deviationType: dto.deviationType,
				notes: dto.notes
			},
			include: {
				component: {
					select: {
						id: true,
						code: true,
						name: true,
						totalEcts: true
					}
				}
			}
		})
	}

	public async updateItem(itemId: string, dto: UpdatePlanItemDto) {
		const item = await this.prisma.studentIndividualPlanItem.findUnique({
			where: { id: itemId }
		})
		if (!item) throw new NotFoundException('Запис ІНП не знайдено.')

		return this.prisma.studentIndividualPlanItem.update({
			where: { id: itemId },
			data: {
				...(dto.deviationType !== undefined && {
					deviationType: dto.deviationType
				}),
				...(dto.notes !== undefined && { notes: dto.notes })
			},
			include: {
				component: {
					select: {
						id: true,
						code: true,
						name: true,
						totalEcts: true
					}
				}
			}
		})
	}

	public async removeItem(itemId: string) {
		const item = await this.prisma.studentIndividualPlanItem.findUnique({
			where: { id: itemId }
		})
		if (!item) throw new NotFoundException('Запис ІНП не знайдено.')

		return this.prisma.studentIndividualPlanItem.delete({
			where: { id: itemId }
		})
	}

	public async approve(planId: string, approvedBy: string) {
		const plan = await this.prisma.studentIndividualPlan.findUnique({
			where: { id: planId }
		})
		if (!plan) throw new NotFoundException('ІНП не знайдено.')

		return this.prisma.studentIndividualPlan.update({
			where: { id: planId },
			data: { approvedAt: new Date(), approvedBy },
			include: PLAN_INCLUDE
		})
	}

	public async delete(planId: string) {
		const plan = await this.prisma.studentIndividualPlan.findUnique({
			where: { id: planId }
		})
		if (!plan) throw new NotFoundException('ІНП не знайдено.')

		return this.prisma.studentIndividualPlan.delete({
			where: { id: planId }
		})
	}
}
