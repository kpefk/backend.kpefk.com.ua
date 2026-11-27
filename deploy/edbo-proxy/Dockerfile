# ЄДЕБО Proxy захисту (СЦ-2, ДП «Інфоресурс») у контейнері.
#
# ВАЖЛИВО ПРО ПЛАТФОРМУ: `sc2psd` — 32-бітний ELF (EM_386), 64-бітної збірки
# в дистрибутиві немає. Тому базовий образ саме i386. На amd64-хості код
# виконується нативно (x86-64 сумісний з i386), емуляція не потрібна.
# На ARM-хості запрацює лише через QEMU — повільно й ненадійно.
#
# Збірка ЗАВЖДИ з явною платформою:
#   docker build --platform linux/386 -t edbo-proxy .
FROM --platform=linux/386 i386/debian:bookworm-slim

# libstdc++6 / libgcc-s1 — DT_NEEDED бінарника (librt, libdl, libpthread,
# libstdc++, libgcc_s, libc). busybox — syslogd для перекидання логів у stdout
# і nc для healthcheck. procps — pgrep у entrypoint.
# libusb-0.1-4 — криптостек ІІТ пробує підвантажити її для апаратних носіїв
# ключа; без неї працює, але на кожному старті сипле daemon.err у лог.
RUN apt-get update \
	&& apt-get install -y --no-install-recommends \
		libstdc++6 \
		libgcc-s1 \
		busybox \
		procps \
		ca-certificates \
		libusb-0.1-4 \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /home/proxy

# Шлях /home/proxy змінювати НЕ можна: він жорстко зашитий в osplm.ini
# (Path=/home/proxy/certkey), який постачається всередині архіву.
#
# Пропрієтарні бінарники ІІТ (sc2pi.tar) в образ НЕ запікаються: архів
# монтується read-only у /opt/sc2pi/sc2pi.tar і розпаковується entrypoint'ом
# при старті контейнера. Так образ збирається з GitHub (Dokploy) без
# пропрієтарних файлів у репозиторії й не потребує приватного реєстру.

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# Публікуємо лише REST-шлюз (Gate2 у scp.cfg: 8080 → edbo.gov.ua:9082) —
# саме його використовує бекенд (EDBO_BASE_URL=.../data/EDEBOWebApi).
# Gate1 (80) і Gate3 (443) проксі теж підніме, але назовні вони не потрібні.
EXPOSE 8080

# Перевіряємо саме наявність слухача на 8080, а не HTTP-запит: запит ходив би
# крізь тунель у бойовий ЄДЕБО кожні 30 секунд.
# `busybox nc -z` не використовуємо — у Debian-збірці busybox прапорця -z немає.
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
	CMD busybox netstat -ltn | grep -q ':8080 ' || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
