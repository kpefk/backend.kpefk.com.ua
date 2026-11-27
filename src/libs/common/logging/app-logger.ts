import { ConsoleLogger, type LogLevel } from '@nestjs/common'

import { APP_POLICY } from '@/config/environment'

/** Рівні від найдетальнішого до найважливішого. */
export const LOG_LEVELS = [
	'verbose',
	'debug',
	'log',
	'warn',
	'error',
	'fatal'
] as const satisfies readonly LogLevel[]

export type AppLogLevel = (typeof LOG_LEVELS)[number]

function isAppLogLevel(value: string | undefined): value is AppLogLevel {
	return (LOG_LEVELS as readonly string[]).includes(value ?? '')
}

/**
 * Рівні, які виводяться за мінімального рівня `min`
 * (напр. 'warn' → warn, error, fatal).
 */
export function resolveLogLevels(min: AppLogLevel): LogLevel[] {
	return LOG_LEVELS.slice(LOG_LEVELS.indexOf(min))
}

/**
 * Логер застосунку на базі вбудованого ConsoleLogger Nest.
 *
 * - `structuredLogs` (test/production): один JSON-об'єкт на рядок — Dokploy
 *   і будь-який збирач логів парсять його без регулярних виразів.
 * - development: звичний кольоровий текст.
 * - LOG_LEVEL — мінімальний рівень; за замовчуванням `debug` у development
 *   і `log` в інших тірах (4xx-відповіді пишуться на debug і в production
 *   не засмічують лог).
 *
 * Створюється до DI-контейнера, тож читає process.env напряму; значення
 * LOG_LEVEL валідує envSchema.
 */
export function createAppLogger(): ConsoleLogger {
	const fromEnv = process.env['LOG_LEVEL']
	const min: AppLogLevel = isAppLogLevel(fromEnv)
		? fromEnv
		: APP_POLICY.structuredLogs
			? 'log'
			: 'debug'

	return new ConsoleLogger({
		json: APP_POLICY.structuredLogs,
		colors: !APP_POLICY.structuredLogs,
		logLevels: resolveLogLevels(min)
	})
}
