import { z } from 'zod'

import { LOG_LEVELS } from '@/libs/common/logging/app-logger'

// Побічний ефект імпорту: `environment` застосовує env-файли тіра
// (`.env.<tier>`, потім базовий `.env`) у process.env. Порядок критичний —
// ConfigModule.forRoot() валідує process.env уже в момент обчислення метаданих
// модуля. Прив'язка саме до цього файлу гарантована семантикою ES-модулів:
// app.module.ts імпортує звідси `envSchema`, тож тіло цього модуля — а з ним і
// завантаження файлів — виконається раніше за forRoot().
import './environment'

/**
 * Схема валідації змінних оточення.
 *
 * Навіщо: усі змінні читаються через `configService.getOrThrow(...)`, тобто
 * відсутній ключ падає не на старті, а в момент першого реального виклику —
 * умовно, коли студент натиснув «відновити пароль» через тиждень після
 * деплою. Схема переносить цю помилку на запуск застосунку.
 *
 * Два свідомих рішення:
 *
 * 1. `looseObject`, а не `object`: у `process.env` лежать сотні сторонніх
 *    ключів (PATH, HOME, CI…). Строгий об'єкт Zod вирізав би їх із
 *    результату, і ConfigService перестав би їх бачити.
 *
 * 2. Жодних `coerce`/`transform` — усе лишається рядком. Результат валідації
 *    стає значеннями ConfigService, тож будь-яке приведення типу тут мовчки
 *    змінило б те, що отримує код (напр. `parseBoolean(SESSION_SECURE)` або
 *    `ms(SESSION_MAX_AGE)`). Задача схеми — впасти рано, а не переписати
 *    конфіг.
 */

/** Рядок із цифр — порт, код ЄДЕБО тощо. */
const numericString = (label: string) =>
	z.string().regex(/^\d+$/, `${label} має бути числом`)

/** Обов'язковий непорожній рядок (секрети, логіни, ідентифікатори). */
const required = (label: string) => z.string().min(1, `${label} не задано`)

/** Версія застосунку `X.Y.Z` або порожньо (значення за замовчуванням). */
const semverOrEmpty = (label: string) =>
	z
		.string()
		.regex(/^(\d+\.\d+\.\d+)?$/, `${label} має бути версією X.Y.Z`)
		.optional()

