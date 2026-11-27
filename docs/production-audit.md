# Production audit — backend.kpefk.com.ua

> Фаза 1 (read-only), 2026-11-27, гілка `chore/production-dokploy` від `main@d0e8060`
> + snapshot WIP `00cbc5f`. Усі твердження з посиланнями на файл:рядок станом на snapshot.

## 1. Стек і версії

| Компонент | Версія | Джерело |
|---|---|---|
| Runtime (prod) | Node ≥ 24.15 (`start:prod = node dist/main`) | `package.json` engines / scripts |
| Package manager | Bun 1.3.10 (`bun.lock`) | `package.json` engines, `.github/workflows/ci.yml` |
| Framework | NestJS 12 (`@nestjs/*` ^12), Express 5 (`@nestjs/platform-express`, `express ^5.2.1`) | `package.json` |
| ORM | Prisma 7.8 (`prisma`, `@prisma/client` ^7.8) + `@prisma/adapter-pg` ^7.5, `pg` ^8.20 | `package.json` |
| БД | PostgreSQL 17 (`postgres:17-alpine` у compose/CI) | `docker-compose.yml`, `ci.yml` |
| Сесії | Redis 7 + `express-session` + `connect-redis` 9 (`redis` v5 client) | `src/main.ts:72-186` |
| TypeScript | 6 | `package.json` devDependencies |
| Build | `nest build` (tsc), `rootDir ./src` → `dist/main.js` | `nest-cli.json`, `tsconfig.build.json` |
| Тести | Jest 30 + ts-jest (ESM mode) | `package.json` jest |

`prisma` (CLI) — у `dependencies`: потрібен у runtime для `prisma migrate deploy`.

## 2. Скрипти

`build`, `typecheck` (`tsc --noEmit`), `lint:ci` (eslint `--max-warnings 0`, без `--fix`),
`test` (jest ESM), `migrate:deploy` (`prisma migrate deploy`), `start:prod`.
`lint` має `--fix` — не для CI.

## 3. Конфігурація застосунку (`src/main.ts`)

- `app.listen(APPLICATION_PORT)` — `src/main.ts:194`, без host (bind на всі інтерфейси Node за замовчуванням).
- Перевірка сили `SESSION_SECRET`/`COOKIES_SECRET` ≥ 32 символи — фатальна у test/production (`:39-50`).
- helmet: `crossOriginResourcePolicy: cross-origin`; CSP вимкнено лише в dev/test (`:63-70`).
- Redis client + `await redis.connect()` → застосунок не стартує без Redis (`:72-87`).
- cookie-parser підписаний `COOKIES_SECRET` (`:89`).
- Body limit: 100 KB за замовчуванням, 2 MB для `/teacher-load/import/commit` (`:92-109`).
- `ValidationPipe({ transform, whitelist, forbidNonWhitelisted })` (`:111-120`).
- `AllExceptionsFilter` глобально (`:127`), `enableShutdownHooks()` (`:132`).
- Swagger `/docs` лише якщо `APP_POLICY.exposeSwagger` (dev/test), production — ні (`:136-160`).
- express-session: cookie `SESSION_NAME`, `domain SESSION_DOMAIN`, `httpOnly`/`secure` з env, `sameSite: 'lax'` захардкоджено, RedisStore з префіксом `SESSION_FOLDER` (`:162-186`).
- CORS: `origin: ALLOWED_ORIGIN` (один рядок), `credentials: true` (`:188-192`).
- **`trust proxy` не встановлено** — за Traefik з `SESSION_SECURE=true` express-session не видасть cookie (req.secure=false).
- `unhandledRejection` — лише лог; `uncaughtException` — лог + `exit(1)` (`:219-235`).

## 4. Модулі, guards, rate limit (`src/app.module.ts`)

- APP_GUARD: `ThrottlerGuard` → `AuthGuard` (`:118-131`). AuthGuard fail-closed, винятки — `@Public()` (`src/auth/decorators/public.decorator.ts`).
- Throttler: `ttl 60s, limit 60`, **in-memory storage** (`:51`) → ліміти per-instance.
- `ConfigModule.forRoot({ ignoreEnvFile: true, validationSchema: envSchema })` — Zod (`:52-63`).
- `ScheduleModule.forRoot()` (`:46`).

