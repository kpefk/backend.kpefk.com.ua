import {
	academicYearForSemester,
	semestersForAcademicYear
} from './elective-seasons.service'

describe('academicYearForSemester', () => {
	it('семестри 1–2 — рік вступу, 3–4 — наступний', () => {
		expect(academicYearForSemester(2025, 1)).toBe('2025-2026')
		expect(academicYearForSemester(2025, 2)).toBe('2025-2026')
		expect(academicYearForSemester(2025, 3)).toBe('2026-2027')
		expect(academicYearForSemester(2024, 6)).toBe('2026-2027')
	})

	it('обернене до semestersForAcademicYear', () => {
		for (const sem of [1, 2, 3, 4, 5, 6, 7, 8]) {
			const year = academicYearForSemester(2023, sem)
			expect(semestersForAcademicYear(2023, year)).toContain(sem)
		}
	})
})
