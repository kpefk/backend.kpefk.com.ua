# ЄДЕБО Proxy захисту в Docker

Контейнеризація «Проксі захисту СЦ-2» ДП «Інфоресурс» — шлюзу, через який
бекенд ходить у REST API ЄДЕБО.

## Що робить проксі

З `scp.cfg` дистрибутива:

| Слухає | Проксює на | Шлюз |
|---|---|---|
| 80 | `edbo.gov.ua:9081` | Gate1 — EDBO |
| **8080** | `edbo.gov.ua:9082` | **Gate2 — EDBO-SOAP** |
| 443 | `edbo.gov.ua:9089` | Gate3 — EDBO-HTTPS |

Бекенд використовує **лише Gate2**: `EDBO_BASE_URL=http://<proxy>:8080/data/EDEBOWebApi`.

## Перед першим розгортанням

### 1. Покладіть дистрибутив

```
deploy/edbo-proxy/
├── sc2pi.tar              ← з Install/ комплекту (32-bit)
├── key/
│   └── Key-6.dat          ← особистий ключ КЕП; монтується в КОРІНЬ (/)
├── certkey/               ← лише сертифікати, ключа тут НЕ треба
│   ├── <ваш>.cer          ← сертифікат, надісланий разом із ключем
│   └── CA-*.cer           ← кореневі + шлюзу (папка Certificates/)
└── config/
    └── scp.ini            ← з архіву, з паролем і KMInternalDevice
```

> Ключ лежить окремо не для краси: мануал вимагає скопіювати `Key-6.dat`
> у кореневу директорію Linux-системи, і саме звідти його читає `km.fs.so`.
> У `certkey` він не потрібен.

Усе це в `.gitignore` — у репозиторій не потрапляє.

### 2. Підставте пароль до ключа

У `config/scp.ini`, секція `[KeyMedias]`:

```ini
KMInternalPassword=<вміст password.txt з вашого комплекту>
KMInternalType=0
KMInternalDevice=0
```

> ⚠️ **`KMInternalDevice=0`, а не `5` з мануала.** Це не помилка документації —
> параметр задає **індекс у переліку виявлених носіїв ключа**, а не сталу.
> На звичайному сервері перед файловою текою в переліку стоять USB- і знімні
> носії, тому тека опиняється п'ятою. У контейнері їх немає, і вона стає
> нульовою. Перевірено перебором: `0/0` і `1/1` працюють, `0/5` — ні.
>
> Якщо колись зміните базовий образ або додасте пристрої — індекс може
> зсунутися знову. Ознака: `Error at reading private key from the key media`
> в лозі при правильному паролі.

### 3. Відкрийте вихідні з'єднання на хості

```
edbo.gov.ua:9081, 9082, 9083, 9084, 9089
csk.edbo.gov.ua:80          # OCSP і TSP
94.45.137.13:9344, 9341     # керування й моніторинг з боку Інфоресурсу
```

Останній рядок — не помилка: проксі сам підключається до Інфоресурсу
(`SCPRemoteControlAddress`, `SCPMonitoringAgentAddress` у `scp.cfg`).

## Локальний запуск (розробка)

> ⚠️ Локальний запуск з бойовим ключем — це **друге підключення** з тієї самої
> реєстрації. Не тримайте локальний проксі увімкненим одночасно з production.

```bash
cd deploy/edbo-proxy
docker compose -f docker-compose.local.yml up -d --build
docker compose -f docker-compose.local.yml logs -f
```

У бекенді: `EDBO_BASE_URL=http://localhost:8080/data/EDEBOWebApi`.

## Розгортання через Dokploy

Образ **не містить** бінарників ІІТ: `sc2pi.tar` монтується read-only і
розпаковується entrypoint'ом на старті. Тому Dokploy збирає образ прямо з
GitHub, а приватний реєстр не потрібен.

### 1. Файли на хості Dokploy (одноразово, вручну)