const envShape = z.looseObject({
	NODE_ENV: z.enum(['development', 'production', 'test'], {
		message: "NODE_ENV має бути 'development' | 'production' | 'test'"
	}),

	// ── Застосунок ───────────────────────────────────────────────────
	APPLICATION_PORT: numericString('APPLICATION_PORT'),
	APPLICATION_URL: z.url({ message: 'APPLICATION_URL має бути URL' }),
	ALLOWED_ORIGIN: z.url({ message: 'ALLOWED_ORIGIN має бути URL' }),

	// ── Сесії та куки ────────────────────────────────────────────────
	// Мінімальну довжину секретів перевіряє assertStrongSecrets() у main.ts:
	// там це попередження в dev і фатальна помилка лише в production.
	COOKIES_SECRET: required('COOKIES_SECRET'),
	SESSION_SECRET: required('SESSION_SECRET'),
	SESSION_NAME: required('SESSION_NAME'),
	SESSION_DOMAIN: required('SESSION_DOMAIN'),
	/** Формат `ms`-бібліотеки: '30d', '12h' тощо. */
	SESSION_MAX_AGE: required('SESSION_MAX_AGE'),
	SESSION_HTTP_ONLY: z.enum(['true', 'false']),
	SESSION_SECURE: z.enum(['true', 'false']),
	SESSION_FOLDER: required('SESSION_FOLDER'),
	/**
	 * Кількість довірених reverse-proxy перед застосунком (Express `trust proxy`).
	 * За Traefik у Dokploy — `1`. Не задано — проксі не довіряємо (локальний запуск).
	 */
	TRUST_PROXY: numericString('TRUST_PROXY').optional(),

	// ── Логування ────────────────────────────────────────────────────
	/** Мінімальний рівень логів; не задано — debug у development, log в інших тірах. */
	LOG_LEVEL: z.enum(LOG_LEVELS).optional(),
	/** Ключ шифрування TOTP-секретів; якщо не задано — береться SESSION_SECRET. */
	AUTH_SECRET: z.string().optional(),

	// ── PostgreSQL ───────────────────────────────────────────────────
	POSTGRES_URI: required('POSTGRES_URI'),
	/** Розмір пулу з'єднань; якщо не задано — 10 (див. PrismaService). */
	DATABASE_POOL_MAX: numericString('DATABASE_POOL_MAX').optional(),

	// ── Redis ────────────────────────────────────────────────────────
	REDIS_HOST: required('REDIS_HOST'),
	REDIS_PORT: numericString('REDIS_PORT'),
	REDIS_PASSWORD: required('REDIS_PASSWORD'),

	// ── Пошта ────────────────────────────────────────────────────────
	MAIL_HOST: required('MAIL_HOST'),
	MAIL_PORT: numericString('MAIL_PORT'),
	MAIL_LOGIN: z.email({ message: 'MAIL_LOGIN має бути email-адресою' }),
	MAIL_PASSWORD: required('MAIL_PASSWORD'),

	// ── Google ───────────────────────────────────────────────────────
	GOOGLE_RECAPTCHA_SECRET_KEY: required('GOOGLE_RECAPTCHA_SECRET_KEY'),
	GOOGLE_CLIENT_ID: required('GOOGLE_CLIENT_ID'),
	GOOGLE_CLIENT_SECRET: required('GOOGLE_CLIENT_SECRET'),
	/**
	 * Додаткові OAuth client ID (iOS/Android) через кому — дозволені `aud`
	 * Google ID-токена для POST /auth/oauth/google/mobile (крім GOOGLE_CLIENT_ID).
	 */
	GOOGLE_MOBILE_CLIENT_IDS: z.string().optional(),
	GOOGLE_WORKSPACE_ADMIN: z.email({
		message: 'GOOGLE_WORKSPACE_ADMIN має бути email-адресою'
	}),
	/**
	 * Користувач Workspace — власник усіх курсів Google Classroom, створених
	 * MyKPEFK (викладачі — співвикладачі). Сервісний акаунт власником бути не може.
	 */
	GOOGLE_CLASSROOM_OWNER: z.email({
		message: 'GOOGLE_CLASSROOM_OWNER має бути email-адресою'
	}),
	GOOGLE_DRIVE_CLIENT_EMAIL: z.email({
		message: 'GOOGLE_DRIVE_CLIENT_EMAIL має бути email-адресою'
	}),
	GOOGLE_DRIVE_PRIVATE_KEY: required('GOOGLE_DRIVE_PRIVATE_KEY'),
	GOOGLE_DRIVE_FOLDER_ID: required('GOOGLE_DRIVE_FOLDER_ID'),

	// ── Firebase App Check (мобільний застосунок) ───────────────────
	/** Номер (не ID) Firebase-проєкту; разом з App IDs вмикає мобільну заміну reCAPTCHA. */
	FIREBASE_PROJECT_NUMBER: z
		.string()
		.regex(/^\d*$/, 'FIREBASE_PROJECT_NUMBER має бути числом')
		.optional(),
	/** Дозволені Firebase App ID через кому (Android, iOS). */
	FIREBASE_APP_CHECK_APP_IDS: z.string().optional(),

	// ── Firebase Cloud Messaging (push-сповіщення) ──────────────────
	/** Сервісний акаунт Firebase; не задано — push вимкнено, in-app працює. */
	FIREBASE_PROJECT_ID: z.string().optional(),
	FIREBASE_CLIENT_EMAIL: z.string().optional(),
	/** PEM-ключ в один рядок з літеральними `\n`. */
	FIREBASE_PRIVATE_KEY: z.string().optional(),

	// ── Мобільний застосунок: примусове оновлення (GET /app/version) ──
	/** Порожньо — 1.0.0. */
	MOBILE_MIN_VERSION_IOS: semverOrEmpty('MOBILE_MIN_VERSION_IOS'),
	MOBILE_MIN_VERSION_ANDROID: semverOrEmpty('MOBILE_MIN_VERSION_ANDROID'),
	MOBILE_LATEST_VERSION_IOS: semverOrEmpty('MOBILE_LATEST_VERSION_IOS'),
	MOBILE_LATEST_VERSION_ANDROID: semverOrEmpty(
		'MOBILE_LATEST_VERSION_ANDROID'
	),

	// ── ЄДЕБО ────────────────────────────────────────────────────────
	EDEBO_CODE: numericString('EDEBO_CODE'),
	EDBO_BASE_URL: z.url({ message: 'EDBO_BASE_URL має бути URL' }),
	EDBO_APP_KEY: required('EDBO_APP_KEY'),
	EDBO_USER_LOGIN: required('EDBO_USER_LOGIN'),
	EDBO_USER_PASSWORD: required('EDBO_USER_PASSWORD'),

	// ── Інтеграція з VSTUP (CRM Вступ.Офіс) ──────────────────────────
	/** Ключ для GET /admissions/integration/*; не задано — маршрути вимкнені. */
	VSTUP_INTEGRATION_KEY: z
		.string()
		.min(32, 'VSTUP_INTEGRATION_KEY має бути не коротшим за 32 символи')
		.optional()
})

