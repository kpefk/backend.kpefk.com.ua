# MyKPEFK — Server

> Backend of the enterprise educational management system for **KPEFK LNTU**

[![NestJS](https://img.shields.io/badge/NestJS-v12-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Prisma](https://img.shields.io/badge/Prisma-v7-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-v6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

---

Copyright (C) 2026  Tymchenko Serhii

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed WITHOUT ANY WARRANTY; without even the implied
warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
See the GNU Affero General Public License for more details.

## Project overview

**MyKPEFK** is the server-side of the information system for Kovel Industrial and Economic Vocational College of Lutsk NTU (KPEFK LNTU). It covers the full academic cycle: admissions, contingent management, curriculum planning, teacher load, timetabling, the electronic attendance and grade journal, and diploma issuance — plus integration with the EDBO national education registry (ЄДЕБО). Student and teacher records are synchronized from EDBO on a daily schedule and can also be triggered manually via the API.

The API surface is roughly **400 routes**, registered by 26 feature modules.
Every route requires authentication by default; see
[Security model](#security-model).

---

## Main capabilities

### Identity and access

- **Authentication** — session-based auth, Google OAuth 2.0 (web redirect flow and native mobile ID-token sign-in), two-factor authentication (2FA: TOTP + email, also enforced after Google sign-in), password recovery; deactivated accounts are rejected by `AuthGuard` on every request
- **App access tokens** — MCP servers and scripts sign in without copying a cookie: device authorization (RFC 8628) — the app gets a code, the user approves it on `my.kpefk.com.ua/device`, the app receives a 30-day `mkp_…` token (`Authorization: Bearer`); tokens are listed and revoked in the cabinet
- **Personal API keys** — every user, students included, can create up to 10 keys on `my.kpefk.com.ua/api-keys` for their own bots and coursework: the user picks scopes (`schedule:read`, `grades:read`, …) out of those available to their role and a lifetime of 30–365 days; see [Personal API keys](#personal-api-keys)
- **Bot protection** — reCAPTCHA v3 on the web forms; Firebase App Check token as the mobile-app alternative
- **First-run setup** — the first administrator is created from the client via `/setup`, see [First run](#first-run-initial-setup)
- **Role-based access control** — seven roles from `STUDENT` to `ADMINISTRATOR`; routes are closed by default
- **Rate limiting** — global limit on every route, stricter limits on login, password recovery, EDBO sync and uploads

### Contingent

- **Students** — full profile synchronized from EDBO, document fields (RNOKPP, passport, student ticket), corporate email
- **Teachers (Staff)** — profile from EDBO, position, faculty, department, rate (up to 1.5), qualification upgrades and attestation tracking
- **Public teacher profiles** — SEO-friendly page per teacher (transliterated slug), photo, contacts, education documents pulled from EDBO, sitemap feed for the portal
- **Academic groups** — derived from student data during EDBO sync; curator assignment managed locally
- **Group history** — tracks why and when a student moved between groups
- **Group leader (curator) workspace** — group roster, parent contact records, audit log, export
- **Subgroups** — splitting a group for practical/lab sessions
- **Admissions** — annual EDBO snapshots of offers and applications, reports, PII purge on archival; read-only integration endpoint for the desktop «CRM Вступ.Офіс» (VSTUP), protected by an API key

### Academic planning

- **Curriculum domain** — specialties, educational programs, curricula with versioning, sections, components, terms, time budget, academic calendar, elective blocks, group curriculum assignments
- **Curriculum import** — parsing curricula from `.xls` workbooks with preview before commit
- **Working curricula** — operational layer for specific academic year, with approval workflow (pedagogical council + trade union)
- **Individual plans** — per-student individual study plans, one per academic year (Наказ МОН № 510, п. 5.12)
- **Teacher load** — subject/lesson assignment generation from working curricula, tariff `.xlsx` import (who teaches which discipline/group) with preview, diploma supervision, order confirmation workflow, per-teacher load summary with 720×rate hour limit validation
- **Electives** — elective block seasons, offerings catalog, student selection (voluntary + assigned), admin management with auto-assign, group stats, enrollment lists, annual campaigns with progress tracking. Group outcome: a component chosen by ≥75 % of the group is assigned to the whole group (including students who chose another one); students without an application, and every group without quorum, get it by the director's order. Blocks chosen by the institution are assigned to a group by order (`GET /electives/admin/groups/:groupId/institution-blocks`, `POST /electives/admin/blocks/:blockId/groups/:groupId/assign`) and flow into the working curriculum like student-chosen ones
- **Schedule** — timetable generation and management for the schedule dispatcher

### Academic process

- **Attendance and grades journal** — lesson sessions, attendance records, 12-point grading, date → parity/term resolution, role-based editing windows
- **Grade sheets (відомості)** — generated DOCX statements per group and discipline
- **Rating** — student rating calculation and reports
- **Surveys** — survey management with CRUD and result aggregation
- **Credit recognition** — recognition of previously earned credits; non-formal education capped at 25 % of the programme (or the specialty's limit) and never covers attestation (Наказ МОН № 130)
- **Academic certificates** — академічна довідка for students who did not complete the programme, with an issue register and a content snapshot (Наказ МОН № 510, п. 10.2)
- **Academic mobility** — academic mobility records
- **Diplomas** — EDBO ODM XML import, consolidated grade sheet, diploma and supplement generation in Word. Built-in templates (`src/diploma/official/assets/*.docx`) are the college's own bilingual Word forms (MES order No. 466 of 26.04.2021) with placeholders; a per-specialty DOCX uploaded by staff takes precedence. Autofill takes components, grades and study period from the curriculum and grade records, accreditation and the entry document from EDBO, and never overwrites manual input; the readiness report lists what is still missing for the placeholders the template actually uses. Learning outcomes (4.2) and occupations (5.2, codes from ДК 003:2010) are stored per educational program in both languages; English component names are entered once per batch and reused. After an import the client runs autofill by itself. Graduates from the file are matched to students by EDBO card id, then by person GUID, then by an unambiguous full name + birth date (the import preview shows who was matched and how). A graduate from the file who is not among the students gets the study period, program and entry basis from their EDBO study card (1 request per diploma, stored on the diploma, no student record is created); only their grade sheet has to be entered. A graduate who is not in the system is added by hand (`POST /diplomas`) with the program and entry basis stored on the diploma itself; their grade sheet is saved as a whole, starting from a curriculum, template or another diploma, and group templates never overwrite it

### Integrations and operations

- **EDBO synchronization** — incremental daily cron sync + manual trigger endpoints (admin only); students, staff, study programs, university info
- **Google Workspace / Drive** — corporate email provisioning, file storage via service account
- **Google Classroom** — course creation and sync from working curricula, archiving, import of coursework grades into the electronic journal (preview before commit)
- **Email** — SMTP delivery for 2FA codes, password reset, account verification (React Email templates)
- **Notifications** — in-app feed + FCM push (schedule changes, journal reminders, attendance risk, new surveys, security); see [Mobile API & notifications](#mobile-api--notifications)
- **Health checks** — `GET /health` (liveness) and `GET /health/ready` (PostgreSQL + Redis readiness)
- **Startup config validation** — Zod schema; a missing or malformed variable aborts the boot

---

## Tech stack

| Technology | Version | Purpose |
|------------|---------|---------|
| [NestJS](https://nestjs.com/) | ^12 | Core framework |
| [Prisma](https://www.prisma.io/) | ^7 | ORM |
| [@prisma/adapter-pg](https://www.npmjs.com/package/@prisma/adapter-pg) | ^7.5 | Driver adapter (explicit `pg` pool) |
| [pg](https://node-postgres.com/) | ^8.20 | PostgreSQL driver |
| [PostgreSQL](https://www.postgresql.org/) | 17 | Primary database |
| [Redis](https://redis.io/) | 7 | Session store |
| [connect-redis](https://github.com/tj/connect-redis) | ^9 | Redis session store adapter |
| [redis](https://github.com/redis/node-redis) | ^5 | Redis client |
| [express-session](https://github.com/expressjs/session) | ^1.19 | Session middleware |
| [cookie-parser](https://github.com/expressjs/cookie-parser) | ^1.4 | Cookie parsing |
| [Bun](https://bun.sh/) | >=1.3.10 | Package manager / runtime |
| [TypeScript](https://www.typescriptlang.org/) | 6 | Language |
| [@nestjs/schedule](https://docs.nestjs.com/techniques/task-scheduling) | ^12 | Cron jobs |
| [@nestjs/event-emitter](https://docs.nestjs.com/techniques/events) | ^12 | Domain events → notifications |
| [@nestjs/throttler](https://docs.nestjs.com/security/rate-limiting) | ^6.5 | Rate limiting (global guard) |
| [@nestjs/terminus](https://docs.nestjs.com/recipes/terminus) | ^12 | Health checks at `/health` |
| [helmet](https://helmetjs.github.io/) | ^8.2 | Security headers |
| [zod](https://zod.dev/) | ^4.6 | Environment variable validation |
| [Swagger](https://swagger.io/) | ^12 | API docs at `/docs` (dev only) |
| [Docker Compose](https://www.docker.com/) | — | Local PostgreSQL + Redis |
| [argon2](https://github.com/ranisalt/node-argon2) | ^0.44 | Password hashing |
| [class-validator](https://github.com/typestack/class-validator) | ^0.15 | DTO validation |
| [class-transformer](https://github.com/typestack/class-transformer) | ^0.5 | DTO transformation |
| [multer](https://www.npmjs.com/package/multer) | ^2.5 | File uploads (size-limited) |
| [React Email](https://react.email/) | ^1 | Email templates |
| [googleapis](https://www.npmjs.com/package/googleapis) | ^171 | Google Workspace / Drive / Classroom / OAuth |
| [google-auth-library](https://www.npmjs.com/package/google-auth-library) | ^11 | Verifying Google ID tokens (mobile sign-in) |
| [firebase-admin](https://www.npmjs.com/package/firebase-admin) | ^14 | FCM push notifications |
| [otplib](https://www.npmjs.com/package/otplib) | ^12 | TOTP 2FA |
| [qrcode](https://www.npmjs.com/package/qrcode) | ^1.5 | QR code generation for TOTP |
| [@nestlab/google-recaptcha](https://www.npmjs.com/package/@nestlab/google-recaptcha) | ^3.11 | reCAPTCHA validation |
| [docx](https://www.npmjs.com/package/docx) / [docxtemplater](https://docxtemplater.com/) | ^9.7 / ^3.69 | Grade sheets, diploma generation |
| [xlsx](https://docs.sheetjs.com/) | 0.20.3 (vendored in `vendor/`) | Curriculum `.xls` and tariff `.xlsx` import |
| [fast-xml-parser](https://www.npmjs.com/package/fast-xml-parser) | ^5.12 | EDBO ODM XML parsing |
| [Jest](https://jestjs.io/) | ^30 | Unit tests (ESM runtime) |

---

## Project structure

```
src/
├── auth/                   # Session auth, Google OAuth (web + mobile), 2FA, password recovery
│   ├── api-tokens/         # Personal API keys, app access tokens (MCP), device authorization (RFC 8628)
│   ├── app-check/          # Firebase App Check verifier (mobile alternative to reCAPTCHA)
│   ├── guards/             # AuthGuard, RolesGuard, AuthProviderGuard
│   ├── decorators/         # @Authorization(), @Roles(), @Authorized(), @Public()
│   ├── password-recovery/
│   ├── provider/           # Google OAuth
│   └── two-factor-auth/
├── user/                   # User profile, password and email change
├── admin/                  # Admin user management, dashboard statistics
├── student/                # Student-specific endpoints, corporate email provisioning
├── staff/                  # Teachers, qualification upgrades, attestations
│   └── profile/            # Public teacher profile, photo, EDBO education, sitemap
├── groups/                 # Groups, curator assignment, transfer history
├── group-leader/           # Curator workspace: roster, parent info, audit log
├── subgroups/              # Group splitting for practical/lab sessions
├── classroom/              # Classroom inventory, photos, Google Drive PDFs
├── curriculum/             # Full curriculum domain
│   ├── specialties/        # Specialty CRUD
│   ├── educational-programs/ # Educational program (OPP) CRUD
│   ├── curricula/          # Curriculum container CRUD
│   ├── curriculum-versions/ # Versions, sections, components, terms, projections
│   ├── working-curricula/  # Working curriculum + component terms for academic year
│   ├── group-assignments/  # Group ↔ curriculum version binding
│   ├── individual-plans/   # Per-student individual study plans
│   ├── import/             # Curriculum import from .xls workbooks
│   └── teacher-load/       # Subject/lesson assignment generation, confirmation
│       └── import/         # Tariff .xlsx import (preview + commit)
├── electives/              # Elective catalog, selection, campaigns
│   ├── electives.controller.ts        # Season/offering/selection management
│   └── elective-seasons.controller.ts # Campaigns, group confirmation, student blocks
├── schedule/               # Timetable generation, substitutions, /schedule/me
├── attendance/             # Electronic journal: lesson sessions, attendance records
├── grades/                 # 12-/5-point grading, grade sheets (відомості) as DOCX, академічні довідки
├── rating/                 # Student rating calculation and reports
├── surveys/                # Survey management and result aggregation
├── credit-recognition/     # Recognition of previously earned credits
├── academic-mobility/      # Academic mobility records
├── diploma/                # EDBO XML import, diploma + supplement generation
├── admissions/             # Admission campaign snapshots and reports
│   └── integration/        # Read-only API for «CRM Вступ.Офіс» (API key)
├── google-classroom/       # Classroom courses, sync, grade import into the journal
├── notifications/          # In-app feed, FCM push, preferences, reminder crons
├── app-version/            # /app/version — mobile app forced-update check
├── setup/                  # First administrator on an empty database
├── health/                 # /health (liveness), /health/ready (PostgreSQL + Redis)
├── edbo/
│   ├── core/               # EdboService: HTTP client, OAuth token management
│   ├── sync/               # EdboSyncService: incremental sync, SyncState, cron
│   ├── entrance/           # Admission campaign API (DTO wrappers for EDBO)
│   ├── students/           # Student education history and exam API
│   ├── university/         # University info API
│   ├── accreditation/      # Accreditation data API
│   ├── dictionary/         # EDBO dictionary endpoints
│   ├── documents/          # EDBO document endpoints
│   ├── persons/            # EDBO person endpoints
│   └── listeners/          # External listeners API
├── libs/
│   ├── common/             # Utilities, decorators, filters, upload limits
│   ├── google-drive/       # Google Drive service account integration
│   ├── google-workspace/   # Corporate account provisioning
│   ├── google-classroom/   # Google Classroom integration
│   └── mail/               # @nestjs-modules/mailer + React Email templates
├── prisma/                 # PrismaService (global singleton, explicit pool size)
├── config/                 # redis, mailer, OAuth providers, reCAPTCHA, env schema
└── main.ts                 # Application entry point
```

```
prisma/
├── schema.prisma           # Single source of truth for the database schema (85 models)
└── migrations/             # Prisma migration files
.github/workflows/ci.yml    # CI: typecheck, lint, test, build, migrations, docker
prisma.config.ts            # Prisma config (schema path, migrations path, datasource)
docker-compose.yml          # Starts PostgreSQL (port 5433) and Redis (port 6379)
.env.example                # All required environment variables with descriptions
```

---

## User roles

Defined in `prisma/schema.prisma` as the `UserRole` enum:

| Role | Description |
|------|-------------|
| `STUDENT` | View own data, select electives |
| `TEACHER` | View own load and qualifications |
| `SCHEDULE_DISPATCHER` | Manage schedule |
| `HEAD_OF_DEPARTMENT` | Department oversight |
| `DEPUTY_DIRECTOR` | Generate teacher load, manage curricula |
| `DIRECTOR` | Confirm teacher load orders, approve working curricula |
| `ADMINISTRATOR` | Full system access |

---

## Security model

### Routes are closed by default

`AuthGuard` is bound globally via `APP_GUARD`, so **every route requires a valid
session unless it is explicitly marked `@Public()`**. Forgetting a decorator now
fails closed (401) instead of silently exposing an endpoint.

```ts
@Authorization(UserRole.ADMINISTRATOR)   // AuthGuard + RolesGuard
@Authorization()                          // AuthGuard only — any signed-in user
@Public()                                 // opt out of the global guard
```

`@Authorization(...roles)` adds `RolesGuard` on top. A bare `@Roles()` without
`UseGuards(RolesGuard)` is **not** enforced — always go through
`@Authorization()`.

The public allowlist is intentionally small:

- login, register, logout, the two password-recovery routes, the email-change
  confirmation link;
- Google sign-in: the OAuth connect/callback pair, `POST /auth/oauth/two-factor`
  (finishes a Google sign-in for an account with 2FA, only in the session the
  callback just started) and `POST /auth/oauth/google/mobile`;
- app access: `POST /auth/device/code` and `POST /auth/device/token` — the app
  has neither session nor token yet; a token is issued only after the user
  approves the code in a browser session;
- first-run setup: `GET /setup/status`, `POST /setup/administrator` (closed by
  state as soon as one user exists);
- `/health`, `/health/ready`, `GET /app/version`;
- public teacher profiles: `GET /staff/:idOrSlug/profile`,
  `GET /staff/profiles/sitemap`, and the teacher photo proxy;
- the two Google Drive proxy routes that serve classroom photos and passport
  PDFs to `<img>`/`<embed>` without credentials;
- `GET /admissions/integration/applications` — no session, but guarded by
  `IntegrationKeyGuard` (`VSTUP_INTEGRATION_KEY`); without the key in env the
  route answers 404.

### Personal API keys

A key is an `ApiToken` of kind `PERSONAL` and is sent as `Authorization: Bearer mkp_…`.
Scopes are `<resource>:read` (GET) and `<resource>:write` (everything else); the
resource list is `src/auth/api-tokens/api-key-scopes.ts`.

- **Closed by default.** A route accepts personal keys only if its controller or
  handler carries `@ApiKeyAccess('<resource>')`; `@ApiKeyDenied()` closes a single
  handler. `AuthGuard` checks the scope, `RolesGuard` still checks the current
  role, so a role change applies to existing keys at once.
- **The catalogue is derived, not maintained.** `ApiKeyCatalogService` reads the
  same route metadata, so `GET /auth/api-tokens/scopes` lists exactly what the
  caller's role can use, and `GET /auth/api-tokens/openapi` returns an OpenAPI 3
  document limited to those routes (`/docs` stays closed in production).
- **Never available to keys:** passwords, email and 2FA, key management, user
  administration, first-run setup, ЄДЕБО sync and writes, creation of Google
  Workspace or MyKPEFK accounts, push-device registration.
- Creating a key requires a browser session and triggers a security notification.
  Only the SHA-256 of the key is stored.
- App tokens issued through `/device` (kind `APP`) keep the full rights of the role.

### Rate limiting

`ThrottlerGuard` is also global, ahead of `AuthGuard`, so floods are rejected
before any database lookup.

| Scope | Limit |
|-------|-------|
| Default (all routes) | 60 / min |
| Login, register, password recovery, email-change request | 5 / min |
| EDBO sync (`/edbo/sync/*`) | 5 / min |
| Email-change confirmation link | 10 / min |
| File uploads (curriculum and tariff import, diplomas, classroom media) | 20 / min |
| Google sign-in (mobile, 2FA completion) | 5 / min |
| Teacher photo upload / EDBO education refresh | 10 / 5 per min |
| Public teacher profile / teacher photo proxy / sitemap | 300 / 120 / 30 per min |
| VSTUP integration | 30 / min |
| `/setup/status` / `/setup/administrator` | 20 / 5 per min |
| Classroom photo proxy | 120 / min |
| Classroom passport proxy | 60 / min |
| `/health`, `/health/ready` | not throttled (`@SkipThrottle`) |

Per-route overrides use `@Throttle()` alone — do **not** add
`@UseGuards(ThrottlerGuard)` next to it, or the request is counted twice and the
effective limit is halved.

### Other protections

- **Uploads** are capped by `multer` `limits.fileSize` (see
  [`src/libs/common/upload-limits.ts`](src/libs/common/upload-limits.ts)).
  `MaxFileSizeValidator` alone is not enough — it runs only after the whole file
  is already buffered in memory.
- **Validation** — global `ValidationPipe` with `whitelist` and
  `forbidNonWhitelisted` (mass-assignment protection, data minimisation).
- **Secrets** — `SESSION_SECRET` and `COOKIES_SECRET` must be at least 32 chars;
  a short secret is a warning in development and fatal in production.
- **Security headers** — `helmet`. `crossOriginResourcePolicy` is deliberately
  `cross-origin`: the frontend lives on another origin and loads classroom media
  directly.
- **Swagger** is exposed in development only.
- **reCAPTCHA** guards login, register and password recovery. The mobile app
  sends a Firebase App Check token instead (`src/auth/app-check/`); a missing or
  invalid token falls back to the normal reCAPTCHA check, so forging the header
  gains nothing. Without `FIREBASE_PROJECT_NUMBER` / `FIREBASE_APP_CHECK_APP_IDS`
  App Check is off.

---

## Core domain entities

| Entity | Role |
|--------|------|
| `User` | Authenticated system actor |
| `Student` | Student linked to EDBO, bound to a group |
| `Teacher` | Pedagogical worker with rate (up to 1.5), qualification upgrades |
| `Group` | Academic group derived from EDBO sync |
| `Specialty` | Licensed specialty unit (e.g. F3 Computer Science) |
| `EducationalProgram` | Educational professional program (OPP) linked to a specialty |
| `Curriculum` | Curriculum container (unique per OPP × form × basis × year) |
| `CurriculumVersion` | Immutable version of a curriculum (sections, components, terms) |
| `WorkingCurriculum` | Operational plan for a specific academic year |
| `CurriculumComponentTerm` | Per-semester distribution of ECTS, hours, control form |
| `TeacherLoadSubjectAssignment` | Confirmed teaching load at component level |
| `TeacherLoadLessonAssignment` | Per-lesson-type detail with optional teacher override |
| `TeacherQualificationUpgrade` | Professional development record (auto-parsed from EDBO or entered manually by an administrator; a manual record can be appended to the EDBO staff card's `CoursesInfo` via `POST /staff/:teacherId/qualification-upgrades/:id/edbo`) |
| `ElectiveBlockSeason` | Published elective block for a specific academic year |
| `ElectiveOffering` | Specific discipline available to students within a season |
| `StudentElectiveSelection` | Canonical record of student's elective choice |
| `Classroom` | Classroom inventory with photos and passport PDF |
| `Schedule` / `ScheduleEntry` | Generated timetable and its individual slots |
| `LessonSession` | A held lesson — the anchor of the electronic journal |
| `AttendanceRecord` | Per-student attendance and 12-point grade for a session |
| `StudentSubgroup` | Group split for practical and lab sessions |
| `Diploma` / `DiplomaTemplate` | Diploma order imported from EDBO, and its DOCX template |
| `ParentInfo` / `AuditLog` | Curator-maintained parent contacts and change trail |
| `SyncState` | Key-value cursors for incremental EDBO sync |

> The schema currently defines **85 models**; the table lists the load-bearing
> ones. [`prisma/schema.prisma`](prisma/schema.prisma) is the source of truth.

---

## Curriculum domain

The curriculum domain is the backbone of academic planning:

1. **Specialty** → **Educational Program** → **Curriculum** → **Curriculum Version**
2. A version contains **Sections** (ЗСО, ЦЗП, ЦФП, etc.) with **Components** and **Elective Blocks**
3. Components have **Terms** per semester (ECTS, hours, control form)
4. **Working Curriculum** is the operational layer for a specific academic year, derived from a published version
5. **Group Curriculum Assignment** binds a group to a curriculum version
6. **Group Working Curriculum Assignment** binds a group to a working curriculum
7. **Teacher Load** is generated from working curriculum component terms and managed through subject/lesson assignments

### Teacher load workflow

1. Deputy director generates DRAFT subject assignments from a working curriculum
2. Primary teachers are assigned to subjects; lesson overrides can redirect specific lesson types
3. Director confirms assignments with order number and date → status becomes CONFIRMED
4. Validation: 720 × teacher.rate hour limit (blocks confirmation; the director can confirm with `force`, which is logged), order date after 01.09 (soft warn)

---

## EDBO synchronization

EDBO (ЄДЕБО) is the national education registry. This backend synchronizes student and teacher records from it.

**What is synchronized:**
- `Student` records — from `/api/studentEducations/list` using `modifyDate` for incremental sync. Contingent = `historyFilterId` 1 (studying) + 2 (suspended: academic/maternity leave). Local students missing from both lists are re-read one by one by `educationId` with `historyFilterId: -1`, so expulsion (status 110, `expelEducationTypeName`, effective date in `dateBegin`) and graduation (100/101) reach the database
- Student status history — from `/api/studentEducations/history/list` into `StudentEducationStatus`: re-read for new/changed cards and departed ones, plus a backfill of up to 200 cards per run for cards never read
- `Teacher` records — from `/api/university/staff/list` using `dateLastChange` for incremental sync
- Student documents (RNOKPP, passport, student ticket) — backfilled separately for records missing them
- Educational programs — from `/api/universityStudyPrograms/list` with accreditation data

**Where the logic lives:** `src/edbo/sync/edbo-sync.service.ts`, `src/edbo/sync/sync-state.service.ts`

**Cron:** runs daily at 02:00 (`EVERY_DAY_AT_2AM`). Students, staff, and document backfill run in parallel. A failure in one does not stop the others.

**Incremental sync state:** last successful run timestamps are stored in the `SyncState` table (`students_last_sync_at`, `staff_last_sync_at`). These are updated **only after a successful sync** — a failed run does not advance the cursor.

**Overlap window:** 10 minutes are subtracted from the last sync timestamp when filtering records. This compensates for clock drift between the application server and EDBO.

**Manual trigger** (admin only): endpoints under `/edbo/sync/`:

| Endpoint | Description |
|----------|-------------|
| `POST /edbo/sync/students` | Sync students only |
| `POST /edbo/sync/staff` | Sync staff only |
| `POST /edbo/sync/all` | Full sync (students + staff + documents) |
| `POST /edbo/sync/study-programs` | Sync educational programs |
| `POST /edbo/sync/university` | Sync institution info (also runs weekly, Mon 03:00) |

These endpoints are rate limited to 5 requests per minute: a full pass costs
thousands of HTTP calls to EDBO, and concurrent runs can exhaust the quota on
the EDBO side.

**Important:** sync uses `upsert` operations and deliberately does not overwrite locally managed attributes (e.g. `Group.curatorId`). Any change to sync logic must account for this. Exception: on a course promotion (`COURSE_PROMOTION`) the cohort's own attributes (active curriculum assignment with elective choices and individual plans, working-curriculum assignments from the promotion year on, curator, shift) are moved to the group the cohort was promoted into; past years stay on the old group.

---

## Prerequisites

- **Bun** >= 1.3.10 (or Node.js >= 24.15.0)
- **Docker** and Docker Compose (for local PostgreSQL + Redis)
- **EDBO API access** — a license key, login, and password for the ЄДЕБО REST API proxy
- **Google Cloud project** — OAuth 2.0 credentials and a service account for Google Drive
- **SMTP credentials** — any SMTP server (e.g. Gmail app password)

---

## First run: initial setup

A freshly migrated database has **no users at all**. The first administrator is
created by whoever opens the app — credentials are entered on the client, not
baked into the repository.

```bash
# is setup still needed?
curl -s http://localhost:4000/setup/status
# → {"needsSetup":true}

curl -X POST http://localhost:4000/setup/administrator \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@kpefk.com.ua","password":"Admin2026pass"}'
# → 201 {"id":"…","email":"admin@kpefk.com.ua","role":"ADMINISTRATOR"}
```

Both routes are `@Public()` — on an empty database there is nobody who could
authenticate. They are closed by the **state of the system** instead: as soon as
one user exists, `status` returns `needsSetup: false` and `POST` returns **409**.

The check is "no users at all", not "no administrator". Otherwise deleting the
last admin would reopen the route on a database already full of student
records, letting anyone grant themselves full access.

Other guarantees:

- creation runs in a `Serializable` transaction — two concurrent requests on an
  empty database cannot both succeed;
- the password must pass the same strength rules as student registration
  (≥ 8 chars, upper + lower + digit) and is stored argon2-hashed;
- email is normalised to lower case;
- the event is written to `audit_logs` as `CREATE_FIRST_ADMINISTRATOR`;
- `POST` is throttled to 5 requests/min, `status` to 20/min.

There is no seed script: reference data comes from the ЄДЕБО sync and in-app
imports, and the first administrator is created through this setup route.

---

## Deployment tiers

Three tiers: **development**, **test** (staging) and **production**. The tier is
selected by `NODE_ENV` and drives an explicit policy matrix in
[`src/config/environment.ts`](src/config/environment.ts).

| Capability | development | test (staging) | production |
|---|---|---|---|
| EDBO **write** operations | blocked | **blocked** | allowed |
| Swagger at `/docs` | on | on | off |
| reCAPTCHA enforced | no | no | yes |
| SMTP over TLS | no | yes | yes |
| Short secrets are fatal | no (warning) | yes | yes |
| Relaxed CSP | yes | yes | no |

**EDBO writes are blocked outside production and there is no switch to turn them
back on.** EDBO has no sandbox: every tier authenticates against the live
national registry with the same credentials, so the only reliable safeguard is
to never let the request leave the process. The block lives in
`EdboService.post()` — the single funnel all 68 registry calls pass through —
and any write endpoint returns HTTP 403 instead. Reads work normally.

The tier and its safeguards are logged on startup:

```
[Bootstrap] Тір: test · ЄДЕБО-записи: заблоковані · Swagger: увімкнено · reCAPTCHA: вимкнено
```

### Env files per tier

`src/config/environment.ts` loads `.env.<tier>` first, then `.env` as a
fallback — tier values win. This runs before `ConfigModule` reads anything, so
`ignoreEnvFile: true` is used uniformly. Only `*.example` files are committed;
`.env`, `.env.development`, `.env.test` and `.env.production` are gitignored.

`prisma.config.ts` imports the same module, so Prisma CLI commands respect the
tier too — `NODE_ENV=test bunx prisma migrate deploy` targets the **test**
database, not dev.

### Running the test tier

```bash
cp .env.test.example .env.test     # fill in secrets, DB and SMTP of the tier
bun run tier:test:up               # postgres:5434 + redis:6380 (compose profile)
bun run migrate:test               # apply migrations to the test database
```

Then either watch mode, or the compiled artifact:

```bash
bun run start:test                 # watch mode, NODE_ENV=test
```

```bash
bun run build                      # tier-agnostic: one artifact serves all tiers
bun run start:test:dist            # runs dist/main under NODE_ENV=test
```

`bun run tier:test:down` stops the tier's containers. Dev containers
(`postgres:5433`, `redis:6379`) are never touched: the tiers use separate
containers, ports, volumes and Docker networks, and the scripts name the test
services explicitly, so a staging run cannot corrupt local dev data.

On startup the tier and its safeguards are logged — check this line first
whenever a tier behaves unexpectedly:

```
[Bootstrap] Тір: test · ЄДЕБО-записи: заблоковані · Swagger: увімкнено · reCAPTCHA: вимкнено
```

Two things that bite in practice:

> Use a **different** `SESSION_FOLDER` prefix per tier. Redis is keyed by that
> prefix, and two tiers sharing it would mix each other's sessions.

> Generate secrets **without `$`** (`openssl rand -hex 32`). `.env.test` is also
> read by `docker compose --env-file`, which interpolates `$` inside values.

---

## Environment setup

Copy `.env.example` to `.env` and fill in all variables:

```bash
cp .env.example .env
```

Key variables:

| Variable | Description |
|----------|-------------|
| `APPLICATION_PORT` | Server port (default `4000`) |
| `POSTGRES_URI` | Full PostgreSQL connection URI |
| `REDIS_HOST` / `REDIS_PASSWORD` | Redis connection |
| `SESSION_SECRET` / `COOKIES_SECRET` | Session and cookie signing secrets |
| `SESSION_MAX_AGE` | Session lifetime (e.g. `30d`) |
| `ALLOWED_ORIGIN` | CORS allowed origin (frontend URL) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 |
| `GOOGLE_DRIVE_CLIENT_EMAIL` / `GOOGLE_DRIVE_PRIVATE_KEY` | Google Drive service account |
| `GOOGLE_DRIVE_FOLDER_ID` | Target Google Drive folder ID |
| `EDEBO_CODE` | Institution code in EDBO (e.g. `563`) |
| `EDBO_BASE_URL` / `EDBO_APP_KEY` | EDBO API proxy URL and license key |
| `EDBO_USER_LOGIN` / `EDBO_USER_PASSWORD` | EDBO account credentials |
| `MAIL_HOST` / `MAIL_PASSWORD` | SMTP configuration |
| `GOOGLE_RECAPTCHA_SECRET_KEY` | Google reCAPTCHA v3 secret |
| `GOOGLE_MOBILE_CLIENT_IDS` | Extra OAuth client IDs (Android/iOS) accepted as ID-token audience for mobile sign-in |
| `GOOGLE_WORKSPACE_ADMIN` | Workspace admin impersonated for corporate account provisioning |
| `GOOGLE_CLASSROOM_OWNER` | Account that owns the Google Classroom courses created by the system |
| `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` | FCM push (all or none; none → push off) |
| `FIREBASE_PROJECT_NUMBER` / `FIREBASE_APP_CHECK_APP_IDS` | Firebase App Check for the mobile app (empty → off) |
| `MOBILE_MIN_VERSION_*` / `MOBILE_LATEST_VERSION_*` | Versions returned by `GET /app/version` (iOS / Android) |
| `VSTUP_INTEGRATION_KEY` | Optional. API key for `/admissions/integration`; empty → the route is 404 |
| `TRUST_PROXY` / `SESSION_SECURE` | Reverse-proxy hops and secure cookies (production requires both) |
| `LOG_LEVEL` | Minimum log level (JSON logs in test/production) |
| `AUTH_SECRET` | Optional. Key for encrypting TOTP secrets; falls back to `SESSION_SECRET` |
| `DATABASE_POOL_MAX` | Optional. Max DB connections per instance (default `10`) |

See [`.env.example`](.env.example) for the full list with descriptions.

**Variables are validated at startup** against the Zod schema in
[`src/config/env.validation.ts`](src/config/env.validation.ts). A missing or
malformed value aborts the boot with an explicit message — for example:

```
Error: Config validation error: MAIL_LOGIN: MAIL_LOGIN має бути email-адресою
```

When adding a new variable, add it to the schema as well, otherwise it stays
unvalidated.

---

## Installation and local development

```bash
# 1. Install dependencies
bun install

# 2. Copy and fill environment variables
cp .env.example .env

# 3. Start PostgreSQL and Redis
docker compose up -d

# 4. Generate the Prisma client (types are not committed to the repo)
bunx prisma generate

# 5. Run database migrations
bunx prisma migrate deploy

# 6. Start in development mode (watch)
bun run start:dev
```

The server starts at `http://localhost:4000` (or the port set in `APPLICATION_PORT`).

Verify it came up correctly:

```bash
curl http://localhost:4000/health
```

Swagger UI is then available at `http://localhost:4000/docs`.

**Production build:**

```bash
bun run build
bun run start:prod
```

---

## Database and Prisma

Schema: [`prisma/schema.prisma`](prisma/schema.prisma)

```bash
# Create a new migration after changing schema.prisma
bunx prisma migrate dev --name <migration-name>

# Apply migrations in production
bun run migrate:deploy

# Regenerate Prisma client (after schema changes)
bunx prisma generate

# Open Prisma Studio (local GUI)
bunx prisma studio
```

**Rule:** every change to `schema.prisma` must be accompanied by a migration. Never edit schema without running `migrate dev` locally first.

---

## API endpoints overview

| Namespace | Path prefix | Description |
|-----------|-------------|-------------|
| Auth | `/auth/` | Login, register, logout, profile |
| 2FA | `/auth/2fa/` | TOTP setup/verify/disable, email 2FA |
| OAuth | `/auth/oauth/` | Google connect and callback, 2FA completion, mobile ID-token sign-in |
| Password recovery | `/auth/password-recovery/` | Reset request, new password |
| App access | `/auth/device/` | Device authorization for MCP/scripts (code → browser approval → `mkp_` Bearer token, 30 days). Approval only from a browser session, staff roles only |
| API keys | `/auth/api-tokens/` | Personal keys with chosen scopes: `GET scopes`, `GET openapi`, `POST` (browser session only); list and revoke own keys and app tokens |
| Setup | `/setup/` | First administrator on an empty database (public) |
| Users | `/users/` | Profile, password and email change |
| Admin | `/admin/` | User management, dashboard statistics |
| Students | `/students/` | Student list, details, ЄДЕБО status history (`GET /students/:id/status-history`), corporate email |
| Staff | `/staff/` | Teachers (`PATCH :id/rate` — the college-set rate), qualification upgrades, attestations, public profiles |
| Attestations | `/attestations/` | Attestation tracker |
| Groups | `/groups/` | Groups, curator assignment |
| Group leader | `/group-leader/` | Curator roster, parent info, export |
| Subgroups | `/subgroups/` | Practical/lab subgroup management |
| Classrooms | `/classrooms/` | CRUD, photos, passport PDF |
| Specialties | `/specialties/` | Specialty management |
| Educational Programs | `/educational-programs/` | OPP management |
| Curricula | `/curricula/` | Curriculum container CRUD |
| Curriculum import | `/curricula/import/` | `.xls` preview and commit |
| Curriculum structure | `/curriculum-versions/`, `/curriculum-sections/`, `/curriculum-components/`, `/curriculum-component-terms/`, `/curriculum-component-projections/`, `/elective-blocks/`, `/time-budget-entries/`, `/academic-calendar-entries/` | Version content |
| Working Curricula | `/working-curricula/`, `/working-component-terms/` | Operational plans for an academic year |
| Group Curriculum Assignments | `/group-curriculum-assignments/` | Group ↔ curriculum binding |
| Individual plans | `/individual-plans/` | Per-student study plans per academic year (created approved; `GET :id/document` — content for the printed copy; students have no access) |
| Teacher Load | `/teacher-load/`, `/teacher-load/import/` | Load summaries, assignments, confirmation, tariff import |
| Electives | `/electives/` | Catalog, selections, campaigns |
| Schedule | `/schedule/` | Timetable generation and management, substitutions, `/schedule/me`. Semester convention: `semesterNumber` in schedule requests and responses is the semester of the academic year (1 = autumn, 2 = spring); the group's through-semester (3, 4, 5…) is resolved from its working curriculum and returned as `planSemesterNumber`. Everywhere outside the schedule (plans, journal, grades) `semesterNumber` is the through-semester |
| Attendance | `/attendance/` | Lesson sessions, attendance, summary |
| Grades | `/grades/` | Grades and grade sheets (відомості) |
| Academic certificates | `/academic-certificates/` | Issue and print академічна довідка |
| Rating | `/rating/` | Student rating |
| Surveys | `/surveys/` | Surveys and results |
| Credit recognition | `/credit-recognitions/` | Recognition of earned credits |
| Academic mobility | `/academic-mobility/` | Mobility records |
| Diplomas | `/diplomas/`, `/diploma-templates/` | Import, generation, templates. `POST /diplomas/batches/:id/autofill`, `GET /diplomas/batches/:id/readiness`, `GET/PATCH /diplomas/batches/:id/component-names`; manual entry: `GET /diplomas/form-options`, `POST /diplomas`, `DELETE /diplomas/:id`, `GET /diplomas/:id/sheet-sources`, `GET /diplomas/sheet-sources/:kind/:sourceId`, `PUT /diplomas/:id/sheet`; `GET /diploma-templates/official/:kind` downloads the built-in form as a starting point for a custom template |
| Admissions | `/admissions/`, `/admissions/integration/` | Admission campaign reports and sync; VSTUP read-only integration (API key) |
| Google Classroom | `/google-classroom/` | Courses, sync, grade import into the journal |
| EDBO Sync | `/edbo/sync/` | Manual sync triggers |
| University | `/university/` | Institution info from EDBO |
| Entrance | `/entrance/` | EDBO admission campaign API (admin only) |
| Notifications | `/notifications/` | In-app feed, FCM devices, preferences |
| Mobile app | `/app/` | App version check for forced updates (public) |
| Health | `/health/` | Liveness/readiness probe (public) |

Full interactive documentation is available at Swagger UI (`/docs`) — **in
development only**; it is not mounted in production.

---

## Mobile API & notifications

Backend for the Flutter app. Auth is the same session cookie as the web
client (the app keeps the cookie jar).

| Endpoint | Purpose |
|----------|---------|
| `GET /app/version` (public) | `{ minSupported: { ios, android }, latest: { ios, android } }` from `MOBILE_MIN_VERSION_*` / `MOBILE_LATEST_VERSION_*` (empty → `1.0.0`) |
| `POST /auth/oauth/google/mobile` (public) | `{ idToken, code? }` from native Google Sign-In → same session as web OAuth. Audience: `GOOGLE_CLIENT_ID` + `GOOGLE_MOBILE_CLIENT_IDS`. Refusals — `401 { error: account_not_found \| account_inactive \| two_factor_required \| oauth_failed }`. For an account with 2FA, a request without `code` gets `two_factor_required` with `method: EMAIL \| TOTP`; repeat with the same `idToken` and the code |
| `GET /schedule/me?from=&to=` | Resolved lessons per date (≤ 31 days): published schedules, week parity, Saturdays, subgroup, substitutions (`status: SCHEDULED \| CANCELLED \| MOVED`, `change: { type, before, after, reason }`), bell times |
| `POST /notifications/devices` / `DELETE /notifications/devices/:token` | Register / remove FCM token (re-assigned to the current user if it belonged to another) |
| `GET /notifications?cursor=&limit=&category=` | Feed, newest first, `{ items, nextCursor, unreadCount }`; `GET /notifications/unread-count` |
| `PATCH /notifications/:id/read`, `POST /notifications/read-all` | Mark read |
| `GET/PATCH /notifications/preferences` | Per-category switches, quiet hours, journal reminder time |

**How it works.** Schedule/auth services only emit domain events
(`@nestjs/event-emitter`, names in `src/notifications/notification.events.ts`);
`NotificationsListener` picks recipients, writes in-app `Notification` rows and
hands push to `PushDispatcher`.

- **Recipients of a substitution** (entry E, date D): active students of E's
  group (only E's subgroup via `StudentSubgroup`), E's teacher, the replacement
  teacher (`SUBSTITUTION_ASSIGNED`), a replacement teacher who was un-assigned,
  and the group curator if `curatorGroupSchedule` is on. Users are linked via
  `Student.userId` / `Teacher.userId`; draft schedules and past dates are skipped.
- **Push rules:** in-app is always written; push only for dates within 14 days,
  not if the category is switched off, not in quiet hours (Europe/Kyiv) unless
  the change is for today or the type is `SUBSTITUTION_ASSIGNED` / `SECURITY`.
  Priority `high` for today/tomorrow.
- **Collapse:** `collapseKey = schedule:{groupId}:{date}`; an unread one created
  in the last 3 minutes is updated instead (title becomes «Зміни в розкладі ·
  … (N)»), and no second push is sent.
- **Delivery:** FCM via `firebase-admin` (`FIREBASE_PROJECT_ID`,
  `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` — all or none; none → push
  off, logged once). No queue on purpose: push is fire-and-forget after the DB
  write with 3 in-memory attempts (2 s / 8 s backoff); a restart can drop a
  pending push, never the in-app notification. Unregistered tokens are deleted.
- **Crons (Europe/Kyiv):** journal reminder every 15 min at each teacher's
  `journalReminderTime` (finished lessons today without attendance marks, once
  a day); attendance risk daily at 04:00 (semester attendance < 75% after ≥ 10
  lessons, student + curator, once per semester); deferred surveys every 15 min.
- **New surveys (`SURVEY_NEW`):** emitted on `DRAFT → OPEN`; recipients are
  active students of the target groups (all active students if none). Announced
  once per survey (marker `collapseKey = survey:{id}`), so re-opening after a
  revert to draft does not re-send. If `opensAt` is in the future, the cron
  announces it when `opensAt` arrives.
- **Security events:** password change / recovery, email change, new device,
  2FA enabled / disabled (`TwoFactorSettingsService`), 2FA reset by an
  administrator (`UserService.resetTwoFactor`). Always on.
- **Push `data`** (all strings): `notificationId`, `type`, `route`, plus ids —
  schedule: `{ route: '/schedule', date, entryId, groupId, substitutionType }`;
  publish: `{ route: '/schedule', scheduleId, groupId }`; journal:
  `{ route: '/journal', date }`; attendance: `{ route: '/attendance' |
  '/group/attendance', studentId[, groupId] }`; survey:
  `{ route: '/surveys', surveyId }`; security:
  `{ route: '/settings/security', kind }`.

---

## Development guidelines

- **Schema changes require migrations.** Never modify `prisma/schema.prisma` without running `bunx prisma migrate dev`.
- **Read related files before editing sync.** Sync logic touches `SyncState`, `Student`, `Teacher`, `Group`, and `StudentGroupHistory`. Understand all dependencies before making changes.
- **Do not overwrite local attributes with sync data.** `Group.curatorId` and other manually managed fields must stay protected in upsert operations.
- **Group records are derived from sync.** Groups are created automatically when students are synced — they are not manually created entities.
- **Curriculum versions are immutable after publishing.** Corrections require creating a new version, not overwriting.
- **Teacher load limit:** 720 × Teacher.rate hours per year (max 1080 for 1.5 rate). Enforced at confirmation time. `Teacher.rate` is set by the college (`PATCH /staff/:id/rate`); staff sync stores ЄДЕБО `staffRate` in `edboStaffRate` as a hint and uses it only as the initial rate of a new card.
- **Prefer simple, production-safe solutions.** Avoid adding queues, caches, or new infrastructure unless the problem cannot be solved without it.
- **Avoid large refactors in a single change.** Make focused, reviewable commits. Refactoring is a separate task from feature work.
- **Logging:** use `new Logger(ClassName.name)` — not `console.log`.
- **Routes are closed by default.** A new controller needs `@Authorization(...)`;
  only add `@Public()` when the endpoint is genuinely meant to be reachable
  without a session, and say why in a comment.
- **CI must stay green.** `typecheck`, `lint`, `test` and `build` all block the
  merge, and lint is currently at **zero** problems — keep it there. Run
  `bun run lint:ci` locally before pushing.
- **New environment variables go into the Zod schema** as well as `.env.example`.
- **Before "fixing" an audit finding, check reachability.** Some advisories in
  `bun audit` point at packages that are only reachable from build tooling, or
  at a templating engine this project does not use. Updating them blind can
  break unrelated code.

---

## Useful commands

```bash
# Development
bun run start:dev          # Start with file watching
bun run start:debug        # Start with debugger

# Production
bun run build              # Compile to dist/
bun run start:prod         # Run compiled output

# Code quality
bun run lint               # ESLint with auto-fix
bun run lint:ci            # ESLint without auto-fix (fails on any problem)
bun run typecheck          # tsc --noEmit
bun run format             # Prettier

# Tests
bun run test               # Unit tests
bun run test:cov           # With coverage report
bun run test:e2e           # End-to-end tests

# Prisma
bunx prisma migrate dev --name <name>   # Create migration
bun run migrate:deploy                  # Apply migrations (production)
bunx prisma generate                    # Regenerate client
bunx prisma studio                      # Open GUI
```

---

## Deployment

Production runs on **Dokploy** from the `Dockerfile` in this repository — full
step-by-step guide (PostgreSQL, Redis, edbo-proxy, env, DNS/HTTPS, migrations,
backups, rollback, troubleshooting): **[DEPLOYMENT.md](DEPLOYMENT.md)**.
Readiness report and known limitations: [PRODUCTION_REPORT.md](PRODUCTION_REPORT.md).

### Continuous integration

Every pull request and every push to `main` runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml):
**typecheck**, **lint** (`lint:ci`, zero warnings), **test**, **build**,
**migrations** (apply history to a clean PostgreSQL + drift check against
`schema.prisma`) and **docker** (build the production image, start it with
disposable PostgreSQL/Redis, wait for `healthy`, check `/health/ready`, assert
graceful SIGTERM stop).

### Container

```bash
docker build -t kpefk-backend .
docker compose -f docker/compose.local.yml up -d --build --wait   # local verification only
```

- The entrypoint runs `prisma migrate deploy` (never `migrate dev`/`db push`)
  and then `exec node dist/main.js`; a failed migration stops the container.
- Runs as non-root `node` under `tini`; `docker stop` → SIGTERM → graceful
  shutdown (`app.enableShutdownHooks()`).
- **Exactly one replica**: cron jobs have no cross-instance lock and the rate
  limiter is in memory.

### Runtime requirements

- **Environment variables are validated at startup** against the Zod schema in
  [`src/config/env.validation.ts`](src/config/env.validation.ts). Production
  requires `SESSION_SECURE=true`, which in turn requires `TRUST_PROXY>=1`
  (TLS terminates at Traefik).
- **PostgreSQL and Redis must be reachable.** Redis is required: the session
  store lives there, and the app intentionally fails fast without it.
- Logs are JSON in `test`/`production` (`LOG_LEVEL` sets the minimum level);
  every response carries `X-Request-Id`.

### Health checks

Both endpoints are public and not rate limited:

| Endpoint | Purpose | Checks |
|---|---|---|
| `GET /health` | liveness (Docker `HEALTHCHECK`) | process only, no DB |
| `GET /health/ready` | readiness / uptime monitoring | PostgreSQL `SELECT 1` + Redis `PING`, 1.5 s timeout each; `503` if any is down |

---

## API documentation

Swagger UI is generated from the controllers and their DTOs:

```
http://localhost:4000/docs
```

It is mounted in the `development` and `test` tiers only, so the full API surface is
not exposed in production. To document a new endpoint, annotate it with
`@ApiOperation` / `@ApiResponse` — there is no separate spec file to maintain.

---

## Contact

- **Email**: [s.tymchenko@kpefk.com.ua](mailto:s.tymchenko@kpefk.com.ua)
- **Organization**: [KPEFK LNTU](https://kpefk.com.ua)

---

> This README describes the current state of the repository. Keep it aligned with the actual codebase — if a module is added or removed, update the relevant sections here.
