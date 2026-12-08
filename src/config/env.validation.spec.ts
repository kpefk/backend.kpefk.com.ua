import { envSchema } from './env.validation'

/** Мінімальний валідний набір змінних (placeholder-значення, не секрети). */
const baseEnv: Record<string, string> = {
	NODE_ENV: 'development',
	APPLICATION_PORT: '4000',
	APPLICATION_URL: 'http://localhost:4000',
	ALLOWED_ORIGIN: 'http://localhost:3000',
	COOKIES_SECRET: 'cookies-secret',
	SESSION_SECRET: 'session-secret',
	SESSION_NAME: 'session',
	SESSION_DOMAIN: 'localhost',
	SESSION_MAX_AGE: '30d',
	SESSION_HTTP_ONLY: 'true',
	SESSION_SECURE: 'false',
	SESSION_FOLDER: 'sessions:',
	POSTGRES_URI: 'postgresql://u:p@localhost:5432/db',
	REDIS_HOST: 'localhost',
	REDIS_PORT: '6379',
	REDIS_PASSWORD: 'redis',
	MAIL_HOST: 'smtp.example.com',
	MAIL_PORT: '587',
	MAIL_LOGIN: 'mail@example.com',
	MAIL_PASSWORD: 'mail',
	GOOGLE_RECAPTCHA_SECRET_KEY: 'recaptcha',
	GOOGLE_CLIENT_ID: 'client-id',
	GOOGLE_CLIENT_SECRET: 'client-secret',
	GOOGLE_WORKSPACE_ADMIN: 'admin@example.com',
	GOOGLE_CLASSROOM_OWNER: 'classroom@example.com',
	GOOGLE_DRIVE_CLIENT_EMAIL: 'drive@example.com',
	GOOGLE_DRIVE_PRIVATE_KEY: 'key',
	GOOGLE_DRIVE_FOLDER_ID: 'folder',
	EDEBO_CODE: '563',
	EDBO_BASE_URL: 'http://edbo-proxy:8080/data/EDEBOWebApi',
	EDBO_APP_KEY: 'app-key',
	EDBO_USER_LOGIN: 'login',
	EDBO_USER_PASSWORD: 'password'
}

function issuePaths(env: Record<string, string>): string[] {
	const result = envSchema.safeParse(env)
	return result.success
		? []
		: result.error.issues.map(issue => issue.path.join('.'))
}

describe('envSchema', () => {
	it('приймає локальну конфігурацію без проксі і без Secure-куки', () => {
		expect(issuePaths(baseEnv)).toEqual([])
	})

	it('Firebase App Check: порожні значення вимикають, половина конфігу — помилка', () => {
		expect(
			issuePaths({
				...baseEnv,
				FIREBASE_PROJECT_NUMBER: '',
				FIREBASE_APP_CHECK_APP_IDS: ''
			})
		).toEqual([])
		expect(
			issuePaths({
				...baseEnv,
				FIREBASE_PROJECT_NUMBER: '123456789012',
				FIREBASE_APP_CHECK_APP_IDS: '1:123456789012:android:abc'
			})
		).toEqual([])
		expect(
			issuePaths({ ...baseEnv, FIREBASE_PROJECT_NUMBER: '123456789012' })
		).toContain('FIREBASE_APP_CHECK_APP_IDS')
		expect(
			issuePaths({ ...baseEnv, FIREBASE_PROJECT_NUMBER: 'my-project' })
		).toContain('FIREBASE_PROJECT_NUMBER')
	})

	it('FCM: порожньо — push вимкнено, частковий конфіг — помилка', () => {
		const fcm = {
			FIREBASE_PROJECT_ID: 'mykpefk-mobile',
			FIREBASE_CLIENT_EMAIL:
				'push@mykpefk-mobile.iam.gserviceaccount.com',
			FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\n…'
		}
		expect(issuePaths({ ...baseEnv, FIREBASE_PROJECT_ID: '' })).toEqual([])
		expect(issuePaths({ ...baseEnv, ...fcm })).toEqual([])
		expect(
			issuePaths({ ...baseEnv, ...fcm, FIREBASE_PRIVATE_KEY: '' })
		).toContain('FIREBASE_PRIVATE_KEY')
	})

	it('вимагає SESSION_SECURE=true у production', () => {
		expect(issuePaths({ ...baseEnv, NODE_ENV: 'production' })).toContain(
			'SESSION_SECURE'
		)
	})

	it('вимагає TRUST_PROXY ≥ 1, якщо кука Secure (TLS на проксі)', () => {
		expect(issuePaths({ ...baseEnv, SESSION_SECURE: 'true' })).toContain(
			'TRUST_PROXY'
		)
		expect(
			issuePaths({ ...baseEnv, SESSION_SECURE: 'true', TRUST_PROXY: '0' })
		).toContain('TRUST_PROXY')
	})

	it('приймає production за одним проксі', () => {
		expect(
			issuePaths({
				...baseEnv,
				NODE_ENV: 'production',
				SESSION_SECURE: 'true',
				TRUST_PROXY: '1'
			})
		).toEqual([])
	})

	it('відхиляє нечисловий TRUST_PROXY', () => {
		expect(issuePaths({ ...baseEnv, TRUST_PROXY: 'yes' })).toContain(
			'TRUST_PROXY'
		)
	})
})
