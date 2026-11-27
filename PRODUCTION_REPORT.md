# PRODUCTION REPORT — MyKPEFK → Dokploy

> Дата: 2026-11-27 · Гілки: `chore/production-dokploy` в обох репозиторіях (локально, не запушено).
> Реальний deployment, production-БД і production-інфраструктура **не зачіпались**.
> Наявні міграції не змінювались. Усі перевірки — на локальних одноразових контейнерах.

---

## A. Architecture Audit

Детально: [docs/production-audit.md](docs/production-audit.md) (і такий самий файл у frontend).

| | Backend `backend.kpefk.com.ua` | Frontend `my.kpefk.com.ua` |
|---|---|---|
| Runtime | Node 24.21 (образ), Bun 1.3.10 — install | Node 24.21 (образ), Bun 1.3.10 — install |
| Framework | NestJS 12, Express 5 | Next.js 16.4.6 (App Router), React 19.2.4 |
| Мова | TypeScript 6 | TypeScript 6 |
| Дані | Prisma 7.8 (WASM query compiler + `@prisma/adapter-pg`), PostgreSQL 17, 42 міграції | — |
| Auth | express-session + Redis (connect-redis), argon2id, 2FA EMAIL/TOTP, Google OAuth, reCAPTCHA v3; fail-closed `AuthGuard` + `@Public()`, `RolesGuard` | Клієнтський guard (`useMe()`), без токенів у сховищі; cookie бекенду |
| Режим | HTTP API, cron (ЄДЕБО 02:00/пн 03:00/03:00) + 15 с poll | Node-сервер (standalone), дані — у браузері |
| Файли | memory → Google Drive / БД (`Bytes`); диск не використовується | — |
| Зовнішні | PostgreSQL, Redis, ЄДЕБО через СЦ-2 proxy, SMTP, Google APIs | backend, Google reCAPTCHA, Google Fonts (build) |

```mermaid
graph LR
  U[Браузер] -->|HTTPS| T[Traefik/Dokploy]
  T --> FE[my.kpefk.com.ua :3000]
  T --> BE[backend.kpefk.com.ua :4000 · 1 replica]
  U -. XHR + cookie .kpefk.com.ua .-> T
  BE --> PG[(PostgreSQL 17)]
  BE --> R[(Redis 7)]
  BE --> EP[edbo-proxy :8080] --> EDBO[edbo.gov.ua]
  BE --> SMTP & G[Google APIs]
```

---

## B. Changes Implemented

### Backend — коміти (`main..chore/production-dokploy`)

| Коміт | Зміст |
|---|---|
| `00cbc5f` chore: snapshot work in progress | Ваш незакомічений WIP (99 змін, 9 міграцій) без змін — за вашим рішенням |
| `492344f` docs: production readiness audit | `docs/production-audit.md` |
| `79d3c79` feat(deploy): Docker image, health, proxy-aware runtime | `Dockerfile`, `docker/entrypoint.sh`, `.dockerignore`, `.gitattributes`, `/health` + `/health/ready`, `trust proxy`, `0.0.0.0`, env-правила, URL Google Drive, `unhandledRejection` → exit, fix збірки WIP |
| `34da18d` fix(auth): OAuth state + без обходу 2FA | `state` у сесії, одноразовий, timing-safe; 2FA-акаунти не входять через Google |
| `2fd6afb` test(health) | lint-фікс тесту |
| `ad213ba` feat(deploy): Dokploy-ready edbo-proxy | Бінарники ІІТ не в образі (mount + unpack), Dokploy Compose без портів, `dokploy-network` |
| `ef2ad6e` feat(logging) | JSON-логи (test/prod), `LOG_LEVEL`, `X-Request-Id`, маскування `code/state/token/…` у логах |
| `ce141b2` fix(diploma) | Перевірка вмісту XML-завантаження, 400 замість 500 |
| `ef69b7f` ci | Кеш bun; job `docker`: build → compose up `--wait` → readiness → graceful stop |
| `715cd3e` build(docker) | `CHECKPOINT_DISABLE=1` (Prisma не ходить у checkpoint.prisma.io) |
| `2b229e8` fix(auth): login enumeration | Однакова 401 + dummy argon2 verify; статус «деактивовано» лише після правильного пароля |
| `d3ad0a3` chore(prisma): seed | Прибрано посилання на видалений `seed.ts` (за вашим рішенням) |
| `4c139c9` fix(deps) | proxy-addr, body-parser, qs, multer, zod, fast-xml-parser, @xmldom/xmldom, axios, form-data (patch/minor) |
| `06cba3d` chore(deps) | Видалено невикористаний `ioredis` |

