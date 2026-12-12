import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { ElectiveChooser } from '@prisma/client'
import {
	IsEnum,
	IsInt,
	IsNumber,
	IsOptional,
	IsString,
	Max,
	MaxLength,
	Min,
	MinLength
} from 'class-validator'

export class CreateElectiveBlockDto {
	@ApiProperty({
		description: 'Назва блоку',
		example: 'Блок вільного вибору 4 семестр'
	})
	@IsString()
	@MinLength(2)
	@MaxLength(512)
	name!: string

	@ApiProperty({ description: 'Семестр вибору', example: 4 })
	@IsInt()
	@Min(1)
	@Max(12)
	semesterNumber!: number

	@ApiPropertyOptional({
		description: 'Мінімальна кількість вибраних',
		default: 1
	})
	@IsOptional()
	@IsInt()
	@Min(1)
	minSelections?: number

	@ApiPropertyOptional({
		description: 'Максимальна кількість вибраних',
		default: 1
	})
	@IsOptional()
	@IsInt()
	@Min(1)
	maxSelections?: number

	@ApiPropertyOptional({
		description:
			'Обсяг вибору в кредитах ЄКТС, якщо ОПП задає вибір кредитами (напр. 24); null — за кількістю',
		example: 24,
		nullable: true
	})
	@IsOptional()
	@IsNumber({ maxDecimalPlaces: 2 })
	@Min(0.5)
	selectionEcts?: number | null

	@ApiPropertyOptional({
		enum: ElectiveChooser,
		description:
			'Хто обирає: здобувач (вільний вибір, п. 5.8 Наказу 510) чи заклад',
		default: ElectiveChooser.STUDENT
	})
	@IsOptional()
	@IsEnum(ElectiveChooser)
	chosenBy?: ElectiveChooser

	@ApiProperty({ description: 'Порядок виведення', example: 1 })
	@IsInt()
	@Min(0)
	orderIndex!: number
}
