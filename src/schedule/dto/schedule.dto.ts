import {
	ClassroomType,
	EducationForm,
	LessonType,
	ScheduleStatus,
	SubstitutionType,
	WeekParity
} from '@prisma/client'
import {
	ArrayMaxSize,
	ArrayMinSize,
	IsArray,
	IsBoolean,
	IsEnum,
	IsInt,
	IsISO8601,
	IsOptional,
	IsString,
	IsUrl,
	IsUUID,
	Matches,
	Max,
	Min,
	ValidateIf
} from 'class-validator'

import { SEMESTER_OF_YEAR_MESSAGE } from '../schedule.constants'

// ─── Shared refs ──────────────────────────────────────────────────────────────

export class ScheduleTeacherRefDto {
	id!: string
	lastName!: string
	firstName!: string
	middleName!: string | null
	/** Прізвище І.Б. (розраховується на backend) */
	shortName!: string
}

export class ScheduleClassroomRefDto {
	id!: string
	number!: string
	name!: string
}

/** Оперативна заміна/перенесення/скасування заняття на дату (ТЗ §3.8, §7.3). */
export class ScheduleSubstitutionDto {
	id!: string
	entryId!: string
	/** ISO-дата, на яку діє заміна. */
	date!: string
	type!: SubstitutionType
	newDayOfWeek!: number | null
	newSlotNumber!: number | null
	replacementTeacher!: ScheduleTeacherRefDto | null
	replacementClassroom!: ScheduleClassroomRefDto | null
	reason!: string | null
	createdAt!: string
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class ScheduleEntryDto {
	id!: string
	/** 1 = Пн ... 5 = Пт, 6 = Сб (додатковий день із прив'язкою до дат). */
	dayOfWeek!: number
	slotNumber!: number
	weekParity!: WeekParity
	/** Лише субота: перша субота дії, `YYYY-MM-DD`. Для Пн–Пт — null. */
	dateFrom!: string | null
	/** Лише субота: остання субота включно; null — до кінця графіку. */
	dateTo!: string | null
	lessonType!: LessonType
	subgroupNumber!: number | null

	curriculumComponentTermId!: string
	componentCode!: string | null
	subjectName!: string

	teacher!: ScheduleTeacherRefDto | null
	classroom!: ScheduleClassroomRefDto | null

	/** Посилання на онлайн-конференцію (дистанційне/змішане заняття, ТЗ §3.6). */
	onlineUrl!: string | null

	/** Закріплене диспетчером — перегенерація його не чіпає (Фаза 1). */
	isLocked!: boolean

	/** Оперативні заміни/перенесення на конкретні дати (ТЗ §3.8). */
	substitutions!: ScheduleSubstitutionDto[]

	/** Конфлікти (викладач/аудиторія/група/місткість/тип) — тексти для показу. */
	conflicts!: string[]

	/**
	 * Чи є серед конфліктів такий, що блокує публікацію (зайнятий викладач або
	 * аудиторія). Решта конфліктів — лише попередження (Фаза 4).
	 */
	hasBlockingConflict!: boolean

	createdAt!: string
	updatedAt!: string
}

/** Період дії розкладу (з якого по яке число діє тижнева сітка). */
export class SchedulePeriodDto {
	/** Перший день дії, `YYYY-MM-DD`. Його тиждень — перший (непарний). */
	validFrom!: string
	/** Останній день дії включно, `YYYY-MM-DD`. */
	validTo!: string
	/** Скільки календарних тижнів охоплює період. */
	weeks!: number
	/** Тижнів теоретичного навчання за графіком навчального процесу (або типово 16). */
	teachingWeeks!: number
	/** true — задано диспетчером; false — розраховано автоматично. */
	isCustom!: boolean
}

export class ScheduleDto {
	id!: string
	groupId!: string
	groupName!: string
	workingCurriculumId!: string
	academicYear!: string
	/** Семестр навчального року: 1 = осінній, 2 = весняний. */
	semesterNumber!: number
	/** Наскрізний семестр навчання групи (3, 4, 5…). */
	planSemesterNumber!: number
	status!: ScheduleStatus
	generatedAt!: string | null
	/** Зміна навчання групи: 1 = ранкова, 2 = післяобідня (Фаза 6). */
	shift!: number
	/** День виховної години (1=Пн..5=Пт) або null, якщо не призначено (ТЗ §3.5). */
	homeroomDayOfWeek!: number | null
	/**
	 * Коли зроблено знімок для «Скасувати генерацію» (Фаза 2), або null,
	 * якщо відкат недоступний.
	 */
	undoAvailableAt!: string | null
	period!: SchedulePeriodDto
	entries!: ScheduleEntryDto[]
}

/**
 * Конфлікт, що блокує публікацію розкладу (Фаза 4). Повертається у тілі 400,
 * щоб диспетчер бачив саме те заняття, яке заважає.
 */
export class BlockingConflictDto {
	entryId!: string
	dayOfWeek!: number
	slotNumber!: number
	weekParity!: WeekParity
	subjectName!: string
	lessonType!: LessonType
	subgroupNumber!: number | null
	/** 'TEACHER_BUSY' | 'CLASSROOM_BUSY'. */
	kind!: string
	/** Готовий до показу опис із назвою заняття й місцем у сітці. */
	message!: string
}

// ─── Прогрес і пул нерозставлених пар (Фаза 5) ────────────────────────────────

/** Норма vs розставлено для однієї (дисципліна × вид заняття). */
export class ScheduleProgressItemDto {
	curriculumComponentTermId!: string
	componentCode!: string | null
	subjectName!: string
	lessonType!: LessonType
	/** Кількість підгруп (1 = без поділу) — скільки занять створює одне розміщення. */
	subgroupCount!: number
	/** Скільки пар 2-тижневого циклу треба за РНП. */
	requiredPairs!: number
	/** Скільки вже стоїть у сітці (різні клітинки день+слот+парність). */
	placedPairs!: number
	/** requiredPairs − placedPairs, не менше 0. Пул — це позиції з remaining > 0. */
	remainingPairs!: number
	/** Викладач за педнавантаженням — підставляється при перетягуванні. */
	defaultTeacher!: ScheduleTeacherRefDto | null
}

/**
 * Відповідь GET /schedule/progress — індикатор «Заплановано X з Y» і водночас
 * джерело пулу нерозставлених пар (позиції з remainingPairs > 0).
 */
export class ScheduleProgressDto {
	hasWorkingCurriculum!: boolean
	totalRequiredPairs!: number
	totalPlacedPairs!: number
	/** Скільки пар ще без місця в сітці (сума remainingPairs). */
	totalRemainingPairs!: number
	items!: ScheduleProgressItemDto[]
}

/** Чому в клітинку не можна поставити пару. */
export class PlacementBlockerDto {
	/** 'GROUP_BUSY' | 'TEACHER_BUSY' | 'CLASSROOM_BUSY' | 'DAILY_LIMIT'. */
	kind!: string
	message!: string
}

/** Одна клітинка сітки у відповіді про варіанти розміщення. */
export class PlacementOptionDto {
	dayOfWeek!: number
	slotNumber!: number
	available!: boolean
	blockers!: PlacementBlockerDto[]
}

/** Відповідь GET /schedule/placement-options. */
export class PlacementOptionsDto {
	weekParity!: WeekParity
	/** Максимальний номер пари для форми навчання цієї групи. */
	maxSlotNumber!: number
	options!: PlacementOptionDto[]
}

// ─── Денна сітка всіх груп (Фаза 7) ───────────────────────────────────────────

/** Один рядок денної сітки — група з її заняттями цього дня. */
export class DayScheduleGroupDto {
	groupId!: string
	groupName!: string
	scheduleId!: string
	status!: ScheduleStatus
	/** Наскрізний семестр групи в цьому сезоні (3, 4, 5…). */
	planSemesterNumber!: number
	/** Зміна навчання: визначає реальний час пари (Фаза 6). */
	shift!: number
	/** Заняття цього дня, видимі на обраному тижні, з конфліктами. */
	entries!: ScheduleEntryDto[]
}

/** Відповідь GET /schedule/day — рядки-групи × колонки-пари. */
export class DayScheduleDto {
	academicYear!: string
	/** Позиція семестру в навчальному році: 1 = осінній, 2 = весняний. */
	term!: number
	dayOfWeek!: number
	weekParity!: WeekParity
	/** Скільки колонок-пар малювати. */
	maxSlotNumber!: number
	/** Чи є в сітці групи різних змін — тоді єдиний час колонки показувати не можна. */
	mixedShifts!: boolean
	groups!: DayScheduleGroupDto[]
}

// ─── Масове очищення розкладу (Фаза 7) ────────────────────────────────────────

export enum ClearScheduleMode {
	/** Видалити всі заняття групи, зокрема закріплені. */
	ALL = 'ALL',
	/** Видалити лише незакріплені — тобто те, що поставив генератор. */
	KEEP_LOCKED = 'KEEP_LOCKED'
}

export class ClearScheduleDto {
	@IsEnum(ClearScheduleMode)
	mode!: ClearScheduleMode
}

/** Тиждень-джерело копіювання: ODD — непарний (чисельник), EVEN — парний (знаменник). */
export enum CopyWeekSource {
	ODD = 'ODD',
	EVEN = 'EVEN'
}

/** POST /schedule/:id/copy-week — протилежний тиждень стає копією обраного. */
export class CopyWeekDto {
	@IsEnum(CopyWeekSource)
	from!: CopyWeekSource
}

export class CopyWeekResultDto {
	schedule!: ScheduleDto
	/** Скільки занять скопійовано в протилежний тиждень. */
	copiedCount!: number
	/** Скільки занять протилежного тижня замінено (видалено перед копіюванням). */
	replacedCount!: number
}

export class ClearScheduleResultDto {
	schedule!: ScheduleDto
	/** Скільки занять видалено. */
	deletedCount!: number
	/** Скільки закріплених залишилося недоторканими. */
	keptLockedCount!: number
}

/** Відповідь POST /schedule/:id/undo-generation. */
export class UndoGenerationResultDto {
	schedule!: ScheduleDto
	/** Скільки занять фактично відновлено зі знімка. */
	restoredEntries!: number
	/** Що довелося пропустити або знеструмити (порожньо = відкат чистий). */
	warnings!: string[]
}

/** Відповідь GET /schedule — schedule може бути null, якщо ще не створено / нема РНП. */
export class ScheduleResponseDto {
	hasWorkingCurriculum!: boolean
	workingCurriculumId!: string | null
	schedule!: ScheduleDto | null
	warnings!: string[]
}

/** Відповідь POST /schedule/generate. */
export class GenerateScheduleResultDto {
	schedule!: ScheduleDto
	warnings!: string[]
}

/** Результат генерації для однієї групи в межах масової генерації. */
export class GenerateAllGroupResultDto {
	groupId!: string
	groupName!: string
	/** Наскрізний семестр групи, що згенеровано для цього періоду (0 — немає). */
	planSemesterNumber!: number
	entries!: number
	warnings!: string[]
}

/** Відповідь POST /schedule/generate-all (масова генерація всім групам). */
export class GenerateAllResultDto {
	academicYear!: string
	/** Семестр навчального року: 1 = осінній, 2 = весняний. */
	term!: number
	/** Скільки груп опрацьовано. */
	groupsProcessed!: number
	/** Сумарно створено занять по всіх групах. */
	totalEntries!: number
	results!: GenerateAllGroupResultDto[]
}

/** Тіло POST /schedule/publish-many — масове затвердження розкладів. */
export class PublishManySchedulesDto {
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(200)
	@IsUUID('4', { each: true })
	scheduleIds!: string[]
}

/** Розклад, який не вдалося затвердити під час масової публікації. */
export class PublishManySkippedDto {
	scheduleId!: string
	groupName!: string
	/** Блокуючі конфлікти (зайнятий викладач / аудиторія). */
	blockingConflicts!: BlockingConflictDto[]
}

/** Тіло POST /schedule/auto-assign-rooms. */
export class AutoAssignRoomsDto {
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(200)
	@IsUUID('4', { each: true })
	scheduleIds!: string[]
}

/** Одна автоматична заміна аудиторії. */
export class RoomReassignmentDto {
	entryId!: string
	groupName!: string
	subjectName!: string
	dayOfWeek!: number
	slotNumber!: number
	fromRoom!: string
	/** null — вільної аудиторії не знайшлося. */
	toRoom!: string | null
	/** Пара отримала кабінет, завідувач якого — її викладач. */
	ownRoom!: boolean
}

/** Відповідь POST /schedule/auto-assign-rooms. */
export class AutoAssignRoomsResultDto {
	/** Скільки занять отримали нову аудиторію. */
	reassigned!: number
	/** Скільки з них — у кабінет свого викладача-завідувача. */
	ownRoom!: number
	/** Скільки конфліктів лишилось без вільної аудиторії. */
	unresolved!: number
	changes!: RoomReassignmentDto[]
}

/** Відповідь POST /schedule/publish-many. */
export class PublishManyResultDto {
	/** Скільки розкладів переведено в PUBLISHED цим запитом. */
	published!: number
	/** Скільки вже були опубліковані — їх не чіпали. */
	alreadyPublished!: number
	/** Розклади з блокуючими конфліктами — лишились чернетками. */
	skipped!: PublishManySkippedDto[]
}

/** Група в селекторі розкладу + прапор наявності РНП на рік. */
export class EligibleGroupDto {
	groupId!: string
	groupName!: string
	hasWorkingCurriculum!: boolean
	workingCurriculumId!: string | null
	/** Семестри робочого плану на цей рік (для селектора семестру). */
	planSemesterNumbers!: number[]
	/** Зміна навчання групи: 1 = ранкова, 2 = післяобідня (Фаза 6). */
	shift!: number
	/** Форма навчання плану групи; заочній розклад складають на період сесії. */
	educationForm!: EducationForm
	/**
	 * Курс (паралель) групи: з ЄДЕБО (`Student.courseId`), за відсутності —
	 * розібраний із назви групи. null = визначити не вдалося.
	 */
	course!: number | null
}

/** Доступний для додавання вид заняття (з дефолтним викладачем із навантаження). */
export class AvailableLessonOptionDto {
	lessonType!: LessonType
	defaultTeacher!: ScheduleTeacherRefDto | null
}

/** Дисципліна РНП, доступна для ручного додавання в розклад. */
export class AvailableSubjectDto {
	curriculumComponentTermId!: string
	componentCode!: string | null
	componentName!: string
	/** Наскрізний семестр навчання (3, 4, 5…). */
	planSemesterNumber!: number
	subgroupCount!: number
	lessonOptions!: AvailableLessonOptionDto[]
}

// ─── Request DTOs ─────────────────────────────────────────────────────────────

export class GenerateScheduleDto {
	@IsUUID('4', { message: 'groupId має бути валідним UUID.' })
	groupId!: string