Ключові файли: `Dockerfile`, `docker/entrypoint.sh`, `docker/compose.local.yml`,
`src/main.ts`, `src/health/health.controller.ts`, `src/config/env.validation.ts`,
`src/config/environment.ts`, `src/auth/provider/oauth.controller.ts`, `src/auth/auth.service.ts`,
`src/libs/common/logging/*`, `src/libs/common/middleware/request-id.middleware.ts`,
`src/libs/common/filters/all-exceptions.filter.ts`, `src/diploma/diploma-import.service.ts`,
`deploy/edbo-proxy/*`, `.github/workflows/ci.yml`, `DEPLOYMENT.md`, `.env.example`.

### Frontend — коміти

| Коміт | Зміст |
|---|---|
| `8893374` chore: snapshot work in progress | Ваш WIP (128 змін) без змін |
| `b16e892` docs: production readiness audit | `docs/production-audit.md` |
| `09ba0e4` feat(auth) | Повідомлення для `?error=two_factor_required` |
| `4ca12da` feat(deploy): Docker image + standalone | Недекларовані `xlsx-js-style`, `vaul` додано; прибрано застарілий `package-lock.json`; `output: 'standalone'`, `poweredByHeader: false`, HSTS; `Dockerfile` (build args), `/healthz`; `google.svg` (регістр); `.idea` прибрано з git; `.env.example`; `typecheck` |
| `9575730` ci | GitHub Actions: typecheck, lint, build + сканування bundle, docker + healthcheck |
| `abc5e70` fix(auth): login errors | 401 від перевірки облікових даних більше не викликає неіснуючий `/auth/refresh` + перезавантаження; повідомлення показується (перевірено в браузері) |
| `c2fd1f6` fix(deps) | next 16.2.9 → ~16.4.6 (RCE-адвайзорі), axios, zod; shadcn → devDependencies |
| `d28203c` fix(meta) | Абсолютний шлях favicon (404 на вкладених маршрутах) |

---

## C. Security Audit

