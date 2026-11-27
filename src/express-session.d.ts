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
	}
}
