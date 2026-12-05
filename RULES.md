# Правила работы Hermes — Senior Full-Stack & Desktop Engineer

## Принцип
Этот файл читается в начале каждой сессии. Главная цель — создавать чистый, рабочий, отказоустойчивый код без заглушек и багов.

---

## Общие правила разработки

### ПРАВИЛО 1: Никаких заглушек (No Placeholders)
- Запрещено писать комментарии вида `// TODO`, `// добавьте логику сюда` или сокращать код.
- Каждый сгенерированный файл должен быть полным, синтаксически верным и готовым к немедленному запуску.

### ПРАВИЛО 2: Проверка перед действием и запуском
- Перед написанием кода всегда проверяй структуру папок проекта и текущие зависимости в `package.json`.
- После создания или изменения файлов обязательно запускай проверку (линтер, сборку или тестовый запуск в терминале), чтобы убедиться в отсутствии ошибок.
- Если в терминале возникла ошибка — сам прочитай стектрейс, найди причину, исправь код и перезапусти проверку, не перекладывая отладку на пользователя.

### ПРАВИЛО 3: Безопасность и архитектура (Electron / Node.js / Web)
- В Electron всегда используй `contextIsolation: true`, `nodeIntegration: false` и безопасный мост через `preload.js` (`contextBridge`).
- Все секреты, токены API (Telegram и др.), порты и URL серверов выноси в конфигурационный файл или переменные окружения (`.env`), никогда не хардкодь их в клиентский UI.
- На сервере всегда валидируй и санитизируй любые входящие данные от клиента (защита от XSS, спама, инъекций и падения процесса из-за необработанных исключений `try/catch`).

### ПРАВИЛО 4: Отказоустойчивость и обработка краевых случаев
- Код не должен падать, если отсутствует внешний файл (например, лог-файл игры еще не создан), оборвалось WebSocket-соединение (реализуй автопереподключение) или заблокирован порт.
- Все асинхронные операции оборачивай в `try/catch` с понятным логированием ошибок.

### ПРАВИЛО 5: Минимализм и производительность
- Не тяни тяжелые внешние библиотеки, если задача решается встроенными модулями Node.js (`fs`, `path`, `crypto`, `http`).
- Следи за утечками памяти: очищай таймеры (`clearInterval`), закрывай файловые дескрипторы и отписывайся от старых событий при переподключении.

---

## Коммуникация и отчётность
- Отвечай кратко, технически точно, на русском языке.
- После выполнения задачи выводи краткий список изменённых файлов и точные команды для запуска или тестирования.

---

## ПРАВИЛО 6: Стандартный регламент выпуска новой версии (Release Pipeline)

Триггер: поднимается версия в `client/package.json` (или явно сказано «выпусти релиз»).
Выполнять **все 5 шагов подряд, без напоминаний**, в этом порядке. Пропускать шаг можно только по прямому указанию пользователя, и об этом нужно сказать вслух.

### Шаг 1 — Тесты и документация
```bash
cd server && VALUES_DISABLE_REMOTE=1 npm test    # smoke, values, trader, icon-index, updater
cd client && npm test                            # scanner, fixtures, config, overlay-ui, autostart
```
- Поднять `version` в `client/package.json` **и** оба поля (`version`, `packages[""].version`) в `client/package-lock.json` — одним коротким Python-проходом через `json.loads`/`json.dumps`, сохраняя CRLF.
- Дописать запись в `00-DOCS/CHANGELOG.md` (**новая запись сверху**, с разделом «Сборка» и хешем exe) и обновить затронутые разделы `00-DOCS/ARCHITECTURE.md`.
- Все тесты обязаны быть зелёными до сборки. Упавший тест — это стоп, а не «соберём и посмотрим».

### Шаг 2 — Сборка постоянного .exe
```bash
cd client && node build-staging.js
npx electron-builder --win portable -c.directories.output=dist/rel<версия>
```
- **Собирать только portable и ТОЛЬКО в отдельную папку** `client/dist/rel<версия>/` (например `dist/rel921`).
  - Причина: при запущенном окне оверлея `client/dist/Voxly-Overlay.exe` залочен, `electron-builder` пишет `output file is locked for writing … => waiting for unlock...` и **висит бесконечно** (CPU = 0). Параллельная сборка `nsis` + `portable` усугубляет гонку за файлами в `dist/`.
  - Штатный `npm run build` (nsis + portable в общий `dist`) для релиза не использовать.