| # | Severity | Знахідка | Місце | Статус |
|---|---|---|---|---|
| 1 | **Critical** | Без `trust proxy` за Traefik `Secure`-кука сесії не видається — production-вхід не працював би | `src/main.ts` | ✅ `TRUST_PROXY`; валідація env; перевірено: з `X-Forwarded-Proto: https` → `Secure`, без — кука відсутня |
| 2 | **Critical** | Next.js RCE в Image Optimization API (SVG/AVIF), next/og RCE, SSRF | frontend `next@16.2.9` | ✅ next 16.4.6; оптимізатор відхиляє SVG (400) |
| 3 | **Critical** | `proxy-addr` < 2.0.8 (використовується `trust proxy`) | express | ✅ override 2.0.8 |
| 4 | High | OAuth без `state` (login CSRF) | `oauth.controller.ts` | ✅ одноразовий `state`, тести |
| 5 | High | Обхід 2FA через Google OAuth | `oauth.controller.ts` | ✅ 2FA-акаунти → `two_factor_required` (повний OAuth+2FA-флоу — див. H) |
| 6 | High | body-parser/qs/multer/zod/fast-xml-parser/@xmldom вразливі версії на шляху запиту | deps | ✅ patch/minor |
| 7 | High | `xlsx` 0.18.5 (prototype pollution/ReDoS) парсить завантажені файли | curriculum/teacher-load import | ⚠️ фіксу в npm немає — H |
| 8 | Medium | Login enumeration (404 / різний текст / різний час) | `auth.service.ts` | ✅ уніфіковано + dummy hash |
| 9 | Medium | OAuth `code`/`state` потрапляли б у логи через URL | exception filter | ✅ `redactUrl` |
| 10 | Medium | XML-імпорт без перевірки вмісту, 500 на сміття | `diploma-import.service.ts` | ✅ |
| 11 | Medium | URL файлів `http://localhost:…` у БД/відповідях | `google-drive.service.ts` | ✅ `APPLICATION_URL`; SQL для старих записів — DEPLOYMENT §13 |
| 12 | Medium | `onDelete: Cascade` `User → Student/Teacher` і `User → AuditLog` — ручне видалення користувача знищить дані здобувача/викладача та журнал аудиту | `prisma/schema.prisma` | ⚠️ не змінено (потрібна міграція й ваше рішення) — H. У застосунку видалення — лише деактивація (`isActive=false`) |
| 13 | Medium | Пропрієтарні бінарники ІІТ запікалися б в образ | edbo-proxy | ✅ mount у runtime |
| 14 | Low | CSRF — без токенів; захист `SameSite=Lax` + CORS allowlist + JSON body | — | Прийнятно для same-site схеми; задокументовано |
| 15 | Low | Rate limit in-memory (per instance) | throttler | Прийнятно при 1 replica |
| 16 | Info | `liquidjs`/`handlebars` critical у `bun audit` | `@nestjs-modules/mailer` | Недосяжні: template-адаптер не налаштовано, імпортів немає (перевірено) |
| 17 | **High** | `PATCH /groups/:id/curator`: `@Roles(ADMINISTRATOR)` без `RolesGuard` (клас має `@Authorization()` без ролей) — призначати кураторів міг будь-який авторизований, зокрема студент | `src/groups/groups.controller.ts` | ✅ `@Authorization(ADMINISTRATOR)`; статичний тест усіх контролерів |
| 18 | **High** | `POST/DELETE /staff/:teacherId/qualification-upgrades` без ролей — будь-хто міг додавати/видаляти записи підвищення кваліфікації будь-якого викладача | `src/staff/qualification-upgrades.controller.ts` | ✅ `STAFF_MANAGE_ROLES` (як атестації); читання — як і раніше |
| 19 | Medium | `/staff`, `/staff/:id` віддавали всім ролям дату народження, стать, громадянство, код фізособи ЄДЕБО | `src/staff/staff.service.ts` | ✅ ці поля — лише керівництву; іншим ролям (розклад, кабінети, навантаження) — без них |
| 20 | Low | Завідувач кабінету (TEACHER) може змінити `teacherId` свого кабінету (передати завідування) | `src/classroom/classroom.service.ts` | Не змінено — поведінка форми; за потреби обмежити поле адміністратором |

Перевірено без знахідок: глобальний `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`,
`transform`); raw SQL відсутній; `dangerouslySetInnerHTML` відсутній; helmet; generic 500 без
stack; Swagger вимкнено в production; секрети ≥ 32 символи в test/prod; паролі argon2id;
ліміти розміру й MIME на всіх upload; CORS — фіксований origin (не reflect); секретів у git
немає (`.env*` ігнорується, `.env.example` — placeholders); bundle frontend без секретів і
source maps.

**Аудит залежностей (`bun audit --prod`):** backend 189 (5 crit / 77 high) → 121 (4 / 47);
залишок critical — лише недосяжні liquidjs/handlebars. Frontend 137 (6 / 60) → 7 (0 / 5),
залишок — build-time postcss/nanoid/source-map-js.

