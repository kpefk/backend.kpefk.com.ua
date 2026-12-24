/**
 * Поля форми, які мають бути заповнені в кожному документі.
 * Один перелік — і для лінійок у вбудованому шаблоні, і для перевірки
 * готовності, щоб попередження збігалося з тим, що справді надрукується.
 */
export type DiplomaDocument = 'diploma' | 'addendum'

export interface RequiredField {
	/** Ключ у даних `DiplomaGeneratorService.buildData()`. */
	readonly key: string
	readonly label: string
	readonly docs: readonly DiplomaDocument[]
	/** Звідки береться значення — що зробити, щоб поле заповнилось. */
	readonly hint: string
}

const BOTH = ['diploma', 'addendum'] as const
const DIPLOMA = ['diploma'] as const
const ADDENDUM = ['addendum'] as const

const XML = 'Заповнюється із замовлення документів ЄДЕБО (XML)'
const PROGRAMS = 'Синхронізуйте освітні програми з ЄДЕБО'
const PROGRAM_TEXTS = 'Внесіть один раз у розділі «Освітні програми»'

const field = (
	key: string,
	label: string,
	docs: readonly DiplomaDocument[],
	hint: string
): RequiredField => ({ key, label, docs, hint })

export const REQUIRED_FIELDS: readonly RequiredField[] = [
	field('lastNameUk', 'Прізвище', BOTH, XML),
	field('firstNameUk', "Власне ім'я", BOTH, XML),
	field('lastNameEn', 'Прізвище англійською', BOTH, XML),
	field('firstNameEn', "Ім'я англійською", BOTH, XML),
	field('birthday', 'Дата народження', ADDENDUM, XML),
	field('documentSeries', 'Серія диплома', BOTH, XML),
	field('documentNumber', 'Номер диплома', BOTH, XML),
	field('supplementId', 'Реєстраційний номер додатка', ADDENDUM, XML),
	field('graduateYear', 'Рік закінчення', DIPLOMA, XML),
	field('issueDateUk', 'Дата видачі', BOTH, XML),
	field('issueDateEn', 'Дата видачі англійською', DIPLOMA, XML),
	field('universityNameUk', 'Назва закладу', BOTH, XML),
	field('universityNameEn', 'Назва закладу англійською', BOTH, XML),
	field('specialityFullUk', 'Спеціальність', BOTH, XML),
	field('specialityFullEn', 'Спеціальність англійською', BOTH, XML),
	field('studyProgramNameUk', 'Освітньо-професійна програма', BOTH, XML),
	field('studyProgramNameEn', 'Назва ОПП англійською', BOTH, XML),
	field('educationFormName', 'Форма здобуття освіти', ADDENDUM, XML),
	field(
		'educationFormNameEn',
		'Форма здобуття освіти англійською',
		ADDENDUM,
		XML
	),
	field('bossPost', 'Посада керівника', BOTH, XML),
	field('bossPostEn', 'Посада керівника англійською', BOTH, XML),
	field('bossFio', "Ім'я та прізвище керівника", BOTH, XML),
	field('bossFioEn', "Ім'я та прізвище керівника англійською", BOTH, XML),
	field(
		'personId',
		'Код картки фізичної особи (п. 1.4)',
		ADDENDUM,
		'Здобувача не знайдено: синхронізуйте студентів з ЄДЕБО'
	),
	field(
		'programLengthUk',
		'Кредити й тривалість програми (п. 3.2)',
		ADDENDUM,
		"Прив'яжіть навчальний план до групи"
	),
	field(
		'admissionRequirementsUk',
		'Вимоги для вступу (п. 3.3)',
		ADDENDUM,
		"Прив'яжіть навчальний план до групи"
	),
	field(
		'learningOutcomesUk',
		'Програмні результати навчання (п. 4.2)',
		ADDENDUM,
		PROGRAM_TEXTS
	),
	field(
		'learningOutcomesEn',
		'Програмні результати навчання англійською (п. 4.2)',
		ADDENDUM,
		PROGRAM_TEXTS
	),
	field(
		'contactsUk',
		'Контакти закладу (п. 6.2.1)',
		ADDENDUM,
		'Синхронізуйте інформацію про заклад з ЄДЕБО'
	),
	field(
		'entryDocumentUk',
		'Документ — підстава для вступу (п. 6.2.2)',
		ADDENDUM,
		'Натисніть «Заповнити автоматично» або перевірте документи особи в ЄДЕБО'
	),
	field(
		'entryDocumentEn',
		'Документ — підстава для вступу англійською (п. 6.2.2)',
		ADDENDUM,
		'Тип документа не розпізнано — допишіть у додаток'
	),
	field('accreditationText', 'Акредитація ОПП (п. 6.2.3)', ADDENDUM, PROGRAMS)
]

const BLANK = '____________'

/**
 * Порожні обов'язкові поля друкуються лінійкою, а не зникають: пропуск має
 * бути видно ще до друку на бланку.
 */
export function withBlanks(
	data: Record<string, unknown>,
	doc: DiplomaDocument
): Record<string, unknown> {
	const result = { ...data }
	for (const { key, docs } of REQUIRED_FIELDS) {
		if (docs.includes(doc) && !data[key]) result[key] = BLANK
	}
	if (!data.bossInitialsSurname) result.bossInitialsSurname = BLANK
	if (!data.issueDate) result.issueDate = BLANK
	if (data.hasOccupations && !data.occupationsEn) {
		result.occupationsEn = BLANK
	}
	return result
}

/** Багаторядкові поля, які у шаблоні можна вивести абзацами: `{#…List}{.}{/…}`. */
const LIST_FIELDS = [
	'learningOutcomesUk',
	'learningOutcomesEn',
	'occupationsUk',
	'occupationsEn'
] as const

/** Додає до даних списки рядків: `occupationsUk` → `occupationsUkList`. */
export function withLists(
	data: Record<string, unknown>
): Record<string, unknown> {
	const result = { ...data }
	for (const key of LIST_FIELDS) {
		const value = data[key]
		result[`${key}List`] =
			typeof value === 'string'
				? value
						.split('\n')
						.map(line => line.trim())
						.filter(Boolean)
				: []
	}
	return result
}
