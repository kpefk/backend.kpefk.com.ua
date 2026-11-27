# syntax=docker/dockerfile:1.7
#
# Production image для backend.kpefk.com.ua (NestJS + Prisma 7).
#
# Стадії:  bun → base → deps (усі залежності) → build (prisma generate + nest build)
#          → prod-deps (лише production-залежності + згенерований Prisma Client)
#          → runtime (node, non-root, dist + prisma/ + node_modules)
#
# Чому Debian slim, а не Alpine: Prisma CLI для `migrate deploy` використовує
# нативний schema-engine, який завантажується під платформу під час install
# (debian-openssl-3.0.x). На musl потрібні окремі binaryTargets і openssl-пакети;
# glibc-образ прибирає цей клас проблем. Той самий base у всіх стадіях гарантує,
# що prebuilt-бінарники (argon2, schema-engine) збігаються з runtime.
#
# Чому bun лише для install, а runtime — node: lockfile проєкту — bun.lock,
# а `start:prod` і CI запускають застосунок під Node 24 (engines у package.json).

ARG NODE_IMAGE=node:24.21.0-bookworm-slim
ARG BUN_IMAGE=oven/bun:1.3.10

FROM ${BUN_IMAGE} AS bun

# ── base: node + bun + openssl (Prisma визначає платформу за версією openssl) ──
FROM ${NODE_IMAGE} AS base
RUN apt-get update \
	&& apt-get install -y --no-install-recommends openssl ca-certificates \
	&& rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app

# ── deps: повний набір залежностей для збірки ──
FROM base AS deps
COPY package.json bun.lock ./
# xlsx ставиться з вендореного офіційного tarball SheetJS (у npm фіксу немає).
COPY vendor ./vendor
RUN --mount=type=cache,target=/root/.bun/install/cache \
	bun install --frozen-lockfile

# ── build: Prisma Client + компіляція TypeScript ──
FROM deps AS build
ENV NODE_OPTIONS=--max-old-space-size=4096
COPY . .
RUN bun x prisma generate && bun run build

# ── prod-deps: лише runtime-залежності ──
# `prisma` свідомо у dependencies: CLI потрібен у runtime для `migrate deploy`.
FROM base AS prod-deps
COPY package.json bun.lock ./
# xlsx ставиться з вендореного офіційного tarball SheetJS (у npm фіксу немає).
COPY vendor ./vendor
RUN --mount=type=cache,target=/root/.bun/install/cache \
	bun install --frozen-lockfile --production
# prisma.config.ts імпортує src/config/environment.ts (завантаження env-файлів тіра).
COPY prisma ./prisma
COPY prisma.config.ts ./
COPY src/config/environment.ts ./src/config/environment.ts
RUN bun x prisma generate

# ── runtime ──
FROM ${NODE_IMAGE} AS runtime
# tini — init-процес (PID 1). Без нього Node був би PID 1, а ядро ігнорує для
# PID 1 сигнали з дією за замовчуванням: Nest після app.close() повторно шле
# собі SIGTERM, той ігнорується, відкрите Redis-з'єднання тримає event loop —
# і `docker stop` закінчувався SIGKILL по таймауту (exit 137).
RUN apt-get update \
	&& apt-get install -y --no-install-recommends openssl ca-certificates tini \
	&& rm -rf /var/lib/apt/lists/*

# CHECKPOINT_DISABLE — Prisma CLI не звертається до checkpoint.prisma.io
# (перевірка оновлень/телеметрія) під час `migrate deploy` у production.
ENV NODE_ENV=production \
	APPLICATION_PORT=4000 \
	CHECKPOINT_DISABLE=1 \
	PRISMA_HIDE_UPDATE_MESSAGE=1

WORKDIR /app

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/prisma ./prisma
COPY --from=prod-deps --chown=node:node /app/prisma.config.ts ./prisma.config.ts
COPY --from=prod-deps --chown=node:node /app/src/config/environment.ts ./src/config/environment.ts
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./package.json
COPY --chown=node:node --chmod=0755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh

USER node

EXPOSE 4000

# Liveness без звернень до БД; curl/wget в образі немає — використовуємо fetch Node.
# start-period покриває `prisma migrate deploy` перед стартом застосунку.
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=4 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.APPLICATION_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# tini пересилає SIGTERM/SIGINT; entrypoint робить `exec node`, тож Node —
# прямий нащадок tini і обробляє сигнал через app.enableShutdownHooks().
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
