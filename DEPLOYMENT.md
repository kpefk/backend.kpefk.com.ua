# DEPLOYMENT — MyKPEFK (backend.kpefk.com.ua + my.kpefk.com.ua) → Dokploy

Повний посібник з розгортання всієї системи. Frontend-репозиторій має власний
`DEPLOYMENT.md` з полями свого застосунку та посиланням сюди.

> Звіт про готовність і відомі обмеження — [PRODUCTION_REPORT.md](PRODUCTION_REPORT.md).
> Аудит архітектури — [docs/production-audit.md](docs/production-audit.md).

---

## 1. Архітектура

```mermaid
graph LR
  U[Браузер] -->|HTTPS 443| T[Traefik · Dokploy<br/>Let's Encrypt]
  T -->|:3000| FE[my.kpefk.com.ua<br/>Next.js standalone]
  T -->|:4000| BE[backend.kpefk.com.ua<br/>NestJS · 1 replica]
  U -. XHR withCredentials<br/>cookie Domain=.kpefk.com.ua .-> T
  subgraph dokploy-network
    BE --> PG[(PostgreSQL 17<br/>Dokploy Database)]
    BE --> R[(Redis 7 · сесії<br/>Dokploy Database)]
    BE --> EP[edbo-proxy :8080<br/>Docker Compose, 1 екз.]
  end
  EP --> EDBO[edbo.gov.ua:9082]
  BE --> SMTP[SMTP]
  BE --> G[Google OAuth / Drive /<br/>Workspace / reCAPTCHA]
```

| Компонент | Тип у Dokploy | Публічний домен | Порт контейнера |
|---|---|---|---|
| Backend (NestJS) | Application, Dockerfile | `backend.kpefk.com.ua` | 4000 |
| Frontend (Next.js) | Application, Dockerfile | `my.kpefk.com.ua` | 3000 |
| PostgreSQL 17 | Database → PostgreSQL | — (внутрішній) | 5432 |
| Redis 7 | Database → Redis | — (внутрішній) | 6379 |
| ЄДЕБО proxy СЦ-2 | Compose (`deploy/edbo-proxy`) | — (внутрішній) | 8080 |

Ключові властивості:

- **Сесійна автентифікація:** express-session + Redis, cookie `HttpOnly; Secure; SameSite=Lax`,
  `Domain=.kpefk.com.ua`. `my.` і `backend.` — один сайт (eTLD+1 `kpefk.com.ua`), тож
  `Lax`-кука надсилається з XHR `withCredentials`. CORS дозволяє лише `ALLOWED_ORIGIN`.
- **TLS термінується на Traefik.** Backend довіряє `TRUST_PROXY=1` хопу — без цього
  Secure-кука сесії не видається (перевірено, див. звіт).
- **Backend — строго 1 replica:** cron-синхронізації ЄДЕБО (02:00, пн 03:00, 03:00) і
  15-секундний poll вступної кампанії не мають міжінстансного блокування; rate limiter —
  in-memory.
- **Файлів на диску немає:** завантаження — у пам'ять → Google Drive / БД. Volume для
  backend/frontend не потрібен.

---

## 2. Вимоги до сервера

- Linux **x86_64 (amd64)** — обов'язково для edbo-proxy (32-bit бінарник i386; на ARM не працює).
- Dokploy (Docker Engine + Swarm + Traefik), відкриті 80/443.
- Ресурси (орієнтовно): 2 vCPU, 4 ГБ RAM мінімум; **збірка backend потребує до 4 ГБ RAM**
  (`NODE_OPTIONS=--max-old-space-size=4096`) — з 4 ГБ на хості додайте swap 2–4 ГБ.
- Диск: ≥ 30 ГБ (образи: backend ≈ 1.3 ГБ, frontend ≈ 0.45 ГБ, + кеш збірки, БД, бекапи).
- Вихідний доступ: GitHub, registry.npmjs.org, fonts.googleapis.com (збірка frontend),
  SMTP, Google API, а для edbo-proxy — `edbo.gov.ua:9081-9084,9089`, `csk.edbo.gov.ua:80`,
  `94.45.137.13:9341,9344`.

