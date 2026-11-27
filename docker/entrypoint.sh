#!/bin/sh
# Entrypoint production-контейнера backend.kpefk.com.ua.
#
# 1. `prisma migrate deploy` — застосовує лише ще не застосовані міграції з
#    prisma/migrations. Ніколи не `migrate dev`/`db push`/`migrate reset`.
#    Prisma бере advisory lock у PostgreSQL на час deploy, тож паралельний
#    запуск двох контейнерів не застосує міграцію двічі; якщо lock не отримано
#    за таймаут, команда завершується з помилкою.
# 2. Помилка міграції → ненульовий exit, контейнер НЕ стартує і не обслуговує
#    трафік на неузгодженій схемі. Dokploy/Swarm лишає попередню версію.
# 3. `exec` — Node стає PID 1 і напряму отримує SIGTERM від `docker stop`.
#
# PRISMA_MIGRATE_ON_START=false вимикає крок 1 (напр. для разового запуску
# з міграціями, застосованими окремою командою). Seed НІКОЛИ не запускається.
set -eu

if [ "${PRISMA_MIGRATE_ON_START:-true}" = "true" ]; then
	echo "[entrypoint] prisma migrate deploy"
	if ! node_modules/.bin/prisma migrate deploy; then
		echo "[entrypoint] FATAL: prisma migrate deploy failed — container will not start" >&2
		exit 1
	fi
else
	echo "[entrypoint] PRISMA_MIGRATE_ON_START=false — migrations skipped"
fi

echo "[entrypoint] starting application"
exec node dist/main.js