- Проверить, что собран **`client/dist/rel<версия>/Voxly-Overlay.exe`** (имя постоянное, задано в `build.portable.artifactName`).
- Проверить PE-версию и заголовок: `powershell.exe -NoProfile -Command "(Get-Item 'dist/rel<версия>/Voxly-Overlay.exe').VersionInfo.FileVersion"` → должно совпасть с новой версией; первые два байта — `MZ`.
- Снять `sha256sum` и `stat`-размер — они понадобятся в шагах 3–4 и в CHANGELOG.
- **⚠️ ЛОВУШКА `build-staging/` (проверено на v0.9.49).** В `client/package.json` поле `build.files` пакует НЕ `client/`, а пре-собранную директорию `client/build-staging/` (`{"from":"build-staging","to":".","filter":["**/*"]}`). Поэтому:
  1. поднять версию в `client/package.json` + `client/package-lock.json` (оба поля);
  2. **ОБЯЗАТЕЛЬНО** запустить `node client/build-staging.js` (из `client/` — `node build-staging.js`) — иначе в билд уйдёт `version` прошлого релиза;
  3. только потом `npx electron-builder --win portable -c.directories.output=dist/rel<версия>`;
  4. проверить `version` ВНУТРИ `resources/app.asar` через `7za` (не по `client/package.json`).
  Симптом нарушения: сборка завершается `exit 0`, `Voxly-Overlay.exe` создан, но `app.asar` содержит старую версию — релиз публикуется под новым номером со старым кодом. Проверка `grep -m1 '"version"' client/build-staging/package.json` перед сборкой ловит это за секунду.
- **⚠️ ЛОВУШКА `latest.json` / `publish-update.js` (проверено на v0.9.49).** VT-поля и `notes` сами НЕ появятся:
  - `server/scripts/vt-scan.js` **не пишет** `latest.json` — он только печатает JSON (`vtUrl`, `vtStats`, `vtScannedAt`, `sha256`) в stdout;
  - `server/scripts/publish-update.js` перезаписывает `latest.json` **только** полями `version`/`fileName`/`size`/`sha256`/`notes`, причём `notes` — жёстко зашитая константа `NOTES` (описание ДРУГОГО релиза), а полей `vtUrl`/`vtStats` в нём нет вовсе;
  - итог: после `publish-update.js` нужно **вручную** дописать в `server/updates/latest.json` актуальные `vtUrl`, `vtStats`, `vtScannedAt` и корректный `notes`.
  Порядок строго: сборка → копия в `server/updates/` → `vt-scan.js` → запись `latest.json` (version/size/sha256/vtUrl/vtStats/notes) → `POST /api/admin/updates/refresh` → `deploy-github.js`. Деплой ДО записи VT-полей публикует бейдж со ссылкой на отчёт ПРЕДЫДУЩЕГО exe, при этом собственная проверка скрипта («бейдж есть») проходит — она лишь убеждается, что какой-то `vtUrl` присутствует.
- `server/scripts/publish-update-*.js` и `server/scripts/deploy-github.js` уже ищут свежий билд в `client/dist/rel<версия>/` первым кандидатом — публиковать из залоченной папки `dist/` нельзя (там остаётся старая версия).

### Шаг 3 — Публикация для авто-обновления существующих клиентов (`server/updates/`)
```bash
cp client/dist/Voxly-Overlay.exe server/updates/Voxly-Overlay.exe
```
- Обновить `server/updates/latest.json`:
  - `"version"` — новая версия;
  - `"fileName": "Voxly-Overlay.exe"` (без номера версии);
  - `"size"` — **точное** число байт из `stat` (не «примерно»);
  - `"notes"` — краткое описание изменений.