	@IsString()
	academicYear!: string

	/** Семестр навчального року: 1 = осінній, 2 = весняний (не наскрізний номер). */
	@IsInt()
	@Min(1, { message: SEMESTER_OF_YEAR_MESSAGE })
	@Max(2, { message: SEMESTER_OF_YEAR_MESSAGE })
	semesterNumber!: number
}

/**
 * Масова генерація розкладу. Без фільтрів — усім групам із РНП на цей
 * рік+семестр; інакше — лише обраному набору (Фаза 3).
 */
export class GenerateAllSchedulesDto {
	@IsString()
	academicYear!: string

	/** Позиція семестру в навчальному році: 1 = осінній, 2 = весняний. */
	@IsInt()
	@Min(1)
	@Max(2)
	semesterNumber!: number

	/** Явний список груп. Не можна поєднувати з `courses`. */
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(200)
	@IsUUID('4', { each: true })
	groupIds?: string[]

	/** Курси (паралелі), групи яких треба згенерувати. Не можна поєднувати з `groupIds`. */
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(10)
	@IsInt({ each: true })
	@Min(1, { each: true })
	@Max(6, { each: true })
	courses?: number[]
}

export class CreateScheduleEntryDto {
	@IsUUID('4')
	groupId!: string

	@IsString()
	academicYear!: string