---

## 3. PostgreSQL

### Варіант A — Dokploy Database (рекомендовано)

1. Dokploy → Project → **Create Service → Database → PostgreSQL**.
2. Image: `postgres:17` · Database Name: `kpefk` · User: `kpefk_owner` · пароль: згенерувати.
3. **External Port — не вмикати** (БД доступна лише всередині `dokploy-network`).
4. Після створення скопіюйте **Internal Host** (вигляд `kpefk-db-xxxxxx`) — він потрібен для
   `POSTGRES_URI`.

### Користувач застосунку з мінімальними правами (рекомендовано)

Міграції виконує сам контейнер backend (`prisma migrate deploy`), тож роль застосунку
має право змінювати схему **лише у своїй базі**. Розділення «owner для міграцій /
app-роль без DDL» потребувало б окремого кроку міграцій — див. PRODUCTION_REPORT.md §H.

```sql
-- psql від суперкористувача (Dokploy → Database → Terminal або docker exec … psql)
CREATE ROLE kpefk_app LOGIN PASSWORD '<згенерований-пароль>';
CREATE DATABASE kpefk OWNER kpefk_app;          -- якщо створюєте базу вручну
REVOKE ALL ON DATABASE kpefk FROM PUBLIC;
\c kpefk
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO kpefk_app;
```

Роль **не** є суперкористувачем, не має `CREATEDB`/`CREATEROLE` і доступу до інших баз.

### Варіант B — наявний зовнішній PostgreSQL

Ті самі SQL-кроки; у `POSTGRES_URI` — приватна адреса сервера (не публічна), бажано
`?sslmode=require`, якщо трафік виходить за межі хоста.

### Пул з'єднань

`DATABASE_POOL_MAX` (за замовчуванням 10) × кількість інстансів (1) + сесія міграцій
має бути менше `max_connections` (100 за замовчуванням у postgres).

---

## 4. Redis

Dokploy → **Create Service → Database → Redis** (`redis:7`), пароль згенерувати,
External Port не вмикати. Internal Host → `REDIS_HOST`, пароль → `REDIS_PASSWORD`.
Redis зберігає лише сесії (префікс `SESSION_FOLDER`); втрата даних Redis = вихід усіх
користувачів, не втрата бізнес-даних.

---

## 5. Налаштування застосунків у Dokploy

### 5.1 Backend — `backend.kpefk.com.ua`

| Поле Dokploy | Значення |
|---|---|
| Service type | **Application** |
| Provider | GitHub → репозиторій `backend.kpefk.com.ua` |
| Branch | `main` (release-гілка) |
| Build Type | **Dockerfile** |
| Dockerfile Path | `Dockerfile` |
| Docker Context Path | `.` |
| Docker Build Stage | `runtime` (можна лишити порожнім — це остання стадія) |
| Build Args | не потрібні |
| Environment | див. §6.1 (Environment, **не** Build Args) |
| Domains → Host | `backend.kpefk.com.ua` |
| Domains → Path | `/` |
| Domains → Container Port | `4000` |
| Domains → HTTPS | увімкнено, Certificate Provider: **Let's Encrypt** |
| Advanced → Replicas | **1** (не збільшувати — див. §1) |
| Advanced → Restart policy | за замовчуванням Dokploy (Swarm `on-failure`) / `unless-stopped` |
| Advanced → Health Check (Swarm) | `["CMD","node","-e","fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]`, Interval 15s, Timeout 5s, Start Period 90s, Retries 4 — дублює `HEALTHCHECK` образу; можна лишити порожнім |
| Advanced → Update Config | Order **stop-first** (одна репліка, без двох інстансів з cron одночасно) |
| Volumes / Mounts | **не потрібні** |
| Ports (Publish) | **не публікувати** — маршрутизацію робить Traefik |
| Auto Deploy | увімкнено (push у `main` → rebuild + deploy) |