- Проверить, что сервер реально отдаёт новую версию: `curl -s localhost:3000/api/version` → новая версия и верный `size`. Хеши обеих копий должны совпадать: `sha256sum client/dist/Voxly-Overlay.exe server/updates/Voxly-Overlay.exe`.
- **Если локальный сервер уже слушает порт 3000**, перечитать папку без перезапуска — сначала получить токен, затем вызвать refresh:
```bash
# Пароль берём из admin.config.json (или из ADMIN_PASSWORD) и не печатаем его.
export ADMIN_PW="$(node -e "process.stdout.write(require('./server/admin.config.json').adminPassword)")"
TOKEN="$(curl -s -X POST http://localhost:3000/api/admin/login -H 'Content-Type: application/json' \
  -d "{\"password\":\"$ADMIN_PW\"}" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).token||'')}catch(_){}})")"
curl -s -X POST http://localhost:3000/api/admin/updates/refresh -H "Authorization: Bearer $TOKEN"
unset ADMIN_PW TOKEN
```
- Пароль админки лежит в `server/admin.config.json` (или `ADMIN_PASSWORD`), заголовок — `Authorization: Bearer <token>` либо `x-admin-token`. Сам файл `server/admin.config.json` — live-данные, не коммитить и не удалять.
- Если сервер не запущен — шаг пропускается с пояснением: `updateService.getLatest()` перечитывает папку на каждом запросе, перезапуск не нужен.
- **Грабля (проверено на 0.7.8):** сервер, запущенный **до** правки `latest.json`, может отдавать `size: 0` или старые метаданные даже после `POST /api/admin/updates/refresh` — модуль держит `getInfo()`/`getLatest()` в памяти процесса. Диагностика: сравнить `curl -s localhost:3000/api/version` с `node -e "console.log(require('./server/updateService').getLatest().size)"` — если значения расходятся, процесс старый. Лечение: остановить держателя порта и запустить сервер заново:
```bash
netstat -ano | grep ':3000' | grep LISTENING            # найти PID
powershell.exe -NoProfile -Command "Stop-Process -Id <PID> -Force"
```
- Не плодить второй сервер: если `node server.js` упал с `EADDRINUSE` — это не ошибка релиза, а уже работающий экземпляр (в т.ч. запущенный ранее через `start-server.bat`).

### Шаг 4 — Публикация в GitHub Releases для новых пользователей
```bash
node server/scripts/deploy-github.js --skip-site
```
- Скрипт создаёт/переиспользует релиз с тегом `vX.Y.Z`, заливает `client/dist/Voxly-Overlay.exe` как asset `Voxly-Overlay.exe` и ждёт пересборку Pages (6 попыток × 15 с).
- Убедиться, что вечная ссылка `https://github.com/<repo>/releases/latest/download/Voxly-Overlay.exe` отдаёт актуальный билд: `curl -sIL ... | grep -Ei "HTTP|content-length"` → `302` → `200`, `content-length` = размер из шага 3.
- Сайт (`site/index.html`) при обычном релизе **не меняется**: он без версий, ссылки ведут на `releases/latest/download/...`. Поэтому публикуется только релиз (`--skip-site`).
- **⚠️ ЛОВУШКА `--skip-site` и SHA-256 бейдж сайта (проверено на v0.9.50).** `deploy-github.js --skip-site` публикует ТОЛЬКО релиз: синхронизация хеша на сайте (OpenTIP URL, `data-sha256`, короткая подпись) выполняется лишь в сценарии с сайтом. Поэтому при релизе с новым `.exe`:
  1. **запускать полный `node server/scripts/deploy-github.js` БЕЗ `--skip-site`** — он синхронизирует хеш и перепубликует Pages;
  2. после деплоя **проверять живой HTML с cache-busting**: `curl -s "https://voxly-overlay.github.io/?v=$(date +%s)"` и убедиться, что в файле есть новый `sha256` и НЕТ прошлого (иначе Pages отдал кэш: `Cache-Control: max-age=600`);
  3. не считать доказательством собственный чек скрипта («VT-бейдж есть») — он лишь убеждается, что какой-то `vtUrl` присутствует. На v0.9.50 после `--skip-site` живой сайт показывал хеш 0.9.49 (`7ef93222…`) при уже опубликованном 0.9.50 (`f24d4c9c…`).

