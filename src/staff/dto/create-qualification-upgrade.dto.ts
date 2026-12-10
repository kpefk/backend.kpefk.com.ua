import { PartialType } from '@nestjs/swagger'
import {
	IsDateString,
	IsInt,
	IsNotEmpty,
	IsNumber,
	IsOptional,
	IsString,
	Max,
	MaxLength,
	Min
} from 'class-validator'

/**
 * Ручний запис підвищення кваліфікації в порядку, як у відомостях:
 * заклад — вид документа №номер — тема — дата видачі · години / кредити ЄКТС.
 */
export class CreateQualificationUpgradeDto {
	/** Найменування закладу (суб'єкта підвищення кваліфікації) */
	@IsString()
	@IsNotEmpty()
	@MaxLength(500)
	organizationName!: string

	/** Вид документа: сертифікат, свідоцтво, посвідчення… */
	@IsString()
	@IsNotEmpty()
	@MaxLength(100)
	documentType!: string

	@IsOptional()
	@IsString()
	@MaxLength(100)
	certificateNumber?: string | null

	/** Тема (назва програми / курсу) */
	@IsString()
	@IsNotEmpty()
	@MaxLength(500)
	courseName!: string

	/** Дата видачі документа */
	@IsDateString()
	issueDate!: string

	/** Обсяг у годинах. Загальний обсяг за 5 років — не менше 120 год. */
	@IsInt()
	@Min(1)
	@Max(10000)
	hours!: number

	/** Кредити ЄКТС (1 кредит = 30 год); необов'язково */
	@IsOptional()
	@IsNumber({ maxDecimalPlaces: 2 })
	@Min(0.01)
	@Max(999)
	ectsCredits?: number | null
}

export class UpdateQualificationUpgradeDto extends PartialType(
	CreateQualificationUpgradeDto
) {}