`HEALTHCHECK` вбудований в образ: `GET /health` (liveness, без БД).
`GET /health/ready` — readiness (PostgreSQL `SELECT 1` + Redis PING, таймаут 1.5 с) —
використовуйте для зовнішнього uptime-моніторингу.

### 5.2 Frontend — `my.kpefk.com.ua`

| Поле Dokploy | Значення |
|---|---|
| Service type | **Application** |
| Provider | GitHub → репозиторій `my.kpefk.com.ua` |
| Branch | `main` |
| Build Type | **Dockerfile** |
| Dockerfile Path | `Dockerfile` |
| Docker Context Path | `.` |
| **Build Args** | `NEXT_PUBLIC_API_URL=https://backend.kpefk.com.ua`<br/>`NEXT_PUBLIC_RECAPTCHA_SITE_KEY=<site key reCAPTCHA v3>`<br/>`GOOGLE_SITE_VERIFICATION=<код Search Console, необов'язково>` |
| Environment (runtime) | не потрібні (`PORT=3000`, `HOSTNAME=0.0.0.0` задані в образі) |
| Domains → Host / Port | `my.kpefk.com.ua` / `3000`, HTTPS + Let's Encrypt |
| Replicas | 1 (може бути більше — frontend stateless) |
| Health Check | вбудований `HEALTHCHECK` → `GET /healthz` |
| Volumes / Ports | не потрібні / не публікувати |
| Auto Deploy | увімкнено |

> ⚠️ `NEXT_PUBLIC_*` вбудовуються в JS **під час збірки**. Зміна значення в Dokploy
> вимагає **Rebuild**, не лише Restart. Без `NEXT_PUBLIC_API_URL` збірка падає навмисно.

### 5.3 ЄДЕБО proxy

