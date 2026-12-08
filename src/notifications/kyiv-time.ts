/**
 * Час у Europe/Kyiv для правил сповіщень (тихі години, «сьогодні/завтра»,
 * нагадування). Сервер може працювати в UTC — тому рахуємо через Intl,
 * а не через локальний час процесу.
 */

export const KYIV_TIME_ZONE = 'Europe/Kyiv'

const DAY_MS = 24 * 60 * 60 * 1000

export interface KyivNow {
	/** Календарна дата в Києві, `YYYY-MM-DD`. */
	date: string
	/** Хвилини від півночі за київським часом (0..1439). */
	minutes: number
}

const FORMATTER = new Intl.DateTimeFormat('en-CA', {
	timeZone: KYIV_TIME_ZONE,
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23'
})

export function kyivNow(now: Date = new Date()): KyivNow {
	const parts = new Map(
		FORMATTER.formatToParts(now).map(p => [p.type, p.value])
	)
	const date = `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`
	const minutes = Number(parts.get('hour')) * 60 + Number(parts.get('minute'))
	return { date, minutes }
}

/** `HH:MM` → хвилини від півночі; null — некоректний формат. */
export function parseClock(value: string): number | null {
	const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value)
	if (!m) return null
	return Number(m[1]) * 60 + Number(m[2])
}

/** Різниця в днях між датами `YYYY-MM-DD` (b − a). */
export function daysBetween(a: string, b: string): number {
	const from = Date.parse(`${a}T00:00:00Z`)
	const to = Date.parse(`${b}T00:00:00Z`)
	return Math.round((to - from) / DAY_MS)
}

/** Дата `YYYY-MM-DD` + n днів. */
export function addDays(date: string, days: number): string {
	return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
		.toISOString()
		.slice(0, 10)
}