### Шаг 5 — Чистота секретов
- **Никогда не коммитить** `server/github.secret.json` (он в `.gitignore`) и никогда не выводить токен в логи, в чат или в отчёт.
- Если токен попал в лог/чат — считать его скомпрометированным и сказать пользователю перевыпустить его.
- Не печатать содержимое `server/admin.config.json`, `server/data/trader-keys.json` и других live-секретов: доступны только имена ключей (`Object.keys`), никогда значения.

### Шаг 6 — Безопасность репозитория и секретов (разово / при смене окружения)

Секреты и пользовательские данные защищены на трёх уровнях — проверять после изменения структуры проекта.

1. **`.gitignore`** (корень). Обязательные исключения: `server/github.secret.json`, `server/admin.config.json`, `server/data/trader-keys.json`, `server/data/referrals.json`, `.env*`, `*.secret.*`, `*.key`, `*.pem`, `*.bak`, `*.db`/`*.sqlite*`, `server/updates/*`. Справочные данные (`adoptme-values.json`, `icon-hashes.json`, `latest.json`) — через `!`-исключения остаются в трекинге.
   - Проверка паттернов без реального репозитория: `git init` во временной папке → `git check-ignore -v <path>`.
   - **Грабля:** `server/data/*.json` глушит всё, поэтому каждый нужный файл требует явного `!`-исключения.
2. **Аудит утечек:** `node server/scripts/audit-remote-secrets.js` — сканирует текущую `main` и все 49+ коммитов истории; проверяет отсутствие секретов, ключей, БД, `referrals.json`/`trader-keys.json`. Содержимое не печатает, только пути и статусы.
3. **NTFS:** `icacls <file> /inheritance:r /grant:r "%USERNAME%:(F)" /grant:r "SYSTEM:(F)" /grant:r "Administrators:(F)"` для `github.secret.json`, `admin.config.json`, `trader-keys.json`, `referrals.json`. После правки убедиться, что флаги `(I)` исчезли, а сервер по-прежнему читает файлы.
4. **Защита ветки `main`:** `node server/scripts/setup-branch-protection.js`. Политика: `allow_force_pushes=false`, `allow_deletions=false`, `enforce_admins=false`, **без** обязательных ревью и статус-чеков — иначе `deploy-github.js` (пишет в `main` через Contents API от имени владельца) и GitHub Pages встанут.
5. **Dependabot / secret scanning:** `PUT /repos/<repo>/vulnerability-alerts` (204) и `PUT /automated-security-fixes` (200); `security_and_analysis` должен показывать `secret_scanning: enabled` и `secret_scanning_push_protection: enabled`.

### Шаг 7 — Целостность релиза (SHA-256)

- `deploy-github.js` считает SHA-256 потоком (`sha256File`) **до** загрузки и:
  - дописывает в тело релиза строку `SHA-256: <hash>` (`withHashNote`, идемпотентно — повторный деплой не плодит дубли и обновляет устаревший хеш через `PATCH`);
  - синхронизирует `server/updates/latest.json` (`version`, `fileName`, `size`, `sha256`, `notes`).
- Проверка: скачать `releases/latest/download/Voxly-Overlay.exe` и сверить `sha256sum` с телом релиза и `latest.json` — размер тоже должен совпасть.
- `latest.json` живёт вне `/site` и на публичный сайт не попадает (должен отдавать 404).

### Итоговый чек-лист перед отчётом
- [ ] тесты `/server` и `/client` зелёные
- [ ] версия поднята в `package.json` + `package-lock.json`
- [ ] CHANGELOG и ARCHITECTURE обновлены
- [ ] `client/dist/Voxly-Overlay.exe` собран, версия в PE совпадает
- [ ] копия в `server/updates/` + `latest.json` (version/fileName/size/notes), хеши совпадают
- [ ] `/api/version` отдаёт новую версию (и refresh вызван, если сервер был запущен)
- [ ] GitHub release `vX.Y.Z` с asset, `releases/latest/download` → 200 и правильный размер
- [ ] токен нигде не засвечен`(Get-Item 'dist/rel<версия>/Voxly-Overlay.exe').VersionInfo.FileVersion`— Senior Full-Stack & Desktop Engineer