	/** Семестр навчального року: 1 = осінній, 2 = весняний (не наскрізний номер). */
	@IsInt()
	@Min(1, { message: SEMESTER_OF_YEAR_MESSAGE })
	@Max(2, { message: SEMESTER_OF_YEAR_MESSAGE })
	semesterNumber!: number

	@IsInt()
	@Min(1)
	@Max(6)
	dayOfWeek!: number

	/** Sanity-межа; реальний ліміт за формою навчання перевіряє ScheduleService. */
	@IsInt()
	@Min(1)
	@Max(8)
	slotNumber!: number

	/**
	 * Лише для суботи (dayOfWeek = 6): перша субота дії, `YYYY-MM-DD`.
	 * Для Пн–Пт ігнорується.
	 */
	@IsOptional()
	@ValidateIf((o: { dateFrom?: string | null }) => o.dateFrom !== null)
	@Matches(/^\d{4}-\d{2}-\d{2}$/, {
		message: 'dateFrom має бути у форматі YYYY-MM-DD'
	})
	dateFrom?: string | null

	/** Остання субота включно; null — «до кінця графіку» (періоду розкладу). */
	@IsOptional()
	@ValidateIf((o: { dateTo?: string | null }) => o.dateTo !== null)
	@Matches(/^\d{4}-\d{2}-\d{2}$/, {
		message: 'dateTo має бути у форматі YYYY-MM-DD'
	})
	dateTo?: string | null

