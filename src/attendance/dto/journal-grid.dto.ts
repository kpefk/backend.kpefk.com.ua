import {
	AttendanceStatus,
	GradeOrigin,
	GradeScale,
	GradeSheetKind,
	GradeSheetOutcome,
	GradeSheetStatus,
	LessonType,
	NationalGrade,
	TermControlForm
} from '@prisma/client'
import { Type } from 'class-transformer'
import {
	ArrayMaxSize,
	IsArray,
	IsBoolean,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsOptional,
	IsString,
	IsUUID,
	Matches,
	Max,
	MaxLength,
	Min,
	ValidateNested
} from 'class-validator'

import { AttendanceRecordInputDto } from './attendance.dto'

const ACADEMIC_YEAR = /^\d{4}-\d{4}$/
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

// ─── Query DTOs ───────────────────────────────────────────────────────────────

export class JournalGridOptionsQueryDto {
	@Matches(ACADEMIC_YEAR, {
		message: 'academicYear має бути у форматі YYYY-YYYY.'
	})
	academicYear!: string

	@IsOptional()
	@IsUUID('4')
	groupId?: string
}

export class JournalGridQueryDto {
	@IsUUID('4')
	componentTermId!: string

	@IsUUID('4')
	groupId!: string

	@Matches(ACADEMIC_YEAR, {
		message: 'academicYear має бути у форматі YYYY-YYYY.'
	})
	academicYear!: string

	@Type(() => Number)
	@IsInt()
	semesterNumber!: number
}

// ─── Body DTOs ────────────────────────────────────────────────────────────────

/** Одна клітинка таблиці: студент на конкретному занятті. */
export class GridCellUpdateDto extends AttendanceRecordInputDto {
	@IsUUID('4')
	sessionId!: string
}

/** Оцінка студента в колонці атестації. Порожня (null, не н/а) — очистити. */
export class ThematicGradeUpdateDto {
	@IsUUID('4')
	columnId!: string

	@IsUUID('4')
	studentId!: string

	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(12)
	value?: number | null

	@IsOptional()
	@IsBoolean()
	notAttested?: boolean
}

/** Ключ журналу (група × дисципліна × семестр) — для підсумкових колонок. */
export class JournalGridKeyDto {
	@IsUUID('4')
	groupId!: string

	@IsUUID('4')
	componentTermId!: string

	@Matches(ACADEMIC_YEAR, {
		message: 'academicYear має бути у форматі YYYY-YYYY.'
	})
	academicYear!: string

	@IsInt()
	@Min(1)
	@Max(12)
	semesterNumber!: number
}

/**
 * Зміна рядка відомості. Поле не передано — не змінюється; null — очистити.
 */
export class FinalsUpdateDto {
	@IsEnum(GradeSheetKind)
	kind!: GradeSheetKind

	@IsUUID('4')
	studentId!: string

	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(12)
	currentGrade?: number | null

	@IsOptional()
	@IsBoolean()
	admitted?: boolean

	@IsOptional()
	@IsEnum(GradeSheetOutcome)
	outcome?: GradeSheetOutcome | null

	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(12)
	finalGrade?: number | null

	@IsOptional()
	@IsEnum(NationalGrade)
	nationalGrade?: NationalGrade | null
}

/** Річна оцінка (ЗСО). null — очистити. */
export class AnnualUpdateDto {
	@IsUUID('4')
	studentId!: string

	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(12)
	value?: number | null
}

/**
 * Збереження журналу одним запитом: клітинки занять, оцінки атестацій,
 * рядки відомостей і річні — в одній транзакції (усе або нічого).
 */
export class SaveGridCellsDto {
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(1000)
	@ValidateNested({ each: true })
	@Type(() => GridCellUpdateDto)
	cells?: GridCellUpdateDto[]

	@IsOptional()
	@IsArray()
	@ArrayMaxSize(1000)
	@ValidateNested({ each: true })
	@Type(() => ThematicGradeUpdateDto)
	thematic?: ThematicGradeUpdateDto[]

