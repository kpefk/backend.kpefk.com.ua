import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsOptional, Matches } from 'class-validator'

/** Період статистики відвідуваності: місяць YYYY-MM або (без параметра) увесь поточний н. р. */
export class AttendancePeriodQueryDto {
	@ApiPropertyOptional({
		description:
			'Місяць у форматі YYYY-MM; без параметра — увесь поточний навчальний рік',
		example: '2026-11'
	})
	@IsOptional()
	@Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
		message: 'month має бути у форматі YYYY-MM.'
	})
	month?: string
}