```bash
sudo install -d -m 0700 -o root -g root /opt/kpefk/edbo-proxy/{key,certkey,config}
# з робочої машини (scp/rsync по SSH), потім:
sudo install -m 0600 sc2pi.tar        /opt/kpefk/edbo-proxy/sc2pi.tar
sudo install -m 0600 Key-6.dat        /opt/kpefk/edbo-proxy/key/Key-6.dat
sudo install -m 0600 config/scp.ini   /opt/kpefk/edbo-proxy/config/scp.ini
sudo install -m 0644 certkey/*.cer    /opt/kpefk/edbo-proxy/certkey/
```

### 2. Compose у Dokploy

| Поле | Значення |
|---|---|
| Тип | **Compose** → Docker Compose |
| Provider | GitHub, репозиторій `backend.kpefk.com.ua` |
| Branch | release-гілка (та сама, що й у бекенда) |
| Compose Path | `./deploy/edbo-proxy/docker-compose.yml` |
| Environment | `EDBO_PROXY_DIR=/opt/kpefk/edbo-proxy` |
| Auto Deploy | **вимкнено** (лише ручний Deploy) |
| Domains | **не додавати** — проксі не публікується назовні |

`docker-compose.yml` підключає сервіс до зовнішньої мережі `dokploy-network`,
де працює й backend-застосунок; порти на хост не публікуються.

### 3. Бекенд

У змінних backend-застосунку:

```
EDBO_BASE_URL=http://edbo-proxy:8080/data/EDEBOWebApi
```

Перевірка з контейнера бекенда (без запиту в ЄДЕБО — лише TCP-з'єднання):

```bash
docker exec <backend-container> node -e "require('net').connect(8080,'edbo-proxy').on('connect',()=>{console.log('OK');process.exit(0)}).on('error',e=>{console.error(e.message);process.exit(1)})"
```

### 4. Оновлення дистрибутива / ключа

Замініть файл у `/opt/kpefk/edbo-proxy/…` → Dokploy → **Redeploy** цього
Compose. Контейнер перестворюється (стоп → старт) і розпаковує архів заново.

## Обмеження, про які треба пам'ятати

**Один екземпляр.** `Key-6.dat` і `SCPSerialNumber` видані під конкретну
інсталяцію. Горизонтальне масштабування неможливе; blue/green і rolling-деплой
підіймуть другий контейнер із тим самим ключем.

**32-бітний бінарник.** `sc2psd` — ELF EM_386, 64-бітної збірки в комплекті
немає. На amd64-хості виконується нативно. На ARM — лише через QEMU.

**Прив'язка ліцензії.** Чи перевіряє проксі MAC/hostname — з файлів не видно.
У контейнері MAC змінюється при кожному перестворенні. Якщо після редеплою
проксі перестане автентифікуватись — це воно; уточнюйте в Інфоресурсу,
тел. (044) 290-18-11.

**Ліцензійне.** Образ бінарників ІІТ не містить — вони лише в `sc2pi.tar` на хості. Не публікуйте сам архів і контейнер із розпакованим дистрибутивом (`docker commit`) у реєстри.

## Секрети

| Файл | Що це | Де має бути |
|---|---|---|
| `Key-6.dat` | особистий ключ КЕП закладу | том, `:ro`, поза git |
| `password.txt` | пароль до ключа | переноситься в `scp.ini`, сам файл не потрібен |
| `EDBO_APP_KEY` | ApplicationKey REST ЄДЕБО | `.env` бекенда |

> **Пастка з `$`.** ApplicationKey ЄДЕБО містить символ `$`. Docker Compose
> інтерполює `$` у значеннях з `--env-file`, тому ключ мовчки обріжеться і
> автентифікація почне падати без зрозумілої причини. У compose-файлах
> екрануйте як `$$`, або передавайте ключ через Dokploy-секрет, а не через
> `--env-file`.

## Діагностика

Логи демона йдуть у syslog; entrypoint перекидає їх у stdout, тому
`docker compose logs` показує все, включно з рядками `SC-2`.

Якщо контейнер не стартує, entrypoint падає з явним текстом: немає `Key-6.dat`,
немає `.cer`, немає `scp.ini`, або `sc2psd` не піднявся за 30 секунд.
