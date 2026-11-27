import 'express'

declare module 'express-serve-static-core' {
	interface Request {
		/** Correlation ID запиту (requestIdMiddleware). */
		requestId?: string
	}
}