## 5. Auth

- Сесійна автентифікація; login: `auth.service.ts:52-121` (argon2 verify, 2FA EMAIL/TOTP, `req.session.regenerate`).
- Невідомий email → 404 (розкриває наявність акаунта).
- argon2 `hash()` з параметрами за замовчуванням (argon2id).
- TOTP-секрет шифрується ключем `AUTH_SECRET ?? SESSION_SECRET` (`totp.service.ts:21-22`).
- Google OAuth (`src/auth/provider/oauth.controller.ts`): **без `state`**, **обходить 2FA**.
- reCAPTCHA v3 через header `recaptcha`, обов'язкова лише в production (`recaptcha.config.ts`).
- RBAC: `@Authorization(...roles)` → `AuthGuard + RolesGuard`.
- CSRF-токенів немає; захист — `SameSite=lax` + CORS allowlist. `my.kpefk.com.ua` і `backend.kpefk.com.ua` — same-site (спільний eTLD+1 `kpefk.com.ua`), тож `lax` cookie надсилається з XHR `withCredentials`.

## 6. Prisma

- `generator client { provider = "prisma-client-js" }` без `output`/`binaryTargets` (`prisma/schema.prisma:1-3`), клієнт у `node_modules`.
- `PrismaService` — singleton Nest-провайдер, `PrismaPg({ max: DATABASE_POOL_MAX ?? 10, idleTimeoutMillis 30000, connectionTimeoutMillis 10000 })` (`src/prisma/prisma.service.ts`). `$disconnect` в `onModuleDestroy`.
- `prisma.config.ts`: імпортує `src/config/environment`, `datasource.url = POSTGRES_URI`, `seed: 'bun ./prisma/seed.ts'` — **файл видалено у WIP**.
- Міграцій: 42 (`20260612000000_baseline` … `20261126140000_add_diploma_review_load`), lock = postgresql. 9 останніх — з WIP-snapshot.
- Raw SQL: не знайдено (`$queryRaw*`/`$executeRaw*` відсутні).
- CI-job `migrations`: `migrate deploy` на чисту БД + `migrate diff --from-config-datasource --to-schema --exit-code` (`ci.yml:140`).

## 7. Файли

- Multer memory storage, `limits.fileSize` на кожному upload; Google Drive для фото/паспортів аудиторій.
- Docx-шаблони дипломів — у БД (`Bytes`), email-шаблони — React Email, компілюються в `dist`.
- Запису на диск немає → **volume не потрібен**.
- `google-drive.service.ts:118,159` формує URL `http://localhost:${APPLICATION_PORT}/classrooms/...` — **некоректно в production**.
- Diploma XML upload — без MIME-валідації (`src/diploma/diploma.controller.ts:94,110`).

## 8. Фонові задачі

| Задача | Розклад | Файл |
|---|---|---|
| EDBO sync студенти/стаф/документи | `EVERY_DAY_AT_2AM` | `src/edbo/sync/edbo-sync.service.ts:213` |
| University weekly sync | `0 3 * * 1` | `edbo-sync.service.ts:252` |
| Admissions daily sync | `EVERY_DAY_AT_3AM` | `src/admissions/admission-sync.service.ts:135` |
| Admissions auto-poll | `@Interval(15000)` | `admission-sync.service.ts:152` |

Блокування між інстансами немає (лише in-memory `isSyncing`) → **backend = 1 replica**.

## 9. Логування й помилки

- Вбудований Nest `Logger`, текстовий формат; без request-id; без redaction.
- `AllExceptionsFilter`: 5xx логуються зі stack, клієнту — generic 500.

## 10. Тести й CI

- Jest unit-тести `src/**/*.spec.ts`; e2e-конфіг `test/jest-e2e.json`.
- `.github/workflows/ci.yml`: typecheck, lint, test, build, migrations (postgres service). Без docker build.

## 11. Env variables