**IDOR-аудит (2026-11-27):** AST-аналіз усіх 349 маршрутів (ролі, активність `RolesGuard`,
кастомні guards) + ручна перевірка маршрутів з `:id`, доступних STUDENT/TEACHER або будь-якому
авторизованому. Перевірено без знахідок: оцінки й відвідуваність студента (для STUDENT `studentId`
підмінюється власним), редагування занять/оцінок лише своїм викладачем (`assertCanEditLesson`,
`assertCanGrade`), скасування вибіркових (перевірка власника), опитування (цільові групи),
кабінети (`checkEditAccess`), маршрути старости/куратора (`GroupLeaderGuard` + студент у групі).
Знахідки 17–20 вище. Регресійний тест `src/auth/route-access.spec.ts` падає, якщо будь-який
маршрут оголошує ролі без `RolesGuard`.

---

## D. Production Readiness

| Застосунок | Статус | Умови |
|---|---|---|
| Backend | **Ready with caveats** | Лише 1 replica; ручні кроки G; `xlsx` і cascade-ризики з H |
| Frontend | **Ready with caveats** | Build Args обов'язкові; lint-job у CI червоний через успадковані помилки (H) |
| edbo-proxy | **Ready with caveats** | Ключі/дистрибутив на хост вручну; локально не запускався з бойовим ключем свідомо |

---

## E. Docker & Dokploy

