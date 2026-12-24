import { normalizeName } from './diploma-plan-components'

/**
 * Англійські назви освітніх компонентів, усталені в додатках коледжу. Запасне
 * джерело: назва, внесена в системі, завжди має перевагу.
 */
const COLLEGE_NAMES: readonly (readonly [uk: string, en: string])[] = [
	['Історія державності і культура', 'History of statehood and culture'],
	[
		'Українська мова за професійним спрямуванням',
		'Ukrainian for special purposes'
	],
	[
		'Іноземна мова за професійним спрямуванням',
		'Foreign language for special purposes'
	],
	['Інформатика', 'Computer science'],
	['Основи екології', 'Basics of ecology'],
	['Економічна теорія', 'Economic theory'],
	['Основи правознавства', 'Basics of law science'],
	['Фізичне виховання', 'Physical education'],
	['Громадянська освіта', 'Civil education'],
	['Вища математика', 'Higher mathematics'],
	['Інформаційні системи в менеджменті', 'Information systems in management'],
	['Менеджмент', 'Management'],
	['Організація виробництва', 'Organization of production'],
	['Операційний менеджмент', 'Operation management'],
	['Економічний аналіз', 'Economic analysis'],
	['Маркетинг', 'Marketing'],
	['Економіка підприємства', 'Business economics'],
	['Діловодство', 'Document management'],
	[
		'Підприємництво і бізнес-культура',
		'Entrepreneurship and business culture'
	],
	[
		'Охорона праці і безпека життєдіяльності',
		'Labor protection and life safety'
	],
	['Менеджмент персоналу', 'Personnel management'],
	['Комерційне право', 'Commercial law'],
	['Інноваційний менеджмент', 'Innovation management'],
	[
		'Бухгалтерський і управлінський облік',
		'Accounting and management accounting'
	],
	['Статистика', 'Statistics'],
	['Економіка праці', 'Labor economics'],
	['Фінансовий менеджмент', 'Financial management'],
	[
		'Основи психології та етика ділового спілкування',
		'Basics of psychology and ethics of business communication'
	],
	[
		'Розміщення продуктивних сил і регіональна економіка',
		'Location of productive forces and regional economy'
	],
	['Технологічна практика', 'Technological practice'],
	['Переддипломна практика', 'Pre-diploma practice'],
	['Кваліфікаційний іспит', 'Qualifying examination']
]

const BY_NAME = new Map(
	COLLEGE_NAMES.map(([uk, en]) => [normalizeName(uk), en])
)

/** Рядок, який система створює для курсової: «Курсова робота з дисципліни «X»». */
const COURSE_WORK = /^курсов(а робота|ий про[єе]кт) з дисципліни «(.+)»$/i

/**
 * Англійська назва компонента: внесений переклад → усталена назва коледжу →
 * для курсових — за назвою дисципліни. null = перекладу немає.
 */
export function componentNameEn(
	nameUk: string,
	translations: ReadonlyMap<string, string> = new Map()
): string | null {
	const key = normalizeName(nameUk)
	const known = translations.get(key) ?? BY_NAME.get(key)
	if (known) return known

	const courseWork = COURSE_WORK.exec(nameUk.trim())
	if (!courseWork) return null
	const subject = componentNameEn(courseWork[2], translations)
	if (!subject) return null
	const kind = /робота/i.test(courseWork[1]) ? 'work' : 'project'
	return `Course ${kind} in ${subject.charAt(0).toLowerCase()}${subject.slice(1)}`
}

/** Код компонента для англійської колонки: «ОК12» → «EC12», «ВК 1» → «SC 1». */
export function componentCodeEn(code: string | null): string {
	return (code ?? '')
		.replace(/^\s*[ОO][КK]/iu, 'EC')
		.replace(/^\s*[ВB][КK]/iu, 'SC')
}