Окремий **Compose** з цього ж репозиторію: `./deploy/edbo-proxy/docker-compose.yml`.
Покроково — [deploy/edbo-proxy/README.md](deploy/edbo-proxy/README.md#розгортання-через-dokploy)
(файли ключа на хості, `EDBO_PROXY_DIR`, Auto Deploy **вимкнено**, без доменів).

---

## 6. Змінні оточення

### 6.1 Backend (Environment, runtime)

> **Де вони фактично лежать (production, станом на 2026-12-01):** основний набір —
> файл на хості `/opt/kpefk/backend/.env.production`, змонтований BIND-ом у
> `/app/.env.production` (Advanced → Volumes); поле Dokploy **Environment** містить лише
> `FIREBASE_*`. Змінні з Dokploy мають пріоритет над файлом (dotenv без `override`).

Валідуються Zod-схемою на старті (`src/config/env.validation.ts`): без обов'язкової
змінної контейнер не стартує й Dokploy показує помилку в логах.

| Змінна | Обов. | Production-значення / приклад | Секрет |
|---|---|---|---|
| `NODE_ENV` | так | `production` (задано в образі) | ні |
| `APPLICATION_PORT` | так | `4000` (задано в образі) | ні |
| `APPLICATION_URL` | так | `https://backend.kpefk.com.ua` | ні |
| `ALLOWED_ORIGIN` | так | `https://my.kpefk.com.ua` | ні |
| `TRUST_PROXY` | так при `SESSION_SECURE=true` | `1` | ні |
| `LOG_LEVEL` | ні | `log` (дефолт у production) | ні |
| `COOKIES_SECRET` | так (≥ 32) | `openssl rand -base64 48` | **так** |
| `SESSION_SECRET` | так (≥ 32) | `openssl rand -base64 48` | **так** |
| `AUTH_SECRET` | ні (рекомендовано) | `openssl rand -base64 48` — ключ шифрування TOTP | **так** |
| `SESSION_NAME` | так | `session` | ні |
| `SESSION_DOMAIN` | так | `.kpefk.com.ua` | ні |
| `SESSION_MAX_AGE` | так | `30d` | ні |
| `SESSION_HTTP_ONLY` | так | `true` | ні |
| `SESSION_SECURE` | так | `true` (у production обов'язково) | ні |
| `SESSION_FOLDER` | так | `sessions:prod:` (унікальний для тіра) | ні |
| `POSTGRES_URI` | так | `postgresql://kpefk_app:<pwd>@<internal-host>:5432/kpefk` | **так** |
| `DATABASE_POOL_MAX` | ні | `10` | ні |
| `REDIS_HOST` / `REDIS_PORT` | так | `<internal-host>` / `6379` | ні |
| `REDIS_PASSWORD` | так | пароль Dokploy Redis | **так** |
| `MAIL_HOST` / `MAIL_PORT` | так | `smtp.gmail.com` / `587` | ні |
| `MAIL_LOGIN` / `MAIL_PASSWORD` | так | адреса / app password | пароль — **так** |
| `GOOGLE_RECAPTCHA_SECRET_KEY` | так | secret reCAPTCHA v3 | **так** |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | так | OAuth client (redirect URI: `https://backend.kpefk.com.ua/auth/oauth/callback/google`) | secret — **так** |
| `GOOGLE_DRIVE_CLIENT_EMAIL` / `GOOGLE_DRIVE_PRIVATE_KEY` / `GOOGLE_DRIVE_FOLDER_ID` | так | service account; ключ з `\n` | ключ — **так** |
| `GOOGLE_WORKSPACE_ADMIN` | так | супер-адмін домену для Admin SDK | ні |
| `GOOGLE_CLASSROOM_OWNER` | так | користувач Workspace — власник курсів Google Classroom, створених MyKPEFK | ні |
| `EDEBO_CODE` | так | `563` | ні |
| `EDBO_BASE_URL` | так | `http://edbo-proxy:8080/data/EDEBOWebApi` | ні |
| `EDBO_APP_KEY` / `EDBO_USER_LOGIN` / `EDBO_USER_PASSWORD` | так | облікові дані ЄДЕБО | **так** |
| `FIREBASE_PROJECT_NUMBER` | ні (разом з наступною) | `220928379095` — мобільний застосунок проходить App Check замість reCAPTCHA | ні |
| `FIREBASE_APP_CHECK_APP_IDS` | ні (разом з попередньою) | `1:220928379095:android:9080d31b27b66901d30892` (iOS — через кому) | ні |
| `VSTUP_INTEGRATION_KEY` | ні | ≥ 32 символи; порожньо — маршрути інтеграції вимкнено | **так** |
| `PRISMA_MIGRATE_ON_START` | ні | `true` (дефолт) | ні |

> **Пастка з `$`:** `EDBO_APP_KEY` містить `$`. У Dokploy Environment вводьте значення
> як є; не передавайте його через compose `--env-file` (інтерполяція обріже рядок).

> `GOOGLE_DRIVE_PRIVATE_KEY` — одним рядком з `\n` замість переносів (код замінює `\\n` на перенос).

### 6.2 Frontend (Build Args)

| Змінна | Обов. | Значення | Секрет |
|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | так | `https://backend.kpefk.com.ua` | ні |
| `NEXT_PUBLIC_RECAPTCHA_SITE_KEY` | для production — так | публічний site key v3 | ні |
| `GOOGLE_SITE_VERIFICATION` | ні | код Search Console | ні |

### 6.3 Узгодженість між застосунками

| Що | Де | Має збігатися з |
|---|---|---|
| `NEXT_PUBLIC_API_URL` (FE) | build arg | `APPLICATION_URL` (BE) |
| `ALLOWED_ORIGIN` (BE) | env | публічний origin FE `https://my.kpefk.com.ua` (без `/` у кінці) |
| `SESSION_DOMAIN` (BE) | env | спільний батьківський домен `.kpefk.com.ua` |
| reCAPTCHA site key (FE) | build arg | пара до `GOOGLE_RECAPTCHA_SECRET_KEY` (BE); домени `my.kpefk.com.ua` у консолі reCAPTCHA |
| OAuth redirect URI | Google Cloud Console | `${APPLICATION_URL}/auth/oauth/callback/google` |

---

## 7. DNS і HTTPS

1. У DNS-зоні `kpefk.com.ua`:
   ```
   backend.kpefk.com.ua.  A     <публічна IPv4 сервера Dokploy>
   my.kpefk.com.ua.       A     <публічна IPv4 сервера Dokploy>
   ; за наявності IPv6 — AAAA-записи, інакше не додавати
   ```
2. Дочекайтесь поширення: `dig +short backend.kpefk.com.ua` → IP сервера.
3. У Dokploy домени застосунків з HTTPS + Let's Encrypt (§5). Сертифікат видається
   HTTP-01 challenge — порт 80 має бути відкритий.
4. Перевірка: `curl -I https://backend.kpefk.com.ua/health` → `200`, заголовок
   `strict-transport-security`.

---

## 8. Перший deployment (порядок)

1. **DNS** (§7) — заздалегідь.
2. **PostgreSQL** і **Redis** у Dokploy (§3–4); запишіть internal hosts і паролі.
3. **edbo-proxy**: файли на хості + Compose (§5.3) → Deploy → логи: `sc2psd працює`.
4. **Backend**: Application (§5.1), Environment (§6.1) → **Deploy**.
   - Логи: `[entrypoint] prisma migrate deploy` → `All migrations have been successfully applied.`
     (на порожній БД — 42 міграції) → `Nest application successfully started` →
     `Тір: production · ЄДЕБО-записи: ДОЗВОЛЕНІ …`.
   - `curl https://backend.kpefk.com.ua/health` → `{"status":"ok"}`;
     `curl https://backend.kpefk.com.ua/health/ready` → `database: up`, `redis: up`.
5. **Frontend**: Application (§5.2) з Build Args → **Deploy** → `https://my.kpefk.com.ua/healthz`.
6. **Первинне налаштування:** відкрийте `https://my.kpefk.com.ua` → `/setup` →
   створіть першого адміністратора (маршрут закривається, щойно є хоч один користувач).
7. **Перевірка входу:** вхід → `/dashboard`; у DevTools → Application → Cookies:
   `session` з `Domain=.kpefk.com.ua`, `HttpOnly`, `Secure`, `SameSite=Lax`.
8. Перевірте з'єднання backend → proxy (TCP, без запиту в ЄДЕБО) — див. README проксі.

---

## 9. Оновлення

- Push у `main` → Dokploy (Auto Deploy) збирає образ і перезапускає застосунок.
  Ручний варіант: Dokploy → Application → **Deploy** (або **Rebuild** для frontend після
  зміни Build Args).
- Backend: новий контейнер **спершу застосовує міграції**, потім стартує. Якщо міграція
  впала — контейнер завершується з кодом ≠ 0; при stop-first старий контейнер уже зупинено,
  тож сервіс недоступний до виправлення (див. §10). Тому: міграції, що змінюють наявні дані,
  — лише з попереднім бекапом (§11).
- CI (GitHub Actions) перевіряє кожен PR: typecheck, lint, тести, build, міграції на чистій
  БД + drift, збирання образу і healthcheck. Вмикайте Auto Deploy лише з захищеної гілки
  (branch protection + обов'язковий зелений CI).

---

## 10. Prisma migrations у релізі

- Виконуються **автоматично** в entrypoint контейнера: `prisma migrate deploy`
  (застосовує лише ще не застосовані міграції з `prisma/migrations`). Ніколи
  `migrate dev`, `db push`, `migrate reset` на production.
- **Конкурентний запуск:** schema engine бере PostgreSQL advisory lock
  `pg_advisory_lock(72707369)` на час `migrate deploy` (перевірено в бінарнику
  `schema-engine-debian-openssl-3.0.x` образу); другий процес чекає, а якщо lock не
  отримано за таймаут (10 с за документацією Prisma) — завершується з помилкою
  «Timed out trying to acquire a postgres advisory lock», контейнер не стартує.
  Не встановлюйте `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK`. При replicas=1 і stop-first
  одночасного запуску не буває.
- **Seed відсутній** і ніколи не запускається автоматично.
- Вимкнути крок міграцій (напр. для діагностики): `PRISMA_MIGRATE_ON_START=false`.
- Нова міграція: лише через PR (`bunx prisma migrate dev --name <назва>` локально),
  CI-job `migrations` перевіряє, що історія накочується на чисту БД і збігається зі схемою.

### Якщо міграція впала

1. Dokploy → Backend → **Logs**: текст помилки Prisma (`P3018` тощо, назва міграції).
2. Статус (з будь-якого контейнера з образом backend, у тій самій мережі):
   ```bash
   docker run --rm --network dokploy-network -e POSTGRES_URI='<uri>' -e NODE_ENV=production \
     --entrypoint node_modules/.bin/prisma <образ-backend> migrate status
   ```
3. Міграція, що **частково** застосувалась (транзакція PostgreSQL зазвичай відкатує DDL
   повністю), позначається як failed. Після ручного виправлення стану БД:
   ```bash
   … migrate resolve --rolled-back <назва_міграції>   # якщо зміни відкочено
   … migrate resolve --applied <назва_міграції>       # якщо доведено вручну
   ```
4. Виправте міграцію **новим комітом** (наявні застосовані міграції не редагуються) →
   Deploy.
5. Якщо швидкого виправлення немає — rollback (§12).

---

## 11. Backup і restore

### Розклад

- Dokploy → Database → **Backups**: щоденно (напр. `0 1 * * *`, до нічного sync ЄДЕБО о 02:00)
  у S3-сумісне сховище (Dokploy → Settings → S3 Destinations), зберігати ≥ 14 днів.
- Додатково — **перед кожним релізом з міграцією** ручний бекап.

### Ручний бекап

```bash
# на хості Dokploy; <db-container> — контейнер Dokploy PostgreSQL
docker exec <db-container> pg_dump -U kpefk_app -d kpefk -Fc -Z 6 > kpefk-$(date +%F-%H%M).dump
```

### Restore

```bash
# 1. Зупинити backend (Dokploy → Stop), щоб не було записів і cron.
# 2. Відновити в НОВУ базу й перевірити, лише потім перемикати:
docker exec -i <db-container> createdb -U kpefk_app kpefk_restore
docker exec -i <db-container> pg_restore -U kpefk_app -d kpefk_restore --no-owner --exit-on-error < kpefk-YYYY-MM-DD-HHMM.dump
# 3. Перевірити: кількість користувачів/студентів, останні міграції
docker exec <db-container> psql -U kpefk_app -d kpefk_restore -c 'SELECT count(*) FROM users;' \
  -c 'SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 3;'
# 4. Перемкнути POSTGRES_URI на kpefk_restore (або перейменувати бази) → Start backend.
```

### Перевірка відновлюваності

Раз на місяць відновлюйте останній бекап у тимчасову базу (крок 2–3) і фіксуйте результат.
Бекап, який ніколи не відновлювали, — не бекап.

---

## 12. Rollback

### Застосунок

Dokploy → Application → **Deployments** → попередній успішний deployment → **Rollback**
(або revert-коміт у `main` → auto deploy). Frontend відкочується без обмежень.

### Backend + база — обмеження

- Prisma **не має down-міграцій**. Відкат образу backend на версію, старшу за застосовані
  міграції, працює лише якщо міграції були **адитивними** (нові таблиці/nullable-колонки).
- Міграція видаляла/перейменовувала колонки або змінювала дані → відкат коду **без**
  відновлення БД зламає застосунок. Тоді: restore бекапу, зробленого перед релізом (§11),
  і rollback образу.
- Правило для нових міграцій: expand → migrate → contract (спершу додати, у наступному
  релізі — прибрати старе), щоб кожен реліз можна було відкотити на один крок назад.

---

## 13. Troubleshooting

| Симптом | Причина / що перевірити |
|---|---|
| Контейнер backend одразу завершується | Логи: помилка Zod-валідації env (назва змінної в тексті) або `prisma migrate deploy failed`. |
| `SESSION_SECURE=true потребує TRUST_PROXY ≥ 1` | Додайте `TRUST_PROXY=1`. |
| Healthcheck `unhealthy`, логів старту немає | Міграції довші за start period (90 с) — дивіться логи entrypoint; Redis недоступний (`Session store connection error`) — застосунок не стартує без Redis. |
| **502 Bad Gateway** від Traefik | Неправильний Container Port у домені (4000 / 3000); контейнер не healthy; застосунок слухає не `0.0.0.0` (у цих образах — так). |
| Вхід «успішний», але одразу знову `/sign-in` | Кука не встановилась: `SESSION_SECURE=true` без `TRUST_PROXY`; `SESSION_DOMAIN` не `.kpefk.com.ua`; браузер блокує через HTTP. DevTools → Network → відповідь `/auth/login` → `Set-Cookie`. |
| CORS-помилка в консолі браузера | `ALLOWED_ORIGIN` ≠ точний origin frontend (протокол, без `/` у кінці); frontend зібрано зі старим `NEXT_PUBLIC_API_URL` — потрібен Rebuild. |
| Frontend звертається до `localhost:4000` | Build Arg `NEXT_PUBLIC_API_URL` не задано під час збірки — задайте і Rebuild. |
| reCAPTCHA 400/403 на вході | Site key не задано у build args або домен не додано в консолі reCAPTCHA; секрет backend не пара site key. |
| Google OAuth `redirect_uri_mismatch` | У Google Cloud Console redirect URI має бути `https://backend.kpefk.com.ua/auth/oauth/callback/google`. |
| Google OAuth → `?error=oauth_failed` одразу | Сесійна кука не дійшла до callback (див. рядок про куку) — `state` перевіряється за сесією. |
| Prisma: `Could not find schema engine` / openssl | Образ має збиратися з цього Dockerfile (Debian slim + openssl); не змінюйте базовий образ на Alpine без `binaryTargets`. |
| Prisma `P1001` (can't reach database) | `POSTGRES_URI` вказує на публічну адресу або хост іншої мережі — використовуйте Internal Host Dokploy. |
| `ЄДЕБО … ECONNREFUSED edbo-proxy:8080` | edbo-proxy не запущено або не в `dokploy-network`; перевірка TCP — README проксі. |
| Фото/паспорти аудиторій не відкриваються після переїзду | Старі записи містять URL `http://localhost:4000/...`; див. SQL нижче. |

### Виправлення старих URL файлів аудиторій (виконувати вручну, після бекапу)

Записи, створені до цього релізу, могли зберегти `http://localhost:<port>` у URL.
Спершу перевірте:

```sql
SELECT count(*) FROM classrooms WHERE passport_url LIKE 'http://localhost:%' OR photos::text LIKE '%http://localhost:%';
```

Якщо > 0 і production-адреса `https://backend.kpefk.com.ua`:

```sql
BEGIN;
UPDATE classrooms
   SET passport_url = regexp_replace(passport_url, '^http://localhost:[0-9]+', 'https://backend.kpefk.com.ua')
 WHERE passport_url LIKE 'http://localhost:%';
UPDATE classrooms
   SET photos = regexp_replace(photos::text, 'http://localhost:[0-9]+', 'https://backend.kpefk.com.ua', 'g')::jsonb
 WHERE photos::text LIKE '%http://localhost:%';
COMMIT;
```

### Логи

Production-логи — JSON (один об'єкт на рядок): `{"level":"error","context":"AllExceptionsFilter","message":"GET /x [req <id>] → 500 …"}`.
Кожна відповідь має заголовок `X-Request-Id` — за ним шукайте запит у логах:
Dokploy → Application → Logs (пошук за ID).
