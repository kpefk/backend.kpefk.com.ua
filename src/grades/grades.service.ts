import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import {
	GradeOrigin,
	type GradeScale,
	NationalGrade,
	type Prisma,
	SemesterGradeStatus,
	TermControlForm,
	UserRole
} from '@prisma/client'

import { AttendanceSummaryService } from '@/attendance/attendance-summary.service'
import {
	effectiveControlForm,
	effectiveEcts,
	effectiveSubjectName,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { activeStudentWhere } from '@/libs/common/active-student'
import { resolveOwnStudentId } from '@/libs/common/own-student'
import { PrismaService } from '@/prisma/prisma.service'

import type {
	BulkGradeEntryDto,
	CreateSemesterGradeDto
} from './dto/create-semester-grade.dto'
import type {
	GradesByComponentTermQueryDto,
	GradesByStudentQueryDto
} from './dto/grade-query.dto'
import type {
	GradeScaleInfoDto,
	GradeSheetDto,
	GradeSheetStudentDto,
	SemesterGradeDto,
	StudentTranscriptDto,
	StudentTranscriptGradeDto,
	TeacherDisciplineDto
} from './dto/grade-response.dto'
import { GradeScaleService } from './grade-scale.service'
import {
	FIVE_POINT_MAX,
	FIVE_POINT_MIN,
	isElevatedGrades,
	MAX_ATTEMPTS,
	TWELVE_POINT_MAX,
	TWELVE_POINT_MIN
} from './grades.constants'

export interface GradesActor {
	userId: string
	role: UserRole
}

@Injectable()
export class GradesService {
	private readonly logger = new Logger(GradesService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly scaleService: GradeScaleService,
		private readonly attendanceSummaryService: AttendanceSummaryService
	) {}

	// ── Record single grade ────────────────────────────────────────────────────

	public async recordGrade(
		dto: CreateSemesterGradeDto,
		actor: GradesActor
	): Promise<SemesterGradeDto> {
		await this.assertCanGrade(dto.curriculumComponentTermId, actor)
		const student = await this.prisma.student.findUnique({
			where: { id: dto.studentId },
			select: { groupId: true }
		})
		if (student?.groupId) {
			await this.assertNotInJournal(
				student.groupId,
				dto.curriculumComponentTermId,
				dto.academicYear
			)
		}
		await this.assertNotRecognized(
			[dto.studentId],
			dto.curriculumComponentTermId
		)

		const term =
			await this.prisma.curriculumComponentTerm.findUniqueOrThrow({
				where: { id: dto.curriculumComponentTermId },
				select: {
					controlForm: true,
					workingTerms: WORKING_OVERRIDES_ARGS,
					semesterNumber: true,
					component: {
						select: {
							name: true,
							code: true,
							section: { select: { sectionType: true } }
						}
					}
				}
			})

		const controlForm =
			effectiveControlForm(term.controlForm, term.workingTerms) ??
			TermControlForm.EXAM
		const gradeScale = this.scaleService.scaleFromSectionType(
			term.component.section.sectionType
		)

		const { finalGrade, nationalGrade } = this.resolveGradeValues(
			dto.finalGrade ?? null,
			dto.nationalGradeOverride ?? null,
			gradeScale,
			controlForm
		)

		const currentMax = await this.prisma.semesterGrade.aggregate({
			where: {
				studentId: dto.studentId,
				curriculumComponentTermId: dto.curriculumComponentTermId
			},
			_max: { attempt: true }
		})
		const prevAttempt = currentMax._max.attempt ?? 0
		const newAttempt = dto.isRetake
			? prevAttempt + 1
			: prevAttempt === 0
				? 1
				: prevAttempt + 1

		if (newAttempt > MAX_ATTEMPTS) {
			throw new BadRequestException(
				`Максимальна кількість спроб — ${MAX_ATTEMPTS}`
			)
		}

		return this.prisma.$transaction(async tx => {
			if (newAttempt > 1) {
				await tx.semesterGrade.updateMany({
					where: {
						studentId: dto.studentId,
						curriculumComponentTermId:
							dto.curriculumComponentTermId,
						status: SemesterGradeStatus.ACTIVE
					},
					data: { status: SemesterGradeStatus.SUPERSEDED }
				})
			}

			const previousActive =
				newAttempt > 1
					? await tx.semesterGrade.findFirst({
							where: {
								studentId: dto.studentId,
								curriculumComponentTermId:
									dto.curriculumComponentTermId,
								attempt: prevAttempt
							},
							select: { id: true }
						})
					: null

			const created = await tx.semesterGrade.create({
				data: {
					studentId: dto.studentId,
					curriculumComponentTermId: dto.curriculumComponentTermId,
					academicYear: dto.academicYear,
					controlForm,
					gradeScale,
					finalGrade,
					nationalGrade,
					attempt: newAttempt,
					status: SemesterGradeStatus.ACTIVE,
					previousAttemptId: previousActive?.id ?? null,
					recordedById: actor.userId
				},
				include: {
					student: { select: { personFIO: true } }
				}
			})

			return this.mapToDto(
				created,
				effectiveSubjectName(term.component.name, term.workingTerms),
				term.component.code,
				term.semesterNumber
			)
		})
	}

	// ── Bulk grade entry ───────────────────────────────────────────────────────

	public async recordGradesBulk(
		dto: BulkGradeEntryDto,
		actor: GradesActor
	): Promise<SemesterGradeDto[]> {
		await this.assertCanGrade(dto.curriculumComponentTermId, actor)
		await this.assertNotInJournal(
			dto.groupId,
			dto.curriculumComponentTermId,
			dto.academicYear
		)

		const term =
			await this.prisma.curriculumComponentTerm.findUniqueOrThrow({
				where: { id: dto.curriculumComponentTermId },
				select: {
					controlForm: true,
					workingTerms: WORKING_OVERRIDES_ARGS,
					semesterNumber: true,
					component: {
						select: {
							name: true,
							code: true,
							section: { select: { sectionType: true } }
						}
					}
				}
			})

		const controlForm =
			effectiveControlForm(term.controlForm, term.workingTerms) ??
			TermControlForm.EXAM
		const gradeScale = this.scaleService.scaleFromSectionType(
			term.component.section.sectionType
		)

		const students = await this.prisma.student.findMany({
			where: { groupId: dto.groupId, ...activeStudentWhere() },
			select: { id: true }
		})
		const validStudentIds = new Set(students.map(s => s.id))
		await this.assertNotRecognized(
			dto.grades.map(g => g.studentId),
			dto.curriculumComponentTermId
		)

		for (const g of dto.grades) {
			if (!validStudentIds.has(g.studentId)) {
				throw new BadRequestException(
					`Студент ${g.studentId} не належить до групи`
				)
			}
		}

		return this.prisma.$transaction(async tx => {
			const results: SemesterGradeDto[] = []

			for (const g of dto.grades) {
				const { finalGrade, nationalGrade } = this.resolveGradeValues(
					g.finalGrade ?? null,
					g.nationalGradeOverride ?? null,
					gradeScale,
					controlForm
				)

				const existing = await tx.semesterGrade.findFirst({
					where: {
						studentId: g.studentId,
						curriculumComponentTermId:
							dto.curriculumComponentTermId,
						status: SemesterGradeStatus.ACTIVE
					},
					select: { id: true, attempt: true }
				})

				if (existing) {
					const updated = await tx.semesterGrade.update({
						where: { id: existing.id },
						data: {
							finalGrade,
							nationalGrade,
							recordedById: actor.userId
						},
						include: { student: { select: { personFIO: true } } }
					})
					results.push(
						this.mapToDto(
							updated,
							effectiveSubjectName(
								term.component.name,
								term.workingTerms
							),
							term.component.code,
							term.semesterNumber
						)
					)
				} else {
					const created = await tx.semesterGrade.create({
						data: {
							studentId: g.studentId,
							curriculumComponentTermId:
								dto.curriculumComponentTermId,
							academicYear: dto.academicYear,
							controlForm,
							gradeScale,
							finalGrade,
							nationalGrade,
							attempt: 1,
							status: SemesterGradeStatus.ACTIVE,
							recordedById: actor.userId
						},
						include: { student: { select: { personFIO: true } } }
					})
					results.push(
						this.mapToDto(
							created,
							effectiveSubjectName(
								term.component.name,
								term.workingTerms
							),
							term.component.code,
							term.semesterNumber
						)
					)
				}
			}

			return results
		})
	}

	// ── Grade sheet (відомість) ────────────────────────────────────────────────

	public async getGradeSheet(
		componentTermId: string,
		query: GradesByComponentTermQueryDto
	): Promise<GradeSheetDto> {
		const term =
			await this.prisma.curriculumComponentTerm.findUniqueOrThrow({
				where: { id: componentTermId },
				select: {
					ects: true,
					hours: true,
					controlForm: true,
					workingTerms: WORKING_OVERRIDES_ARGS,
					semesterNumber: true,
					component: {
						select: {
							name: true,
							code: true,
							section: { select: { sectionType: true } }
						}
					}
				}
			})

		const gradeScale = this.scaleService.scaleFromSectionType(
			term.component.section.sectionType
		)

		const students = await this.prisma.student.findMany({
			where: { groupId: query.groupId, ...activeStudentWhere() },
			select: { id: true, personFIO: true },
			orderBy: { personFIO: 'asc' }
		})

		const grades = await this.prisma.semesterGrade.findMany({
			where: {
				curriculumComponentTermId: componentTermId,
				academicYear: query.academicYear,
				status: SemesterGradeStatus.ACTIVE,
				studentId: { in: students.map(s => s.id) }
			},
			include: { student: { select: { personFIO: true } } }
		})

		const gradeByStudent = new Map(grades.map(g => [g.studentId, g]))

		// Середня поточна оцінка (AttendanceRecord.grade) — підказка для формули ваг.
		const attendanceSummary =
			await this.attendanceSummaryService.getAttendanceSummary(
				componentTermId,
				query.groupId,
				query.academicYear,
				term.semesterNumber
			)
		const averageByStudent = new Map(
			attendanceSummary.students.map(s => [s.studentId, s.averageGrade])
		)

		const sheetStudents: GradeSheetStudentDto[] = students.map(s => {
			const g = gradeByStudent.get(s.id)
			return {
				studentId: s.id,
				fullName: s.personFIO,
				grade: g
					? this.mapToDto(
							g,
							effectiveSubjectName(
								term.component.name,
								term.workingTerms
							),
							term.component.code,
							term.semesterNumber
						)
					: null,
				currentAverage: averageByStudent.get(s.id) ?? null
			}
		})

		return {
			curriculumComponentTermId: componentTermId,
			subjectName: effectiveSubjectName(
				term.component.name,
				term.workingTerms
			),
			componentCode: term.component.code,
			controlForm: effectiveControlForm(
				term.controlForm,
				term.workingTerms
			),
			gradeScale,
			ects: effectiveEcts(term.ects, term.workingTerms),
			totalHours: term.hours,
			semesterNumber: term.semesterNumber,
			inJournal:
				(await this.prisma.gradeSheet.count({
					where: {
						groupId: query.groupId,
						curriculumComponentTermId: componentTermId,
						academicYear: query.academicYear
					}
				})) > 0,
			students: sheetStudents
		}
	}

	// ── Student transcript (залікова книжка) ───────────────────────────────────

	public async getStudentTranscript(
		studentId: string,
		query: GradesByStudentQueryDto,
		actor?: GradesActor
	): Promise<StudentTranscriptDto> {
		// IDOR-захист: для ролі STUDENT переданий studentId ігнорується — завжди власний.
		if (actor?.role === UserRole.STUDENT) {
			studentId = await resolveOwnStudentId(this.prisma, actor.userId)
		}

		const student = await this.prisma.student.findUniqueOrThrow({
			where: { id: studentId },
			select: { personFIO: true }
		})

		const where: Prisma.SemesterGradeWhereInput = {
			studentId,
			status: SemesterGradeStatus.ACTIVE
		}
		if (query.academicYear) where.academicYear = query.academicYear
		if (query.semesterNumber) {
			where.curriculumComponentTerm = {
				semesterNumber: query.semesterNumber
			}
		}

		const grades = await this.prisma.semesterGrade.findMany({
			where,
			include: {
				curriculumComponentTerm: {
					select: {
						ects: true,
						semesterNumber: true,
						component: { select: { name: true, code: true } },
						workingTerms: WORKING_OVERRIDES_ARGS
					}
				}
			},
			orderBy: [
				{ curriculumComponentTerm: { semesterNumber: 'asc' } },
				{ curriculumComponentTerm: { component: { name: 'asc' } } }
			]
		})

		const transcriptGrades: StudentTranscriptGradeDto[] = grades.map(g => ({
			id: g.id,
			subjectName: effectiveSubjectName(
				g.curriculumComponentTerm.component.name,
				g.curriculumComponentTerm.workingTerms
			),
			componentCode: g.curriculumComponentTerm.component.code,
			ects: effectiveEcts(
				g.curriculumComponentTerm.ects,
				g.curriculumComponentTerm.workingTerms
			),
			semesterNumber: g.curriculumComponentTerm.semesterNumber,
			controlForm: g.controlForm,
			gradeScale: g.gradeScale,
			finalGrade: g.finalGrade,
			nationalGrade: g.nationalGrade,
			attempt: g.attempt,
			origin: g.origin
		}))

		return {
			studentId,
			fullName: student.personFIO,
			grades: transcriptGrades
		}
	}

	// ── Retake history ─────────────────────────────────────────────────────────

	public async getRetakeHistory(
		studentId: string,
		componentTermId: string,
		actor?: GradesActor
	): Promise<SemesterGradeDto[]> {
		// IDOR-захист: для ролі STUDENT переданий studentId ігнорується — завжди власний.
		if (actor?.role === UserRole.STUDENT) {
			studentId = await resolveOwnStudentId(this.prisma, actor.userId)
		}

		const grades = await this.prisma.semesterGrade.findMany({
			where: { studentId, curriculumComponentTermId: componentTermId },
			include: {
				student: { select: { personFIO: true } },
				curriculumComponentTerm: {
					select: {
						semesterNumber: true,
						component: { select: { name: true, code: true } },
						workingTerms: WORKING_OVERRIDES_ARGS
					}
				}
			},
			orderBy: { attempt: 'asc' }
		})

		return grades.map(g =>
			this.mapToDto(
				g,
				effectiveSubjectName(
					g.curriculumComponentTerm.component.name,
					g.curriculumComponentTerm.workingTerms
				),
				g.curriculumComponentTerm.component.code,
				g.curriculumComponentTerm.semesterNumber
			)
		)
	}

	// ── Teacher's disciplines ──────────────────────────────────────────────────

	public async getMyDisciplines(
		userId: string,
		academicYear: string
	): Promise<TeacherDisciplineDto[]> {
		const teacher = await this.prisma.teacher.findFirst({
			where: { userId },
			select: { id: true }
		})
		if (!teacher) throw new NotFoundException('Викладача не знайдено')

		const assignments =
			await this.prisma.teacherLoadSubjectAssignment.findMany({
				where: {
					primaryTeacherId: teacher.id,
					academicYear
				},
				select: {
					curriculumComponentTermId: true,
					groupId: true,
					group: { select: { name: true } },
					academicYear: true,
					curriculumComponentTerm: {
						select: {
							controlForm: true,
							workingTerms: WORKING_OVERRIDES_ARGS,
							semesterNumber: true,
							component: {
								select: {
									name: true,
									code: true,
									section: { select: { sectionType: true } }
								}
							}
						}
					}
				}
			})

		return assignments.map(a => ({
			curriculumComponentTermId: a.curriculumComponentTermId,
			subjectName: effectiveSubjectName(
				a.curriculumComponentTerm.component.name,
				a.curriculumComponentTerm.workingTerms
			),
			componentCode: a.curriculumComponentTerm.component.code,
			semesterNumber: a.curriculumComponentTerm.semesterNumber,
			controlForm: effectiveControlForm(
				a.curriculumComponentTerm.controlForm,
				a.curriculumComponentTerm.workingTerms
			),
			gradeScale: this.scaleService.scaleFromSectionType(
				a.curriculumComponentTerm.component.section.sectionType
			),
			groupId: a.groupId,
			groupName: a.group?.name ?? null,
			academicYear: a.academicYear
		}))
	}

	// ── Scale info ─────────────────────────────────────────────────────────────

	public async getScaleInfo(
		componentTermId: string
	): Promise<GradeScaleInfoDto> {
		const term =
			await this.prisma.curriculumComponentTerm.findUniqueOrThrow({
				where: { id: componentTermId },
				select: {
					controlForm: true,
					workingTerms: WORKING_OVERRIDES_ARGS,
					component: {
						select: { section: { select: { sectionType: true } } }
					}
				}
			})

		const gradeScale = this.scaleService.scaleFromSectionType(
			term.component.section.sectionType
		)
		const [min, max] =
			gradeScale === 'TWELVE_POINT'
				? [TWELVE_POINT_MIN, TWELVE_POINT_MAX]
				: [FIVE_POINT_MIN, FIVE_POINT_MAX]

		return {
			gradeScale,
			min,
			max,
			controlForm: effectiveControlForm(
				term.controlForm,
				term.workingTerms
			)
		}
	}

	// ── Helpers ────────────────────────────────────────────────────────────────

	private resolveGradeValues(
		finalGrade: number | null,
		nationalGradeOverride: NationalGrade | null,
		gradeScale: GradeScale,
		controlForm: TermControlForm
	): { finalGrade: number | null; nationalGrade: NationalGrade } {
		if (controlForm === TermControlForm.CREDIT) {
			if (!nationalGradeOverride) {
				throw new BadRequestException(
					'Для заліку необхідно вказати nationalGradeOverride (PASSED/NOT_PASSED)'
				)
			}
			this.scaleService.validateCreditGrade(nationalGradeOverride)
			return { finalGrade: null, nationalGrade: nationalGradeOverride }
		}

		this.scaleService.validateGrade(finalGrade, gradeScale, controlForm)
		const nationalGrade = this.scaleService.toNationalGrade(
			finalGrade,
			gradeScale,
			controlForm
		)
		return { finalGrade, nationalGrade }
	}

	// ── Recognized grades (перезарахування / мобільність) ──────────────────────

	/**
	 * Матеріалізує перезараховану/визнану оцінку в заліковій книжці.
	 * Викликається з `confirm()` модулів визнання (уже гейтяться manage-ролями),
	 * тому НЕ перевіряє закріплення викладача (на відміну від `recordGrade`).
	 * Приймає транзакційний клієнт — щоб генерація всіх оцінок акту була атомарною.
	 * Чинну оцінку не замінює: якщо вона вже є, акт відхиляється (409).
	 */
	public async recordRecognizedGrade(
		tx: Prisma.TransactionClient,
		input: {
			studentId: string
			curriculumComponentTermId: string
			academicYear: string
			finalGrade: number | null
			nationalGradeOverride: NationalGrade | null
			origin: GradeOrigin
			actorUserId: string
		}
	): Promise<string> {
		const term = await tx.curriculumComponentTerm.findUniqueOrThrow({
			where: { id: input.curriculumComponentTermId },
			select: {
				controlForm: true,
				workingTerms: WORKING_OVERRIDES_ARGS,
				component: {
					select: {
						name: true,
						section: { select: { sectionType: true } }
					}
				}
			}
		})
		const controlForm =
			effectiveControlForm(term.controlForm, term.workingTerms) ??
			TermControlForm.EXAM
		const gradeScale = this.scaleService.scaleFromSectionType(
			term.component.section.sectionType
		)
		const { finalGrade, nationalGrade } = this.resolveGradeValues(
			input.finalGrade,
			input.nationalGradeOverride,
			gradeScale,
			controlForm
		)

		// Виставлену оцінку перезарахування/мобільність не замінюють: інакше
		// результат сесії зникав би з залікової без попередження.
		const active = await tx.semesterGrade.findFirst({
			where: {
				studentId: input.studentId,
				curriculumComponentTermId: input.curriculumComponentTermId,
				status: SemesterGradeStatus.ACTIVE
			},
			select: {
				id: true,
				nationalGrade: true,
				finalGrade: true,
				student: { select: { personFIO: true } }
			}
		})
		if (active) {
			throw new ConflictException(
				`${active.student.personFIO} уже має оцінку з «${term.component.name}» (${active.finalGrade ?? active.nationalGrade}). Перезарахування чи мобільність її не замінюють: приберіть цей ОК з акту.`
			)
		}

		const currentMax = await tx.semesterGrade.aggregate({
			where: {
				studentId: input.studentId,
				curriculumComponentTermId: input.curriculumComponentTermId
			},
			_max: { attempt: true }
		})
		const prevAttempt = currentMax._max.attempt ?? 0

		const created = await tx.semesterGrade.create({
			data: {
				studentId: input.studentId,
				curriculumComponentTermId: input.curriculumComponentTermId,
				academicYear: input.academicYear,
				controlForm,
				gradeScale,
				finalGrade,
				nationalGrade,
				attempt: prevAttempt + 1,
				status: SemesterGradeStatus.ACTIVE,
				origin: input.origin,
				// Чинної оцінки немає (див. вище) — замінювати нічого.
				previousAttemptId: null,
				recordedById: input.actorUserId
			},
			select: { id: true }
		})
		return created.id
	}

	/**
	 * Скасовує перезараховану оцінку: видаляє її й, якщо вона заміняла попередню
	 * (previousAttemptId), повертає ту попередню в ACTIVE. Використовується в `revert()`.
	 */
	public async deleteRecognizedGrade(
		tx: Prisma.TransactionClient,
		gradeId: string
	): Promise<void> {
		const grade = await tx.semesterGrade.findUnique({
			where: { id: gradeId },
			select: { previousAttemptId: true }
		})
		if (!grade) return
		await tx.semesterGrade.delete({ where: { id: gradeId } })
		if (grade.previousAttemptId) {
			await tx.semesterGrade.update({
				where: { id: grade.previousAttemptId },
				data: { status: SemesterGradeStatus.ACTIVE }
			})
		}
	}

	/**
	 * Перезараховану чи визнану за мобільністю оцінку не змінюють вручну:
	 * вона спирається на акт, тож змінюється лише скасуванням акту.
	 */
	private async assertNotRecognized(
		studentIds: string[],
		componentTermId: string
	): Promise<void> {
		const locked = await this.prisma.semesterGrade.findMany({
			where: {
				studentId: { in: studentIds },
				curriculumComponentTermId: componentTermId,
				status: SemesterGradeStatus.ACTIVE,
				origin: { not: GradeOrigin.REGULAR }
			},
			select: { student: { select: { personFIO: true } } }
		})
		if (locked.length > 0) {
			throw new ConflictException(
				`Оцінку перезараховано або визнано за мобільністю, змінити її можна лише скасувавши акт: ${locked.map(l => l.student.personFIO).join(', ')}.`
			)
		}
	}

	/**
	 * Якщо семестровий контроль дисципліни групи ведеться в журналі (є
	 * відомість), оцінки виставляються й змінюються лише там — інакше закриття
	 * відомості перезаписало б їх, а аудит змін загубився б.
	 */
	private async assertNotInJournal(
		groupId: string,
		componentTermId: string,
		academicYear: string
	): Promise<void> {
		const sheet = await this.prisma.gradeSheet.findFirst({
			where: {
				groupId,
				curriculumComponentTermId: componentTermId,
				academicYear
			},
			select: { id: true }
		})
		if (sheet) {
			throw new ConflictException(
				'Семестровий контроль цієї дисципліни ведеться в журналі групи — виставляйте оцінки на сторінці «Журнал групи».'
			)
		}
	}

	private async assertCanGrade(
		componentTermId: string,
		actor: GradesActor
	): Promise<void> {
		if (isElevatedGrades(actor.role)) return

		if (actor.role !== UserRole.TEACHER) {
			throw new ForbiddenException(
				'Тільки викладач або керівництво може виставляти оцінки'
			)
		}

		const teacher = await this.prisma.teacher.findFirst({
			where: { userId: actor.userId },
			select: { id: true }
		})
		if (!teacher)
			throw new ForbiddenException('Профіль викладача не знайдено')

		const assignment =
			await this.prisma.teacherLoadSubjectAssignment.findFirst({
				where: {
					primaryTeacherId: teacher.id,
					curriculumComponentTermId: componentTermId
				}
			})
		if (!assignment) {
			throw new ForbiddenException('Ви не закріплені за цією дисципліною')
		}
	}

	private mapToDto(
		grade: {
			id: string
			studentId: string
			curriculumComponentTermId: string
			academicYear: string
			controlForm: TermControlForm
			gradeScale: GradeScale
			finalGrade: number | null
			nationalGrade: NationalGrade
			attempt: number
			status: SemesterGradeStatus
			recordedById: string
			recordedAt: Date
			student: { personFIO: string }
		},
		subjectName: string,
		componentCode: string | null,
		semesterNumber: number
	): SemesterGradeDto {
		return {
			id: grade.id,
			studentId: grade.studentId,
			studentName: grade.student.personFIO,
			curriculumComponentTermId: grade.curriculumComponentTermId,
			subjectName,
			componentCode,
			academicYear: grade.academicYear,
			semesterNumber,
			controlForm: grade.controlForm,
			gradeScale: grade.gradeScale,
			finalGrade: grade.finalGrade,
			nationalGrade: grade.nationalGrade,
			attempt: grade.attempt,
			status: grade.status,
			recordedById: grade.recordedById,
			recordedAt: grade.recordedAt.toISOString()
		}
	}
}
