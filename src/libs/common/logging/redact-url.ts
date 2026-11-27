/**
 * Імена query-параметрів, значення яких не можна писати в логи: OAuth
 * `code`/`state`, токени відновлення пароля й підтвердження, ключі інтеграцій.
 */
const SENSITIVE_PARAM = /(^code$|^state$|token|password|secret|key|signature)/i

const REDACTED = '[REDACTED]'

/**
 * Повертає шлях запиту з замаскованими значеннями чутливих query-параметрів.
 * Шлях без query повертається без змін. Використовується лише для логів —
 * клієнту віддається оригінальний URL.
 */
export function redactUrl(originalUrl: string): string {
	const queryStart = originalUrl.indexOf('?')
	if (queryStart === -1) return originalUrl

	const path = originalUrl.slice(0, queryStart)
	const params = new URLSearchParams(originalUrl.slice(queryStart + 1))
	for (const name of new Set(params.keys())) {
		if (SENSITIVE_PARAM.test(name)) params.set(name, REDACTED)
	}
	return `${path}?${params.toString()}`
}
