import {
	AttendanceStatus,
	GradeScale,
	GradeSheetKind,
	GradeSheetOutcome,
	LessonType,
	NationalGrade,
	TermControlForm
} from '@prisma/client'
import { Matches } from 'class-validator'

export class MyJournalQueryDto {
	@Matches(/^\d{4}-\d{4}$/, {
		message: 'academicYear має бути у форматі YYYY-YYYY.'
	})
	academicYear!: string
}

export class MyJournalLessonDto {
	date!: string
	lessonType!: LessonType
	topic!: string | null
	/** null — відмітки ще немає. */
	status!: AttendanceStatus | null
	grade!: number | null
	madeUp!: boolean
}

export class MyJournalThematicDto {
	title!: string
	date!: string
	value!: number | null
	notAttested!: boolean
}

/** Результат студента у закритій відомості (чернетки відкритих не показуємо). */
export class MyJournalSheetDto {
	kind!: GradeSheetKind
	admitted!: boolean
	outcome!: GradeSheetOutcome | null
	finalGrade!: number | null
	nationalGrade!: NationalGrade | null
	controlDate!: string | null
}

export class MyJournalDisciplineDto {
	componentTermId!: string
	subjectName!: string
	componentCode!: string | null
	semesterNumber!: number
	gradeScale!: GradeScale
	controlForm!: TermControlForm | null
	lessons!: MyJournalLessonDto[]
	thematic!: MyJournalThematicDto[]
	stats!: {
		lessons: number
		present: number
		late: number
		absent: number
		excused: number
		madeUp: number
		averageGrade: number | null
	}
	/** Семестрова за атестаціями — після закриття основної відомості. */
	currentGrade!: number | null
	sheets!: MyJournalSheetDto[]
	result!: {
		finalGrade: number | null
		nationalGrade: NationalGrade
		attempt: number
		isAdjusted: boolean
	} | null
}

export class MyJournalDto {
	academicYear!: string
	groupName!: string | null
	semesters!: number[]
	disciplines!: MyJournalDisciplineDto[]
}
