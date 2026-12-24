import {
	ClassSerializerInterceptor,
	Logger,
	ValidationPipe
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory, Reflector } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import { RedisStore } from 'connect-redis'
import cookieParser from 'cookie-parser'
import { json, type NextFunction, type Request, type Response } from 'express'
import session from 'express-session'
import helmet from 'helmet'
import { createClient } from 'redis'

import { AppModule } from './app.module'
import { ApiKeyCatalogService } from './auth/api-tokens/api-key-catalog.service'
import { APP_ENV, APP_POLICY } from './config/environment'
import { AllExceptionsFilter } from './libs/common/filters/all-exceptions.filter'
import { DecimalSerializerInterceptor } from './libs/common/interceptors/decimal-serializer.interceptor'
import { createAppLogger } from './libs/common/logging/app-logger'
import { requestIdMiddleware } from './libs/common/middleware/request-id.middleware'
import { TEACHER_LOAD_IMPORT_COMMIT_BODY_LIMIT } from './libs/common/upload-limits'
import { ms, StringValue } from './libs/common/utils/ms.util'
import { parseBoolean } from './libs/common/utils/parse-boolean.util'

/**
 * Runs the NestJS application.
 *
 * The function initializes the application, configures middleware,
 * configures session management and starts the server.
 *
 * @async
 * @function bootstrap
 * @returns {Promise<void>} A promise that resolves when the application is started.
 */
/**
 * Перевіряє мінімальну довжину секретів підпису кук/сесій (Закон №2297-VI ст. 24 —
 * технічний захист персональних даних). У production слабкий секрет — фатальна помилка,
 * у dev — лише попередження, щоб не блокувати локальну розробку.
 */
function assertStrongSecrets(configService: ConfigService): void {
	const MIN_SECRET_LENGTH = 32
	for (const key of ['SESSION_SECRET', 'COOKIES_SECRET'] as const) {
		const value = configService.getOrThrow<string>(key)
		if (value.length >= MIN_SECRET_LENGTH) continue
		const message = `${key} коротший за ${MIN_SECRET_LENGTH} символів — згенеруйте стійкий секрет (openssl rand -base64 48)`
		if (APP_POLICY.enforceStrongSecrets) {
			throw new Error(message)
		}
		new Logger('Bootstrap').warn(message)
	}
}

