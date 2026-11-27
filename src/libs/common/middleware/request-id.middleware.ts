import type { NextFunction, Request, Response } from 'express'
import { randomUUID } from 'node:crypto'

export const REQUEST_ID_HEADER = 'x-request-id'

/** Прийнятний вхідний ID: короткий, без пробілів і керівних символів. */
const VALID_REQUEST_ID = /^[\w.-]{1,128}$/

/**
 * Присвоює кожному запиту correlation ID.
 *
 * Вхідний `X-Request-Id` (від Traefik або клієнта) використовується повторно, якщо
 * він безпечний для логів; інакше генерується UUID. ID повертається в
 * заголовку відповіді й потрапляє в логи помилок — за ним користувач/
 * адміністратор знаходить конкретний запит у логах контейнера.
 */
export function requestIdMiddleware(
	req: Request,
	res: Response,
	next: NextFunction
): void {
	const incoming = req.header(REQUEST_ID_HEADER)
	const id =
		incoming !== undefined && VALID_REQUEST_ID.test(incoming)
			? incoming
			: randomUUID()
	req.requestId = id
	res.setHeader(REQUEST_ID_HEADER, id)
	next()
}
