import { ApiProperty } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import {
	ArrayMaxSize,
	ArrayNotEmpty,
	ArrayUnique,
	IsArray,
	IsIn,
	IsNotEmpty,
	IsString,
	MaxLength
} from 'class-validator'

/** Строки дії на вибір, днів. Безстрокових ключів немає свідомо. */
export const API_KEY_TTL_DAYS = [30, 90, 180, 365] as const

export class CreateApiKeyDto {
	@ApiProperty({
		description: 'Назва для себе: де використовується ключ',
		example: 'Telegram-бот розкладу'
	})
	@Transform(({ value }: { value: unknown }) =>
		typeof value === 'string' ? value.trim() : value
	)
	@IsString()
	@IsNotEmpty({ message: 'Вкажіть назву ключа.' })
	@MaxLength(80, { message: 'Назва ключа — не довша за 80 символів.' })
	name!: string

	// Чи доступні права ролі, перевіряє сервіс: перелік залежить від ролі.
	@ApiProperty({
		description: 'Права з GET /auth/api-tokens/scopes',
		example: ['schedule:read', 'grades:read'],
		type: [String]
	})
	@IsArray()
	@ArrayNotEmpty({ message: 'Виберіть хоча б одне право.' })
	@ArrayMaxSize(100)
	@ArrayUnique()
	@IsString({ each: true })
	scopes!: string[]

	@ApiProperty({
		description: 'Строк дії, днів',
		enum: API_KEY_TTL_DAYS,
		example: 90
	})
	@IsIn(API_KEY_TTL_DAYS, { message: 'Недопустимий строк дії ключа.' })
	expiresInDays!: number
}
