import { ApiProperty } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
	ArrayMaxSize,
	ArrayMinSize,
	IsArray,
	IsBoolean,
	IsIn,
	IsInt,
	IsNumber,
	IsOptional,
	IsUUID,
	Matches,
	Max,
	Min,
	ValidateNested
} from 'class-validator'

import type { TariffOverrideLessonType } from '../teacher-load-import.types'

/** Одне підтверджене користувачем зіставлення «рядок Excel → subject assignment». */
export class TeacherLoadImportResolutionDto {
	@ApiProperty({ description: 'Номер рядка в Excel (для трасування/аудиту)' })
	@IsInt()
	@Min(1)
	sourceRow!: number

	@ApiProperty({
		description: 'UUID subject assignment, який отримає викладача'
	})
	@IsUUID('4')
	assignmentId!: string

	@ApiProperty({ description: 'UUID викладача, якого призначити основним' })
	@IsUUID('4')
	teacherId!: string
}

/** Призначення викладача на практичні/лабораторні заняття потокового запису. */
export class TeacherLoadImportLessonOverrideDto {
	@ApiProperty({ description: 'Номер рядка в Excel (для трасування/аудиту)' })
	@IsInt()
	@Min(1)
	sourceRow!: number

	@ApiProperty({ description: 'UUID потокового subject assignment' })
	@IsUUID('4')
	assignmentId!: string

	@ApiProperty({ description: 'UUID викладача практичних/лабораторних' })
	@IsUUID('4')
	teacherId!: string

	@ApiProperty({ enum: ['PRACTICE', 'LAB'], isArray: true })
	@IsArray()
	@ArrayMinSize(1)
	@IsIn(['PRACTICE', 'LAB'], { each: true })
	lessonTypes!: TariffOverrideLessonType[]
}

export class TeacherLoadImportSplitGroupDto {
	@IsUUID('4')
	groupId!: string

	/** Порядок = номер підгрупи. */
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(4)
	@IsUUID('4', { each: true })
	teacherIds!: string[]
}

/** Розкладка ОК-семестру по підгрупах/групах (див. TariffSplitPlan). */
export class TeacherLoadImportSplitDto {
	@IsUUID('4')
	workingCurriculumId!: string

	@IsUUID('4')
	componentTermId!: string

	@IsBoolean()
	practicePerGroup!: boolean

	@IsInt()
	@Min(1)
	@Max(4)
	subgroupCount!: number

	@IsOptional()
	@IsUUID('4')
	streamTeacherId?: string

	@ApiProperty({
		required: false,
		description:
			'Потік за групами: викладачі частин потоку в порядку підгруп (див. TariffSplitPlan.streamByGroup)'
	})
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(4)
	@IsUUID('4', { each: true })
	streamByGroupTeacherIds?: string[]

	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(100)
	@ValidateNested({ each: true })
	@Type(() => TeacherLoadImportSplitGroupDto)
	groups!: TeacherLoadImportSplitGroupDto[]

	@IsArray()
	@IsInt({ each: true })
	sourceRows!: number[]
}

/** Дипломне навантаження викладача з тарифікації (див. TariffDiplomaPlan). */
export class TeacherLoadImportDiplomaDto {
	@IsUUID('4')
	teacherId!: string

	@ApiProperty({
		required: false,
		description:
			'Квота керівництва дипломними роботами на рік (кількість робіт)'
	})
	@IsOptional()
	@IsInt()
	// 0 — лише консультант/загальне керівництво: години є, робіт керівника немає.
	@Min(0)
	@Max(20)
	maxSupervisions?: number

	@ApiProperty({
		required: false,
		description:
			'Планові години дипломного керівництва з тарифікації (керівництво + загальне керівництво + консультування)'
	})
	@IsOptional()
	@IsNumber({ maxDecimalPlaces: 2 })
	@Min(0.01)
	@Max(2_000)
	plannedHours?: number

	@ApiProperty({
		required: false,
		description: 'Річні години рецензування кваліфікаційних робіт'
	})
	@IsOptional()
	@IsNumber({ maxDecimalPlaces: 2 })
	@Min(0.01)
	@Max(2_000)
	reviewHours?: number

	@IsArray()
	@IsInt({ each: true })
	sourceRows!: number[]
}

/** POST /teacher-load/import/commit */
export class CommitTeacherLoadImportDto {
	@ApiProperty({ type: [TeacherLoadImportResolutionDto] })
	@IsArray()
	// Тарифікація коледжу — до ~2 тис. записів на рік; стеля від надмірних запитів.
	@ArrayMaxSize(10_000)
	@ValidateNested({ each: true })
	@Type(() => TeacherLoadImportResolutionDto)
	resolutions!: TeacherLoadImportResolutionDto[]

	@ApiProperty({
		type: [TeacherLoadImportLessonOverrideDto],
		required: false
	})
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(10_000)
	@ValidateNested({ each: true })
	@Type(() => TeacherLoadImportLessonOverrideDto)
	lessonOverrides?: TeacherLoadImportLessonOverrideDto[]

	@ApiProperty({ type: [TeacherLoadImportSplitDto], required: false })
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(2_000)
	@ValidateNested({ each: true })
	@Type(() => TeacherLoadImportSplitDto)
	splits?: TeacherLoadImportSplitDto[]

	@ApiProperty({
		required: false,
		example: '2026-2027',
		description: "Навчальний рік; обов'язковий, якщо передано diplomaPlans"
	})
	@IsOptional()
	@Matches(/^\d{4}-\d{4}$/)
	academicYear?: string

	@ApiProperty({ type: [TeacherLoadImportDiplomaDto], required: false })
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(500)
	@ValidateNested({ each: true })
	@Type(() => TeacherLoadImportDiplomaDto)
	diplomaPlans?: TeacherLoadImportDiplomaDto[]
}

export class CommitTeacherLoadImportSkippedDto {
	sourceRow!: number
	/** null — пропущено дипломне навантаження викладача, а не конкретний запис. */
	assignmentId!: string | null
	reason!: string
}

export class CommitTeacherLoadImportResultDto {
	updated!: number
	/** Скільки занять (lesson assignments) отримали викладача практичних/лабораторних. */
	lessonsOverridden!: number
	/** Скільки ОК-семестрів розкладено по підгрупах/групах. */
	splitsApplied!: number
	/** Скільком викладачам встановлено квоту керівництва дипломними. */
	diplomaQuotasApplied!: number
	/** Скільком викладачам збережено години рецензування. */
	diplomaReviewsApplied!: number
	skipped!: CommitTeacherLoadImportSkippedDto[]
}
