import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator'

export class IssueAcademicCertificateDto {
	@ApiProperty({ description: 'UUID здобувача' })
	@IsUUID('4')
	studentId!: string

	@ApiPropertyOptional({
		description:
			'Підстава видачі. Для відрахованого здобувача — береться причина відрахування з ЄДЕБО; для інших випадків (переведення) обовʼязкова.',
		example: 'Переведення до іншого закладу освіти'
	})
	@IsOptional()
	@IsString()
	@MaxLength(512)
	reason?: string
}
