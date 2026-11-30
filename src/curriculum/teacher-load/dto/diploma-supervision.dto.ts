import { SupervisionRole } from '@prisma/client'
import {
	IsEnum,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Matches,
	Max,
	MaxLength,
	Min
} from 'class-validator'

// ─── Response DTOs ────────────────────────────────────────────────────────────

/** Одне персональне призначення (керівник або консультант) на дипломну роботу студента. */
export class DiplomaAssignmentDto {
	id!: string
	teacherId!: string
	teacherName!: string
	role!: SupervisionRole
	/** Обчислено: 16 / кількість призначених цьому студенту (Наказ МОН №686, п.20). */
	hours!: number
}

/** Один студент зі списку доступних для призначення керівника дипломної роботи. */
export class DiplomaStudentRowDto {
	studentId!: string
	studentName!: string
	assignments!: DiplomaAssignmentDto[]
}

/**
 * Заздалегідь оголошена квота керівництва дипломними роботами на навчальний рік
 * (одна на викладача, незалежно від робочого плану).
 */
export class DiplomaQuotaRowDto {
	id!: string
	teacherId!: string
	teacherName!: string
	/** Ставка (0.25–1.5), для контексту поряд із квотою. */
	rate!: number
	academicYear!: string
	maxSupervisions!: number
	/** Планові години в річне навантаження: з тарифікації або квота × 16. */
	plannedHours!: number
	/** true — години взято з тарифікації (керівництво + загальне + консультування). */
	plannedHoursFromTariff!: boolean
	/** Скільки студентів реально вже призначено цьому викладачу роллю SUPERVISOR цього року. */
	assignedCount!: number
	notes!: string | null
	updatedAt!: string
}

// ─── Request DTOs ─────────────────────────────────────────────────────────────

/** POST /teacher-load/diploma-supervision */
export class AssignDiplomaSupervisionDto {
	@IsUUID('4', { message: 'studentId має бути валідним UUID.' })
	studentId!: string

	@IsUUID('4', {
		message: 'curriculumComponentTermId має бути валідним UUID.'
	})
	curriculumComponentTermId!: string

	@IsUUID('4', { message: 'workingCurriculumId має бути валідним UUID.' })
	workingCurriculumId!: string

	@IsUUID('4', { message: 'teacherId має бути валідним UUID.' })
	teacherId!: string

	@IsEnum(SupervisionRole)
	role!: SupervisionRole
}

export class AssignDiplomaSupervisionResultDto {
	/** Нормативні попередження (не блокуючі), напр. перевищення 8 робіт на керівника (п.20). */
	warnings!: string[]
}

/** PUT /teacher-load/diploma-quota — встановлює/оновлює квоту на рік. */
export class UpsertDiplomaQuotaDto {
	@IsUUID('4', { message: 'teacherId має бути валідним UUID.' })
	teacherId!: string

	@IsString()
	@Matches(/^\d{4}-\d{4}$/, {
		message: 'academicYear має бути у форматі "2024-2025".'
	})
	academicYear!: string

	@IsInt({ message: 'maxSupervisions має бути цілим числом.' })
	@Min(0, { message: 'maxSupervisions не може бути від’ємним.' })
	@Max(50, { message: 'maxSupervisions не може перевищувати 50.' })
	maxSupervisions!: number

	@IsOptional()
	@IsString()
	@MaxLength(500)
	notes?: string
}
