// ─── Nested shapes (plain classes — not validated, only serialized) ────────────

export class TeacherSummaryDto {
	id!: string
	firstName!: string
	lastName!: string
	middleName!: string | null
	/** Кваліфікаційна категорія (напр. «Спеціаліст вищої категорії») */
	skillName!: string | null
	/** Посада (напр. «Викладач») */
	positionName!: string | null
	/** Назва кафедри/відділення */
	departmentName!: string | null
	/**
	 * Ставка викладача (0.25–1.5).
	 * Пропорційно визначає ліміт: 720 × rate год/рік.
	 */
	rate!: number
}

export class HoursPerGroupDto {
	/** Лекції на 1 групу (год) */
	lecture!: number
	/** Практичні + лабораторні на 1 групу (год) */
	practicalLab!: number
	/** Семінарські на 1 групу (год) */
	seminar!: number
	/** СПРС (самостійна робота під керівництвом) на 1 групу (год) */
	independent!: number
	/** Консультації (підготовка до іспиту) на 1 групу (год) */
	examPrep!: number
}

export class TotalHoursDto {
	/** Лекції × 1 (потоковий формат) */
	lecture!: number
	/** (Практичні + лабораторні) × groupCount */
	practicalLab!: number
	/** Семінарські × groupCount */
	seminar!: number
	/** СПРС × groupCount */
	independent!: number
	/** Консультації × groupCount */
	examPrep!: number
	/**
	 * Заліки/екзамени + перевірка контрольних робіт (Наказ МОН №686, п.11/12/14/16).
	 * Дробове значення (наказ визначає норми в частках години) — не множиться на
	 * subgroupCount, оскільки формула вже враховує groupCount/studentCount напряму.
	 */
	controlAndExam!: number
	/** Керівництво практикою (Наказ МОН №686, п.17/18). Лише для componentType=PRACTICE. */
	practiceSupervision!: number
	/** Керівництво курсовими роботами/проєктами (Наказ МОН №686, п.13). */
	courseWorkSupervision!: number
	/**
	 * Комісія захисту дипломних робіт (Наказ МОН №686, п.20). Персональне керівництво
	 * дипломом (16 год/студента) сюди НЕ входить — рахується окремо, per-student.
	 */
	diplomaCommittee!: number
	/** Перевірка (захист) курсових робіт — 0.33 год/здобувача кожному з двох викладачів. */
	courseWorkDefense!: number
	/** Нормоконтроль дипломних робіт — 1 год/здобувача. */
	normControl!: number
	/** Сума навчального навантаження по компоненту */
	subtotal!: number
}

export class LoadComponentDto {
	componentCode!: string | null
	componentName!: string
	semesterNumber!: number
	groupCount!: number
	/** Загальна кількість студентів по всіх групах */
	studentCount!: number
	hoursPerGroup!: HoursPerGroupDto
	totalHours!: TotalHoursDto
}

export class TeacherLoadSummaryDto {
	/** Навчальне навантаження: лекції + практ/лаб + семінари + СПРС + консультації */
	totalTeachingHours!: number
	/** Ліміт навчального навантаження: 720 × rate (год/рік) */
	teachingHoursLimit!: number
	/** true якщо totalTeachingHours > teachingHoursLimit */
	teachingHoursExceeded!: boolean
	/** Кількість різних дисциплін (для контролю рекомендації ≤ 5 з Наказу №686) */
	disciplineCount!: number
	/**
	 * Інформаційні сигнали (не блокуючі):
	 *   «Перевищено 720 год навантаження» | «Більше 5 дисциплін»
	 */
	warnings!: string[]
}

export class TeacherLoadEntryDto {
	/** null — компоненти без призначеного викладача */
	teacher!: TeacherSummaryDto | null
	summary!: TeacherLoadSummaryDto
	components!: LoadComponentDto[]
}

export class TeacherLoadDto {
	workingCurriculumId!: string
	academicYear!: string
	/** ISO datetime момент генерації */
	generatedAt!: string
	teachers!: TeacherLoadEntryDto[]
}

// ─── My load (для викладача на dashboard) ──────────────────────────────────────

export class MyLoadPlanDto {
	workingCurriculumId!: string
	academicYear!: string
	/** Людська назва плану: "F3 Комп'ютерні науки (2024-2025)" */
	label!: string
	totalTeachingHours!: number
	components!: LoadComponentDto[]
}

export class MyTeacherLoadDto {
	/** null — у користувача немає профілю викладача */
	teacher!: TeacherSummaryDto | null
	academicYear!: string | null
	totalTeachingHours!: number
	teachingHoursLimit!: number
	teachingHoursExceeded!: boolean
	disciplineCount!: number
	/**
	 * Квота керівництва дипломними роботами на рік (`DiplomaSupervisionQuota.maxSupervisions`),
	 * null — квота не встановлена. Доступно лише коли задано `academicYear`.
	 */
	diplomaQuota!: number | null
	/** Планові години керівництва дипломами: quota × 16 (п.20), доки факту менше за план. */
	diplomaHoursPlanned!: number
	/** Фактичні години керівництва дипломами — реальні призначення студентів (після березня). */
	diplomaHoursActual!: number
	/** Години рецензування кваліфікаційних робіт з тарифікації (п.20) — окремо від керівництва. */
	diplomaReviewHours!: number
	plans!: MyLoadPlanDto[]
}

// ─── All-teachers summary (для керівництва) ────────────────────────────────────

export class AllTeachersLoadRowDto {
	teacher!: TeacherSummaryDto
	totalTeachingHours!: number
	teachingHoursLimit!: number
	teachingHoursExceeded!: boolean
	disciplineCount!: number
	/** Кількість робочих планів, у яких задіяний викладач */
	workingCurriculumCount!: number
	/** Квота керівництва дипломними роботами на рік, null — не встановлена. */
	diplomaQuota!: number | null
	/** Планові години керівництва дипломами: quota × 16 (п.20), доки факту менше за план. */
	diplomaHoursPlanned!: number
	/** Фактичні години керівництва дипломами — реальні призначення студентів (після березня). */
	diplomaHoursActual!: number
	/** Години рецензування кваліфікаційних робіт з тарифікації (п.20) — окремо від керівництва. */
	diplomaReviewHours!: number
}

export class AllTeachersLoadDto {
	academicYear!: string
	generatedAt!: string
	/** Відсортовано за спаданням totalTeachingHours */
	rows!: AllTeachersLoadRowDto[]
	/** Скільки освітніх компонентів без призначеного викладача (рік) */
	unassignedComponents!: number
}
