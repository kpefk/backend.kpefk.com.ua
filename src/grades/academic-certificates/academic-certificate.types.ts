import type { NationalGrade, TermControlForm } from '@prisma/client'

/** Один освітній компонент у довідці. */
export interface AcademicCertificateResult {
	componentCode: string | null
	componentName: string
	semesterNumber: number
	ects: number
	controlForm: TermControlForm
	finalGrade: number | null
	nationalGrade: NationalGrade
	/** Оцінку перезараховано (визнання / академічна мобільність). */
	recognized: boolean
}

/** Знімок змісту академічної довідки на момент видачі. */
export interface AcademicCertificateContent {
	student: {
		fullName: string
		birthday: string | null
	}
	study: {
		specialty: string | null
		program: string | null
		qualification: string | null
		educationForm: string | null
		dateBegin: string | null
		dateEnd: string | null
		course: string | null
		group: string | null
	}
	results: AcademicCertificateResult[]
	totalEcts: number
}

export interface AcademicCertificateDto {
	id: string
	number: string
	issuedAt: Date
	reason: string | null
	studentId: string
	issuedBy: { id: string; email: string }
	content: AcademicCertificateContent
}
