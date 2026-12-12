import { LessonType, WeekParity } from '@prisma/client'
import { Type } from 'class-transformer'
import {
	IsEnum,
	IsInt,
	IsOptional,
	IsUUID,
	Matches,
	Max,
	Min,
	Validate
} from 'class-validator'
import type {
	ValidationArguments,
	ValidatorConstraintInterface
} from 'class-validator'
import { ValidatorConstraint } from 'class-validator'

import {
	isValidAcademicYear,
	SEMESTER_OF_YEAR_MESSAGE
} from '../schedule.constants'

/**
 * Query-параметри GET-ендпоінтів розкладу. Раніше вони приймались як сирі рядки
 * з `ParseIntPipe` на числах — формат навчального року не перевірявся взагалі,
 * а невалідний `groupId` доходив до Prisma.
 *
 * Глобальний ValidationPipe має `transform: true`, тож `@Type(() => Number)`
 * замінює `ParseIntPipe`.
 */

@ValidatorConstraint({ name: 'isAcademicYear', async: false })
export class IsAcademicYearConstraint implements ValidatorConstraintInterface {
	public validate(value: unknown): boolean {
		return typeof value === 'string' && isValidAcademicYear(value)
	}

	public defaultMessage(args: ValidationArguments): string {
		return `${args.property} має бути навчальним роком у форматі "2025-2026".`
	}
}

export class AcademicYearQueryDto {
	@Validate(IsAcademicYearConstraint)
	academicYear!: string
}

export class PeriodQueryDto extends AcademicYearQueryDto {
	/**
	 * Семестр навчального року: 1 = осінній, 2 = весняний. Наскрізний семестр
	 * групи (3, 4, 5…) сервер визначає сам з її РНП на рік.
	 */
	@Type(() => Number)
	@IsInt()
	@Min(1, { message: SEMESTER_OF_YEAR_MESSAGE })
	@Max(2, { message: SEMESTER_OF_YEAR_MESSAGE })
	semesterNumber!: number
}

export class ScheduleQueryDto extends PeriodQueryDto {
	@IsUUID('4', { message: 'groupId має бути валідним UUID.' })
	groupId!: string
}

/** Денна сітка всіх груп (Фаза 7). */
export class DayScheduleQueryDto extends AcademicYearQueryDto {
	/** Позиція семестру в навчальному році: 1 = осінній, 2 = весняний. */
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(2)
	term!: number

	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(6)
	dayOfWeek!: number

	@IsEnum(WeekParity)
	weekParity!: WeekParity

	/**
	 * Конкретна субота `YYYY-MM-DD` — для dayOfWeek = 6 показуємо лише пари,
	 * що діють цього дня. Без неї — усі суботні пари.
	 */
	@IsOptional()
	@Matches(/^\d{4}-\d{2}-\d{2}$/)
	date?: string
}

/**
 * Куди можна поставити конкретну пару (Фаза 5). Аудиторія необов'язкова:
 * при перетягуванні з пулу її ще не обрано, тож перевіряємо лише за наявності.
 */
export class PlacementOptionsQueryDto extends ScheduleQueryDto {
	@IsUUID('4')
	curriculumComponentTermId!: string

	@IsEnum(LessonType)
	lessonType!: LessonType

	@IsEnum(WeekParity)
	weekParity!: WeekParity

	/** Заняття, яке переставляємо — його власна клітинка не вважається зайнятою. */
	@IsOptional()
	@IsUUID('4')
	excludeEntryId?: string

	@IsOptional()
	@IsUUID('4')
	teacherId?: string

	@IsOptional()
	@IsUUID('4')
	classroomId?: string

	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(10)
	subgroupNumber?: number

	/**
	 * Субота тижня, що відкритий у конструкторі (`YYYY-MM-DD`). Якщо задано —
	 * у варіанти додається суботній стовпець з урахуванням пар саме цієї суботи.
	 */
	@IsOptional()
	@Matches(/^\d{4}-\d{2}-\d{2}$/)
	saturdayDate?: string
}