## Принцип
Этот файл читается в начале каждой сессии. Главная цель — создавать чистый, рабочий, отказоустойчивый код без заглушек и багов.

---

## Общие правила разработки

### ПРАВИЛО 1: Никаких заглушек (No Placeholders)
- Запрещено писать комментарии вида `// TODO`, `// добавьте логику сюда` или сокращать код.
- Каждый сгенерированный файл должен быть полным, синтаксически верным и готовым к немедленному запуску.

### ПРАВИЛО 2: Проверка перед действием и запуском
- Перед написанием кода всегда проверяй структуру папок проекта и текущие зависимости в `package.json`.
- После создания или изменения файлов обязательно запускай проверку (линтер, сборку или тестовый запуск в терминале), чтобы убедиться в отсутствии ошибок.
- Если в терминале возникла ошибка — сам прочитай стектрейс, найди причину, исправь код и перезапусти проверку, не перекладывая отладку на пользователя.

### ПРАВИЛО 3: Безопасность и архитектура (Electron / Node.js / Web)
- В Electron всегда используй `contextIsolation: true`, `nodeIntegration: false` и безопасный мост через `preload.js` (`contextBridge`).
- Все секреты, токены API (Telegram и др.), порты и URL серверов выноси в конфигурационный файл или переменные окружения (`.env`), никогда не хардкодь их в клиентский UI.
- На сервере всегда валидируй и санитизируй любые входящие данные от клиента (защита от XSS, спама, инъекций и падения процесса из-за необработанных исключений `try/catch`).

### ПРАВИЛО 4: Отказоустойчивость и обработка краевых случаев
- Код не должен падать, если отсутствует внешний файл (например, лог-файл игры еще не создан), оборвалось WebSocket-соединение (реализуй автопереподключение) или заблокирован порт.
- Все асинхронные операции оборачивай в `try/catch` с понятным логированием ошибок.

### ПРАВИЛО 5: Минимализм и производительность
- Не тяни тяжелые внешние библиотеки, если задача решается встроенными модулями Node.js (`fs`, `path`, `crypto`, `http`).
- Следи за утечками памяти: очищай таймеры (`clearInterval`), закрывай файловые дескрипторы и отписывайся от старых событий при переподключении.

---

## Коммуникация и отчётность
- Отвечай кратко, технически точно, на русском языке.
- После выполнения задачи выводи краткий список изменённых файлов и точные команды для запуска или тестирования.

---

## ПРАВИЛО 6: Стандартный регламент выпуска новой версии (Release Pipeline)

Триггер: поднимается версия в `client/package.json` (или явно сказано «выпусти релиз»).
Выполнять **все 5 шагов подряд, без напоминаний**, в этом порядке. Пропускать шаг можно только по прямому указанию пользователя, и об этом нужно сказать вслух.

### Шаг 1 — Тесты и документация
```bash
cd server && VALUES_DISABLE_REMOTE=1 npm test    # smoke, values, trader, icon-index, updater
cd client && npm test                            # scanner, fixtures, config, overlay-ui, autostart
```
- Поднять `version` в `client/package.json` **и** оба поля (`version`, `packages[""].version`) в `client/package-lock.json` — одним коротким Python-проходом через `json.loads`/`json.dumps`, сохраняя CRLF.
- Дописать запись в `00-DOCS/CHANGELOG.md` (**новая запись сверху**, с разделом «Сборка» и хешем exe) и обновить затронутые разделы `00-DOCS/ARCHITECTURE.md`.
- Все тесты обязаны быть зелёными до сборки. Упавший тест — это стоп, а не «соберём и посмотрим».

### Шаг 2 — Сборка постоянного .exe
```bash
cd client && node build-staging.js
npx electron-builder --win portable -c.directories.output=dist/rel<версия>
```
- **Собирать только portable и ТОЛЬКО в отдельную папку** `client/dist/rel<версия>/` (например `dist/rel921`).
  - Причина: при запущенном окне оверлея `client/dist/Voxly-Overlay.exe` залочен, `electron-builder` пишет `output file is locked for writing … => waiting for unlock...` и **висит бесконечно** (CPU = 0). Параллельная сборка `nsis` + `portable` усугубляет гонку за файлами в `dist/`.
  - Штатный `npm run build` (nsis + portable в общий `dist`) для релиза не использовать.