	@IsEnum(WeekParity)
	weekParity!: WeekParity

	@IsEnum(LessonType)
	lessonType!: LessonType

	/** Sanity-межа; реальний ліміт поділу перевіряє ScheduleService. */
	@IsOptional()
	@ValidateIf((o: CreateScheduleEntryDto) => o.subgroupNumber !== null)
	@IsInt()
	@Min(1)
	@Max(10)
	subgroupNumber?: number | null

	@IsUUID('4')
	curriculumComponentTermId!: string

	@IsOptional()
	@ValidateIf((o: CreateScheduleEntryDto) => o.teacherId !== null)
	@IsUUID('4')
	teacherId?: string | null

	@IsOptional()
	@ValidateIf((o: CreateScheduleEntryDto) => o.classroomId !== null)
	@IsUUID('4')
	classroomId?: string | null

	@IsOptional()
	@ValidateIf(
		(o: CreateScheduleEntryDto) => o.onlineUrl != null && o.onlineUrl !== ''
	)
	@IsUrl(
		{ require_tld: false },
		{ message: 'onlineUrl має бути валідним посиланням.' }
	)
	onlineUrl?: string | null
}

export class SwapScheduleEntriesDto {
	@IsUUID('4')
	entryAId!: string

	@IsUUID('4')
	entryBId!: string
}

export class UpdateScheduleEntryDto {
	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(6)
	dayOfWeek?: number

