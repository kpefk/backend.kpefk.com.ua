// Структуровані типи для імпорту тарифікаційного списку (.xlsx) —
// зіставлення «викладач → освітній компонент/група» з уже існуючими
// (автоматично згенерованими за нормами) DRAFT subject assignments.
// Самі години НЕ імпортуються — система рахує їх сама (Наказ МОН №686),
// Excel є лише джерелом «хто яку дисципліну/групу веде».

/** Один рядок тарифікаційного списку після парсингу .xlsx. */
export interface ParsedTariffRow {
	/** Номер рядка в аркуші (1-based) — для діагностики і трасування в commit. */
	sourceRow: number
	/** Сирий текст ПІБ з мерджу (може містити посаду/звання в дужках). */
	rawTeacherName: string
	lastName: string | null
	firstName: string | null
	middleName: string | null
	/** Назва ОК як у колонці «ОК» (обрізані пробіли). */
	subjectName: string
	/** Нормалізовані токени груп (без лапок/дефісів), напр. ["271","272"]. */
	groupTokens: string[]
	/** «Денна» | «Заочна» | null — для дизамбігуації груп з однаковим кодом. */
	studyForm: string | null
	/**
	 * Години з тарифікації. У систему не імпортуються (система рахує їх сама) —
	 * лише показують, яку частину дисципліни веде викладач: «Аудиторні» —
	 * лекції потоку, «Практичні»/«Лабораторні» — заняття в групах.
	 */
	hours: TariffRowHours
}

export interface TariffRowHours {
	auditory: number
	practical: number
	lab: number
	/** «КР (консультації)» — керівництво курсовою (3 год/здобувача). */
	courseWorkConsultation: number
	/** «КР (перевірка)» — перевірка КР (0.33 год/здобувача, двом викладачам). */
	courseWorkCheck: number
	total: number
}

/** Результат парсингу аркуша «Тарифікаційний список». */
export interface ParsedTariffSheet {
	/** Навчальний рік, витягнутий із заголовка аркуша (напр. "2026-2027"), якщо вдалось. */
	academicYear: string | null
	rows: ParsedTariffRow[]
	warnings: string[]
}

/** Статус зіставлення одного рядка Excel з існуючими subject assignments. */
export type TariffMatchStatus =
	| 'MATCHED' // знайдено записи, усі вільні — будуть заповнені
	| 'ALREADY_ASSIGNED' // усі знайдені записи вже мають цього викладача
	| 'CONFLICT' // частина записів має ІНШОГО викладача — потрібне явне підтвердження
	| 'SUBGROUPS' // кілька викладачів однієї дисципліни — розкладено по підгрупах / групах
	| 'SHARED' // кілька викладачів, яких не вдалося розкласти (понад 4 підгрупи, наказ)
	| 'SECONDARY' // викладач веде лише частину (курсові, консультації) — основний інший
	| 'AMBIGUOUS' // назва однаково підходить до кількох різних дисциплін — потрібен ручний вибір
	| 'TEACHER_NOT_FOUND' // ПІБ не знайдено серед викладачів
	| 'VACANT' // «Години, які не розписані» — вакансія, викладача немає
	| 'GROUP_NOT_FOUND' // жоден токен групи не розпізнано
	| 'NO_WORKING_CURRICULUM' // групи є, але для них немає РНП на цей навчальний рік
	| 'NON_CURRICULUM' // позапланове навантаження (нормоконтроль тощо) — не з РНП
	| 'DIPLOMA_SUPERVISION' // керівництво кваліфікаційною роботою → квота керівника
	| 'DIPLOMA_REVIEW' // рецензування кваліфікаційних робіт → години рецензування
	| 'DIPLOMA_COMMITTEE' // кваліфікаційна комісія — години система рахує сама з РНП
	| 'DIPLOMA_CONSULTATION' // консультації з частини ДП — частина спільного пулу 16 год
	| 'UNMATCHED' // у РНП груп немає дисципліни з такою назвою

export const TARIFF_MATCH_STATUSES: readonly TariffMatchStatus[] = [
	'MATCHED',
	'ALREADY_ASSIGNED',
	'CONFLICT',
	'SUBGROUPS',
	'SHARED',
	'SECONDARY',
	'AMBIGUOUS',
	'TEACHER_NOT_FOUND',
	'VACANT',
	'GROUP_NOT_FOUND',
	'NO_WORKING_CURRICULUM',
	'NON_CURRICULUM',
	'DIPLOMA_SUPERVISION',
	'DIPLOMA_REVIEW',
	'DIPLOMA_COMMITTEE',
	'DIPLOMA_CONSULTATION',
	'UNMATCHED'
]

/** Вид дипломного рядка тарифікації (Наказ МОН №686, п.20). */
export type TariffDiplomaKind =
	| 'SUPERVISION'
	| 'GENERAL_SUPERVISION'
	| 'REVIEW'
	| 'COMMITTEE'
	| 'CONSULTATION'

/** Співвідношення значення з тарифікації зі збереженим у системі. */
export type TariffDiplomaChange = 'NEW' | 'SAME' | 'DIFFERENT'

/**
 * Дипломне навантаження викладача з тарифікації, зведене по всіх його рядках.
 * Застосовується в commit: квота керівництва й години рецензування.
 */
