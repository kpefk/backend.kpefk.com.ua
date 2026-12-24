import type { SubstitutionType } from '@prisma/client'

import { DAY_SHORT_LABELS } from '@/schedule/schedule.constants'

import { daysBetween } from './kyiv-time'

/**
 * Тексти сповіщень українською. Чисті функції — легко тестувати й не
 * залежать від БД. Значення оцінок сюди не потрапляють взагалі: поки
 * сповіщень про оцінки немає, а коли з'являться — лише за `showGradeValue`.
 */

const MONTHS_GENITIVE = [
	'січня',
	'лютого',
	'березня',
	'квітня',
	'травня',
	'червня',
	'липня',
	'серпня',
	'вересня',
	'жовтня',
	'листопада',
	'грудня'
] as const

export interface NotificationText {
	title: string
	body: string
}

/** `сьогодні` / `завтра` / `Ср, 9 грудня`. */
export function formatDateLabel(date: string, today: string): string {
	const diff = daysBetween(today, date)
	if (diff === 0) return 'сьогодні'
	if (diff === 1) return 'завтра'
	const d = new Date(`${date}T00:00:00Z`)
	const weekday = d.getUTCDay() === 0 ? 7 : d.getUTCDay()
	const dayLabel = DAY_SHORT_LABELS[weekday] ?? 'Нд'
	return `${dayLabel}, ${d.getUTCDate()} ${MONTHS_GENITIVE[d.getUTCMonth()]}`
}

function capitalize(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1)
}

function roomLabel(number: string): string {
	return `ауд. ${number}`
}

/** Дані про зміну заняття для формування тексту. */
export interface LessonChangeText {
	type: SubstitutionType
	/** Дата заняття, якого стосується зміна. */
	date: string
	/** Сьогоднішня дата (Київ). */
	today: string
	subjectName: string
	slotNumber: number
	groupName: string
	originalTeacher: string | null
	replacementTeacher: string | null
	originalRoom: string | null
	replacementRoom: string | null
	/** Для MOVED — куди перенесено. */
	movedTo: { date: string; slotNumber: number } | null
	reason: string | null
}

function when(input: { date: string; today: string; slotNumber: number }) {
	return `${formatDateLabel(input.date, input.today)}, ${input.slotNumber} пара`
}

/** Текст для студентів / основного викладача / куратора. */
export function substitutionText(c: LessonChangeText): NotificationText {
	const at = when(c)
	switch (c.type) {
		case 'CANCELLED':
			return {
				title: `Пару скасовано · ${at}`,
				body: c.reason
					? `${c.subjectName}. Причина: ${c.reason}`
					: c.subjectName
			}
		case 'ROOM_CHANGE': {
			const to = c.replacementRoom ? roomLabel(c.replacementRoom) : '—'
			return {
				title: `Інша аудиторія · ${at}`,
				body: c.originalRoom
					? `${c.subjectName}: ${roomLabel(c.originalRoom)} → ${to}`
					: `${c.subjectName}: ${to}`
			}
		}
		case 'TEACHER_CHANGE': {
			const to = c.replacementTeacher ?? '—'
			return {
				title: `Заміна викладача · ${at}`,
				body: c.originalTeacher
					? `${c.subjectName}: ${c.originalTeacher} → ${to}`
					: `${c.subjectName}: ${to}`
			}
		}
		case 'MOVED': {
			const target = c.movedTo
				? when({ ...c.movedTo, today: c.today })
				: 'інший час'
			return {
				title: `Пару перенесено · ${at}`,
				body: `${c.subjectName} → ${target}`
			}
		}
	}
}

/** `Завтра, 3 пара: Фізика · КН-22 · ауд. 210` */
function lessonLine(c: LessonChangeText): string {
	const room = c.replacementRoom ?? c.originalRoom
	const parts = [c.subjectName, c.groupName]
	if (room) parts.push(roomLabel(room))
	return `${capitalize(when(c))}: ${parts.join(' · ')}`
}

/** Текст для викладача, якого призначили на заміну. */
export function substitutionAssignedText(
	c: LessonChangeText
): NotificationText {
	// Прізвище не відмінюємо («Замість Ткачука»): рід і відмінювання ПІБ
	// автоматично вгадати надійно не можна, тому — форма з двокрапкою.
	const instead = c.originalTeacher ? `. Замість: ${c.originalTeacher}` : ''
	return {
		title: 'Вас призначено на заміну',
		body: `${lessonLine(c)}${instead}`
	}
}

/** Текст про скасування зміни (заміну видалено). */
export function substitutionRemovedText(
	c: LessonChangeText,
	audience: 'general' | 'replacement'
): NotificationText {
	if (audience === 'replacement') {
		return {
			title: 'Заміну скасовано',
			body: `${lessonLine(c)} — заміна більше не потрібна`
		}
	}
	return {
		title: `Зміну скасовано · ${when(c)}`,
		body: `${c.subjectName}: пара за звичайним розкладом`
	}
}

