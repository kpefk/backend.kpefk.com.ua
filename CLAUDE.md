# CLAUDE.md — backend.kpefk.com.ua

> Інструкція для Claude Code як AI pair programmer / maintainer.

---

## Project overview
**MyKPEFK Backend** — серверна частина інформаційної системи КПЕФК (коледж): контингент, навчальні плани, навантаження, розклад, журнал, дипломи, вступ, сповіщення, мобільний API.
**Стек:** NestJS 12 · Prisma 7 · PostgreSQL 17 · Redis (сесії через `connect-redis`) · `@nestjs/schedule` (cron) · `@nestjs/event-emitter` · ЄДЕБО HTTP API · Google Workspace / Drive / Classroom · FCM.
**Менеджер пакетів — bun** (`bun install`, `bun run …`, `bunx …`), не npm/npx.

Структура модулів, ролі, маршрути, env-змінні — у [README.md](README.md). Він тримається в актуальному стані: додаєш або прибираєш модуль, маршрут чи змінну → онови README в тому ж коміті.

Академічні сутності (`Student`, `Teacher`, похідна `Group`) синхронізуються з ЄДЕБО. Локальна система зберігає власні ручні атрибути та зв'язки (куратор групи, User-профіль, аудиторії, публічний профіль викладача) — ці дані sync не перетирає.

**Auth:** сесійна (express-session + RedisStore). `AuthGuard` і `ThrottlerGuard` глобальні (`APP_GUARD`) — маршрути закриті за замовчуванням. Декоратори: `@Authorization(...roles)` (AuthGuard + RolesGuard), `@Public()`, `@Authorized()` (параметр — поточний користувач). Голий `@Roles()` без `@Authorization()` не працює.

---

## Git workflow

- **Pull request-и не відкривати.** Зміни комітити й пушити одразу — в окрему гілку або в `main`.
- Повідомлення комітів — conventional commits українською (`feat(auth): …`, `fix(schedule): …`, `docs(readme): …`).
- Перед пушем: `bun run typecheck`, `bun run lint:ci`, тести зачепленого модуля. CI (`typecheck`, `lint`, `test`, `build`, `migrations`, `docker`) має лишатися зеленим.

---

## Production rules

- **Prisma — єдиний доступ до БД.** Без сирих SQL-запитів поза Prisma.
- **Модульна структура NestJS:** `Module → Controller → Service`. Логіка — тільки в сервісі, не в контролері.
- **Sync і UI — окремі bounded contexts.** Весь ЄДЕБО-sync живе в `edbo/sync/`. Групова UI-логіка — в `groups/`.
- **Новий маршрут — через `@Authorization(...)`.** `@Public()` лише коли маршрут справді має працювати без сесії, з коментарем «чому».
- **Нова env-змінна** → Zod-схема `config/env.validation.ts` + `.env.example` (+ README).
- **Production-first.** Без тимчасових хаків і обходів. Найпростіше production-ready рішення.

---

## Setup rules

> Файли: `src/setup/`

- **Першого адміністратора створює користувач з клієнта**, а не seed.
  `POST /setup/administrator` + `GET /setup/status`. У репозиторії немає і не має
  з'являтися жодного захардкоженого пароля.
- **Маршрути публічні свідомо** — на порожній базі нікому авторизуватись. Закриває їх
  стан системи: щойно є хоч один користувач → 409.
- **Критерій — `user.count() === 0`, а не «немає адміністратора».** Інакше видалення
  останнього адміна знову відкрило б маршрут на базі з даними здобувачів.
- **Транзакція `Serializable`** — два паралельні запити на порожню базу не мають
  створити двох адміністраторів. `P2034` і `P2002` мапляться на 409, не на 500.