	/** Sanity-межа; реальний ліміт за формою навчання перевіряє ScheduleService. */
	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(8)
	slotNumber?: number

	/**
	 * Лише для суботи (dayOfWeek = 6): перша субота дії, `YYYY-MM-DD`.
	 * Для Пн–Пт ігнорується.
	 */
	@IsOptional()
	@ValidateIf((o: { dateFrom?: string | null }) => o.dateFrom !== null)
	@Matches(/^\d{4}-\d{2}-\d{2}$/, {
		message: 'dateFrom має бути у форматі YYYY-MM-DD'
	})
	dateFrom?: string | null

	/** Остання субота включно; null — «до кінця графіку» (періоду розкладу). */
	@IsOptional()
	@ValidateIf((o: { dateTo?: string | null }) => o.dateTo !== null)
	@Matches(/^\d{4}-\d{2}-\d{2}$/, {
		message: 'dateTo має бути у форматі YYYY-MM-DD'
	})
	dateTo?: string | null

	@IsOptional()
	@IsEnum(WeekParity)
	weekParity?: WeekParity

	@IsOptional()
	@IsEnum(LessonType)
	lessonType?: LessonType

	/** Sanity-межа; реальний ліміт поділу перевіряє ScheduleService. */
	@IsOptional()
	@ValidateIf((o: UpdateScheduleEntryDto) => o.subgroupNumber !== null)
	@IsInt()
	@Min(1)
	@Max(10)
	subgroupNumber?: number | null