/** Підсумковий заголовок, коли в одне сповіщення згорнуто кілька змін. */
export function collapsedTitle(
	date: string,
	today: string,
	count: number
): string {
	return `Зміни в розкладі · ${formatDateLabel(date, today)} (${count})`
}

export function schedulePublishedText(input: {
	groupName: string
	semesterNumber: number
	academicYear: string
	audience: 'student' | 'teacher'
}): NotificationText {
	return input.audience === 'student'
		? {
				title: 'Розклад опубліковано',
				body: `Розклад групи ${input.groupName} на ${input.semesterNumber} семестр ${input.academicYear} н.р. уже в застосунку`
			}
		: {
				title: `Опубліковано розклад групи ${input.groupName}`,
				body: `${input.semesterNumber} семестр ${input.academicYear} н.р. — перевірте свої пари`
			}
}

/**
 * Нове опитування. `closesOn` — дата завершення за Києвом (`YYYY-MM-DD`),
 * null — без дедлайну.
 */
export function surveyNewText(input: {
	title: string
	closesOn: string | null
	today: string
}): NotificationText {
	const deadline = input.closesOn
		? ` Відповідь до ${formatDeadline(input.closesOn, input.today)}`
		: ''
	return {
		title: 'Нове опитування',
		body: `«${input.title}».${deadline}`
	}
}

/** Дедлайн: `сьогодні` / `завтра` / `15 грудня`. */
function formatDeadline(date: string, today: string): string {
	const diff = daysBetween(today, date)
	if (diff === 0) return 'сьогодні'
	if (diff === 1) return 'завтра'
	const d = new Date(`${date}T00:00:00Z`)
	return `${d.getUTCDate()} ${MONTHS_GENITIVE[d.getUTCMonth()]}`
}

export function journalReminderText(count: number): NotificationText {
	return {
		title: 'Заповніть журнал',
		body:
			count === 1
				? 'Сьогодні 1 пара без відміток відвідуваності'
				: `Сьогодні пар без відміток відвідуваності: ${count}`
	}
}

export function attendanceRiskText(input: {
	percent: number
	audience: 'student' | 'curator'
	studentName: string
}): NotificationText {
	return input.audience === 'student'
		? {
				title: 'Відвідуваність нижче 75%',
				body: `Ваша відвідуваність у семестрі — ${input.percent}%. Пропуски варто відпрацювати`
			}
		: {
				title: 'Ризик за відвідуваністю',
				body: `${input.studentName}: відвідуваність у семестрі — ${input.percent}%`
			}
}

export type SecurityEventKind =
	| 'PASSWORD_CHANGED'
	| 'EMAIL_CHANGED'
	| 'NEW_DEVICE'
	| 'TWO_FACTOR_ENABLED'
	| 'TWO_FACTOR_DISABLED'
	| 'TWO_FACTOR_RESET'
	| 'APP_ACCESS_GRANTED'
	| 'API_KEY_CREATED'

export function securityText(kind: SecurityEventKind): NotificationText {
	const hint = 'Якщо це були не ви — негайно змініть пароль.'
	switch (kind) {
		case 'PASSWORD_CHANGED':
			return { title: 'Пароль змінено', body: hint }
		case 'EMAIL_CHANGED':
			return { title: 'Email акаунта змінено', body: hint }
		case 'NEW_DEVICE':
			return {
				title: 'Вхід з нового пристрою',
				body: `До вашого акаунта підключено новий пристрій. ${hint}`
			}
		case 'TWO_FACTOR_ENABLED':
			return { title: 'Двофакторну автентифікацію увімкнено', body: hint }
		case 'TWO_FACTOR_DISABLED':
			return { title: 'Двофакторну автентифікацію вимкнено', body: hint }
		case 'APP_ACCESS_GRANTED':
			return {
				title: 'Застосунок отримав доступ до акаунта',
				body: `Ви дозволили застосунку діяти від вашого імені. Відкликати доступ можна в налаштуваннях безпеки. ${hint}`
			}
		case 'API_KEY_CREATED':
			return {
				title: 'Створено API-ключ',
				body: `До вашого акаунта додано новий API-ключ. Якщо це були не ви — відкличте його на сторінці «API-ключі» і змініть пароль.`
			}
		case 'TWO_FACTOR_RESET':
			return {
				title: 'Двофакторну автентифікацію скинуто',
				body: 'Адміністратор вимкнув 2FA для вашого акаунта. Увімкніть її знову в налаштуваннях безпеки.'
			}
	}
}