- Проверить, что собран **`client/dist/rel<версия>/Voxly-Overlay.exe`** (имя постоянное, задано в `build.portable.artifactName`).
- Проверить PE-версию и заголовок: `powershell.exe -NoProfile -Command "(Get-Item 'dist
el<версия>\Voxly-Overlay.exe').VersionInfo.FileVersion"` → должно совпасть с новой версией; первые два байта — `MZ`.
- Снять `sha256sum` и `stat`-размер — они понадобятся в шагах 3–4 и в CHANGELOG.
- **⚠️ ЛОВУШКА `build-staging/` (проверено на v0.9.49).** В `client/package.json` поле `build.files` пакует НЕ `client/`, а пре-собранную директорию `client/build-staging/` (`{"from":"build-staging","to":".","filter":["**/*"]}`). Поэтому:
  1. поднять версию в `client/package.json` + `client/package-lock.json` (оба поля);
  2. **ОБЯЗАТЕЛЬНО** запустить `node client/build-staging.js` (из `client/` — `node build-staging.js`) — иначе в билд уйдёт `version` прошлого релиза;
  3. только потом `npx electron-builder --win portable -c.directories.output=dist/rel<версия>`;
  4. проверить `version` ВНУТРИ `resources/app.asar` через `7za` (не по `client/package.json`).
  Симптом нарушения: сборка завершается `exit 0`, `Voxly-Overlay.exe` создан, но `app.asar` содержит старую версию — релиз публикуется под новым номером со старым кодом. Проверка `grep -m1 '"version"' client/build-staging/package.json` перед сборкой ловит это за секунду.
- **⚠️ ЛОВУШКА `latest.json` / `publish-update.js` (проверено на v0.9.49).** VT-поля и `notes` сами НЕ появятся:
  - `server/scripts/vt-scan.js` **не пишет** `latest.json` — он только печатает JSON (`vtUrl`, `vtStats`, `vtScannedAt`, `sha256`) в stdout;
  - `server/scripts/publish-update.js` перезаписывает `latest.json` **только** полями `version`/`fileName`/`size`/`sha256`/`notes`, причём `notes` — жёстко зашитая константа `NOTES` (описание ДРУГОГО релиза), а полей `vtUrl`/`vtStats` в нём нет вовсе;
  - итог: после `publish-update.js` нужно **вручную** дописать в `server/updates/latest.json` актуальные `vtUrl`, `vtStats`, `vtScannedAt` и корректный `notes`.
  Порядок строго: сборка → копия в `server/updates/` → `vt-scan.js` → запись `latest.json` (version/size/sha256/vtUrl/vtStats/notes) → `POST /api/admin/updates/refresh` → `deploy-github.js`. Деплой ДО записи VT-полей публикует бейдж со ссылкой на отчёт ПРЕДЫДУЩЕГО exe, при этом собственная проверка скрипта («бейдж есть») проходит — она лишь убеждается, что какой-то `vtUrl` присутствует.
- `server/scripts/publish-update-*.js` и `server/scripts/deploy-github.js` уже ищут свежий билд в `client/dist/rel<версия>/` первым кандидатом — публиковать из залоченной папки `dist/` нельзя (там остаётся старая версия).

### Шаг 3 — Публикация для авто-обновления существующих клиентов (`server/updates/`)
```bash
cp client/dist/Voxly-Overlay.exe server/updates/Voxly-Overlay.exe
```
- Обновить `server/updates/latest.json`:
  - `"version"` — новая версия;
  - `"fileName": "Voxly-Overlay.exe"` (без номера версии);
  - `"size"` — **точное** число байт из `stat` (не «примерно»);
  - `"notes"` — краткое описание изменений.
