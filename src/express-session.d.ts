import 'express-session'

declare module 'express-session' {
	/**
	 * Extends the standard SessionData interface by adding the userId property.
	 * The userId property will be available in the session object.
	 */
	interface SessionData {
		userId?: string
		/**
		 * OAuth `state`, виданий на /auth/oauth/connect і одноразово перевірений
		 * на callback (захист від login CSRF).
		 */
		oauthState?: string
		/**
		 * Вхід через Google, що чекає на другий фактор (акаунт з 2FA).
		 * Сесію (`userId`) видає лише POST /auth/oauth/two-factor з вірним кодом.
		 */
		pendingOAuthLogin?: {
			userId: string
			method: 'EMAIL' | 'TOTP'
			/** Unix ms; після нього треба пройти вхід через Google заново. */
			expiresAt: number
			failedAttempts: number
		}
	}
}
