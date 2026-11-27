import { ApiProperty } from '@nestjs/swagger'
import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator'

/**
 * DTO для закріплення спеціальностей за завідувачем відділення.
 * Повністю замінює поточний набір; порожній масив — зняти всі закріплення.
 */
export class SetSupervisedSpecialtiesDto {
	@ApiProperty({
		description:
			'UUID спеціальностей, закріплених за завідувачем відділення',
		type: [String],
		example: ['9f1b8d6e-6b8a-4f0e-9f3a-2c1b0d4e5f6a']
	})
	@IsArray({ message: 'specialtyIds повинен бути масивом.' })
	@ArrayMaxSize(100, { message: 'Забагато спеціальностей.' })
	@ArrayUnique({ message: 'Спеціальності не повинні повторюватись.' })
	@IsUUID('4', {
		each: true,
		message: 'Кожен specialtyId повинен бути валідним UUID.'
	})
	specialtyIds!: string[]
}