export interface TariffDiplomaPlan {
	teacherId: string
	teacherName: string
	sourceRows: number[]
	supervision: {
		/** Години рядків «Керівник кваліфікаційної роботи». */
		hours: number
		/** «Загальне керівництво ДП» (1 год/здобувача). */
		generalHours: number
		/** Консультування ДП (напр. економічна частина, 2 год/здобувача). */
		consultationHours: number
		/** Планові години в річне навантаження: керівництво + загальне + консультування. */
		plannedHours: number
		currentPlannedHours: number | null
		/** ceil(години керівника / 16): «до 16 год на студента» (п.20); 0 — лише консультант. */
		proposedQuota: number
		currentQuota: number | null
		/** Скільки студентів уже призначено цьому викладачеві керівником. */
		assignedCount: number
		change: TariffDiplomaChange
	} | null
	review: {
		hours: number
		currentHours: number | null
		change: TariffDiplomaChange
	} | null
	/** Лише довідково: години комісії система рахує сама з РНП. */
	committeeHours: number
	/** Консультування ДП — входить у supervision.plannedHours. */
	consultationHours: number
	warnings: string[]
}

/**
 * Роль викладача в дисципліні за годинами тарифікації: «Аудиторні» — веде
 * дисципліну (лекції потоку); лише «Практичні»/«Лабораторні» — веде практичні
 * заняття при іншому лекторові; інше (курсові, консультації) — допоміжна.
 */
export type TariffTeacherRole = 'MAIN' | 'PRACTICE' | 'MINOR'

/** Види занять, які імпорт може передати іншому викладачу в межах потоку. */
export type TariffOverrideLessonType = 'PRACTICE' | 'LAB'

/** Призначення викладача на практичні/лабораторні заняття потокового запису. */
export interface TariffLessonOverride {
	assignmentId: string
	lessonTypes: TariffOverrideLessonType[]
}

/** Один кандидат subject assignment для рядка Excel. */
export interface TariffCandidate {
	assignmentId: string
	workingCurriculumId: string
	/** Назва дисципліни з урахуванням перейменування в РНП. */
	componentName: string
	semesterNumber: number
	/** null = потоковий subject (лекції на весь потік груп). */
	groupName: string | null
	currentTeacherId: string | null
	currentTeacherName: string | null
	/** CONFIRMED-записи (підписаний наказ) імпорт не змінює. */
	isConfirmed: boolean
}

/** Рядок попереднього перегляду імпорту (з результатом зіставлення). */
export interface TariffPreviewRow extends ParsedTariffRow {
	status: TariffMatchStatus
	role: TariffTeacherRole
	matchedTeacherId: string | null
	matchedTeacherName: string | null
	candidates: TariffCandidate[]
	/**
	 * Кандидати, які імпорт пропонує призначити автоматично (підмножина
	 * candidates). Для AMBIGUOUS — порожньо: вибір за користувачем.
	 */
	selectedAssignmentIds: string[]
	/** Практичні/лабораторні в потоці, які отримає цей викладач (лекції веде інший). */
	lessonOverrides: TariffLessonOverride[]
	/** Розкладки по підгрупах/групах, у яких бере участь рядок (id з preview.splits). */
	splitIds: string[]
	/** Пояснення для людини (часткове зіставлення груп, співвиконавці тощо). */
	notes: string[]
}

/** Викладач у розкладці: порядок у масиві = номер підгрупи (1, 2, …). */
export interface TariffSplitTeacher {
	teacherId: string
	teacherName: string
	sourceRow: number
}

export interface TariffSplitGroup {
	groupId: string
	groupName: string
	teachers: TariffSplitTeacher[]
}

/**
 * Розкладка однієї ОК-семестру РНП між кількома викладачами з тарифікації.
 *
 * Однакові групи в усіх викладачів → підгрупи потоку (subgroupCount = к-сть
 * викладачів). Різні групи → практичні/лабораторні «по групах», у кожній групі
 * свої викладачі (за потреби — підгрупи). Застосовується через зміну режиму
 * розподілу в РНП і перегенерацію DRAFT-навантаження.
 */
export interface TariffSplitPlan {
	id: string
	workingCurriculumId: string
	componentTermId: string
	componentName: string
	semesterNumber: number
	practicePerGroup: boolean
	subgroupCount: number
	/** Чи змінюється РНП (режим/підгрупи) — тоді навантаження РНП перегенерується. */
	changesWorkingCurriculum: boolean
	/** Розкладка вже діє в системі (повторний імпорт) — застосовувати не потрібно. */
	isApplied: boolean
	/** Викладач решти занять потоку (лекції, СПРС) у режимі «по групах». */
	streamTeacher: TariffSplitTeacher | null
	/**
	 * Потік без практичних, де кожну групу веде свій викладач (Основи
	 * правознавства: 274 — Ковальчук, 275 — Кривош): потік ділиться на частини за
	 * групами, i-ту частину (підгрупу) веде i-й викладач — кожен з повними годинами.
	 */
	streamByGroup: TariffSplitTeacher[] | null
	groups: TariffSplitGroup[]
}

export interface TariffImportSummary {
	total: number
	byStatus: Record<TariffMatchStatus, number>
}