- **Seed-скрипта немає** (`prisma/seed.ts` видалено свідомо, 2026-11). Довідники
  надходять із ЄДЕБО-sync та імпортів у застосунку. Якщо seed колись повернеться —
  він не має створювати користувачів (інакше маршрут /setup закриється до того,
  як його відкриють), має бути ідемпотентним і ніколи не запускатися автоматично
  (entrypoint контейнера виконує лише `prisma migrate deploy`).

---

---

## Tier rules

> Файл: `src/config/environment.ts`

- **Три тіри:** `development` / `test` (staging) / `production`. Обирає `NODE_ENV`.
- **Поведінку задає матриця `POLICIES`, а не розсипані перевірки.** Немає `isDev()` —
  він був бінарним і трактував `test` як production. Потрібна нова відмінність між
  тірами → додай прапорець у `EnvironmentPolicy`; `Record<AppEnvironment, …>` не дасть
  забути жоден тір.
- **Записи в ЄДЕБО дозволені ТІЛЬКИ в production.** Блок стоїть в `EdboService.post()` —
  єдиній точці, через яку йдуть усі виклики реєстру. Перемикача немає свідомо: ЄДЕБО
  не має пісочниці, всі тіри ходять у бойовий реєстр тими самими обліковими даними.
  **Не додавай змінну-обхід.** Новий write-ендпоінт → допиши його останній сегмент
  у `EdboService.WRITE_SEGMENTS` і в `environment.spec.ts`.
- **Env-файли:** `.env.<tier>` перекриває базовий `.env`. Завантаження — при імпорті
  `environment.ts`, тобто до `ConfigModule.forRoot()`. Прив'язка через
  `config/env.validation.ts` — не прибирай звідти `import './environment'`,
  інакше ConfigModule прочитає незаповнений `process.env`.
- **`prisma.config.ts` теж імпортує `environment`** — без цього `NODE_ENV=test
  prisma migrate deploy` пішов би мігрувати dev-базу.
- **Комітимо лише `*.example`.** `.env`, `.env.development`, `.env.test`,
  `.env.production` — у `.gitignore`.
- **`SESSION_FOLDER` має бути різний у кожному тірі** — інакше сесії змішуються в Redis.

---

---

## Sync rules

> Файли: `src/edbo/sync/edbo-sync.service.ts`, `src/edbo/sync/sync-state.service.ts`

- **Sync incremental.** Студенти: порівнюється `modifyDate` із `students_last_sync_at`. Стаф: `dateLastChange` із `staff_last_sync_at`.
- **SYNC_OVERLAP_MS = 10 хв** — вікно для компенсації clock drift між сервером і ЄДЕБО. Якщо змінюється — пояснити в коміті навіщо.
- **`getPersonDocumentsSync()` — дорогий виклик** (1 HTTP-запит на студента). Поточна стратегія: тільки backfill для студентів без документів. Не розширювати без аналізу навантаження.
- **SyncState оновлюється тільки після успіху.** `students_last_sync_at` / `staff_last_sync_at` записуються тільки після повного успішного проходу — це захист від втрати записів.
- **Cron: щодня о 02:00** (`EVERY_DAY_AT_2AM`). Паралельний запуск `syncStudents` + `syncStaff` + `syncStudentDocuments`. Помилка одного не зупиняє інших.
- **Не мішати sync і UI.** `groupsService.syncFromStudents()` — єдина точка входу зі sync у групи.

---

---

## Prisma rules

- **Не видаляти поля** без явної причини — вони можуть бути в sync-mapping або у відповідях API.
- **Не змінювати `@map(...)`** без потреби — це змінює назви колонок і ламає міграції.
- **Усі зміни схеми — тільки через міграцію:**
  ```
  bunx prisma migrate dev --name <назва>
  ```
- **Ніколи `prisma db push` на спільних базах.** Саме через це домен дипломів
  (5 таблиць, 4 енуми) жив лише в dev/production, а тір, розгорнутий з нуля,
  піднімався без нього. Закрито міграцією `20260918100000_diploma_domain_baseline`.
  CI-job `Migrations` тепер ловить такий розрив: накочує історію на чисту базу
  і порівняє результат зі `schema.prisma`.
