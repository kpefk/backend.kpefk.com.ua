import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsDateString, IsNotEmpty, IsOptional, IsString } from 'class-validator'

/** Рішення закладу щодо блоку «за вибором закладу» — фіксується наказом директора. */
export class AssignInstitutionBlockDto {
	@ApiProperty({
		description: 'Освітній компонент блоку, що призначається групі'
	})
	@IsString()
	@IsNotEmpty()
	componentId!: string

	@ApiProperty({ description: 'Номер наказу директора' })
	@IsString()
	@IsNotEmpty()
	orderNumber!: string

	@ApiPropertyOptional({ description: 'Дата наказу' })
	@IsOptional()
	@IsDateString()
	orderDate?: string
}
