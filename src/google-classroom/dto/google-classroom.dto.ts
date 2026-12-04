import type {
	AttendanceStatus,
	GoogleClassroomCourseState,
	LessonType
} from '@prisma/client'
import { Type } from 'class-transformer'
import {
	ArrayMaxSize,
	ArrayMinSize,
	IsArray,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Matches,
	Max,
	MaxLength,
	Min,
	ValidateNested
} from 'class-validator'

const ACADEMIC_YEAR = /^\d{4}-\d{4}$/

// ─── Requests ─────────────────────────────────────────────────────────────────

export class ListClassroomCoursesQueryDto {
	@Matches(ACADEMIC_YEAR, {
		message: 'academicYear має бути у форматі YYYY-YYYY.'
	})
	academicYear!: string

	/** Журнал дисципліни: лише курси цієї групи. */
	@IsOptional()
	@IsUUID('4')
	groupId?: string

	/** Журнал дисципліни: лише курси дисципліни, до якої належить цей семестр. */
	@IsOptional()
	@IsUUID('4')
	componentTermId?: string
}

export class CreateClassroomCoursesDto {
	@Matches(ACADEMIC_YEAR, {
		message: 'academicYear має бути у форматі YYYY-YYYY.'
	})
	academicYear!: string

	/** Ключі курсів із переліку (`ClassroomCourseRowDto.key`). */
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(200)
	@IsString({ each: true })
	@MaxLength(200, { each: true })
	keys!: string[]
}

export class ArchiveClassroomCoursesDto {
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(500)
	@IsUUID('4', { each: true })
	courseIds!: string[]
}

// ─── Responses ────────────────────────────────────────────────────────────────

export interface ClassroomTeacherDto {
	id: string
	name: string
}

export interface ClassroomCourseStateDto {
	id: string
	name: string
	state: GoogleClassroomCourseState
	alternateLink: string | null
	lastSyncedAt: Date | null
	lastSyncError: string | null
	skippedStudents: number
}

export interface ClassroomCourseRowDto {
	key: string
	groupId: string
	groupName: string
	componentId: string
	componentCode: string | null
	subjectName: string
	academicYear: string
	subgroupNumber: number
	semesterNumbers: number[]
	owner: ClassroomTeacherDto | null
	teachers: ClassroomTeacherDto[]
	/** Курс відповідає чинному (CONFIRMED) навантаженню. */
	planned: boolean
	canManage: boolean
	/** Чому курс не можна створити (null — можна). */
	blocker: string | null
	course: ClassroomCourseStateDto | null
}

export interface ClassroomCoursesDto {
	rows: ClassroomCourseRowDto[]
	/** Чи дозволені зміни в Classroom у цьому тірі (лише production). */
	writesAllowed: boolean
	/** Чи може користувач створювати/архівувати курси хоча б однієї групи. */
	canManageAny: boolean
}

export type CreateCourseOutcome = 'CREATED' | 'EXISTS' | 'ERROR'

export interface CreateCourseResultDto {
	key: string
	outcome: CreateCourseOutcome
	courseId: string | null
	message: string | null
}

export interface ArchiveCoursesResultDto {
	archived: number
	failed: Array<{ courseId: string; message: string }>
}

// ─── Імпорт оцінок (фаза 2) ───────────────────────────────────────────────────

export class ClassroomLessonsQueryDto {
	@IsUUID('4')
	componentTermId!: string

	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(12)
	semesterNumber!: number
}

export class GradeImportPreviewDto {
	@IsString()
	@MaxLength(100)
	courseWorkId!: string

	@IsUUID('4')
	sessionId!: string
}

export class GradeImportItemDto {
	@IsUUID('4')
	studentId!: string

	@IsInt()
	@Min(1)
	@Max(12)
	grade!: number
}

export class GradeImportDto extends GradeImportPreviewDto {
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(200)
	@ValidateNested({ each: true })
	@Type(() => GradeImportItemDto)
	grades!: GradeImportItemDto[]
}

export interface ClassroomCourseWorkDto {
	id: string
	title: string
	maxPoints: number | null
	dueDate: string | null
	createdAt: string | null
	alternateLink: string | null
}

export interface ClassroomLessonDto {
	id: string
	/** YYYY-MM-DD */
	date: string
	slotNumber: number
	lessonType: LessonType
	subgroupNumber: number
	topic: string | null
	/** Чи може користувач зараз записати оцінки в це заняття. */
	editable: boolean
}

export interface GradeImportRowDto {
	studentId: string | null
	studentName: string
	email: string | null
	points: number | null
	currentGrade: number | null
	status: AttendanceStatus | null
	suggestedGrade: number | null
	conflict: boolean
	issue: 'NOT_GRADED' | 'NOT_IN_JOURNAL' | 'NO_RECORD' | null
}

export interface GradeImportPreviewResultDto {
	courseWork: ClassroomCourseWorkDto
	lesson: ClassroomLessonDto
	/** Максимум поточної оцінки дисципліни: 12 (ЗСО) або 5 (ОПП). */
	gradeMax: number
	rows: GradeImportRowDto[]
}

export interface GradeImportResultDto {
	updated: number
}