- **Міграція, що чіпає об'єкти, які вже є в dev/prod, має бути ідемпотентною**
  (`IF NOT EXISTS`, перевірки `pg_type` / `pg_constraint`) — інакше `migrate deploy`
  впаде на наявній базі.
- **Перевіряти `onDelete` при додаванні зв'язків.** Cascade може ненавмисно видалити пов'язані записи.
- **Upsert замість delete+insert** для sync-даних — безпечніше при паралельних запитах.
- **`SyncState` — проста key-value таблиця.** Не ускладнювати без реальної потреби.

---

---

## Group rules

- **Group — похідна сутність.** Групи створюються автоматично зі `Student.groupName` під час `syncFromStudents`. Ручне створення — окреме рішення, яке треба узгодити.
- **`Group.curatorId` — ручний атрибут, 1:1.** Sync його не перезаписує (`upsert({ update: {} })`); `curatorId` — `@unique`, `assignCurator` перевіряє конфлікт перед записом.
- **`detectChangeReason()` — евристика, не жорстке правило.** Якщо ≥75% студентів старої групи перейшло в одну нову → `COURSE_PROMOTION`, інакше → `TRANSFER`. Перший sync або відсутність старої групи → `EDEBO_SYNC`. Поріг може змінюватись — документуй зміну в коміті.
- **`StudentGroupHistory` — журнал переміщень.** Не видаляти без явної причини.
- **Не зав'язувати критичну логіку на текстовий `groupName`.** Для нових зв'язків з групою — FK на `Group.id`.

---

## Change workflow

- Перед змінами прочитати пов'язані файли (`schema.prisma`, сервіс, контролер, модуль) і знайти всі місця, які зачіпає зміна. Не припускати існування моделей, сервісів чи полів — перевіряти в коді.
- Невеликі зміни — робити одразу. Великі або ризиковані (схема, sync, auth, видалення даних) — спершу коротко описати план.
- Точкові зміни. Рефакторинг — тільки за окремим запитом.
- Після змін: схема змінена → міграція; sync змінено → оцінити вплив на кількість HTTP-запитів до ЄДЕБО; коротко — які файли змінено і які ризики.

---

## Coding style (TypeScript 6, strict-first)

- **Явні типи** для публічних методів сервісів, helper-функцій з бізнес-логікою, DTO-mappers, config-builders і Prisma-helpers. DTO — з `class-validator`.
- **`any` заборонений**; в інтеграційних місцях — `unknown` + звуження типу. `as`, `!` і широкі касти — лише коли без них неможливо, і це очевидно виправдано.
- **`null` / `undefined` — явно**, без маскування через truthy/falsy. Не послаблювати `strict`-налаштування.
- **Маленькі приватні helper-и** замість монолітних функцій; зрозумілі назви (`syncFromStudents`, `assignCurator`), не `process` / `handle`.
- **Logger:** `new Logger(ClassName.name)` — не `console.log`.
- **JSDoc** для нетривіальних методів (особливо sync, groups, schedule, notifications). Коментар — тільки на «чому».

---

## Anti-patterns

- Не додавати черги, кеші, event bus, якщо задача вирішується простіше. Не генерувати архітектуру (CQRS, Event Sourcing, Repository) і абстракції наперед.
- Не робити breaking changes у sync без явного запиту — це зачіпає production дані.
- Не змінювати бізнес-сенс моделей «для краси» — `Student`, `Teacher`, `Group` відображають структуру ЄДЕБО.
- Не видаляти `SyncState` записи вручну без розуміння наслідків для incremental sync.
- Не обходити `AuthGuard` / `RolesGuard` без явної причини в задачі.
- Не додавати `@UseGuards(ThrottlerGuard)` поряд із `@Throttle()` — запит рахується двічі.