	@IsOptional()
	@ValidateIf((o: UpdateScheduleEntryDto) => o.teacherId !== null)
	@IsUUID('4')
	teacherId?: string | null

	@IsOptional()
	@ValidateIf((o: UpdateScheduleEntryDto) => o.classroomId !== null)
	@IsUUID('4')
	classroomId?: string | null

	@IsOptional()
	@ValidateIf(
		(o: UpdateScheduleEntryDto) => o.onlineUrl != null && o.onlineUrl !== ''
	)
	@IsUrl(
		{ require_tld: false },
		{ message: 'onlineUrl має бути валідним посиланням.' }
	)
	onlineUrl?: string | null
}

// ─── Settings (ТЗ §3.4 — Адміністратор системи) ───────────────────────────────

export class ScheduleSettingsDto {
	maxPairsFullTime!: number
	maxPairsPartTime!: number | null
	homeroomCountsToLimit!: boolean
}

export class UpdateScheduleSettingsDto {
	@IsOptional()
	@IsInt()
	@Min(1)
	@Max(8)
	maxPairsFullTime?: number

	@IsOptional()
	@ValidateIf((o: UpdateScheduleSettingsDto) => o.maxPairsPartTime !== null)
	@IsInt()
	@Min(1)
	@Max(12)
	maxPairsPartTime?: number | null

	@IsOptional()
	@IsBoolean()
	homeroomCountsToLimit?: boolean
}

// ─── Homeroom (ТЗ §3.5) ───────────────────────────────────────────────────────

export class SetHomeroomDto {
	@IsUUID('4')
	groupId!: string

	@IsString()
	academicYear!: string

	/** Семестр навчального року: 1 = осінній, 2 = весняний (не наскрізний номер). */
	@IsInt()
	@Min(1, { message: SEMESTER_OF_YEAR_MESSAGE })
	@Max(2, { message: SEMESTER_OF_YEAR_MESSAGE })
	semesterNumber!: number

	/** День тижня (1=Пн..5=Пт) або null, щоб прибрати виховну годину. */
	@ValidateIf((o: SetHomeroomDto) => o.dayOfWeek !== null)
	@IsInt()
	@Min(1)
	@Max(5)
	dayOfWeek!: number | null
}

// ─── Період дії ───────────────────────────────────────────────────────────────

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

export class SetSchedulePeriodDto {
	@IsUUID('4')
	groupId!: string

	@IsString()
	academicYear!: string

	/** Семестр навчального року: 1 = осінній, 2 = весняний (не наскрізний номер). */
	@IsInt()
	@Min(1, { message: SEMESTER_OF_YEAR_MESSAGE })
	@Max(2, { message: SEMESTER_OF_YEAR_MESSAGE })
	semesterNumber!: number

