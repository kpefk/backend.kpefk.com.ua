import { PracticeScheduleMode, PracticeType } from '@prisma/client'
import {
	ArrayMaxSize,
	ArrayMinSize,
	ArrayUnique,
	IsArray,
	IsEnum,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Matches,
	Max,
	MaxLength,
	Min,
	Validate,
	ValidateIf
} from 'class-validator'

import { IsAcademicYearConstraint } from './schedule-query.dto'

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const DATE_ONLY_MESSAGE = 'Дата має бути у форматі YYYY-MM-DD.'

/**
 * Період практики групи (Положення про практичну підготовку здобувачів ФПО,
 * наказ МОН № 510 від 02.05.2023, п. 4.5 — наказ зі строками практики).
 */
export class PracticePeriodDto {
	id!: string
	groupId!: string
	groupName!: string
	academicYear!: string
	/** Наскрізний семестр навчання (3, 4, 5…). */
	planSemesterNumber!: number
	curriculumComponentTermId!: string
	componentCode!: string | null
	practiceName!: string
	practiceType!: PracticeType | null
	/** Тривалість за РНП, тижнів (null — не заповнено). */
	durationWeeks!: number | null
	/** `YYYY-MM-DD`, включно. */
	dateFrom!: string
	dateTo!: string
	mode!: PracticeScheduleMode
	/** 1 = Пн … 6 = Сб; для FULL_TIME — порожній. */
	daysOfWeek!: number[]
	slotFrom!: number | null
	slotTo!: number | null
	orderNumber!: string | null
	orderDate!: string | null
	notes!: string | null
	/** М'які зауваження (не блокують збереження). */
	warnings!: string[]
}

/** Практика з РНП групи, для якої можна задати період. */
export class PracticeOptionDto {
	curriculumComponentTermId!: string
	componentCode!: string | null
	practiceName!: string
	practiceType!: PracticeType | null
	/** Наскрізний семестр навчання (3, 4, 5…). */
	planSemesterNumber!: number
	durationWeeks!: number | null
}

/** Група з тим самим РНП — період можна застосувати одразу до неї. */
export class PracticeSiblingGroupDto {
	groupId!: string
	groupName!: string
}

export class PracticeOptionsDto {
	workingCurriculumId!: string | null
	practices!: PracticeOptionDto[]
	siblingGroups!: PracticeSiblingGroupDto[]
}

/** Поля періоду, спільні для створення й редагування. */
export class PracticePeriodFieldsDto {
	@IsUUID('4')
	curriculumComponentTermId!: string

	@Matches(DATE_ONLY, { message: DATE_ONLY_MESSAGE })
	dateFrom!: string

	@Matches(DATE_ONLY, { message: DATE_ONLY_MESSAGE })
	dateTo!: string

	@IsEnum(PracticeScheduleMode)
	mode!: PracticeScheduleMode

	@IsOptional()
	@IsArray()
	@ArrayMaxSize(6)
	@ArrayUnique()
	@IsInt({ each: true })
	@Min(1, { each: true })
	@Max(6, { each: true })
	daysOfWeek?: number[]

	@IsOptional()
	@ValidateIf((o: PracticePeriodFieldsDto) => o.slotFrom != null)
	@IsInt()
	@Min(1)
	@Max(8)
	slotFrom?: number | null

	@IsOptional()
	@ValidateIf((o: PracticePeriodFieldsDto) => o.slotTo != null)
	@IsInt()
	@Min(1)
	@Max(8)
	slotTo?: number | null

	@IsOptional()
	@ValidateIf((o: PracticePeriodFieldsDto) => o.orderNumber != null)
	@IsString()
	@MaxLength(50)
	orderNumber?: string | null

	@IsOptional()
	@ValidateIf((o: PracticePeriodFieldsDto) => o.orderDate != null)
	@Matches(DATE_ONLY, { message: DATE_ONLY_MESSAGE })
	orderDate?: string | null

	@IsOptional()
	@ValidateIf((o: PracticePeriodFieldsDto) => o.notes != null)
	@IsString()
	@MaxLength(500)
	notes?: string | null
}

export class CreatePracticePeriodsDto extends PracticePeriodFieldsDto {
	@Validate(IsAcademicYearConstraint)
	academicYear!: string

	/** Групи одного РНП — однаковий період створюється кожній. */
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(50)
	@ArrayUnique()
	@IsUUID('4', { each: true })
	groupIds!: string[]
}

export class UpdatePracticePeriodDto extends PracticePeriodFieldsDto {}

export class PracticePeriodsQueryDto {
	@IsUUID('4')
	groupId!: string

	@Validate(IsAcademicYearConstraint)
	academicYear!: string
}