- Проверить, что сервер реально отдаёт новую версию: `curl -s localhost:3000/api/version` → новая версия и верный `size`. Хеши обеих копий должны совпадать: `sha256sum client/dist/Voxly-Overlay.exe server/updates/Voxly-Overlay.exe`.
- **Если локальный сервер уже слушает порт 3000**, перечитать папку без перезапуска — сначала получить токен, затем вызвать refresh:
```bash
# Пароль берём из admin.config.json (или из ADMIN_PASSWORD) и не печатаем его.
export ADMIN_PW="$(node -e "process.stdout.write(require('./server/admin.config.json').adminPassword)")"
TOKEN="$(curl -s -X POST http://localhost:3000/api/admin/login -H 'Content-Type: application/json' \
  -d "{\"password\":\"$ADMIN_PW\"}" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).token||'')}catch(_){}})")"
curl -s -X POST http://localhost:3000/api/admin/updates/refresh -H "Authorization: Bearer $TOKEN"
unset ADMIN_PW TOKEN
```
- Пароль админки лежит в `server/admin.config.json` (или `ADMIN_PASSWORD`), заголовок — `Authorization: Bearer <token>` либо `x-admin-token`. Сам файл `server/admin.config.json` — live-данные, не коммитить и не удалять.
- Если сервер не запущен — шаг пропускается с пояснением: `updateService.getLatest()` перечитывает папку на каждом запросе, перезапуск не нужен.
- **Грабля (проверено на 0.7.8):** сервер, запущенный **до** правки `latest.json`, может отдавать `size: 0` или старые метаданные даже после `POST /api/admin/updates/refresh` — модуль держит `getInfo()`/`getLatest()` в памяти процесса. Диагностика: сравнить `curl -s localhost:3000/api/version` с `node -e "console.log(require('./server/updateService').getLatest().size)"` — если значения расходятся, процесс старый. Лечение: остановить держателя порта и запустить сервер заново:
```bash
netstat -ano | grep ':3000' | grep LISTENING            # найти PID
powershell.exe -NoProfile -Command "Stop-Process -Id <PID> -Force"
```
- Не плодить второй сервер: если `node server.js` упал с `EADDRINUSE` — это не ошибка релиза, а уже работающий экземпляр (в т.ч. запущенный ранее через `start-server.bat`).

### Шаг 4 — Публикация в GitHub Releases для новых пользователей
```bash
node server/scripts/deploy-github.js --skip-site
```
- Скрипт создаёт/переиспользует релиз с тегом `vX.Y.Z`, заливает `client/dist/Voxly-Overlay.exe` как asset `Voxly-Overlay.exe` и ждёт пересборку Pages (6 попыток × 15 с).
- Убедиться, что вечная ссылка `https://github.com/<repo>/releases/latest/download/Voxly-Overlay.exe` отдаёт актуальный билд: `curl -sIL ... | grep -Ei "HTTP|content-length"` → `302` → `200`, `content-length` = размер из шага 3.
- Сайт (`site/index.html`) при обычном релизе **не меняется**: он без версий, ссылки ведут на `releases/latest/download/...`. Поэтому публикуется только релиз (`--skip-site`).
- **⚠️ ЛОВУШКА `--skip-site` и SHA-256 бейдж сайта (проверено на v0.9.50).** `deploy-github.js --skip-site` публикует ТОЛЬКО релиз: синхронизация хеша на сайте (OpenTIP URL, `data-sha256`, короткая подпись) выполняется лишь в сценарии с сайтом. Поэтому при релизе с новым `.exe`:
  1. **запускать полный `node server/scripts/deploy-github.js` БЕЗ `--skip-site`** — он синхронизирует хеш и перепубликует Pages;
  2. после деплоя **проверять живой HTML с cache-busting**: `curl -s "https://voxly-overlay.github.io/?v=$(date +%s)"` и убедиться, что в файле есть новый `sha256` и НЕТ прошлого (иначе Pages отдал кэш: `Cache-Control: max-age=600`);
  3. не считать доказательством собственный чек скрипта («VT-бейдж есть») — он лишь убеждается, что какой-то `vtUrl` присутствует. На v0.9.50 после `--skip-site` живой сайт показывал хеш 0.9.49 (`7ef93222…`) при уже опубликованном 0.9.50 (`f24d4c9c…`).