/**
 * Міжпольові правила, які не виражаються схемою окремої змінної.
 */
export const envSchema = envShape.superRefine((env, ctx) => {
	// Половина конфігу App Check мовчки вимкнула б мобільний вхід у production.
	if (
		Boolean(env.FIREBASE_PROJECT_NUMBER) !==
		Boolean(env.FIREBASE_APP_CHECK_APP_IDS?.trim())
	) {
		ctx.addIssue({
			code: 'custom',
			path: ['FIREBASE_APP_CHECK_APP_IDS'],
			message:
				'FIREBASE_PROJECT_NUMBER і FIREBASE_APP_CHECK_APP_IDS задаються разом'
		})
	}
	// Частковий конфіг FCM мовчки вимкнув би push — вимагаємо всі три або жодну.
	const fcm = [
		env.FIREBASE_PROJECT_ID,
		env.FIREBASE_CLIENT_EMAIL,
		env.FIREBASE_PRIVATE_KEY
	].map(value => Boolean(value?.trim()))
	if (fcm.some(Boolean) && !fcm.every(Boolean)) {
		ctx.addIssue({
			code: 'custom',
			path: ['FIREBASE_PRIVATE_KEY'],
			message:
				'FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL і FIREBASE_PRIVATE_KEY задаються разом'
		})
	}
	// Production обслуговується лише по HTTPS: кука сесії без Secure пішла б
	// відкритим каналом при будь-якому випадковому HTTP-запиті.
	if (env.NODE_ENV === 'production' && env.SESSION_SECURE !== 'true') {
		ctx.addIssue({
			code: 'custom',
			path: ['SESSION_SECURE'],
			message: "У production SESSION_SECURE має бути 'true'"
		})
	}
	// TLS термінується на проксі (Traefik): без `trust proxy` Express бачить
	// req.secure === false і express-session мовчки НЕ видає Secure-куку —
	// логін «успішний», але сесія не зберігається. Ловимо це на старті.
	if (
		env.SESSION_SECURE === 'true' &&
		(env.TRUST_PROXY === undefined || Number(env.TRUST_PROXY) < 1)
	) {
		ctx.addIssue({
			code: 'custom',
			path: ['TRUST_PROXY'],
			message:
				'SESSION_SECURE=true потребує TRUST_PROXY ≥ 1 (кількість проксі перед застосунком, за Traefik — 1)'
		})
	}
})