	/** `YYYY-MM-DD`; null разом із validTo — повернути типовий період. */
	@ValidateIf((o: SetSchedulePeriodDto) => o.validFrom !== null)
	@Matches(DATE_ONLY, { message: 'validFrom має бути у форматі YYYY-MM-DD' })
	validFrom!: string | null

	/** `YYYY-MM-DD` включно; null разом із validFrom — типовий період. */
	@ValidateIf((o: SetSchedulePeriodDto) => o.validTo !== null)
	@Matches(DATE_ONLY, { message: 'validTo має бути у форматі YYYY-MM-DD' })
	validTo!: string | null
}

// ─── Copy + mass operations (ТЗ §3.8) ─────────────────────────────────────────

export class CopyScheduleDto {
	/** Джерело: розклад, який копіюємо як шаблон. */
	@IsUUID('4')
	fromScheduleId!: string

	/** Призначення (група × рік × семестр). */
	@IsUUID('4')
	toGroupId!: string

	@IsString()
	toAcademicYear!: string

	/** Семестр навчального року: 1 = осінній, 2 = весняний. */
	@IsInt()
	@Min(1, { message: SEMESTER_OF_YEAR_MESSAGE })
	@Max(2, { message: SEMESTER_OF_YEAR_MESSAGE })
	toSemesterNumber!: number

	/** Перезаписати існуючі заняття призначення (інакше — помилка, якщо не порожній). */
	@IsOptional()
	@IsBoolean()
	overwrite?: boolean
}

/**
 * Закріпити/зняти закріплення занять (Фаза 1). Один запис = масив із одного id.
 * Усі заняття мають належати одному розкладу.
 */
export class SetEntryLockDto {
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(500)
	@IsUUID('4', { each: true })
	entryIds!: string[]

	@IsBoolean()
	isLocked!: boolean
}

/** Масова заміна викладача/аудиторії для набору занять (ТЗ §3.8). */
export class MassReplaceDto {
	@IsArray()
	@IsUUID('4', { each: true })
	entryIds!: string[]

	@IsOptional()
	@ValidateIf((o: MassReplaceDto) => o.teacherId !== undefined)
	@IsUUID('4')
	teacherId?: string | null

	@IsOptional()
	@ValidateIf((o: MassReplaceDto) => o.classroomId !== undefined)
	@IsUUID('4')
	classroomId?: string | null
}

// ─── Substitutions (ТЗ §3.8, §7.3) ────────────────────────────────────────────

export class CreateSubstitutionDto {
	@IsUUID('4')
	entryId!: string

	@IsISO8601()
	date!: string

	@IsEnum(SubstitutionType)
	type!: SubstitutionType

	@IsOptional()
	@ValidateIf((o: CreateSubstitutionDto) => o.newDayOfWeek != null)
	@IsInt()
	@Min(1)
	@Max(5)
	newDayOfWeek?: number | null

	@IsOptional()
	@ValidateIf((o: CreateSubstitutionDto) => o.newSlotNumber != null)
	@IsInt()
	@Min(1)
	@Max(8)
	newSlotNumber?: number | null

	@IsOptional()
	@ValidateIf((o: CreateSubstitutionDto) => o.replacementTeacherId != null)
	@IsUUID('4')
	replacementTeacherId?: string | null

	@IsOptional()
	@ValidateIf((o: CreateSubstitutionDto) => o.replacementClassroomId != null)
	@IsUUID('4')
	replacementClassroomId?: string | null

	@IsOptional()
	@IsString()
	reason?: string | null
}

// ─── Teacher / classroom views (ТЗ §3.10) ─────────────────────────────────────

/** Один запис у перегляді розкладу викладача/аудиторії (з прив'язкою до групи). */
export class CrossScheduleEntryDto extends ScheduleEntryDto {
	groupId!: string
	groupName!: string
}

export class ClassroomRefWithMetaDto {
	id!: string
	number!: string
	name!: string
	capacity!: number | null
	type!: ClassroomType | null
}