### Шаг 5 — Чистота секретов
- **Никогда не коммитить** `server/github.secret.json` (он в `.gitignore`) и никогда не выводить токен в логи, в чат или в отчёт.
- Если токен попал в лог/чат — считать его скомпрометированным и сказать пользователю перевыпустить его.
- Не печатать содержимое `server/admin.config.json`, `server/data/trader-keys.json` и других live-секретов: доступны только имена ключей (`Object.keys`), никогда значения.

### Шаг 6 — Безопасность репозитория и секретов (разово / при смене окружения)

Секреты и пользовательские данные защищены на трёх уровнях — проверять после изменения структуры проекта.

1. **`.gitignore`** (корень). Обязательные исключения: `server/github.secret.json`, `server/admin.config.json`, `server/data/trader-keys.json`, `server/data/referrals.json`, `.env*`, `*.secret.*`, `*.key`, `*.pem`, `*.bak`, `*.db`/`*.sqlite*`, `server/updates/*`. Справочные данные (`adoptme-values.json`, `icon-hashes.json`, `latest.json`) — через `!`-исключения остаются в трекинге.
   - Проверка паттернов без реального репозитория: `git init` во временной папке → `git check-ignore -v <path>`.
   - **Грабля:** `server/data/*.json` глушит всё, поэтому каждый нужный файл требует явного `!`-исключения.
2. **Аудит утечек:** `node server/scripts/audit-remote-secrets.js` — сканирует текущую `main` и все 49+ коммитов истории; проверяет отсутствие секретов, ключей, БД, `referrals.json`/`trader-keys.json`. Содержимое не печатает, только пути и статусы.
3. **NTFS:** `icacls <file> /inheritance:r /grant:r "%USERNAME%:(F)" /grant:r "SYSTEM:(F)" /grant:r "Administrators:(F)"` для `github.secret.json`, `admin.config.json`, `trader-keys.json`, `referrals.json`. После правки убедиться, что флаги `(I)` исчезли, а сервер по-прежнему читает файлы.
4. **Защита ветки `main`:** `node server/scripts/setup-branch-protection.js`. Политика: `allow_force_pushes=false`, `allow_deletions=false`, `enforce_admins=false`, **без** обязательных ревью и статус-чеков — иначе `deploy-github.js` (пишет в `main` через Contents API от имени владельца) и GitHub Pages встанут.
5. **Dependabot / secret scanning:** `PUT /repos/<repo>/vulnerability-alerts` (204) и `PUT /automated-security-fixes` (200); `security_and_analysis` должен показывать `secret_scanning: enabled` и `secret_scanning_push_protection: enabled`.

### Шаг 7 — Целостность релиза (SHA-256)

- `deploy-github.js` считает SHA-256 потоком (`sha256File`) **до** загрузки и:
  - дописывает в тело релиза строку `SHA-256: <hash>` (`withHashNote`, идемпотентно — повторный деплой не плодит дубли и обновляет устаревший хеш через `PATCH`);
  - синхронизирует `server/updates/latest.json` (`version`, `fileName`, `size`, `sha256`, `notes`).
- Проверка: скачать `releases/latest/download/Voxly-Overlay.exe` и сверить `sha256sum` с телом релиза и `latest.json` — размер тоже должен совпасть.
- `latest.json` живёт вне `/site` и на публичный сайт не попадает (должен отдавать 404).

### Итоговый чек-лист перед отчётом
- [ ] тесты `/server` и `/client` зелёные
- [ ] версия поднята в `package.json` + `package-lock.json`
- [ ] CHANGELOG и ARCHITECTURE обновлены
- [ ] `client/dist/Voxly-Overlay.exe` собран, версия в PE совпадает
- [ ] копия в `server/updates/` + `latest.json` (version/fileName/size/notes), хеши совпадают
- [ ] `/api/version` отдаёт новую версию (и refresh вызван, если сервер был запущен)
- [ ] GitHub release `vX.Y.Z` с asset, `releases/latest/download` → 200 и правильный размер
- [ ] токен нигде не засвечен
