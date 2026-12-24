import {
	AdmissionBasis,
	DiplomaComponentType,
	DiplomaGrade,
	DiplomaStatus,
	DiplomaVariant,
	TermControlForm
} from '@prisma/client'
import { Transform, Type } from 'class-transformer'
import {
	ArrayMaxSize,
	IsArray,
	IsBoolean,
	IsDateString,
	IsEnum,
	IsInt,
	IsNumber,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min,
	MinLength,
	ValidateIf,
	ValidateNested
} from 'class-validator'

// ─── Import ───────────────────────────────────────────────────────────────────

export class ImportCommitDto {
	@IsString()
	name!: string

	@IsOptional()
	@IsString()
	academicYear?: string
}

// ─── Diploma update ───────────────────────────────────────────────────────────

/** Порожній рядок форми → null: у БД не має бути двох видів «порожньо». */
const EmptyToNull = (): PropertyDecorator =>
	Transform(({ value }: { value: unknown }) =>
		typeof value === 'string' ? value.trim() || null : value
	)

const TextField =
	(max = 500): PropertyDecorator =>
	(target, key) => {
		EmptyToNull()(target, key)
		IsOptional()(target, key)
		IsString()(target, key)
		MaxLength(max)(target, key)
	}

const DateField = (): PropertyDecorator => (target, key) => {
	EmptyToNull()(target, key)
	IsOptional()(target, key)
	IsDateString()(target, key)
}

const IntField =
	(max: number): PropertyDecorator =>
	(target, key) => {
		IsOptional()(target, key)
		IsInt()(target, key)
		Min(1)(target, key)
		Max(max)(target, key)
	}

/** Дані диплома, які для здобувача з системи надходять із XML і картки ЄДЕБО. */
export class DiplomaFieldsDto {
	@TextField(200) lastNameEn?: string | null
	@TextField(200) firstNameEn?: string | null
	@DateField() birthday?: string | null
	@TextField(20) sexName?: string | null
	/** Код картки фізичної особи в ЄДЕБО (п. 1.4). */
	@IntField(2_147_483_647) personId?: number | null

	@TextField(20) documentSeries?: string | null
	@TextField(50) documentNumber?: string | null
	@IntField(2_147_483_647) supplementId?: number | null
	@DateField() graduateDate?: string | null
	@DateField() issueDate?: string | null

	@IsOptional()
	@IsUUID('4')
	programId?: string | null

	@TextField() specialityName?: string | null
	@TextField() specialityNameEn?: string | null
	@TextField() studyProgramName?: string | null
	@TextField() studyProgramNameEn?: string | null
	@TextField() qualificationName?: string | null
	@TextField(100) studyGroupName?: string | null
	@TextField(100) educationFormName?: string | null

	@IsOptional()
	@IsEnum(AdmissionBasis)
	admissionBasis?: AdmissionBasis | null

	@IntField(120) programDurationMonths?: number | null
	@DateField() studyDateBegin?: string | null
	@DateField() studyDateEnd?: string | null
	@TextField(1000) entryDocumentUk?: string | null
	@TextField(1000) entryDocumentEn?: string | null

	@TextField() universityPrintName?: string | null
	@TextField() universityPrintNameEn?: string | null
	@TextField(200) bossPost?: string | null
	@TextField(200) bossPostEn?: string | null
	@TextField(200) bossFio?: string | null
	@TextField(200) bossFioEn?: string | null
}

export class CreateDiplomaDto extends DiplomaFieldsDto {
	@IsString()
	@MinLength(1)
	@MaxLength(200)
	lastNameUk!: string

	@IsString()
	@MinLength(1)
	@MaxLength(200)
	firstNameUk!: string

	/** Наявна партія; без неї створюється нова з назвою batchName. */
	@IsOptional()
	@IsUUID('4')
	batchId?: string

	@IsOptional()
	@IsString()
	@MaxLength(200)
	batchName?: string
}

export class UpdateDiplomaDto extends DiplomaFieldsDto {
	@ValidateIf((o: UpdateDiplomaDto) => o.lastNameUk !== undefined)
	@IsString()
	@MinLength(1)
	@MaxLength(200)
	lastNameUk?: string

	@ValidateIf((o: UpdateDiplomaDto) => o.firstNameUk !== undefined)
	@IsString()
	@MinLength(1)
	@MaxLength(200)
	firstNameUk?: string

	@IsOptional()
	@ValidateIf((o: UpdateDiplomaDto) => o.templateId !== null)
	@IsUUID('4')
	templateId?: string | null

	@IsOptional()
	@IsString()
	qualificationWorkTitleUk?: string | null