	/** Обов'язковий, якщо передано finals або annual. */
	@IsOptional()
	@ValidateNested()
	@Type(() => JournalGridKeyDto)
	key?: JournalGridKeyDto

	@IsOptional()
	@IsArray()
	@ArrayMaxSize(1000)
	@ValidateNested({ each: true })
	@Type(() => FinalsUpdateDto)
	finals?: FinalsUpdateDto[]

	@IsOptional()
	@IsArray()
	@ArrayMaxSize(1000)
	@ValidateNested({ each: true })
	@Type(() => AnnualUpdateDto)
	annual?: AnnualUpdateDto[]
}

export class CreateGradeSheetDto extends JournalGridKeyDto {
	/** Наступна відомість для боржників: RETAKE або COMMISSION. */
	@IsEnum(GradeSheetKind)
	kind!: GradeSheetKind
}

export class UpdateGradeSheetDto {
	@IsOptional()
	@IsString()
	@MaxLength(50)
	number?: string | null

	@IsOptional()
	@Matches(DATE_ONLY, {
		message: 'controlDate має бути у форматі YYYY-MM-DD.'
	})
	controlDate?: string | null
}

export class ReopenGradeSheetDto {
	@IsString()
	@IsNotEmpty()
	@MaxLength(500)
	reason!: string
}

export class CreateJournalColumnDto {
	@IsUUID('4')
	groupId!: string

	@IsUUID('4')
	componentTermId!: string

	@Matches(ACADEMIC_YEAR, {
		message: 'academicYear має бути у форматі YYYY-YYYY.'
	})
	academicYear!: string

	@IsInt()
	@Min(1)
	@Max(12)
	semesterNumber!: number

	@IsString()
	@IsNotEmpty()
	@MaxLength(200)
	title!: string

	@Matches(DATE_ONLY, { message: 'date має бути у форматі YYYY-MM-DD.' })
	date!: string
}

export class UpdateJournalColumnDto {
	@IsOptional()
	@IsString()
	@IsNotEmpty()
	@MaxLength(200)
	title?: string