| Змінна | Обов. | Де | Секрет |
|---|---|---|---|
| NODE_ENV | так | `config/environment.ts` | ні |
| APPLICATION_PORT | так | `main.ts:194`, `google-drive.service.ts:34` | ні |
| APPLICATION_URL | так | `app.module.ts:70`, `providers.config.ts:18`, `mail.service.ts:90` | ні |
| ALLOWED_ORIGIN | так | `main.ts:189`, `oauth.controller.ts:67`, `mail.service.ts:39`, `user.controller.ts:203` | ні |
| COOKIES_SECRET / SESSION_SECRET | так | `main.ts`, `totp.service.ts:22` | так |
| SESSION_NAME / DOMAIN / MAX_AGE / HTTP_ONLY / SECURE / FOLDER | так | `main.ts:165-183` | ні |
| AUTH_SECRET | ні | `totp.service.ts:21` | так |
| POSTGRES_URI | так | `prisma.service.ts:15`, `prisma.config.ts:19` | так |
| DATABASE_POOL_MAX | ні (10) | `prisma.service.ts:6` | ні |
| REDIS_HOST / PORT / PASSWORD | так | `config/redis.config.ts` | пароль — так |
| MAIL_HOST / PORT / LOGIN / PASSWORD | так | `config/mailer.config.ts` | пароль — так |
| GOOGLE_RECAPTCHA_SECRET_KEY | так | `config/recaptcha.config.ts` | так |
| GOOGLE_CLIENT_ID / SECRET | так | `app.module.ts`, `providers.config.ts` | secret — так |
| GOOGLE_DRIVE_CLIENT_EMAIL / PRIVATE_KEY / FOLDER_ID | так | `google-drive.service.ts`, `google-workspace.service.ts` | ключ — так |
| GOOGLE_WORKSPACE_ADMIN | так | `google-workspace.service.ts:170` | ні |
| EDEBO_CODE | так | auth, admissions, diploma, edbo-sync | ні |
| EDBO_BASE_URL / APP_KEY / USER_LOGIN / USER_PASSWORD | так | `edbo/core/edbo.service.ts:159-162` | key/password — так |
| VSTUP_INTEGRATION_KEY | ні | `admissions/integration/integration-key.guard.ts:30` | так |

`POSTGRES_USER/PASSWORD/HOST/PORT/DB`, `REDIS_USER` — лише для compose/інтерполяції, код їх не читає.

## 12. Зовнішні залежності

```mermaid
graph LR
  FE[my.kpefk.com.ua<br/>Next.js] -->|XHR withCredentials| BE[backend.kpefk.com.ua<br/>NestJS :4000]
  BE --> PG[(PostgreSQL 17)]
  BE --> R[(Redis 7<br/>sessions)]
  BE --> EP[edbo-proxy СЦ-2 :8080] --> EDBO[edbo.gov.ua:9082]
  BE --> SMTP[SMTP]
  BE --> G[Google OAuth / Drive / Workspace / reCAPTCHA]
```

## 13. Знахідки й пріоритети

| # | Пріоритет | Знахідка | Місце |
|---|---|---|---|
| 1 | P0 | Немає Dockerfile/.dockerignore | корінь |
| 2 | P0 | Немає `trust proxy` → secure cookie за Traefik не видається | `src/main.ts` |
| 3 | P0 | `/health` ходить у БД/Redis; немає liveness без БД | `src/health/health.controller.ts` |
| 4 | P0 | URL Google Drive захардкоджено на localhost | `google-drive.service.ts:118,159` |
| 5 | P0 | OAuth без `state`; обхід 2FA | `oauth.controller.ts` |
| 6 | P0 | `prisma.config.ts` посилається на видалений `seed.ts` | `prisma.config.ts:16` |
| 7 | P0 | Немає workflow міграцій у контейнері | — |
| 8 | P1 | Login enumeration (404 на невідомий email) | `auth.service.ts` |
| 9 | P1 | Немає JSON-логів, request-id, redaction | — |
| 10 | P1 | `unhandledRejection` не завершує процес | `main.ts:219` |
| 11 | P1 | Diploma XML upload без MIME-перевірки | `diploma.controller.ts:94,110` |
| 12 | P1 | CI без docker build | `ci.yml` |
| 13 | P1 | Cron без блокувань → лише 1 replica | `edbo-sync`, `admission-sync` |
| 14 | P2 | `ioredis` у deps не використовується | `package.json` |