	@IsOptional()
	@IsString()
	qualificationWorkTitleEn?: string | null

	@IsOptional()
	@IsBoolean()
	isHonors?: boolean

	@IsOptional()
	@IsEnum(DiplomaStatus)
	status?: DiplomaStatus
}

export class AssignTemplateDto {
	@IsOptional()
	@ValidateIf((o: AssignTemplateDto) => o.templateId !== null)
	@IsUUID('4')
	templateId!: string | null

	@IsOptional()
	@IsBoolean()
	applyToGroup?: boolean
}

class GradeItemDto {
	@IsUUID('4')
	componentId!: string

	@IsOptional()
	@ValidateIf((o: GradeItemDto) => o.grade !== null)
	@IsEnum(DiplomaGrade)
	grade?: DiplomaGrade | null
}

export class SetGradesDto {
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => GradeItemDto)
	grades!: GradeItemDto[]
}

// ─── Власна відомість диплома ────────────────────────────────────────────────

class SheetComponentDto {
	@TextField(50) code?: string | null

	@IsString()
	@MinLength(1)
	@MaxLength(500)
	nameUk!: string

	@TextField() nameEn?: string | null

	@IsOptional()
	@IsNumber({ maxDecimalPlaces: 1 })
	@Min(0)
	@Max(999)
	ects?: number | null

	@IsEnum(DiplomaComponentType)
	type!: DiplomaComponentType

	@IsOptional()
	@IsEnum(TermControlForm)
	controlForm?: TermControlForm | null

	@IsOptional()
	@IsEnum(DiplomaGrade)
	grade?: DiplomaGrade | null
}

export class SetSheetDto {
	@IsArray()
	@ArrayMaxSize(200)
	@ValidateNested({ each: true })
	@Type(() => SheetComponentDto)
	components!: SheetComponentDto[]
}

// ─── Templates ────────────────────────────────────────────────────────────────

export class CreateTemplateDto {
	@IsString()
	name!: string

	@IsOptional()
	@IsString()
	specialtyCode?: string

	@IsOptional()
	@IsString()
	specialtyName?: string

	@IsEnum(DiplomaVariant)
	variant!: DiplomaVariant
}

export class UpdateTemplateDto {
	@IsOptional()
	@IsString()
	name?: string

	@IsOptional()
	@IsString()
	specialtyCode?: string

	@IsOptional()
	@IsString()
	specialtyName?: string

	@IsOptional()
	@IsEnum(DiplomaVariant)
	variant?: DiplomaVariant

	@IsOptional()
	@IsString()
	notes?: string

	@IsOptional()
	@IsBoolean()
	isActive?: boolean

	@IsOptional()
	@IsString()
	accrCertNumber?: string | null

	@IsOptional()
	@IsString()
	accrCertSeries?: string | null

	@IsOptional()
	@IsString()
	accrCertEndDate?: string | null

	@IsOptional()
	@IsString()
	accrInstitutionName?: string | null

	@IsOptional()
	@IsString()
	accrInstitutionNameEn?: string | null
}

class TemplateComponentDto {
	@IsOptional()
	@IsString()
	code?: string | null

	@IsString()
	nameUk!: string

	@IsOptional()
	@IsString()
	nameEn?: string | null

	@IsOptional()
	@ValidateIf((o: TemplateComponentDto) => o.ects !== null)
	@IsNumber()
	@Min(0)
	ects?: number | null

	@IsEnum(DiplomaComponentType)
	type!: DiplomaComponentType

	@IsOptional()
	@ValidateIf((o: TemplateComponentDto) => o.controlForm !== null)
	@IsEnum(TermControlForm)
	controlForm?: TermControlForm | null

	@IsInt()
	@Min(0)
	orderIndex!: number
}

export class SetTemplateComponentsDto {
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => TemplateComponentDto)
	components!: TemplateComponentDto[]
}

export class ApplyBatchTemplateDto {
	@IsOptional()
	@ValidateIf((o: ApplyBatchTemplateDto) => o.templateId !== null)
	@IsUUID('4')
	templateId?: string | null

	/** Якщо задано — застосувати лише до дипломів цієї академічної групи. */
	@IsOptional()
	@IsString()
	groupName?: string
}

// ─── Англійські назви компонентів ─────────────────────────────────────────────

class ComponentNameDto {
	@IsString()
	@MinLength(1)
	@MaxLength(500)
	nameUk!: string

	@IsString()
	@MaxLength(500)
	nameEn!: string
}

export class SetComponentNamesDto {
	@IsArray()
	@ArrayMaxSize(500)
	@ValidateNested({ each: true })
	@Type(() => ComponentNameDto)
	names!: ComponentNameDto[]
}