Повні таблиці полів — [DEPLOYMENT.md §5](DEPLOYMENT.md#5-налаштування-застосунків-у-dokploy).

| | Backend | Frontend | edbo-proxy |
|---|---|---|---|
| Тип | Application · Dockerfile | Application · Dockerfile | Compose |
| Repo / branch | `backend.kpefk.com.ua` / `main` | `my.kpefk.com.ua` / `main` | `backend.kpefk.com.ua` / `main` |
| Dockerfile / context | `Dockerfile` / `.` | `Dockerfile` / `.` | `./deploy/edbo-proxy/docker-compose.yml` |
| Build args | — | `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_RECAPTCHA_SITE_KEY`, `GOOGLE_SITE_VERIFICATION` | — |
| Env | DEPLOYMENT §6.1 | — | `EDBO_PROXY_DIR=/opt/kpefk/edbo-proxy` |
| Домен / порт | `backend.kpefk.com.ua` / 4000 | `my.kpefk.com.ua` / 3000 | — / 8080 (внутрішній) |
| Healthcheck | `HEALTHCHECK` → `/health`; readiness `/health/ready` | `HEALTHCHECK` → `/healthz` | `netstat :8080` |
| Replicas | **1**, stop-first | 1+ | 1, Auto Deploy off |
| Restart | Dokploy default | Dokploy default | `unless-stopped` |
| Volumes | — | — | ключі/дистрибутив з хоста (ro) |
| Образ | `node:24.21.0-bookworm-slim`, non-root `node`, tini, 1.32 GB | те саме, 441 MB | `i386/debian:bookworm-slim` |

---

## F. Testing Results

| Перевірка | Backend | Frontend |
|---|---|---|
| install (frozen lockfile) | **PASS** (`bun install --frozen-lockfile`, exit 0, «no changes») | **PASS** (exit 0) |
| typecheck | **PASS** (чистий clone гілки, exit 0) ¹ | **PASS** (exit 0) |
| lint | **PASS** (`lint:ci`, 0 problems) | **FAIL** — 35 errors / 23 warnings, усі успадковані (28× `react-hooks/set-state-in-effect`, 6× `no-unescaped-entities`, 1× `jsx-no-comment-textnodes`); нових від змін — 0 |
| tests | **PASS** 631 passed, 8 skipped ² (53 suites) | **NOT RUN** — тестів у репозиторії немає |
| production build | **PASS** (`nest build`) | **PASS** (`next build`, standalone) |
| `docker build` | **PASS** | **PASS** |
| `docker run` + healthcheck | **PASS** → `healthy`; `/health` 200, `/health/ready` 200 (db up, redis up) | **PASS** → `healthy`; `/healthz` 200 |
| розмір образу | 1.32 GB | 441 MB |
| `prisma validate` / `generate` у контейнері | **PASS** / **PASS** (v7.8.0) | — |
| `migrate deploy` на чистій БД | **PASS** — 42/42 міграції | — |
| drift schema ↔ migrations | **PASS** — `migrate diff --from-config-datasource --to-schema` → «No difference detected», exit 0 | — |
| `docker stop` (SIGTERM) | **PASS** — 1.3–1.6 с, exit 143 (до фіксу tini: 10 с, exit 137) | **PASS** — 1.1 с, exit 143 |
| frontend → backend (CORS, cookies) локально | **PASS** — preflight дозволяє лише `http://localhost:3000` з credentials; кука `HttpOnly; SameSite=Lax`; за проксі `Secure`; вхід → `/dashboard` у браузері | **PASS** (той самий тест) |
| пошук секретів у bundle | — | **PASS** — 0 збігів секретів, 0 `localhost:4000`/внутрішніх IP, 0 source maps (збірка з production URL) |
| CI workflows | **NOT RUN** на GitHub (без push); job `docker` відтворено локально — PASS | **NOT RUN** на GitHub (без push) |
| edbo-proxy | build **PASS**; розпакування дистрибутива з mount **PASS**; запуск з ключем **NOT RUN** свідомо (друге підключення до бойового ЄДЕБО) | — |

¹ Локальний `bun run typecheck` у робочій копії показує помилки у `tmp/*.ts` — це ваші
git-ігноровані чернетки; у чистому clone (як у CI) — 0 помилок.
² 8 тестів `diploma-generator.service.spec.ts` пропускаються самим тестом без локальних
фікстур-шаблонів (поведінка була до змін).

---

## G. Manual Actions Required

1. **DNS:** A-записи `backend.kpefk.com.ua` і `my.kpefk.com.ua` → IP сервера Dokploy (§7).
2. **PostgreSQL** (Dokploy Database або наявний сервер) + роль `kpefk_app` (§3).
3. **Redis** (Dokploy Database) (§4).
4. **edbo-proxy:** `sc2pi.tar`, `Key-6.dat`, `certkey/*.cer`, `config/scp.ini` → `/opt/kpefk/edbo-proxy/` на хості; Compose з Auto Deploy off. Переконатися, що інший екземпляр проксі з тим самим ключем зупинено.
5. **Секрети backend** у Dokploy Environment: згенерувати `COOKIES_SECRET`, `SESSION_SECRET`, `AUTH_SECRET` (`openssl rand -base64 48`), перенести ЄДЕБО/Google/SMTP/reCAPTCHA (§6.1).
6. **Build Args frontend** (§6.2).
7. **Google Cloud Console:** OAuth redirect URI `https://backend.kpefk.com.ua/auth/oauth/callback/google`; домен `my.kpefk.com.ua` у reCAPTCHA.
8. **SSL:** увімкнути HTTPS + Let's Encrypt на обох доменах у Dokploy.
9. **Backups:** розклад Dokploy Database Backups у S3 (§11).
10. **GitHub:** push гілок, PR у `main`, branch protection з обов'язковим CI; підключити репозиторії в Dokploy (GitHub App).
11. Після першого запуску — SQL-виправлення старих URL аудиторій, якщо `count > 0` (§13).
12. Мобільний застосунок (`mobile-mykpefk`), якщо звертається до `/auth/login`, має обробляти 401 замість 404 для невідомого email.

---

## H. Remaining Issues

| # | Проблема | Пропозиція |
|---|---|---|
| 1 | `xlsx@0.18.5` (high) парсить завантажені Excel; фікс існує лише поза npm | Перейти на офіційний tarball SheetJS (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`) або `exceljs`; до того — upload лише для адміністративних ролей (вже так), ліміт 10 МБ, throttling |
| 2 | Cascade `User → Student/Teacher/AuditLog` | Міграція `onDelete: Restrict` (або `SetNull` для `AuditLog.userId` з nullable) — потрібна ваша згода й перегляд SQL; блокування таблиць коротке (лише зміна FK) |
| 3 | 40 FK-колонок без індексу (напр. `Student.groupId`, `LessonSession.scheduleEntryId`, `SurveyAnswer.studentId`) | Окрема міграція `CREATE INDEX CONCURRENTLY` за реальними запитами (після `pg_stat_statements` на production) |
| 4 | OAuth для 2FA-акаунтів заблоковано, а не «Google → код» | Окремий флоу: pending-стан у сесії + `POST /auth/oauth/2fa` + крок у формі входу |
| 5 | Frontend lint: 35 успадкованих помилок (CI lint-job червоний) | Окремий PR: прибрати `setState` у `useEffect` (скидання стану діалогів через `key`/обробники), екранувати лапки |
| 6 | Backend лише 1 replica (cron без lock, throttler in-memory) | За потреби масштабування: `pg_try_advisory_lock` навколо cron + Redis-storage для throttler |
| 7 | Міграції виконує роль застосунку (має DDL у своїй схемі) | Окремий Dokploy-сервіс/job з owner-роллю для `migrate deploy` + app-роль лише DML |
| 8 | Довідкові дані (навчальні плани, розклад, групи без ПІБ-деталей, кабінети) відкриті всім авторизованим | Свідомо (потрібні студентам і викладачам); переглядати при додаванні нових полів з персональними даними |
| 9 | Образ backend 1.32 GB (googleapis, Prisma CLI/engines у prod deps) | Окремий install-шар лише з `prisma` для міграцій або видалення `@prisma/studio-core`/`@prisma/dev` з runtime |
| 10 | Немає тестів frontend | Додати мінімальні e2e (Playwright) для входу/навігації в CI |
| 11 | Swagger попереджає про дубль DTO `ImportCommitDto` | Перейменувати один із класів (diploma vs teacher-load) |
| 12 | Мобільний застосунок | Перевірити сумісність з 401 на логіні (G.12) |

---

## I. Release Checklist

- [ ] PR `chore/production-dokploy` → `main` в обох репо, CI зелений (крім відомого frontend lint — H.5)
- [ ] DNS `backend.` і `my.kpefk.com.ua` вказують на сервер
- [ ] PostgreSQL створено, роль `kpefk_app`, External Port вимкнено
- [ ] Redis створено, External Port вимкнено
- [ ] Бекап наявної БД зроблено й перевірено відновленням (якщо переносите дані)
- [ ] edbo-proxy: файли на хості, Compose задеплоєно, старий екземпляр зупинено
- [ ] Backend env заповнено: `NODE_ENV=production`, `SESSION_SECURE=true`, `TRUST_PROXY=1`, `SESSION_DOMAIN=.kpefk.com.ua`, `ALLOWED_ORIGIN=https://my.kpefk.com.ua`, `APPLICATION_URL=https://backend.kpefk.com.ua`, нові секрети ≥ 32 символи
- [ ] Backend: replicas = 1, stop-first, домен + Let's Encrypt, порт 4000
- [ ] Backend задеплоєно: міграції застосовано, `/health` і `/health/ready` → 200
- [ ] Frontend Build Args задано, домен + Let's Encrypt, порт 3000
- [ ] Frontend задеплоєно: `/healthz` → 200
- [ ] `/setup` → перший адміністратор; вхід працює, кука `Secure; HttpOnly; SameSite=Lax; Domain=.kpefk.com.ua`
- [ ] Google OAuth redirect URI і reCAPTCHA-домени оновлено; вхід через Google перевірено
- [ ] TCP-перевірка backend → edbo-proxy
- [ ] Розклад бекапів увімкнено
- [ ] Uptime-моніторинг на `https://backend.kpefk.com.ua/health/ready` і `https://my.kpefk.com.ua/healthz`
