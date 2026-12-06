import { Type } from 'class-transformer'
import {
	ArrayMaxSize,
	IsArray,
	IsEmail,
	IsInt,
	IsOptional,
	IsString,
	IsUrl,
	IsUUID,
	Matches,
	Max,
	MaxLength,
	Min,
	MinLength,
	ValidateNested
} from 'class-validator'

export class UpdateTeacherContactsDto {
	/** null/'' — прибрати телефон. */
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@Matches(/^[+\d\s()-]*$/, {
		message: 'Телефон може містити лише цифри, пробіли, дужки, «+» і «-».'
	})
	phone?: string | null

	@IsOptional()
	@IsEmail({}, { message: 'Некоректний e-mail.' })
	@MaxLength(254)
	publicEmail?: string | null

	@IsOptional()
	@IsArray()
	@ArrayMaxSize(10)
	@IsUrl(
		{ protocols: ['https'], require_protocol: true },
		{ each: true, message: 'Посилання має починатися з https://' }
	)
	@MaxLength(500, { each: true })
	socialLinks?: string[]
}

export class TeacherProfileEntryInputDto {
	@IsOptional()
	@IsInt()
	@Min(1950)
	@Max(2100)
	year?: number | null

	@IsString()
	@MinLength(1)
	@MaxLength(2000)
	text!: string

	@IsOptional()
	@IsUrl(
		{ protocols: ['https'], require_protocol: true },
		{ message: 'Посилання має починатися з https://' }
	)
	@MaxLength(1000)
	url?: string | null
}

/** Повна заміна списку записів одного розділу (порядок = порядок масиву). */
export class QualificationLinkInputDto {
	@IsUUID()
	id!: string

	@IsOptional()
	@IsUrl(
		{ protocols: ['https'], require_protocol: true },
		{ message: 'Посилання має починатися з https://' }
	)
	@MaxLength(1000)
	url?: string | null
}

/** Посилання до записів ПК з ЄДЕБО; самі записи в профілі не редагуються. */
export class UpdateQualificationLinksDto {
	@IsArray()
	@ArrayMaxSize(200)
	@ValidateNested({ each: true })
	@Type(() => QualificationLinkInputDto)
	links!: QualificationLinkInputDto[]
}

export class ReplaceTeacherProfileEntriesDto {
	@IsArray()
	@ArrayMaxSize(200)
	@ValidateNested({ each: true })
	@Type(() => TeacherProfileEntryInputDto)
	entries!: TeacherProfileEntryInputDto[]
}
