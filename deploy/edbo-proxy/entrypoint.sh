#!/bin/sh
#
# Foreground-обгортка над sc2psd.
#
# Навіщо вона взагалі потрібна — три властивості демона, несумісні з Docker:
#
#  1. sc2psd робить fork() + setsid() і відв'язується від терміналу. Якщо
#     запустити його напряму як ENTRYPOINT, PID 1 одразу завершиться і
#     контейнер зупиниться. Тому запускаємо, дочікуємось появи процесу і
#     тримаємо контейнер живим, наглядаючи за ним.
#  2. Логи йдуть у syslog, а не в stdout — `docker logs` був би порожній.
#     Піднімаємо busybox syslogd з виводом у stdout.
#  3. Штатний sc2psd.sh stop робить killall + sleep 15. Ми ловимо SIGTERM
#     і зупиняємо процес коректно, щоб Docker/Dokploy не вбивали його по
#     таймауту.
#
set -eu

PROXY_DIR=/home/proxy
CERTKEY_DIR="$PROXY_DIR/certkey"
KEY_FILE=/Key-6.dat
DIST_ARCHIVE="${SC2PI_ARCHIVE:-/opt/sc2pi/sc2pi.tar}"

log() { echo "[entrypoint] $*"; }
fail() { echo "[entrypoint] ПОМИЛКА: $*" >&2; exit 1; }

# ── Дистрибутив ──────────────────────────────────────────────────────────
# Бінарники ІІТ не запікаються в образ (ліцензія + збірка з GitHub без них):
# архів монтується read-only і розпаковується в /home/proxy на кожному старті
# контейнера (writable layer, ~12 МБ). Файли, змонтовані окремо (scp.ini,
# scp.cfg), з архіву НЕ розпаковуються — інакше tar спробував би перезаписати
# read-only bind mount і впав би.
if [ ! -x "$PROXY_DIR/sc2psd" ]; then
	[ -f "$DIST_ARCHIVE" ] || fail "немає $DIST_ARCHIVE — змонтуйте дистрибутив sc2pi.tar (32-bit) read-only"
	set --
	for mounted in scp.ini scp.cfg; do
		if [ -e "$PROXY_DIR/$mounted" ]; then
			set -- "$@" "--exclude=$mounted"
		fi
	done
	log "розпаковую дистрибутив $DIST_ARCHIVE"
	tar xf "$DIST_ARCHIVE" -C "$PROXY_DIR" "$@" || fail "не вдалося розпакувати $DIST_ARCHIVE"
	chmod +x "$PROXY_DIR/sc2psd" "$PROXY_DIR"/*.sh
fi

# ── Перевірки перед стартом ──────────────────────────────────────────────
# Краще впасти тут із зрозумілим текстом, ніж мовчки піднятись без ключа
# і віддавати незрозумілі помилки на кожен запит до ЄДЕБО.

[ -d "$CERTKEY_DIR" ] || fail "немає каталогу $CERTKEY_DIR — змонтуйте том із сертифікатами"

# Ключ лежить у КОРЕНІ файлової системи, а не поряд із сертифікатами:
# так вимагає мануал («скопіювати в кореневу директорію Linux-системи (/)»),
# і саме звідти його підхоплює km.fs.so.
[ -f "$KEY_FILE" ] \
	|| fail "немає $KEY_FILE (особистий ключ КЕП закладу) — змонтуйте його в корінь"

ls "$CERTKEY_DIR"/*.cer >/dev/null 2>&1 \
	|| fail "у $CERTKEY_DIR немає жодного .cer — потрібні кореневі сертифікати, сертифікат шлюзу і сертифікат закладу"

[ -f "$PROXY_DIR/scp.ini" ] \
	|| fail "немає $PROXY_DIR/scp.ini — змонтуйте конфіг із KMInternalPassword"

[ -f "$PROXY_DIR/scp.cfg" ] \
	|| fail "немає $PROXY_DIR/scp.cfg — конфігурація шлюзів"

if grep -q '^KMInternalPassword=12345677$' "$PROXY_DIR/scp.ini" 2>/dev/null; then
	log "УВАГА: у scp.ini стоїть типовий пароль із дистрибутива (12345677)."
	log "       Підставте справжній пароль із password.txt вашого комплекту."
fi

# KMInternalDevice — індекс у переліку ВИЯВЛЕНИХ носіїв ключа, а не стала.
# Мануал дає 5 для звичайного сервера, де перед файловою текою в переліку
# стоять USB- і знімні носії. У контейнері їх немає, і тека стає нульовою.
if grep -q '^KMInternalDevice=5$' "$PROXY_DIR/scp.ini" 2>/dev/null; then
	log "УВАГА: KMInternalDevice=5 — значення з мануала для звичайного сервера."
	log "       У контейнері перелік носіїв коротший; перевірено робоче: KMInternalDevice=0."
fi

log "ключ: $KEY_FILE | сертифікатів у certkey: $(ls -1 "$CERTKEY_DIR"/*.cer 2>/dev/null | wc -l)"

# ── syslog → stdout ──────────────────────────────────────────────────────
# -n: не форкатись (потрібно, щоб ми керували процесом через &)
# -O /dev/stdout: писати в стандартний вивід контейнера
log "запускаю syslogd (вивід у stdout)"
busybox syslogd -n -O /dev/stdout &
SYSLOG_PID=$!

# ── Зупинка ──────────────────────────────────────────────────────────────
terminate() {
	log "отримано сигнал зупинки — зупиняю sc2psd"
	pkill -TERM -x sc2psd 2>/dev/null || true

	# Даємо демону закрити з'єднання з ЄДЕБО. Штатний скрипт чекає 15 с.
	i=0
	while [ "$i" -lt 15 ] && pgrep -x sc2psd >/dev/null 2>&1; do
		sleep 1
		i=$((i + 1))
	done
	pkill -KILL -x sc2psd 2>/dev/null || true

	kill "$SYSLOG_PID" 2>/dev/null || true
	log "зупинено"
	exit 0
}
trap terminate TERM INT

# ── Старт ────────────────────────────────────────────────────────────────
cd "$PROXY_DIR"
# $ORIGIN у RUNPATH бінарника вказує на його каталог, але .so-бібліотеки
# лежать поруч і штатний скрипт усе одно виставляє LD_LIBRARY_PATH — робимо так само.
export LD_LIBRARY_PATH=.

log "запускаю sc2psd"
./sc2psd

# Демон форкнувся — чекаємо, поки з'явиться робочий процес.
i=0
while [ "$i" -lt 30 ]; do
	if pgrep -x sc2psd >/dev/null 2>&1; then
		break
	fi
	sleep 1
	i=$((i + 1))
done

pgrep -x sc2psd >/dev/null 2>&1 \
	|| fail "sc2psd не піднявся за 30 с — дивіться лог вище (перевірте ключ, пароль і доступ до edbo.gov.ua)"

log "sc2psd працює (pid $(pgrep -x sc2psd | head -1))"
log "REST-шлюз: 8080 → edbo.gov.ua:9082"

# ── Нагляд ───────────────────────────────────────────────────────────────
# Якщо демон впаде — виходимо з ненульовим кодом, щоб Docker/Dokploy
# перезапустили контейнер за restart-політикою.
while pgrep -x sc2psd >/dev/null 2>&1; do
	sleep 5 &
	wait $!
done

fail "sc2psd завершився несподівано"
