import type {
	IndividualPlanDeviationType,
	TermControlForm
} from '@prisma/client'

/** Рядок друкованої копії ІНП: ОК семестру. */
export interface IndividualPlanDocumentRow {
	semesterNumber: number
	code: string | null
	name: string
	ects: number
	hours: number | null
	controlForm: TermControlForm | null
	/** Відхилення від РНП групи (вибір ВК, перезарахування…), або порожньо. */
	notes: string
}

export interface IndividualPlanDocument {
	planId: string
	academicYear: string
	approvedAt: Date | null
	student: {
		fullName: string
		group: string
		speciality: string | null
		program: string | null
		educationForm: string | null
		course: string | null
	}
	semesters: {
		semesterNumber: number
		rows: IndividualPlanDocumentRow[]
		totalEcts: number
	}[]
	totalEcts: number
}

export const DEVIATION_LABELS: Record<IndividualPlanDeviationType, string> = {
	ELECTIVE_SELECTION: 'Вибір ВК',
	RETAKE: 'Перескладання',
	EXTENDED_DEADLINE: 'Продовження терміну',
	TRANSFERRED_CREDIT: 'Перезарахування',
	EXEMPTED: 'Звільнення',
	ACCELERATED: 'Прискорене навчання',
	ADDITIONAL_COMPONENT: 'Додатковий ОК'
}
