import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import {
	IsBoolean,
	IsNumber,
	IsOptional,
	IsString,
	Max,
	MaxLength,
	Min,
	MinLength
} from 'class-validator'

export class CreateSpecialtyDto {
	@ApiProperty({ description: 'Код спеціальності', example: 'F3' })
	@IsString({ message: 'Код спеціальності має бути рядком.' })
	@MinLength(1, { message: 'Код не може бути порожнім.' })
	@MaxLength(20, { message: 'Код не може перевищувати 20 символів.' })
	code!: string

	@ApiProperty({
		description: 'Назва спеціальності',
		example: "Комп'ютерні науки"
	})
	@IsString({ message: 'Назва має бути рядком.' })
	@MinLength(2, { message: 'Назва занадто коротка.' })
	@MaxLength(255, { message: 'Назва не може перевищувати 255 символів.' })
	name!: string

	@ApiPropertyOptional({ description: 'Скорочена назва', example: 'КН' })
	@IsOptional()
	@IsString({ message: 'Скорочена назва має бути рядком.' })
	@MaxLength(50)
	shortName?: string

	@ApiPropertyOptional({
		description: 'Чи активна спеціальність',
		default: true
	})
	@IsOptional()
	@IsBoolean({ message: 'isActive має бути булевим значенням.' })
	isActive?: boolean

	@ApiPropertyOptional({
		description:
			'Нормативний обсяг ОПП у кредитах ЄКТС зі стандарту ФПО (розд. 3); null — стандарту немає',
		example: 120,
		nullable: true
	})
	@IsOptional()
	@IsNumber({ maxDecimalPlaces: 2 })
	@Min(1)
	normativeEcts?: number | null

	@ApiPropertyOptional({
		description: 'Реквізити наказу МОН про затвердження стандарту',
		nullable: true
	})
	@IsOptional()
	@IsString()
	@MaxLength(255)
	standardReference?: string | null

	@ApiPropertyOptional({
		description:
			'Ліміт визнання неформальної освіти — частка обсягу ОПП (Наказ МОН № 130); null — 0.25',
		example: 0.25,
		nullable: true
	})
	@IsOptional()
	@IsNumber({ maxDecimalPlaces: 3 })
	@Min(0)
	@Max(1)
	nonFormalRecognitionMaxShare?: number | null
}
