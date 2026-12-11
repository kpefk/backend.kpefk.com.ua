import {
	IsNotEmpty,
	IsOptional,
	IsString,
	IsUUID,
	Matches
} from 'class-validator'

export class CreateIndividualPlanDto {
	@IsUUID('4')
	@IsNotEmpty()
	studentId!: string

	@IsUUID('4')
	@IsNotEmpty()
	assignmentId!: string

	/** Навчальний рік ІНП ("2025-2026"); без нього — поточний. */
	@IsOptional()
	@Matches(/^\d{4}-\d{4}$/, {
		message: 'Навчальний рік має бути у форматі «2025-2026».'
	})
	academicYear?: string

	@IsOptional()
	@IsString()
	notes?: string
}
