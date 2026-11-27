import {
	GradeScale,
	GradeSheetKind,
	GradeSheetOutcome,
	NationalGrade,
	TermControlForm
} from '@prisma/client'

/**
 * Правила відомостей семестрового контролю (Положення про оцінювання КПЕФК):
 *  - EXAM: допуск (п.4.9.1) + екзамен; підсумкова = екзаменаційна оцінка;
 *  - CREDIT: залік «зараховано / не зараховано» за поточною роботою (п.4.3, 4.6);
 *  - GRADED: диф. залік або семестрова без окремого контролю (ЗСО, п.4.11) —
 *    числова оцінка, пропозиція = семестрова за атестаціями.
 * Спроби: основна відомість — 1, перескладання викладачу — 2, комісія — 3.
 */
export type SheetMode = 'EXAM' | 'CREDIT' | 'GRADED'

export function sheetMode(raw: TermControlForm | null): SheetMode {
	if (raw === TermControlForm.EXAM) return 'EXAM'
	if (raw === TermControlForm.CREDIT) return 'CREDIT'
	return 'GRADED'
}

/** Форма контролю для знімка у відомості / SemesterGrade (null → диф. оцінка). */
export function storedControlForm(
	raw: TermControlForm | null
): TermControlForm {
	return raw ?? TermControlForm.GRADED_CREDIT
}

export const ATTEMPT_BY_KIND: Record<GradeSheetKind, number> = {
	[GradeSheetKind.REGULAR]: 1,
	[GradeSheetKind.RETAKE]: 2,
	[GradeSheetKind.COMMISSION]: 3
}

/** Наступна відомість для боржників попередньої. */
export const NEXT_KIND: Partial<Record<GradeSheetKind, GradeSheetKind>> = {
	[GradeSheetKind.REGULAR]: GradeSheetKind.RETAKE,
	[GradeSheetKind.RETAKE]: GradeSheetKind.COMMISSION
}

/** Шкала підсумкової оцінки: ЗСО 1..12, ОПП 2..5 (національна 4-бальна). */
export function finalRange(scale: GradeScale): { min: number; max: number } {
	return scale === GradeScale.FIVE_POINT
		? { min: 2, max: 5 }
		: { min: 1, max: 12 }
}

/** Мінімальна позитивна оцінка: ОПП — 3, ЗСО — 4 (рівень «задовільно»). */
export function passMark(scale: GradeScale): number {
	return scale === GradeScale.FIVE_POINT ? 3 : 4
}

export function nationalFor(grade: number, scale: GradeScale): NationalGrade {
	if (scale === GradeScale.TWELVE_POINT) {
		if (grade >= 10) return NationalGrade.EXCELLENT
		if (grade >= 7) return NationalGrade.GOOD
		if (grade >= 4) return NationalGrade.SATISFACTORY
		return NationalGrade.UNSATISFACTORY
	}
	if (grade >= 5) return NationalGrade.EXCELLENT
	if (grade >= 4) return NationalGrade.GOOD
	if (grade >= 3) return NationalGrade.SATISFACTORY
	return NationalGrade.UNSATISFACTORY
}

/** Значення атестації студента за семестр. */
export interface ThematicResult {
	value: number | null
	notAttested: boolean
}

export interface CurrentSuggestion {
	/** Семестрова за атестаціями (середнє, округлене); null — немає даних. */
	value: number | null
	/** Є «н/а» або атестація не виставлена. */
	incomplete: boolean
}

/** Семестрова за результатами тематичних / атестацій (п.2.10, 4.11). */
export function suggestCurrent(
	results: readonly ThematicResult[],
	scale: GradeScale
): CurrentSuggestion {
	const values = results.flatMap(r => (r.value === null ? [] : [r.value]))
	const incomplete = results.some(r => r.notAttested || r.value === null)
	if (values.length === 0) return { value: null, incomplete }
	const { min, max } = finalRange(scale)
	const avg = values.reduce((a, b) => a + b, 0) / values.length
	return {
		value: Math.min(max, Math.max(min, Math.round(avg))),
		incomplete
	}
}

/**
 * Пропозиція допуску: не допущений, якщо є «н/а» чи незадовільна атестація
 * (навчальний план не виконано, п.4.9.1). Рішення — за викладачем.
 */
export function suggestAdmission(
	results: readonly ThematicResult[],
	scale: GradeScale
): boolean {
	const pass = passMark(scale)
	return !results.some(
		r => r.notAttested || (r.value !== null && r.value < pass)
	)
}

export interface FinalSuggestion {
	finalGrade: number | null
	nationalGrade: NationalGrade | null
}

/** Пропозиція підсумкової: GRADED — семестрова; CREDIT — зарах. за семестровою. */
export function suggestFinal(
	mode: SheetMode,
	current: number | null,
	scale: GradeScale
): FinalSuggestion {
	if (current === null || mode === 'EXAM') {
		return { finalGrade: null, nationalGrade: null }
	}
	if (mode === 'CREDIT') {
		return {
			finalGrade: null,
			nationalGrade:
				current >= passMark(scale)
					? NationalGrade.PASSED
					: NationalGrade.NOT_PASSED
		}
	}
	return { finalGrade: current, nationalGrade: nationalFor(current, scale) }
}

/** Рядок відомості для перевірок. */
export interface EntryState {
	admitted: boolean
	outcome: GradeSheetOutcome | null
	finalGrade: number | null
	nationalGrade: NationalGrade | null
}

/**
 * Перевірка введеного результату. Повертає повідомлення про помилку або null.
 * Недопущеному результат не ставиться; оцінка можлива лише з outcome GRADED.
 */
export function validateEntry(
	e: EntryState,
	mode: SheetMode,
	scale: GradeScale
): string | null {
	if (!e.admitted && e.outcome !== null) {
		return 'Недопущеному студенту результат контролю не виставляється.'
	}
	if (e.outcome !== GradeSheetOutcome.GRADED) {
		return e.finalGrade !== null || e.nationalGrade !== null
			? 'Оцінка можлива лише з результатом «оцінено».'
			: null
	}
	if (mode === 'CREDIT') {
		if (e.finalGrade !== null)
			return 'Залік не має числової оцінки — лише «зараховано / не зараховано».'
		if (
			e.nationalGrade !== NationalGrade.PASSED &&
			e.nationalGrade !== NationalGrade.NOT_PASSED
		)
			return 'Для заліку вкажіть «зараховано» або «не зараховано».'
		return null
	}
	if (e.finalGrade === null) return 'Вкажіть оцінку.'
	const { min, max } = finalRange(scale)
	if (e.finalGrade < min || e.finalGrade > max) {
		return `Підсумкова оцінка з цієї дисципліни — від ${min} до ${max}.`
	}
	return null
}

/** Чи має студент академічну заборгованість за рядком закритої відомості (п.6.1). */
export function isDebt(e: EntryState, scale: GradeScale): boolean {
	if (!e.admitted) return true
	if (e.outcome !== GradeSheetOutcome.GRADED) return true
	if (e.nationalGrade === NationalGrade.NOT_PASSED) return true
	if (e.nationalGrade === NationalGrade.UNSATISFACTORY) return true
	return e.finalGrade !== null && e.finalGrade < passMark(scale)
}

/** Річна (ЗСО, п.4.12) — середнє семестрових, округлене. */
export function suggestAnnual(
	semesterGrades: readonly number[]
): number | null {
	if (semesterGrades.length === 0) return null
	const avg =
		semesterGrades.reduce((a, b) => a + b, 0) / semesterGrades.length
	return Math.min(12, Math.max(1, Math.round(avg)))
}