async function bootstrap() {
	const app = await NestFactory.create<NestExpressApplication>(AppModule, {
		logger: createAppLogger()
	})

	const configService = app.get(ConfigService)

	assertStrongSecrets(configService)

	// TLS термінується на Traefik (Dokploy). Довіряємо рівно TRUST_PROXY хопам:
	// тоді req.secure/req.ip беруться з X-Forwarded-*, Secure-кука сесії
	// видається, а rate limiter рахує реальний IP клієнта, а не IP проксі.
	// Більше хопів, ніж є насправді, дозволило б підробити IP заголовком.
	const trustProxyHops = Number(configService.get<string>('TRUST_PROXY') ?? 0)
	if (trustProxyHops > 0) {
		app.set('trust proxy', trustProxyHops)
	}

	// Першим: correlation ID має бути і в логах помилок, і у відповіді навіть
	// для запитів, які відсіє наступне middleware.
	app.use(requestIdMiddleware)

	// Security headers (helmet). crossOriginResourcePolicy: 'cross-origin' обовʼязковий:
	// фронтенд живе на іншому origin і вантажить фото/PDF кабінетів напряму через <img> —
	// дефолтний CORP: same-origin блокував би ці ресурси. Доступ до даних API все одно
	// обмежений CORS-whitelist'ом + сесійною авторизацією.
	app.use(
		helmet({
			crossOriginResourcePolicy: { policy: 'cross-origin' },
			...(APP_POLICY.relaxContentSecurityPolicy
				? { contentSecurityPolicy: false }
				: {})
		})
	)

	const redis = createClient({
		password: configService.getOrThrow<string>('redis.password'),
		socket: {
			host: configService.getOrThrow<string>('redis.host'),
			port: configService.getOrThrow<number>('redis.port')
		}
	})

	// Логуємо runtime-помилки зʼєднання, щоб клієнт redis не кидав unhandled error.
	const redisLogger = new Logger('Redis')
	redis.on('error', (err: Error) =>
		redisLogger.error(`Session store connection error: ${err.message}`)
	)

	// Fail-fast: без робочого Redis session-store не працює, і запити, що зберігають
	// сесію (логін, OAuth-callback), зависають назавжди. Краще впасти на старті.
	await redis.connect()

	app.use(cookieParser(configService.getOrThrow<string>('COOKIES_SECRET')))

	// Фіксація імпорту тарифікації несе рішення по всьому файлу (сотні-тисячі
	// призначень) — це більше за глобальні 100 КБ. Ліміт піднято лише для цього
	// маршруту; стандартний парсер Nest бачить уже прочитане тіло і пропускає його.
	// Обгортка з іншим іменем обов'язкова: Nest НЕ реєструє глобальний парсер,
	// якщо в стеку вже є функція з іменем `jsonParser` (ExpressAdapter.
	// isMiddlewareApplied) — інакше решта маршрутів лишилася б без JSON-тіла.
	const importCommitJsonParser = json({
		limit: TEACHER_LOAD_IMPORT_COMMIT_BODY_LIMIT
	})
	app.use(
		'/teacher-load/import/commit',
		function teacherLoadImportCommitBody(
			req: Request,
			res: Response,
			next: NextFunction
		): void {
			importCommitJsonParser(req, res, next)
		}
	)

	app.useGlobalPipes(
		new ValidationPipe({
			transform: true,
			// Видаляє з тіла запиту поля, яких немає в DTO — захист від mass-assignment.
			whitelist: true,
			// Невідомі поля → 400 замість мовчазного відкидання (Закон №2297-VI ст. 6 —
			// мінімізація даних; також робить помилки контракту фронтенду видимими).
			forbidNonWhitelisted: true
		})
	)

	app.useGlobalInterceptors(
		new ClassSerializerInterceptor(app.get(Reflector)),
		new DecimalSerializerInterceptor()
	)

	app.useGlobalFilters(new AllExceptionsFilter())

	// Без цього Nest не викликає onModuleDestroy на SIGTERM: PrismaService не
	// робить $disconnect, з'єднання з БД лишаються висіти до таймауту, а Express
	// не встигає дренувати активні запити при рестарті/деплої.
	app.enableShutdownHooks()

	const swaggerConfig = new DocumentBuilder()
		.setTitle('MyKPEFK Backend')
		.setDescription('API documentation for MyKPEFK system')
		.setVersion('1.0')
		.addServer(configService.getOrThrow<string>('APPLICATION_URL'))
		.addBearerAuth(
			{
				type: 'http',
				scheme: 'bearer',
				name: 'Authorization',
				in: 'header'
			},
			'access-token'
		)
		.build()

	const document = SwaggerModule.createDocument(app, swaggerConfig)

	// Опис потрібен у всіх тірах: з нього кабінет показує власнику API-ключа
	// маршрути, доступні саме його ролі (GET /auth/api-tokens/scopes, /openapi).
	app.get(ApiKeyCatalogService, { strict: false }).setDocument(document)

	// Повна Swagger documentation — відкрита в development і test (staging),
	// закрита в production, щоб не світити повну поверхню API.
	if (APP_POLICY.exposeSwagger) {
		SwaggerModule.setup('docs', app, document, {
			swaggerOptions: {
				persistAuthorization: true
			}
		})
	}

	app.use(
		session({
			secret: configService.getOrThrow<string>('SESSION_SECRET'),
			name: configService.getOrThrow<string>('SESSION_NAME'),
			resave: false,
			saveUninitialized: false,
			cookie: {
				domain: configService.getOrThrow<string>('SESSION_DOMAIN'),
				maxAge: ms(
					configService.getOrThrow<StringValue>('SESSION_MAX_AGE')
				),
				httpOnly: parseBoolean(
					configService.getOrThrow<string>('SESSION_HTTP_ONLY')
				),
				secure: parseBoolean(
					configService.getOrThrow<string>('SESSION_SECURE')
				),
				sameSite: 'lax'
			},
			store: new RedisStore({
				client: redis,
				prefix: configService.getOrThrow<string>('SESSION_FOLDER')
			})
		})
	)

	app.enableCors({
		origin: configService.getOrThrow<string>('ALLOWED_ORIGIN'),
		credentials: true,
		exposedHeaders: ['set-cookie']
	})

	// 0.0.0.0 явно: у контейнері застосунок має бути досяжним для Traefik
	// через мережу Docker, а не лише з loopback.
	await app.listen(
		configService.getOrThrow<number>('APPLICATION_PORT'),
		'0.0.0.0'
	)

	// Тір і його ключові запобіжники — в лог на старті. Інцидент «а чому staging
	// пише в ЄДЕБО» має діагностуватись першим рядком логу, а не розслідуванням.
	new Logger('Bootstrap').log(
		`Тір: ${APP_ENV} · ЄДЕБО-записи: ${
			APP_POLICY.allowEdboWrites ? 'ДОЗВОЛЕНІ' : 'заблоковані'
		} · Swagger: ${APP_POLICY.exposeSwagger ? 'увімкнено' : 'вимкнено'} ` +
			`· reCAPTCHA: ${
				APP_POLICY.enforceRecaptcha ? 'увімкнено' : 'вимкнено'
			}`
	)
}

/**
 * Останній рубіж для помилок, що не дійшли до жодного try/catch і до
 * глобального exception-фільтра (фільтр ловить лише те, що сталося в межах
 * обробки HTTP-запиту).
 *
 * Обидва випадки завершують процес з кодом 1: після необробленої помилки
 * стан процесу недостовірний (напр. зависла транзакція чи напівзаписаний
 * sync), а Dokploy/Docker (`restart: unless-stopped`) перезапустить контейнер
 * у чистому стані. Це також поведінка Node за замовчуванням для
 * `unhandledRejection` (--unhandled-rejections=throw), яку раніше глушив
 * обробник, що лише логував.
 */
function registerProcessHandlers(): void {
	const logger = new Logger('Process')

	process.on('unhandledRejection', (reason: unknown) => {
		logger.error(
			'Unhandled promise rejection — зупиняємо процес',
			reason instanceof Error ? reason.stack : String(reason)
		)
		process.exit(1)
	})

	process.on('uncaughtException', (error: Error) => {
		logger.error('Uncaught exception — зупиняємо процес', error.stack)
		process.exit(1)
	})
}

registerProcessHandlers()

bootstrap().catch((error: unknown) => {
	new Logger('Bootstrap').fatal(
		'Application failed to start',
		error instanceof Error ? error.stack : String(error)
	)
	process.exit(1)
})
