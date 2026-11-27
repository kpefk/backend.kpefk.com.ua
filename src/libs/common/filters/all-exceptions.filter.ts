import {
	ArgumentsHost,
	Catch,
	ExceptionFilter,
	HttpException,
	HttpStatus,
	Logger
} from '@nestjs/common'
import type { Request, Response } from 'express'

import { redactUrl } from '../logging/redact-url'

/**
 * Глобальний фільтр винятків.
 *
 * Навіщо: дефолтний фільтр Nest коректно віддає HttpException і не світить
 * стек назовні, але для 500-х не лишає жодного діагностичного сліду — впав
 * запит у проді, а в логах порожньо. Цей фільтр додає саме логування:
 *
 * - `HttpException` (4xx/5xx від самого застосунку) — відповідь віддається
 *   БЕЗ змін, щоб не зламати контракт фронтенду (зокрема масив помилок
 *   валідації від ValidationPipe). 5xx логуються як error, 4xx — як debug,
 *   щоб не засмічувати лог очікуваними 401/403/404.
 * - Будь-що інше (нештатний виняток, помилка Prisma, TypeError) — повний
 *   стек у лог, клієнту — узагальнені 500 без внутрішніх деталей.
 */
/** HttpStatus — enum; порівнюємо з числовим статусом як з number. */
const SERVER_ERROR_FROM: number = HttpStatus.INTERNAL_SERVER_ERROR

/**
 * Клієнтська помилка Express-middleware у форматі http-errors (body-parser:
 * 413 «request entity too large», 400 «invalid JSON»). Вона не HttpException,
 * але `expose: true` означає, що статус і повідомлення безпечно віддати
 * клієнту — інакше переповнене тіло виглядало б як 500 «внутрішня помилка».
 */
interface ExposedClientError {
	status: number
	message: string
	expose: true
}

function isExposedClientError(e: unknown): e is ExposedClientError {
	if (!(e instanceof Error)) return false
	const { status, expose } = e as Error & {
		status?: unknown
		expose?: unknown
	}
	return (
		expose === true &&
		typeof status === 'number' &&
		status >= 400 &&
		status < SERVER_ERROR_FROM
	)
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
	private readonly logger = new Logger(AllExceptionsFilter.name)

	public catch(exception: unknown, host: ArgumentsHost): void {
		const ctx = host.switchToHttp()
		const response = ctx.getResponse<Response>()
		const request = ctx.getRequest<Request>()

		const isHttpException = exception instanceof HttpException
		const status = isHttpException
			? exception.getStatus()
			: HttpStatus.INTERNAL_SERVER_ERROR

		// Для логів: без значень чутливих query-параметрів (OAuth code/state,
		// токени) і з correlation ID, який клієнт бачить у X-Request-Id.
		const route = `${request.method} ${redactUrl(request.originalUrl)} [req ${request.requestId ?? '-'}]`

		if (!isHttpException && isExposedClientError(exception)) {
			this.logger.warn(
				`${route} → ${exception.status} ${exception.message}`
			)
			if (response.headersSent) {
				response.destroy()
				return
			}
			response.status(exception.status).json({
				statusCode: exception.status,
				message: exception.message,
				timestamp: new Date().toISOString(),
				path: request.originalUrl
			})
			return
		}

		if (isHttpException) {
			if (status >= SERVER_ERROR_FROM) {
				this.logger.error(`${route} → ${status}`, exception.stack)
			} else {
				this.logger.debug(`${route} → ${status}`)
			}
		} else {
			// Єдине місце, де нештатний виняток лишає слід: без цього
			// 500-ки в проді неможливо діагностувати.
			this.logger.error(
				`${route} → 500 Необроблений виняток`,
				exception instanceof Error ? exception.stack : String(exception)
			)
		}

		// Потокові роути (проксі фото/PDF з Google Drive) можуть впасти вже
		// після res.setHeader() — тоді писати тіло відповіді пізно, лишається
		// тільки розірвати з'єднання.
		if (response.headersSent) {
			response.destroy()
			return
		}

		if (isHttpException) {
			// Віддаємо тіло дефолтного Nest-формату як є.
			response.status(status).json(exception.getResponse())
			return
		}

		response.status(status).json({
			statusCode: status,
			message: 'Внутрішня помилка сервера',
			timestamp: new Date().toISOString(),
			path: request.originalUrl
		})
	}
}
