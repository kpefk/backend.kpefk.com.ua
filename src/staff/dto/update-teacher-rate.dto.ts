import { ApiProperty } from '@nestjs/swagger'
import { IsNumber, Max, Min } from 'class-validator'

export class UpdateTeacherRateDto {
	@ApiProperty({
		example: 0.75,
		description:
			'Ставка викладача (0.05–2.00). Визначає ліміт навантаження 720 × ставка.'
	})
	@IsNumber(
		{ maxDecimalPlaces: 2 },
		{ message: 'Ставка — число з не більше ніж двома знаками після коми.' }
	)
	@Min(0.05, { message: 'Ставка не менша за 0,05.' })
	@Max(2, { message: 'Ставка не більша за 2.' })
	rate!: number
}