	@IsOptional()
	@Matches(DATE_ONLY, { message: 'date має бути у форматі YYYY-MM-DD.' })
	date?: string
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

/** Звідки користувач має доступ до журналу дисципліни групи. */
export type JournalGridAccess = 'TEACHER' | 'CURATOR' | 'DEPARTMENT' | 'FULL'

/** Пункт вибору «група × дисципліна × семестр», для якого є заняття в журналі. */
export class JournalGridOptionDto {
	groupId!: string
	groupName!: string
	componentTermId!: string
	subjectName!: string
	componentCode!: string | null
	academicYear!: string
	semesterNumber!: number
	sessionCount!: number
	/** Користувач веде хоча б одне заняття цієї дисципліни в групі. */
	isOwn!: boolean
}

export class JournalGridColumnDto {
	sessionId!: string
	/** `YYYY-MM-DD` */
	date!: string
	slotNumber!: number
	/** 0 = вся група. */
	subgroupNumber!: number
	lessonType!: LessonType
	topic!: string | null
	teacherId!: string
	teacherName!: string
	/** Чи може поточний користувач змінювати клітинки цього заняття. */
	canEdit!: boolean
}

export class JournalGridCellDto {
	/** null — відмітки ще немає. */
	status!: AttendanceStatus | null
	grade!: number | null
	comment!: string | null
	madeUp!: boolean
}

export class JournalGridStudentStatsDto {
	/** Занять, на яких студент мав бути (з урахуванням підгруп). */
	lessons!: number
	present!: number
	late!: number
	absent!: number
	excused!: number
	/** Відпрацьовано пропусків. */
	madeUp!: number
	gradesCount!: number
	averageGrade!: number | null
}

export class JournalGridStudentDto {
	studentId!: string
	fullName!: string
	/** Підгрупа з дисципліни (0 — не розподілений / без поділу). */
	subgroupNumber!: number
	/** Вирівняно з columns; null — студент не належить до підгрупи заняття. */
	cells!: (JournalGridCellDto | null)[]
	/** Вирівняно з thematicColumns. */
	thematic!: JournalGridThematicCellDto[]
	final!: JournalGridStudentFinalDto
	stats!: JournalGridStudentStatsDto
}

/** Колонка тематичної оцінки / проміжної атестації. */
export class JournalGridThematicColumnDto {
	columnId!: string
	title!: string
	/** `YYYY-MM-DD` — колонка стоїть після занять з датою ≤ date. */
	date!: string
	/** Чи може користувач змінювати оцінки в колонці (вікно редагування). */
	canEdit!: boolean
	/** Чи може перейменувати / перенести / видалити колонку. */
	canManage!: boolean
}

export class JournalGridThematicSuggestionDto {
	value!: number | null
	notAttested!: boolean
	gradesCount!: number
	unexcusedAbsences!: number
	/** Менше двох поточних оцінок — потрібен контрольний зріз (п.3.5). */
	insufficient!: boolean
}

export class JournalGridThematicCellDto {
	value!: number | null
	notAttested!: boolean
	comment!: string | null
	suggestion!: JournalGridThematicSuggestionDto
}

export type SheetModeDto = 'EXAM' | 'CREDIT' | 'GRADED'

export class JournalGridSheetDto {
	/** null — основна відомість ще не створена (з'явиться з першою оцінкою). */
	id!: string | null
	kind!: GradeSheetKind
	status!: GradeSheetStatus
	number!: string | null
	controlDate!: string | null
	closedAt!: string | null
	reopenReason!: string | null
	/** Змінювати рядки (відкрита — викладач/керівництво; закрита — адміністратор). */
	canEdit!: boolean
	canClose!: boolean
	canReopen!: boolean
}

export class JournalGridFinalsDto {
	mode!: SheetModeDto
	controlForm!: TermControlForm
	finalMin!: number
	finalMax!: number
	passMark!: number
	sheets!: JournalGridSheetDto[]
	/** Яку відомість можна створити для боржників (або null). */
	nextKind!: GradeSheetKind | null
	nextDebtors!: number
	/** Річна (ЗСО, парний семестр із попереднім семестром у цьому н. р.). */
	showAnnual!: boolean
	canEditAnnual!: boolean
}

export class JournalGridEntryDto {
	admitted!: boolean
	outcome!: GradeSheetOutcome | null
	finalGrade!: number | null
	nationalGrade!: NationalGrade | null
}

export class JournalGridStudentFinalDto {
	currentGrade!: number | null
	currentSuggestion!: { value: number | null; incomplete: boolean }
	admissionSuggestion!: boolean
	finalSuggestion!: {
		finalGrade: number | null
		nationalGrade: NationalGrade | null
	}
	/** Вирівняно з finals.sheets; null — студента немає у відомості. */
	entries!: (JournalGridEntryDto | null)[]
	/** Чинна семестрова оцінка (SemesterGrade ACTIVE). */
	result!: {
		finalGrade: number | null
		nationalGrade: NationalGrade
		attempt: number
		isAdjusted: boolean
		origin: GradeOrigin
		fromJournal: boolean
	} | null
	/** Перезараховано / мобільність поза журналом — рядок основної відомості заблоковано. */
	recognized!: boolean
	annual!: { value: number | null; suggestion: number | null } | null
}

export class JournalGridDto {
	groupId!: string
	groupName!: string
	componentTermId!: string
	subjectName!: string
	componentCode!: string | null
	academicYear!: string
	semesterNumber!: number
	gradeScale!: GradeScale
	gradeMax!: number
	/** Шкала тематичних / атестацій: ЗСО 1..12, ОПП 2..5. */
	thematicMin!: number
	thematicMax!: number
	access!: JournalGridAccess
	/** Чи може користувач додавати колонки атестацій. */
	canManageColumns!: boolean
	columns!: JournalGridColumnDto[]
	thematicColumns!: JournalGridThematicColumnDto[]
	finals!: JournalGridFinalsDto
	students!: JournalGridStudentDto[]
}

export class SaveGridCellsResultDto {
	updated!: number
}

export class JournalColumnDto {
	id!: string
	title!: string
	date!: string
}
