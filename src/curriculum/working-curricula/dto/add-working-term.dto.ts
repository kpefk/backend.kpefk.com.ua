import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { TermControlForm } from '@prisma/client'
import {
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsNumber,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min
} from 'class-validator'

/**
 * Семестр компонента, якого немає в затвердженому навчальному плані, але який
 * передбачає РНП (зміни МОН, рішення педради). План при цьому не змінюється.
 */
export class AddWorkingTermDto {
	@ApiProperty({ description: 'UUID компонента навчального плану' })
	@IsUUID('4')
	componentId!: string

	@ApiProperty({ example: 7 })
	@IsInt()
	@Min(1)
	@Max(12)
	semesterNumber!: number

	@ApiProperty({ description: 'Аудиторні години в семестрі', example: 39 })
	@IsInt()
	@Min(0)
	hours!: number

	@ApiPropertyOptional({ description: 'Годин на тиждень', example: 3 })
	@IsOptional()
	@IsInt()
	@Min(0)
	hoursPerWeek?: number

	@ApiProperty({ description: 'Кредити ЄКТС за РНП', example: 1.83 })
	@IsNumber({ maxDecimalPlaces: 2 })
	@Min(0)
	@Max(99.99)
	ects!: number

	@ApiPropertyOptional({ enum: TermControlForm })
	@IsOptional()
	@IsEnum(TermControlForm)
	controlForm?: TermControlForm

	@ApiPropertyOptional({
		description: 'Назва за РНП, якщо відрізняється від назви компонента'
	})
	@IsOptional()
	@IsString()
	@IsNotEmpty()
	@MaxLength(300)
	displayName?: string
}
