# ARCHITECTURE — Roblox RU Chat Overlay (Voxly)

## 1. Назначение

Оверлей-чат для Roblox/Adopt Me! на Electron: показывает общий RU трейд-чат и чат текущего сервера, автоматически позиционируется над клиентской областью окна Roblox, умеет сворачиваться в шапку и работает в двух режимах прозрачности (idle / dense).

С версии **0.4.0** в клиент встроена вкладка **WFL** — калькулятор справедливости обменов Adopt Me! с базой цен на сервере.

С версии **0.5.0** добавлена система подписок **TRADER**: ключи `VOXLY-XXXX-XXXX-XXXX` с привязкой к HWID, локальная веб-админка `/admin`, консольные команды сервера и интерфейс активации в шапке оверлея.

С версии **0.6.0** владельцам **VIP** доступен **«Умный сканер трейдов»**: серверный индекс визуальных отпечатков иконок Adopt Me (`/api/icon-hashes`), клиентский разбор скриншота окна трейда и автозаполнение WFL с тегами `M`/`N`/`F`/`R`.

С версии **0.7.0** Portable `.exe` обновляется сам: клиент через 3 с после старта спрашивает `GET /api/version`, при более новой версии показывает плашку в оверлее и по кнопке скачивает новый `.exe` с `/updates/...`, проверяет PE-заголовок и подменяет файл через временный `.bat` (без EV-сертификата).

С версии **0.7.3**: оверлей закреплён у левого края и не перекрывает окно трейда; вкладка `WFL` разворачивает окно, поэтому все 9 слотов в каждой колонке видны без прокрутки; бейджи `M/N/F/R` получили фирменные цвета Adopt Me!, а `F` и `R` выводятся двумя отдельными мини-бейджами; база цен и индекс иконок включают **яйца, еду/зелья и подарки** (`/values/eggs`, `/values/food`, `/values/gifts`).

С версии **0.7.4**: оверлей опущен на `offsetY = 62`, окно `WFL` стало компактным — **425 px** вместо 540 px (при видимой плашке обновления main добавляет её 29 px); сканер трейда больше не отбрасывает слот по отрыву от второго кандидата (`margin = 0`, порог `0.56`), поэтому все 18 занятых слотов получают имя; иконки amvgg накладываются на **чистый белый фон** перед расчётом отпечатка, и иконки накладываются на **чистый белый фон** перед расчётом отпечатка, индекс пересобран (944 записи, `background: 255,255,255`).

С версии **0.7.5**: кнопка `+` отсекается **железно** — по доле насыщенно-зелёных пикселей во всей ячейке (`greenRatio > 0.28`), поэтому белый крест и тёмная окантовка больше не позволяют кнопке проходить как занятая ячейка; шапка оверлея показывает **`Voxly v<версия> • Сервер: N | Онлайн: N`** (версия приложения + число пользователей чата на сервере + общий онлайн оверлея по всем комнатам из `io.engine.clientsCount`).

С версии **0.9.27**: **по-слотовый кэш распознавания** в `client/tradeScanner.js` — `slotHash(bitmap, rect, 8)` считает дешёвый 8×8-хэш яркости области ячейки (64 сэмпла, FNV-1a), `createSlotCache()`/`resetSlotCache()` держат для каждой стороны `Map` «row:col → { hash, read, match }». `scan(bitmap, entries, { slotCache })` пересчитывает `readSlot()` + `matchFingerprint()` только для ячеек с новым хэшем: добавление одного пета в трейд больше не гонит все 18 ячеек по базе иконок (~1000 записей). В результате появилось поле `cache: { hits, misses }`; кэш живёт в `main.js` (`scanSlotCache`) и сбрасывается, когда окно трейда закрыто. Захват экрана тоже кэшируется: `captureDisplaySource()` хранит выбор «дисплей → `source.id`» (TTL 10 минут) — повторный поиск нужного дисплея по `display_id` не выполняется, но миниатюра остаётся свежей на каждом захвате. Итоговый отклик авто-сканера — ~0.3 с (цикл 200 мс + debounce 70 мс).
С версии **0.9.28**: **центральный якорь `TRADE`** и **гистерезис удержания слота** в `client/tradeScanner.js`. `detectTradeAnchor(bitmap, box)` ищет между сетками 3×3 чёрный блок карточки — надпись `TRADE` и капсулу со стрелками `⇄` — по сегментам «чернил» (`anchorInkRow`/`anchorClearBands`/`anchorSpanX`) в центральном окне панели (полуширина 7.5 % ширины, окно поднято на 25 % высоты сетки вверх). Гейты: высота и ширина капсулы в долях ширины панели, соотношение сторон `h/w` 0.40–0.62, сплошность плашки (≥60 % строк заполнено), ось капсулы в пределах 1.2 % ширины панели от середины. Результат — `frame.anchor = { x, y, width, height, axisX, rowH, relX }`. Блок нарисован на непрозрачной серой панели, поэтому его координаты не зависят от 3D-мира за рамками окна: `slotsForWindow()` делит сетки по `anchor.axisX`, и поворот камеры не сдвигает ни одну из 18 ячеек. Замеры по 60 живым кадрам: якорь найден на 56, `rowH` = 79 px на всех 56 (краевые профили давали 65–92 px), дрейф оси ≤ 2.5 px, `width / panelW` = 0.117–0.118. Якорь опционален: не нашли — геометрия прежняя (байт-в-байт).

С версии **0.9.29** якорь отвечает и за **вертикаль**. `anchorResult()` дополнительно отдаёт `pillTop`, `pillBottom` и `axisY` (середина капсулы `⇄`). `slotsForWindow()` сравнивает высоту строки из профиля (`(gridBottom − gridTop) / 3`) с `anchor.rowH`; если расхождение больше `ANCHOR_ROWH_TOLERANCE = 0.045`, границы сетки строятся от якоря: `top = pillTop − rowH`, `bottom = pillTop + 2·rowH`, где `rowH = anchor.rowH × ANCHOR_SCALE_CORRECTION (1.04)`. Причина: профиль строк считает пиксели ячеек, поэтому появление 9-го пета (полоса прокрутки в сетке, сдвиг отступа внутренней карточки) уводило `gridTop/gridBottom` на десятки пикселей — те же иконки распознавались другими петами (`FR Frost Dragon` → `FR Chilling Spider`, `MFR Vampire Dragon` → `MFR Rabbit`). Если профиль с якорем согласован (живые кадры, расхождение 1–2 %), геометрия остаётся байт-в-байт прежней, поэтому синтетические фикстуры и старые скины не двигаются.
**Гистерезис (`SAME_ITEM_HOLD_CONFIDENCE = 0.72`, `SAME_ITEM_HOLD_DISTANCE = 0.18`, `HOLD_MARGIN = 0.09`)** держит уже распознанного питомца, если предыдущий слот был уверенно распознан, отпечаток ячейки почти не изменился (`fingerprintDistance ≤ 0.18`), а новый кандидат не превзошёл прежнего на 9 %. В результат `scan()` добавлено поле `cache.held`; `resetSlotCache()` его обнуляет.

С версии **0.9.20**: **Авто-сканер трейдов 2.0** — трёхуровневая связка. **(0) В 0.9.30 фоновый цикл удалён:** `main.js` больше не создаёт монитор (`createAutoMonitor`, IPC `auto-scan:start/stop/status/scan-now`, `captureRobloxThumb`), чекбокс «Авто» и преф `voxly:auto-scan` из `wfl-ui.js`/`app.js` убраны, кнопка называется **`Автоскан`** и делает один свежий снимок со сбросом кэшей. `client/autoScan.js` оставлен как чистый монитор с покрытием в `test-auto-scan.js`, но в сборке не поднимается. **(1) `client/renderer/auto-scan-core.js`** — чистый движок без DOM: блочный хэш кадра 16×16 (`dHash` + средняя яркость блока), `changeRatio`/`frameChanged` (порог 6 %), `createScheduler` (priming первого кадра, debounce 70 мс в 0.9.27 — было 180, принудительный ручной скан), `shouldPoll` (гейты: вкладка `wfl` + VIP + тумблер + окно Roblox + не busy), `normalizeScanResult` (`open:true/false`, `PANEL_NOT_GRAY → wrong-theme`, точность в %, `lowSlots < 0.70`, `scroll.{left,right}`, signature), `sortBySlot`, `capSide` (18 слотов на сторону), `createAutoClear` (0.9.22 — авто-очистка: переход `open:true` → `open:false`/`waiting`/`closed`/`idle` запускает окно подтверждения 1.5 с или 3 подряд пустых проверки; возврат `open:true` внутри окна отменяет сброс; `state: error` трейдом не считается). **(2) `client/autoScan.js`** — монитор в главном процессе: раз в 200 мс в 0.9.27 — было 450; `captureRobloxThumb()` снимает центральный регион окна Roblox миниатюрой 160×96, считает хэш и вызывает полный `scanTradeFull()` только при изменении кадра; IPC `auto-scan:start/stop/status/scan-now` + события `auto-scan:state` / `auto-scan:result` (stop на `will-quit`). **(3) `client/tradeScanner.js`** — распознавание слотов, плюс `scroll:{left,right}` по полосе прокрутки (>9 предметов на стороне) и `side` у каждого предмета. Рендер (`renderer/app.js` → `syncAutoScan`, `renderer/wfl-ui.js` → `applyScanResult`) рисует подсветку неуверенных слотов и плашку скролла; с 0.9.27 бейдж «Точность: XX%» и кнопка «Перенести в WFL-калькулятор» удалены — скан сразу заполняет слоты. С 0.9.22 `wfl-ui.js` ведёт флаг `scanFilled` (слоты заполнил сканер → `true`; любое ручное добавление/удаление через `markManualEdit()` → `false`), гонит события `auto-scan:state`/`auto-scan:result` через `observeTradeState()`, и при подтверждённом закрытии трейда с `scanFilled === true` вызывает `clearCalculator('auto-clear')` — обе стороны очищаются, `#wflScanMeta` и скролл-уведомление скрываются, плашка WFL возвращается в нейтральное состояние; ручную сборку игрока закрытие окна в игре не трогает. Новый результат скана всегда перезаписывает обе стороны начисто. С 0.9.31 клавиша `F8` удалена: скан запускается только кнопкой `⚡ Автоскан`. Требование игрока: Adopt Me! → Settings → **Favorite Color: Black** (нейтрально-серая панель), иначе `PANEL_NOT_GRAY` и сознательный пропуск цветных тем.

С версии **0.7.6**: авто-сканер трейдов помечен как **Beta** (`BETA` рядом с `⚡ Скан трейда`, строка «Активен (Beta — в разработке)» в окне `VIP ✓`, префикс `(Beta)` в статусе скана); `start-server.bat` проверяет порт `3000` и при занятом порте сообщает «сервер уже запущен» вместо `EADDRINUSE`-цикла; Portable `.exe` включает **автозапуск с Windows** по умолчанию и переключается пунктом `Запускать вместе с Windows` в меню трея.

С версии **0.7.7**: появилась **фирменная иконка Voxly** (`client/assets/icon.png` 512×512, `tray-icon.png` 32×32, `icon.ico` 16/32/48/256 — генератор `server/scripts/generate-icon.js`), **кнопка Discord** в шапке оверлея (IPC `app:open-discord`, ссылка из `server-config.json` / `ROBLOX_CHAT_DISCORD_INVITE`), одноразовый скрипт настройки сервера `server/scripts/setup-discord.js` и графика профиля `server/assets/discord-avatar-1024.png` + `discord-banner-680x240.png`. Также **русские названия есть у всех 946 предметов**. Новый `server/ruNames.js` строит `ruNames` из словаря на 242 игровых слова (`egg → яйцо`, `crystal → кристальное / кристалл`, `potion → зелье`, `shadow → шэдоу / теневой`, …) и из транслитерации (`Crystal Egg → кристал эгг`), поэтому поиск работает и по смыслу, и по звучанию; ручные теги топ-100 сохраняются первыми.

С версии **0.7.9**: трекер окна больше не путает игровое окно `RobloxPlayerBeta.exe` со вспомогательными окнами того же процесса. `client/winRules.js` задаёт единый критерий (`ширина ≥ 400`, `высота ≥ 300`, класс не `tooltips_class32`), `client/windowTracker.js` перечисляет окна процесса через `EnumWindows` + `GetWindowThreadProcessId`, отсекает `WS_EX_TOOLWINDOW`/tooltips и при отсутствии игрового окна сохраняет предыдущее состояние — оверлей больше не «прыгает», когда курсор наведён на `—` `□` `×`. В `client/logWatcher.js` и `client/robloxWatcher.js` появилось событие **reconnect** (кнопка «Перезайти» после 20-минутного AFK): маркер переподключения не считается выходом, клиент заново входит в комнату и показывает оверлей без перезапуска процесса.

С версии **0.8.0**: три новых блока. **(1) «Охота за петом»** — VIP-панель во вкладке трейд-чата: до 3 отслеживаемых предметов (автодополнение по базе на 946 предметов, EN + `ruNames`), совпадение в чужом сообщении даёт изумрудную рамку и бейдж `🎯 ОХОТА` плюс мягкий сигнал на Web Audio без mp3. **(2) Кастомные рамки ника** — `server/frameStyles.js` валидирует `frameStyle` на join/`set_frame_style`/`chat_message`: бесплатные `default/sky/emerald/rose`, VIP `vip_gold/vip_neon/vip_mega/vip_diamond`, VIP-рамка без статуса молча сбрасывается на `default`. **(3) Реферальная система** — постоянный код `VOX-XXXXXX` от HWID, 15 минут игры приглашённого → ему +12 ч VIP, пригласившему +24 ч за каждые 3 квалифицированных друга (`server/referralService.js`, `server/data/referrals.json`). Плюс **фоновая проверка обновлений каждые 30 минут** в `client/main.js`.

Discord-сервер переведён в **закрытую витрину** (`server/scripts/setup-discord.js`): `@everyone` в каждом текстовом канале получает только `View Channel` + `Read Message History`, а `Send Messages`, `Add Reactions`, `Create Public/Private Threads`, `Send Messages in Threads` явно запрещены; открытые чаты `#баги-и-отзывы` и `#помощь` удалены, структура — `#инфо-и-скачать`, `#vip-trader`, `#правила-и-соглашение`. Посты бота публикуются как **embed-карточки** цвета `#FF6B00` (`EMBEDS` в скрипте), старые текстовые «простыни» (в т.ч. с устаревшим `Voxly-Portable-x64.exe`) удаляются перед публикацией, карточка закрепляется. Токен передаётся только через `BOT_TOKEN` в окружении.

С версии **0.8.1**: окно **`⚙️ Настройки профиля`** — выбор **рамки ника** (живое превью своего ника, 4 бесплатных стиля + 4 VIP с замком) и тумблер **«Звук уведомлений Охоты за петом»** переехали из модалки `TRADER Подписка` в отдельное окно, которое открывает компактная кнопка `⚙️` (24×24) в шапке между `VIP` и `▲`; в VIP-модалке остались только преимущества, ключ `VOXLY-...` и реферальный блок. Звук синхронизирован с панелью «Охота» через `VoxlyPetHuntUI.getSoundEnabled/setSoundEnabled` (общий `localStorage`-ключ). Шапка уплотнена (`gap: 3px`, `▲` 24 px, `.server-text` 10.5 px), чтобы `Voxly v0.8.1 • Сервер: N | Онлайн: N` + `Discord`/`VIP`/`⚙️`/`▲` гарантированно помещались в **380 px** одной строкой; введён глобальный тонкий тёмный скроллбар `::-webkit-scrollbar` (4 px, ползунок `rgba(148,163,184,.3)`), убирающий белую полосу Windows.

С версии **0.8.2**: стиль ника стал постоянным и разделён по уровням. Клиент хранит его в `localStorage['voxly:frame-style']` (восстанавливается до первого `join`, дублируется в auth и в каждый `chat_message`), поэтому он больше не «слетает» после второго сообщения, переключения вкладок и системных предупреждений; цвет ника задаёт CSS-класс `author-styled`, а не инлайн-цвет. **Бесплатные стили** (`default/sky/emerald/rose`) меняют **только цвет ника** — фон и полоска пузыря у них убраны. **VIP-стили** (`vip_gold/vip_neon/vip_mega/vip_diamond`) дают цвет ника **и** градиентный фон всего пузыря сообщения. `server/frameStyles.js` отдаёт `{ style, downgraded, vip, bubble }` и `hasBubbleBackground()`, каталог `/api/frames` — `description` и `bubble`; `server/server.js` валидирует стиль на каждом `chat_message` и кладёт в сообщение `frameVip`/`frameBubble`, а любой `vip_*` от бесплатного пользователя сбрасывается на `default` (подделать платный фон через сокет нельзя). `switch_room` возвращает `frameStyle` в `room_changed`.

С версии **0.8.3**: авто-обновление Portable стало отказоустойчивым. Генератор `.bat` (`client/updater.js::buildUpdateScript`) ждёт завершения лаунчера до **10 с** и добивает его `taskkill /F /PID` на 5-й секунде, копирует новый `.exe` **5 попыток по 1 с**, проверяя, что цель — именно файл (`if exist "%DST%\*"` отсекает каталог, куда `copy /Y` молча кладёт содержимое с кодом 0). При блокировке антивирусом старый файл переименовывается `move /Y` в `.old` и копирование повторяется; если и это не удалось — запускается скачанный файл из временной папки (`start "" /D "%~dp0" "%SRC%"`), поэтому без программы пользователь не остаётся. Старый `.exe` до успешной замены не удаляется, успешный билд запускается строго по абсолютному пути с рабочей папкой (`start "" /D "%TARGET_DIR%" "%TARGET_EXE%"`). Отдельно исправлено: `.bat`/`.vbs` теперь **всегда пишутся с CRLF** — с LF-переводами `cmd.exe` путает `:метки` и `goto` и запускал файл из чужой папки, что и давало окно `Не удаётся найти "Voxly-Overlay.exe"`.

С версии **0.8.4**: ник в стиле **«Стандарт» (`default`)** — нейтральный светло-серый `#f1f5f9`. Раньше ветка `default` в `client/renderer/app.js` брала `message.color` из серверной палитры `COLORS` (`server/server.js`), где есть розовый `#f472b6`, поэтому у новых пользователей ник выглядел розовым. Теперь палитра для ника не используется: цвет задаёт константа `DEFAULT_AUTHOR_COLOR = '#f1f5f9'` плюс правило `.msg.frame-default .author-styled { color: #f1f5f9; }`, а розовый `#fb7185` остаётся **только** у явно выбранного `rose`. Цвет ника трейдера (`#fbbf24`), VIP-стили и рамка в окне превью настроек не менялись.

С версии **0.8.5** ник кликабельный (копирование в буфер с тостом), а `TRADER (VIP)` видит в общем трейд-чате зелёную кнопку `Go` — переход на сервер автора через `roblox://placeId=…&gameInstanceId=…` (см. 10.A.5).

С версии **0.9.12**: формат сообщения о сделке очищен от служебного префикса, а демо на сайте приведено к виду оверлея. `buildTradeMessage()` в `client/renderer/wfl-core.js` отдаёт `Отдаю MFR Giraffe → Мне дают Fly Potion` — без `WFL: ` (раньше строка начиналась с него). Префикс формировался **только** здесь: и WFL-калькулятор, и авто-сканер трейдов зовут эту функцию, а сервер текст сделки не собирает и не переписывает. Обратная совместимость не потребовала правок: ни `item-visuals.js`, ни `app.js`, ни `pet-hunt-core.js` не искали `WFL:` — это был обычный текст перед первым предметом, поэтому старые сообщения из истории продолжают рисоваться как `[IMG] Owl [F][R]` и участвуют в «Охоте за петом». Разница между форматами закреплена в `test-chat-render-live.js`: набор иконок, предметов и бейджей у старой и новой строки совпадает, отличается только ведущее текстовое слово. **Сайт (`site/`):** демо-виджет получил шапку как у оверлея (`Voxly • Сервер: 12 | Онлайн: 148`, синий `Discord` с SVG-иконкой, `VIP ✓`, `⚙️`, `▲` со свёртыванием до шапки), а лента сообщений — тот же рендер, что в клиенте: `renderTradeText()` строит `[иконка 18×18] Имя [M][N][F][R]`, перенося бейджи из позиции перед именем в позицию после названия, с `margin-left: 3px` у `.vx-tag`; распознаются предметы и без бейджей (`2 Cow`, `Safari Egg`, `Ride-A-Pet Potion`). Публикация из WFL-калькулятора уходит в трейд-чат строкой `Отдаю … → Мне дают …` (не `WFL: отдаю … ⇄ получаю …`). Иконки петов лежат локально в `site/assets/pets/*.webp`, поэтому сайт не делает внешних запросов за картинками; текст собирается только через `textContent`/`createTextNode`, `innerHTML` на пользовательский ввод не применяется. Все ссылки на скачивание — вечные (`releases/latest`), номеров версий и дат на страницах сайта нет; это проверяет `client/test-site-demo.js` (11 проверок).

С версии **0.9.11**: иконки предметов **реально появляются в ленте чата** — до этого каталог в `chatLookup()` брался из несуществующего глобала. `client/renderer/app.js` читал `window.VoxlyWFL`, но такого объекта в окне нет: база цен живёт в `window.WFLUI.items()` (`client/renderer/wfl-ui.js`, там же комментарий «0.9.4: доступ к базе цен для рендера чата»). Поэтому `chatLookup()` **всегда** возвращал пустой `Map`, `matchItem()` ничего не находил, `renderInto()` печатал бейджи текстом и не создавал `<img class="vx-item-icon">` вообще — включая `Safari Egg`, у которого бейджей нет (это и было видно в живом окне 0.9.10: `[F][R] Parrot`, `[N][F][R] Frost Dragon`, без картинок). Замер в живом окне Electron через CDP: `lookupFrom(window.VoxlyWFL)` → **0 записей**, `lookupFrom(window.WFLUI.items())` → **946 записей**. Теперь источник выбирает `wflItemsSource()`: сначала `window.WFLUI.items()` (если массив непустой), затем фолбэк на `window.VoxlyWFL.items()`, иначе `null`. Кэш (`chatLookupSource`/`chatLookupCache`) и перерисовка по `onReady` не менялись — они были верны, сообщения, пришедшие до каталога, получают иконки задним числом. В `.vx-tag` добавлен `margin-left: 3px` рядом с `margin-right: 2px`: бейджи больше не слипаются с именем пета (`GiraffeMFR` → `Giraffe MFR`) ни в чате, ни при копировании строки. Регресс закрыт `client/test-chat-render-live.js` (10 проверок): тест исполняет в `vm`-песочнице **настоящий `app.js`** и его собственные `addMessage()`/`renderMessages()`, покрывает холодную загрузку (сообщения до каталога → пузыри без `<img>`, бейджи на месте), загрузку каталога (появление `<img class="vx-item-icon">` с `blob:`-URL), порядок `[IMG] Parrot [F][R]`, `[IMG] Safari Egg`, `[IMG] Owl [F][R]`, `[IMG] Frost Dragon [N][F][R]` и `margin-left: 3px` в исходном и staging CSS. Проверено и **исключено** как причина: редакция `item-visuals.js` в asar, гейт `RENDER_API_VERSION`, `GET /api/values` (200, 944 предмета), `GET /api/amvgg-icons/*.webp` через Tuna (200 `image/webp` с заголовком `tuna-skip-browser-warning: 1`), CSP (`img-src … blob: https:`) и `SERVER_URL`.

С версии **0.9.9**: иконки предметов грузятся через `fetch` + `blob:`, потому что публичный туннель Tuna.am (`serverBase = https://….tuna.am`, не `localhost`) отдаёт на прямой браузерный `<img>`-запрос **HTML-страницу «Требуется подтверждение»** вместо `image/webp`: бесплатный туннель смотрит на `User-Agent`/`Accept` и подсовывает заглушку. Проверено `curl`: без заголовков — `200 image/webp` 4276 B (`RIFF…WEBP`), с браузерными заголовками — `200 text/html` 4112 B, с `tuna-skip-browser-warning: 1` — снова `200 image/webp`. Поэтому `VoxlyItemVisuals` скачивает картинку `fetch(url, { headers: { tuna-skip-browser-warning: '1' } })`, проверяет **настоящие байты** функцией `readBlobHead()` + `looksLikeImage()`/`looksLikeHtml()` (принимаются WEBP `RIFF….WEBP` и PNG `\x89PNG`, HTML и мусор отклоняются) **ДО** создания `blob:`-URL, и только затем отдаёт `URL.createObjectURL(blob)` в `img.src`; результат кешируется в `Map` по URL, таймаут `12000` мс, CSP `img-src` дополнен `blob:`. Цепочка фолбэков прежняя: `/api/amvgg-icons/<Name>.webp` → `https://amvgg.com/items/<Name>.webp` → заглушка зелья → скрыть. `server/itemIconProxy.js` больше не кеширует заглушку: `looksLikeImageBuffer()` пропускает только `RIFF…WEBP`/`\x89PNG`, иначе `502`. **Порядок рендера изменён на «иконка → название → бейджи»**: мини-иконка 18×18 идёт перед именем, за именем `×N` и лишь потом `[M] [N] [F] [R]` — и в ленте чата (`renderInto`), и в чипах WFL (`wfl-ui.js`); бейджи, стоящие в тексте перед предметом, остаются на своих местах и пару «иконка+имя» не разрывают. **Изоляция инстансов:** `item-visuals.js` собирается фабрикой `createVisuals(deps)` — у каждого инстанса свой `document`, `fetch`, `URL` и свои кеши `blobCache`/`objectUrlApi`, прод-синглтон сохранён (`module.exports` / `window.VoxlyItemVisuals` + `.createVisuals`). Контракт `file://` держит `var globalRoot = typeof self !== 'undefined' ? self : globalThis;` на верхнем уровне IIFE: без него ветка без `module.exports` не публиковала API и рендерер в Electron-окне не работал. Регресс закрыт `test-item-visuals.js` (40 проверок: `fetch` с заголовком Tuna, отказ от HTML-заглушки, WEBP/PNG против HTML, порядок «иконка → имя → бейджи», изоляция кейсов через `newCase()`) и `test-icon-live.js` (12 проверок: по `file://` все семь предметов канона грузятся 150×150, без `ERR_FILE_NOT_FOUND`).

С версии **0.9.8**: иконки в ленте чата больше не блокируются ленивой загрузкой. После 0.9.7 URL были корректными, но `iconImg()` ставил **`img.loading = 'lazy'`**, тогда как иконки WFL (`wfl-ui.js`) создавались без этого атрибута — единственная разница между «в WFL видно» и «в чате пусто». Окно оверлея — скрытое внеэкранное `file://`-окно Electron (`show:false`, всплывает только над клиентом Roblox); ленивая загрузка зависит от видимости элемента во вьюпорте, поэтому для картинок в скрытом окне запрос вообще не стартовал, `onload` не приходил и `onerror` не срабатывал — элемент оставался пустым (бейджи `M/N/F/R` — чистый CSS, поэтому были видны). Теперь `iconImg()` ставит **`loading='eager'` + `decoding='async'`** (`referrerPolicy='no-referrer'` сохранён), а `wfl-chip-icon` в `wfl-ui.js` фиксирует те же значения явно, чтобы оба пути вели себя одинаково. Источник иконок проверен: `adoptme-values.json` не содержит URL картинки, WFL и чат всегда звали одну `VoxlyItemVisuals.iconFor()`; сверка `icon-hashes.json` (944 записи) подтвердила, что шаблон `https://amvgg.com/items/<Name>.webp`, из которого прокси строит `/api/amvgg-icons/<Name>.webp`, совпадает с реальными URL индекса. Регресс закрыт тестами `test-item-visuals.js` (33 проверки: отсутствие `lazy`, `eager`+`async`, `src` на `/api/amvgg-icons/Owl.webp`) и `test-icon-live.js` (12 проверок: живой Electron грузит по `file://` все семь предметов канона, включая `Owl` и `Balloon Unicorn`, с `naturalWidth 150`).

С версии **0.9.7**: иконки предметов **реально загружаются** в оверлее. Корень бага 0.9.6 — `client/main.js` создаёт окно через `mainWindow.loadFile(...)`, поэтому origin страницы `file://`, и относительный `src="/api/amvgg-icons/…"` резолвился в `file:///C:/api/amvgg-icons/…` → `ERR_FILE_NOT_FOUND`; `onerror` скрывал `<img>`, а бейджи (чистый CSS) оставались видны. Теперь `VoxlyItemVisuals.iconFor()` строит **абсолютный** URL `${serverBase}/api/amvgg-icons/<Name>.webp`, а если база неизвестна — сразу прямой `https://amvgg.com/items/<Name>.webp`; относительного пути нет никогда. `setServerBase(url)` принимает только `http(s)://`, нормализует хвостовые слэши и кэширует значение; `app.js` вызывает `syncItemVisualsServerBase()` на старте, после `getConfig()` и на каждом `connect`, сбрасывая кэш `chatLookup` и перерисовывая чат при смене базы. CSP рендерера расширен: `img-src 'self' data: https: http://localhost:* http://127.0.0.1:*`. Регресс закреплён двумя тестами: `client/test-item-visuals.js` (32 проверки: абсолютные URL, контракт `setServerBase`, `img-src`) и `client/test-icon-live.js` (9 проверок: резолвинг в `file://`-контексте + настоящий Electron грузит staging-рендерер по `file://` и требует `naturalWidth > 0` для `Safari Egg`/`Frost Dragon`/`Crystal Egg`/`Balloon Unicorn`).

С версии **0.9.6**: иконка предмета в чате, в пикере поиска WFL и в строках «Я отдаю» / «Мне дают» берётся из **одной функции** — `VoxlyItemVisuals.getItemIconUrl(item)`; дублирующие обработчики `onerror` из `wfl-ui.js` убраны. Источник картинки — **свой origin**, а не hotlink: серверный маршрут `GET /api/amvgg-icons/<encodeURIComponent(Name)>.webp` (`server/itemIconProxy.js`) скачивает `<Name>.webp` с amvgg **один раз**, кладёт в `server/data/item-icons-cache/` (в `.gitignore`) и отдаёт с диска как `image/webp` + `nosniff`; параллельные запросы одного предмета схлопываются, таймаут 10 с, лимит 4 МБ, не более 2000 файлов на диске. Имя валидируется (`SAFE_NAME`, до 80 символов, без `..`/слэшей) — SSRF исключён; невалидное имя → `400`, amvgg недоступен → `502` без кеширования ошибки. Причина: в v0.9.5 прямой hotlink `https://amvgg.com/items/<Name>.webp` в окне оверлея не рисовался (хотя CSP его разрешал, а `curl` получал `200 image/webp`), и `onerror` прятал `img`. `iconFor()` возвращает `{ url, fallback, fallback2, primary }`, а `applyIconToImg(img, icon)` ведёт цепочку **`/api/amvgg-icons/` → прямой amvgg → заглушка зелья `/api/item-icons/` → скрыть**; поэтому клиент 0.9.6 работает и против сервера 0.9.5 (второй шаг). Smoke-тест больше не трогает живой `:3000`: `server/test-smoke.js` берёт свободный порт у ОС (`SMOKE_PORT` для переопределения), падает при `PORT === 3000`, а `REPORTS_FILE`/`REPORT_STATS_FILE`/`REFERRALS_FILE` уводит в `os.tmpdir()` и удаляет после прогона — `Tester2: сосед`/`Tester2: штраф` в боевой истории трейд-чата больше не появляются.

С версии **0.9.5**: иконки предметов гарантированно есть и в чате, и в списках сторон WFL. **Порядок загрузки:** `WFLUI.init()` вызывает `loadValues()` сразу при старте клиента (localStorage-кэш → `GET /api/values`), а не при первом открытии вкладки `⇄ WFL`; после успешной загрузки `applyPayload()` вызывает колбэк `state.onReady(items)`, который `app.js` передаёт в `WFLUI.init()` — тот сбрасывает кэш `chatLookupSource`/`chatLookupCache` и вызывает `renderMessages()`, поэтому сообщения, пришедшие **до** каталога, получают иконки задним числом. **Нормализация имён:** `VoxlyItemVisuals.normalizeKey()` приводит имя к нижнему регистру, отбрасывает суффикс `×N` (`Crystal Egg ×18` → `crystal egg`) и схлопывает пробелы; `iconForName(name, lookup)` ищет иконку по этому ключу, а при промахе отбрасывает хвостовые слова (до 5), покрывая алиасы `Fly Potion` ↔ `Fly-A-Pet Potion` и `Ride Potion` ↔ `Ride-A-Pet Potion`. В `appendSegmented()` карта `positions` связывает каждое слово с его индексом в сыром массиве `raw`, поэтому обход токенов больше не «съезжает» и текст не склеивается (`Crystal Egg ×18`, `WFL: Отдаю MFR Giraffe → Мне дают Fly Potion`). В строках «Я отдаю» / «Мне дают» (`renderChips`) перед названием выводится `.wfl-chip-icon` **18×18 px** (`object-fit: contain; flex-shrink: 0`) с тем же `onerror`-fallback, затем цветные бейджи `appendTags`, затем короткое имя зелий; переполнения нет — `.wfl-chip-name` держит `flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis`. Плейсхолдер общего трейд-чата сокращён до `Кого меняете или ищете? (только трейды)`.

С версии **0.9.4**: чат рисует предметы «как в Adopt Me!», а строка WFL-сделки стала чистой. Общий модуль **`client/renderer/item-visuals.js`** (`window.VoxlyItemVisuals`) собирает текст сообщения только из DOM-узлов (`createElement`/`createTextNode`/`textContent`), поэтому пользовательский ввод физически не может стать HTML (`innerHTML` не используется нигде): известные теги `MFR/MR/MF/M/NFR/NR/NF/N/FR/F/R` (по границам слов) превращаются в цветные кружки **13×13 px, `font-size: 8px`** — `M` `#9333ea`, `N` `#16a34a`, `F` `#0284c7`, `R` `#e11d48`; `MFR` — три кружка `M`/`F`/`R`. Известные предметы получают мини-иконку **18×18 px** (`border-radius: 4px; vertical-align: middle; margin-right: 3px`) из того же источника, что VIP-сканер: `https://amvgg.com/items/<Name>.webp` (CSP `img-src` расширен на `https://amvgg.com`). `onerror`-fallback: сначала серверная заглушка зелья `/api/item-icons/<name>.webp` (`server/data/fallback-icons`, маршрут добавлен в `server/server.js`), затем картинка скрывается — битых иконок нет. Тот же рендер используется в списке поиска WFL (`.wfl-result-icon`). `app.js` держит `Map` предметов в кеше `chatLookup()` (строится из `WFLUI.items()`, пересобирается только при смене массива базы). `buildTradeMessage()` пишет `WFL: Отдаю MFR Giraffe → Мне дают Fly Potion` — без квадратных скобок и с стрелкой `→`; `shortPotionName()`/`chatName()` сжимают официальные `Fly-A-Pet Potion`/`Ride-A-Pet Potion` до **`Fly Potion`/`Ride Potion`** и в строке сделки, и в поиске, при этом канон в базе и источники иконок не переименованы (поиск работает по обоим именам через `ruNames`).

С версии **0.9.2**: режим `Baseless` умножает значение Frost на `1.775` (раньше множитель был `1`, и цифры не менялись при переключении); устаревшие дубликаты зелий `Ride Potion` (`0.0158`) и `Fly Potion` (`0.0263`) удалены из базы, их короткие имена записаны алиасами в `ruNames` канонических `Ride-A-Pet Potion` / `Fly-A-Pet Potion`.

С версии **0.9.1**: бейдж `TRADER` ещё компактнее — `font-size: 8px`, `height: 12px`, `padding: 0 4px`, `line-height: 1`, `display: inline-flex` с `align-items/justify-content: center`; **0.9.15** — `vertical-align: 2.5px` (положительный px поднимает бейдж на центр cap-height ника; `middle`/`-Npx` опускали его ниже baseline). Расчёт цен WFL приведён к эталону amvgg: `Frost = baseless / 1.775`, `Ride Pot = baseless / 0.007`, Baseless — исходная шкала; `entryValue()` учитывает `qty`; сообщение в трейд-чат короткое (`WFL: Отдаю [...] -> Мне дают [...]`).

С версии **0.9.0**: бейдж `TRADER` рядом с ником VIP — компактный `inline-flex`-пилл (`font-size: 9px`, `padding: 0 4px`, `height: 14px`, `line-height: 1`) с текстом строго по центру обеих осей (раньше текст «съезжал» вниз из-за `padding: 1px 5px` и базовой линии). Поле ввода `#msgInput` меняет `placeholder` по активной вкладке: «Текущий сервер»/`WFL` — `Написать в чат (ссылки и мат запрещены).`, «Общий Трейд-чат» — `Напишите, кого меняете или ищете (только трейды)...` (`INPUT_PLACEHOLDERS` + `updateInputPlaceholder()` в `app.js`, вызывается из `switchTab()` и `init()`).

С версии **0.8.6**: панель «Охота за петом» стала компактной — одна строка `🔍 Охота за петом VIP` (бейдж, 🔔, `+`), дублирующиеся строки «🔒 Доступно со статусом TRADER (VIP)» убраны; у не-VIP клик по `+`/🔔 показывает **тост** вместо VIP-модалки и формы. Во вкладке `WFL` появился переключатель **Value Mode `Frost | Ride Pot | Baseless`** (`localStorage['voxly:value-mode']`, по умолчанию `Frost`) — цифры пересчитываются мгновенно, вердикт не меняется (см. 6.1/6.2).

```text
RobloxChat/
├── server/                    Node.js + Express + Socket.IO
│   ├── server.js              REST + Socket.IO, комнаты, антиспам, жалобы, админ-API
│   ├── moderation.js          фильтры мата/ссылок/контактов/пошлых эмодзи, лимит 200
│   ├── valuesService.js       база цен Adopt Me + фоновый загрузчик amvgg
│   ├── iconIndexService.js    визуальные отпечатки иконок amvgg/items + кэш
│   ├── data/icon-hashes.json  индекс отпечатков (обновляется фоновым индексатором)
│   ├── data/fallback-icons/   Ride/Fly Potion: реальные иконки, которых нет на amvgg
│   ├── traderService.js       TRADER-ключи: генерация, HWID-привязка, срок, отзыв, extendHwid
│   ├── referralService.js     рефералы VOX-XXXXXX: код от HWID, 15 мин, +12ч/+24ч (0.8.0)
│   ├── frameStyles.js         ник-рамки: набор стилей, resolveFrameStyle, дампинг VIP (0.8.0)
│   ├── adminAuth.js           пароль и сессии веб-админки
│   ├── updateService.js       latest.json / авто-скан *.exe / GET /api/version
│   ├── admin/                 index.html + admin.css + admin.js (тёмная админка)
│   ├── updates/               *.exe обновлений + latest.json (раздаётся по /updates)
│   ├── data/
│   │   ├── adoptme-values.json          текущая база (обновляется загрузчиком)
│   │   ├── adoptme-values.builtin.json  встроенный fallback топ-100
│   │   └── trader-keys.json             база TRADER-ключей (создаётся при генерации)
│   │   └── referrals.json               реферальные связи и прогресс (0.8.0)
│   ├── test-smoke.js          модерация + Socket.IO сценарий
│   ├── test-values.js         /api/values + парсер + WFL-математика
│   ├── test-trader.js         ключи, активация, HWID, отзыв, админ-API, isTrader
│   ├── test-updater.js        semver, /api/version, .bat, загрузка и PE-проверка
│   └── test-icon-index.js     паритет отпечатков, индексация, /api/icon-hashes
│   └── test-referral.js       рефералы + рамки: unit и интеграция (0.8.0)
└── client/                    Electron-оверлей (contextIsolation)
    ├── main.js                окно, трей, позиция, сворачивание
    ├── preload.js             contextBridge: socket.io-client, config, IPC
    ├── config.js              SERVER_URL: env → server-config.json → localhost
    ├── logWatcher.js          Roblox .log → inGame/placeId/jobId/user + reconnect
    ├── robloxWatcher.js       isReconnectEvent()/applyReconnect(): то же логика, публичное API
    ├── winRules.js            критерий игрового окна: ≥400×300, не tooltips_class32
    ├── windowTracker.js       EnumWindows по PID Roblox, клиентская область, 25 мс
    ├── tradeScanner.js        детект окна трейда, слоты, бейджи, матчинг (чистый Node)
    ├── iconIndexClient.js     загрузка/кэш индекса отпечатков в main-процессе
    ├── updater.js             semver, /api/version, загрузка .exe, временный .bat
    ├── autostart.js           ярлык Voxly.lnk в Startup (автозапуск с Windows), флаг выбора
    ├── test-trade-scanner.js  синтетический скриншот трейда + все проверки сканера
    ├── test-trade-fixtures.js генератор синтетического окна трейда
    ├── test-overlay-ui.js     регрессии шапки (0.9.35: геометрия через tools/overlay-geometry-check.js), offsets, высота WFL, бейджи M/N/F/R
    ├── test-autostart.js      реальный .lnk через PowerShell, детект перемещённого exe, first-run
    ├── test-window-reconnect.js  регрессии 0.7.9: tooltip-окна + reconnect без рестарта
    ├── test-window-tracker.js    ручной прогон трекера при открытом Roblox
    ├── test-pet-hunt.js          0.8.0: матчинг охоты + UI-регрессии
    ├── test-value-mode.js        0.8.6: Value Mode Frost/Ride Pot/Baseless + компактная «Охота»
    └── renderer/
        ├── index.html         шапка, 3 вкладки, WFL-панель, охота, модалка VIP, футер (Discord + «Обновить»)
        ├── style.css          оверлей + компактная WFL-вёрстка + рамки/охота/рефералы
        ├── wfl-core.js        чистая логика WFL (UMD, тестируется в Node)
        ├── wfl-ui.js          DOM/поиск/чипы/вердикт/отправка в трейд-чат
        ├── pet-hunt-core.js   матчинг EN/RU со словоформами (UMD, Node-тесты)
        ├── pet-hunt-ui.js     панель охоты, автодополнение, Web Audio
        └── app.js             вкладки, сообщения, сокет, автофейд, жалобы, рамки, рефералы
```

`tools/overlay-geometry-check.js` (0.9.35, вне `client/`) — предрелизная проверка вёрстки шапки реальным рендером: headless Electron со своим CDP-портом, сценарии 404×374 / 404×46 / 384×374 / `Онлайн: 99`, вывод `--json` встраивается в `client/test-overlay-ui.js`.

## 2. Порты и переменные окружения

| Переменная | Где используется | Назначение |
|---|---|---|
| `PORT` | server | HTTP/Socket.IO порт, по умолчанию `3000` |
| `ROBLOX_CHAT_SERVER_URL` | client | принудительный URL сервера (высший приоритет) |
| `PORTABLE_EXECUTABLE_DIR` | client (portable exe) | папка оригинального Portable `.exe`; оттуда читается `server-config.json` |
| `ROBLOX_CHAT_LOG_DIR` | client | подмена каталога логов Roblox для тестов |
| `ROBLOX_CHAT_IGNORE_FOCUS` | client | `1` — не требовать фокус Roblox для показа оверлея |
| `VALUES_DISABLE_REMOTE` | server | `1` — не ходить в amvgg при старте (тесты) |
| `ADMIN_PASSWORD` | server | пароль веб-админки; приоритет над `server/admin.config.json` |
| `TRADER_KEYS_FILE` | server | путь к JSON-базе TRADER-ключей (тесты, второй инстанс) |
| `ICON_HASHES_FILE` | server | путь к JSON-индексу отпечатков иконок (тесты, второй инстанс) |
| `ICONS_DISABLE_REMOTE` | server | `1` — не скачивать иконки amvgg, отдавать только кэш (тесты) |
| `UPDATES_DIR` | server | папка обновлений клиента, по умолчанию `server/updates` |
| `REFERRALS_FILE` | server | путь к JSON-базе рефералов (тесты, второй инстанс), по умолчанию `server/data/referrals.json` |

## 3. REST API сервера

| Метод | Путь | Ответ |
|---|---|---|
| GET | `/` | имя, статус, users, reports, uptime |
| GET | `/health` | `{ ok, users, reports, uptime }` |
| GET | `/api/values` | `{ version, source, updatedAt, scale, items[] }` |
| GET | `/api/icon-hashes` | `{ version, updatedAt, count, entries[] }` — отпечатки иконок для VIP-сканера |
| GET | `/api/version` | `{ version, downloadUrl, size, notes, fileName, updatedAt, source }` — последняя версия клиента |
| GET | `/api/frames` | `{ ok, free[], vip[], default }` — каталог ник-рамок (0.8.0) |
| GET | `/api/referral/status?hwid=` | `{ ok, referralCode, invitedCount, qualifiedCount, progress, toNextReward, applyAllowed, appliedCode, friend }`; `400` без hwid (0.8.0) |
| POST | `/api/referral/apply` | `{ hwid, code }` → `{ ok, code, status }`; `400` с `SELF_REFERRAL`/`ALREADY_APPLIED`/`CODE_NOT_FOUND`/`MUTUAL_REFERRAL` (0.8.0) |
| GET | `/updates/<file>.exe` | бинарник обновления, `application/octet-stream`, `Content-Length`, Range |
| GET | `/admin` | HTML-страница веб-админки (вход по паролю) |
| POST | `/api/admin/login` | `{ ok, token, expiresAt }`; `401` неверный пароль, `429` rate-limit |
| POST | `/api/admin/logout` | закрывает сессию (Bearer) |
| GET | `/api/admin/desktop` | `{ ok, desktopTokenEnabled }` — включён ли вход из десктоп-менеджера |
| POST | `/api/admin/desktop-login` | `{ desktopToken }` → `{ ok, token }`; только loopback и только при `ADMIN_DESKTOP_TOKEN` в окружении, иначе `401` |
| GET | `/favicon.ico` | фирменная иконка Voxly (`server/voxly-server.ico`) — используется админкой и вкладкой браузера |
| GET | `/api/admin/stats` | `{ online, activeTraders, totalKeys, sessionReports, reportsLast15Min, traders, uptime }` |
| GET | `/api/admin/keys` | `{ keys[], stats }` |
| POST | `/api/admin/keys` | `{ days, count }` → `{ ok, keys[], stats }` |
| POST | `/api/admin/keys/:key/revoke` | отзыв ключа (Bearer), `404` если ключ не найден |
| GET | `/api/admin/updates` | `{ ok, version, fileName, size, notes, files[], updatesPath, clientVersion }` |
| POST | `/api/admin/updates/refresh` | перечитывает `server/updates/` и возвращает тот же payload |
| GET | `/api/admin/referrals` | `{ ok, stats, rows[] }` — приглашения (HWID обрезан до 8 знаков) (0.8.0) |

`/api/admin/stats` с 0.8.0 дополнительно содержит `referrals: { devices, invited, qualified, pending, rewardBlocks, vipHoursGranted }`.

Все `/api/admin/*`, кроме `login`, требуют заголовок `Authorization: Bearer <token>` (или `x-admin-token`). Токен живёт в памяти 12 часов.

`/api/values` кэшируется на 1 час (`Cache-Control: public, max-age=3600`). Ошибка чтения базы возвращает `500 { error: "values_unavailable" }`.

> Клиент запрашивает `/api/values` с заголовком `tuna-skip-browser-warning: 1`, чтобы обойти браузерную заглушку Tuna-туннеля. Обычный сервер этот заголовок игнорирует.

## 4. Socket.IO

Комнаты:

- `server_${placeId}_${jobId}` — чат текущего сервера;
- `game_${placeId}` — общий трейд-чат игры.

События клиент → сервер:

- `chat_message({ text, channel: "server"|"trade" }, ack)` — лимит 200 символов, антиспам 2.5 с, проверка дублей и модерации. Ответ содержит `warnings`/`warnLimit`; 3-е содержательное срабатывание фильтра за 10 минут по HWID (или IP) → `code: 'AUTO_MUTE'`, `mutedUntil` = now + 15 мин, счётчик сбрасывается. Вечный бан по фильтру не выдаётся никогда (0.9.3);
- `switch_room({ placeId, jobId, username })`;
- `report_user({ targetUsername, targetHwid, reason, lastMessage }, ack)`;
- `activate_trader({ key }, ack)` — активация TRADER-ключа для HWID сокета (12 попыток / 10 мин);
- `get_trader_status({}, ack)` — запросить статус подписки;
- `set_frame_style({ frameStyle }, ack)` — сменить ник-рамку; VIP-рамка без статуса → `default` + `downgraded: true` (0.8.0);
- `referral_status({}, ack)` — реферальный прогресс по HWID сокета (0.8.0);
- `referral_playtime({ seconds }, ack)` — **дельта** секунд игры с прошлого отчёта; одна дельта режется до `MAX_PLAUSIBLE_SECONDS = 6 ч` (0.8.0).

События сервер → клиент:

- `joined` (включает `trader: { isTrader, expiresAt, daysLeft, key }`, `frameStyle`, `referral` и `totalOnline`), `chat_history`, `chat_message`, `system_warn` (при блоке фильтра несёт `reason` с отметкой `(предупреждение N/3)`, `warnings`, `warnLimit`; при авто-муте — `code: 'AUTO_MUTE'`), `you_muted`, `trader_status`, `frame_style`, `referral_progress`;
- `online_count`, `game_online_count` (оба с 0.7.5 несут `totalOnline` — общий онлайн оверлея по всем комнатам), `room_changed`, `connection_rejected`.

Каждое сообщение `chat_message` содержит `isTrader: boolean`, вычисленный по HWID автора в момент отправки, и `frameStyle: string` — уже прошедший серверную проверку прав (0.8.0).

С версии **0.8.5** каждое `chat_message` дополнительно несёт блок **`join: { placeId, jobId }`** для кнопки `Go`: `placeId` нормализуется `server/joinLink.js`, `jobId` — UUID текущего сервера Roblox из состояния сокета либо пустая строка. Значения из клиентского payload (`payload.join`/`payload.jobId`) **игнорируются**: адрес берётся только из комнаты отправителя, поэтому подделать «сервер» в чужом сообщении нельзя.

С версии **0.9.13** `placeId` нормализуется по белому списку **`ADOPT_ME_PLACE_IDS`**, а не «любыми цифрами»: `920587237` (Adopt Me!), `132388544979740` (Trading Hub), `101395111990323` (Trading Hub v2). Всё, чего нет в списке, схлопывается на основной плейс (`normalizeAdoptMePlaceId`), поэтому «Go» никогда не уводит на сторонний плейс. Из хаба ссылка ведёт в хаб (`roblox://placeId=132388544979740&gameInstanceId=<jobId>`), фолбэк на `920587237` остаётся только для старых сообщений без `placeId`. Тот же список применяется к `join` и `switch_room`, а `server_${placeId}_${jobId}` / `game_${placeId}` разделяют основной остров и хаб.

С версии **0.9.16** «Общий Трейд-чат RU» — **одна комната на всю вселенную Adopt Me!**: `gameRoom()` возвращает канонический ключ `game_universe_383310974` (`universeId` Adopt Me!) независимо от того, на каком плейсе находится игрок. Основной остров (`920587237`) и Trading Hub (`132388544979740`, `101395111990323`) подписаны на неё одновременно, поэтому лента общая двусторонне, а `switch_room` при телепорте не покидает эту комнату (уходит только `server_<place>_<job>`). Канал `server` по-прежнему привязан к конкретному серверу (`server_${placeId}_${jobId}`), а фактический плейс отправителя НЕ теряется: он лежит в `message.placeId` и в `join.placeId`, и именно из них собирается `roblox://placeId=…&gameInstanceId=…` для VIP-кнопки `Go` — покупателя телепортирует в хаб или на остров, смотря где стоит продавец. `join.jobId` публикуется только VIP (у Free — пустая строка, 0.8.7).

## 5. База цен Adopt Me (`server/valuesService.js`)

### 5.1. Формат предмета

```json
{
  "id": "turtle",
  "name": "Turtle",
  "category": "pet",
  "ruNames": ["черепаха", "туртл", "череп"],
  "demand": "High",
  "values": {
    "regular": { "noPot": 0.0831, "r": 0.0859, "f": 0.0873, "fr": 0.0901 },
    "neon":   { "noPot": 0.1817, "r": 0.1761, "f": 0.1761, "fr": 0.1789 },
    "mega":   { "noPot": 0.6197, "r": 0.3944, "f": 0.3944, "fr": 0.3944 }
  }
}
```

Значения (0.9.1) хранятся в шкале **Frost**: **Frost Dragon regular FR = 1.0**, все цены — доли Frost Dragon (Turtle FR = 0.0901, Cow FR = 0.1268, Shadow Dragon FR = 2.1352). amvgg отдаёт исходную шкалу **Baseless** (Frost Dragon = 1.775), конвертация — `baselessToFrost()` = `baseless / 1.775`. Внутренние «очки 95» больше не используются.

### 5.2. Источники и fallback

1. При старте сервер сразу читает `data/adoptme-values.json`.
2. Если файл отсутствует/битый — читает `data/adoptme-values.builtin.json` (топ-100, 100 предметов).
3. Через 0.8 с после старта запускается фоновый `refreshFromAmvgg()`, затем раз в 24 часа; при ошибке — повтор через 30 минут.
4. Загрузчик скачивает `https://amvgg.com/values/pets`, распаковывает Next.js flight-чанки (`self.__next_f.push`), извлекает массив `"pets"`, нормализует значения к шкале Frost Dragon (**regular FR = 1.0**) и сохраняет `data/adoptme-values.json` атомарно (`.tmp` → `rename`).
5. Дополнительно (0.7.3) скачиваются три страницы с плоским массивом `"items":[{id,name,value,demand}]`: `/values/eggs` → `category: "egg"`, `/values/food` → `"potion"` для имён с `Potion`, иначе `"food"`, `/values/gifts` → `"gift"`. Значения уже в шкале Frost и не пересчитываются; для не-петов `values.regular/neon/mega` заполняются одинаково, поэтому WFL-калькулятор работает без спецкода. Каждая страница грузится независимо: при сбое одной сохраняются её предыдущие предметы из `data/adoptme-values.json`.
6. `Ride Potion` и `Fly Potion` отсутствуют в amvgg и всегда добавляются из встроенной базы (`mergeBuiltInExtras`), с реальными fallback-иконками в индексе.
7. Русские синонимы переносятся из builtin по имени предмета; для остальных предметов остаётся пустой массив.
8. В payload пишется сводка `categories` (`pet/egg/potion/food/gift/item`), `GET /api/values` отдаёт её клиенту и админке.

Ошибка сети/вёрстки никогда не роняет сервер: остаётся предыдущая база.

### 5.3. Русские поисковые теги (`server/ruNames.js`, 0.7.7)

Поле `ruNames` у предмета — массив нормализованных строк (нижний регистр, `ё → е`, без дублей, до 20 тегов), по которым `WFL.searchItems()` находит предмет равенством/префиксом/подстрокой.

Источники тегов:

1. **Ручные** — из `adoptme-values.builtin.json` (топ-100). Всегда первые, генерация их не вытесняет.
2. **Словарь `GAME_WORDS`** — 242 записи, значение `'основной / альтернативный'`. Покрывает категории (`egg`, `potion`, `gift`, `box`), петов, магию, цвета, еду и зелья (`ride`, `fly`, `age-up`).
3. **Составные фразы `COMPOUNDS`** — переводятся до токенизации (`Hot Dog → хот-дог`, `Ride-A-Pet → райд`, `Cotton Candy → сахарная вата`), чтобы не получать «собака».
4. **Транслитерация** — вся фраза и каждое слово; диграфы (`sh/ch/th/ph/ya/oo/ck`), начальная `e` перед согласной даёт `э` (`Egg → эгг`).

Порядок тегов в `generateRuNames()`: смысловая фраза → альтернативные фразы (до 4) → отдельные слова → транслитерация фразы → транслитерация слов.

Применение в `valuesService.js`: `ruNamesFor()` в `convertPets`/`convertListItems`; `applyRuNames()` после `mergeBuiltInExtras()` в `refreshFromAmvgg()`; `withRuNames()` на холодном чтении файла. Все три вызывают `mergeRuNames()`, поэтому проход идемпотентен (`changed === 0` при повторе) и не может оставить предмет без тегов.

Пересборка файла базы: `node server/rebuild-ru-names.js` (резервная копия `.bak`, атомарная запись, отказ при < 100 предметов, пропуск при отсутствии изменений).

**0.7.8 — гарантированный полный охват.** Ручные теги покрывали не все предметы: у 43 подарочных записей (`Christmas Gift`, `Rat Box`, …) ручной список не содержал слова «подарок», поэтому поиск по «подарок» давал 5 результатов вместо 43. Теперь `valuesService.js` держит `RU_NAMES_VERSION = '0.7.8'` и `withRuNames()` прогоняет `applyRuNames()` по всему массиву при каждом холодном чтении, если `payload.ruNamesVersion` не совпадает или у предметов нет тегов; результат помечается `ruNamesVersion: "0.7.8"`. Файл `server/data/adoptme-values.json` пересобран: **946/946** предметов с `ruNames` (петы 805, яйца 44, зелья 10, еда 42, подарки 43, item 2). Проверка: `Crystal Egg` → `кристал`, `Ride-A-Pet Potion` → `райд`/`зелье`, `Fly-A-Pet Potion` → `флай`, `яйцо` → 45 предметов, `зелье` → 12, без тегов → 0.

## 5.4. Модерация эмодзи и палитра (`server/moderation.js`, `client/renderer/`)

Клиентская панель: кнопка `😊` (`#btnEmoji`) слева от `#msgInput` открывает `#emojiPanel` — сетку из 40 безопасных эмодзи (`SAFE_EMOJIS` в `app.js`). Вставка идёт в позицию курсора (`selectionStart/End`), длина ограничена `maxlength="200"`; панель закрывается по Esc, повторному клику и клику вне её, состояние отражено в `aria-expanded`.

Серверные проверки в `checkMessage()` идут после мата и скама:

| Код | Причина | Пример |
|---|---|---|
| `SEXUAL_SEQUENCE` | `👉👌` с любым тоном кожи, в том числе через пробел (сравнение по тексту без пробелов) | `смотри 👉🏽👌🏻` |
| `SEXUAL_EMOJI` | 🍆 🍑 💦 👅 🍌 🍒 🌭 🥒 (`SEXUAL_EMOJI`) | `привет 🍆` |
| `EMOJI_SPAM` | больше `MAX_EMOJI_RUN = 6` эмодзи подряд (пробелы между ними не сбрасывают счётчик) | `🐶🐱🦊🐻🐼🦁🐮` |

Эмодзи распознаются по диапазонам Unicode (`U+1F000–1FAFF`, `2600–27BF`, `2B00–2BFF`, региональные флаги), вариационные селекторы и ZWJ не считаются отдельными символами. Признак «пошлости» проверяется по исходной строке, поэтому тень/тон кожи и `U+FE0F` не помогают обойти фильтр.

**0.9.3 — обходы контактов, номера и цифры прописью (`server/moderation.js`, зеркало в `site/demo.js`):**

- `CONTACT` дополнительно ловит `BLOCKED_CONTACT_WORDS` (границы слова) и `BLOCKED_PLATFORM_STEMS` (основа + русское окончание: `в телеге`, `пиши в инсту`). Транслит (`ds`, `tg`, `vk`, `yt`, `inst`) проверяется **только** с границами слова, иначе блокировались бы `kids`, `widgets`.
- `DIGIT_RUN`: `>= 7` цифр с разделителями (`LONG_DIGIT_RUN`) и телефонные шаблоны `+7…`, `8 9…`, `8-9…`, `998…`, `10–15` цифр подряд. Короткие числа (`123`, `2500`, `2 500`) и дробные цены (`0.0072`) не трогаются.
- `NUMBER_WORDS`: `>= 3` числительных подряд/вперемешку/слитно (`два три четыре`, `девятьчетырисемь122`, `один 3 пять`). Фрагмент без русской буквы (`2 500`, `10 000`) пропускается.
- Причина блока контактов: `Ссылки, домены, соцсети и контакты (@, ТГ, ДС) строго запрещены.`; номеров/числительных: `Номера телефонов, длинные коды и цифры прописью строго запрещены.`
- Варны (`server.js`, `registerModerationWarn`): ключ `hwid:` → `ip:` → `socket:`, окно `MOD_WARN_WINDOW_MS = 10 мин`, лимит `3`. `FILTER_WARN_CODES` — только содержательные коды (`CONTACT`, `DIGIT_RUN`, `NUMBER_WORDS`, `PROFANITY`, `SCAM`, `SEXUAL_*`, `EMOJI_SPAM`); `EMPTY`/`TOO_LONG`/`RATE_LIMIT`/`DUPLICATE`/`MUTED` варнов не дают. 3-й варн → мут 15 минут через `mutedHwids`/`mutedUsernames` + `you_muted` + `system_warn{code:'AUTO_MUTE'}`, счётчик сбрасывается. Протухшие записи чистит `setInterval(60 с).unref()`. Вечный бан фильтром не выдаётся.

**0.9.4 — 18+/NSFW (`server/moderation.js`, зеркало в `site/demo.js`):**

- Новый код отказа `NSFW` («Контент 18+, NSFW и сексуальные предложения в чате запрещены.») — проверка `findAdultNsfw(raw)` идёт сразу после `PROFANITY`, `detail` = сработавший маркер.
- `ADULT_NSFW_WORDS` (18+ RU+EN: `секс`, `sex`, `порно`, `хентай`, `эротик`, `минет`, `куни`, `анал`, `орал`, `мастурб`, `дроч`, `конч`, `сперм`, `пенис`, `вагин`, `сиськ`, `титьк`, `путан`, `шлюх`, `шалав`, `porn`, `hentai`, `erotic`, `anal`, `oral`, `cum`, `penis`, `vagina`, `boobs`, `tits`, `whore`, `slut`, `dick`, `cock`, `pussy`) проверяется **только** `hasWord` — по границам слова. Поэтому связка `продам секс` блокируется по слову `секс`, а `аналогия` — нет.
- `ADULT_NSFW_STEMS` — приставочные глаголы с защитой от ложных срабатываний, слева жёсткий `(?<![а-яёa-z])`:
  - `трах\w*` / `вытрах\w*` → `трах`, `трахаю`, `трахать`, `трахну`, `вытрах…`; `страх`, `страховка`, `штраф` проходят (перед «трах» нет начала слова или приставки `вы`);
  - `сос(?:у|и(?![а-яё])|ешь|ёт|ал|ут|ать|а[лн]?)` → `сосу`, `соси`, `сосать`, `сосет`, `сосёт`, `сосал`; `сосиска` проходит благодаря `(?![а-яё])` после одиночного `соси`;
  - `(?:от|по|под|рас|про)?сос(?:ал|ать|ут|ёт|ет)\w*` и `(?:от|по|под|рас|про)сос\w*` → `отсос`, `посос`, `отсосал`; `сосед`, `сосна`, `насос`, `пылесос` проходят (приставки `на` в списке нет намеренно).
- `server/test-smoke.js`: +9 кейсов (блок `секс`/`продам секс`/`sex`/`трахаю`/`сосу`, пропуск `страх`/`штраф`/`сосед`/`сосиска`) → 75 кейсов модерации.

## 6. WFL-калькулятор

### 6.1. Расчёт (`client/renderer/wfl-core.js`)

- Цена позиции: `item.values[variant][potion]`, fallback на `fr` → `noPot` → `regular.fr`.
- `give` — сумма «Я отдаю», `receive` — сумма «Мне дают».
- `diff = receive - give`.
- `diffPercent = (receive - give) / max(give, receive) * 100` — отклонение относительно большей стороны сделки.
- 5-ступенчатый вердикт: `BIG WIN` при `diffPercent > +15`, `WIN` при `+2 < diffPercent <= +15`, `FAIR` при `-2 <= diffPercent <= +2` (и при обеих нулевых суммах), `LOSE` при `-15 <= diffPercent < -2`, `BIG LOSE` при `diffPercent < -15`.
- Формат чисел — до 4 знаков после запятой, лишние нули убираются: `0.0901`, `1.25`, `0.005`, `1`.
- Метка предмета: `N`/`M` + `R`/`F`/`FR` (например `NFR Unicorn`, `R Potion`).
- Сообщение (0.9.4): `WFL: Отдаю MFR Giraffe → Мне дают Fly Potion` — без квадратных скобок, стрелка `→`, короткие имена зелий (`Fly Potion`/`Ride Potion`); без хвоста `(Оценка: ...) — как вам трейд?`; при переполнении 200 символов списки сокращаются. Одинаковые предметы в тексте схлопываются: `Crystal Egg ×6` (0.9.0), пустая сторона — `—`.

**Группировка `×N` и лимит слотов (0.9.0).** Колонки «Я отдаю» / «Мне дают» показывают одинаковые предметы **одной строкой**:

- ключ группы — `itemId|variant|potion`, поэтому `Crystal Egg` и `N Crystal Egg` — разные строки;
- `WFL.groupEntries(entries)` → `[{ key, uid, itemId, variant, potion, count, uids[] }]` (порядок — по первому вхождению), `WFL.groupValue(group, index)` = цена единицы × `count`;
- бейдж `.wfl-chip-count` (`×N`) появляется только при `count > 1`, `WFL.quantityLabel(n)` возвращает `'×N'` / `''`, `WFL.groupedName(name, count)` — `'Crystal Egg ×6'`;
- в сгруппированной строке кнопки `−` (`.wfl-chip-dec`, удаляет последний uid группы), `+` (`.wfl-chip-inc`, добавляет копию, пока `countSlots < MAX_SLOTS`) и `×` (`.wfl-chip-del`, удаляет всю группу); у одиночной строки остаётся только `×` = убрать;
- **лимит `WFL.MAX_SLOTS = 9`** на каждую сторону (0.9.29: ровно одна сетка 3×3 окна трейда Adopt Me; до 0.9.28 было 18 — две сетки, но авто-сканер читает только 9 слотов, и 10-й предмет можно было ввести лишь вручную). Слоты считаются по единицам (`countSlots`), а не по группам: `6 × Crystal Egg` занимает 6 из 9. Счётчик `N/9` в шапке колонки (`#wflOfferSlots`, `#wflWantSlots`), при заполнении — красный; `addItem()` в поиске и `+` в группе блокируются на 9, сканер обрезает результат до 9 слотов на сторону и пишет `сверх 9 слотов: N` в статус.
- `buildTradeMessage` получает уже сгруппированные имена, поэтому лимит в 200 символов почти никогда не срабатывает: 18 слотов = максимум 18 коротких токенов.
- 🔍 Охота за петом и парсер чата матчат названия по Unicode-границам слов, поэтому `Turtle ×2`, `NFR Cow ×3` и `[Crystal Egg ×6]` распознаются без спецкода — закреплено в `client/test-wfl-grouping.js`.

**Единицы ценности (0.8.6, пересмотрено в 0.9.1).** `amvgg.com` публикует значения на шкале **Baseless** — это исходная шкала, а не «Frost × 100». Frost Dragon regular = `1.775` Baseless (заголовок калькулятора amvgg), `Crystal Egg` = `0.0004`, `Ride-A-Pet Potion` = `0.007`. Другие режимы — два фиксированных делителя от Baseless. База `adoptme-values.json` хранит уже **сконвертированные значения Frost**.

| Режим | Формула | Пример (`Turtle` = `0.0901` Frost) |
|---|---|---|
| `Frost` (по умолчанию) | `baseless / 1.775` | `0.0901` |
| `Ride Pot` | `baseless / 0.007` (Ride Pot → ровно `1.00`) | `22.86` |
| `Baseless` | `value × 1.775` (`BASELESS_PER_FROST`, обратный пересчёт к шкале amvgg) | `0.16` |

- Константы: `BASELESS_PER_FROST = 1.775`, `BASELESS_RIDE_POTION = 0.007` (`valuesService.js`), `WFL.BASELESS_PER_FROST`, `DEFAULT_FROST_VALUE = 1.775`, `DEFAULT_RIDE_POTION_VALUE = 0.007` (`wfl-core.js`).
- `WFL.modeValue(points, mode, items)` / `formatModeValue(value, mode)` / `normalizeMode(mode)` (неизвестный режим → `frost`) / `modeUnitLabel(mode)`; поиск коэффициентов — `frostValueOf(items)`, `ridePotionValueOf(items)` с фолбэками, поэтому пустая база не даёт `NaN`/`Infinity`.
- `items` принимает и массив, и `{ values() }` Map-индекс, поэтому работает в рендере и в Node-тестах.
- **Вердикт не зависит от режима:** `diffPercent = (receive - give) / max(give, receive)` инвариантен к общему делителю, поэтому `BIG WIN / WIN / FAIR / LOSE / BIG LOSE` одинаковы во всех трёх единицах.
- **Точность (0.9.1):** `round6` вместо `round4` — `Crystal Egg` это `0.000225` Frost и при 4 знаках терял значащие цифры.
- **Учёт количества (0.9.1):** `WFL.entryValue(entry, index)` = `unit × qty` (`qty`/`count`, по умолчанию `1`). До 0.9.1 `qty` игнорировался, из-за чего `18 × Crystal Egg` считался как одна штука. `groupValue()` считает от единицы, чтобы группа `×N` не умножалось дважды.
- **Контрольный кейс:** `18 × Crystal Egg → 1 × Ride Potion` даёт **`LOSE`** (`0.0041` Frost / `1.03` Ride Pot против `0.0039` / `1.00`, разница `-0.03 Ride Pot`) — закреплено в `client/test-wfl-grouping.js` и `server/test-values.js` (`testAmvggReference`).
- **Дубликаты зелий (0.9.2):** таблица `POTION_ALIASES` (`Ride Potion`→`Ride-A-Pet Potion`, `Fly Potion`→`Fly-A-Pet Potion`) в `normalizePotionDuplicates()` выбрасывает устаревшие карточки с завышенными ценами (`0.0158`, `0.0263` Frost), переназначает их id на канон и дописывает короткие алиасы в `ruNames`, чтобы поиск «Fly Potion» находил `Fly-A-Pet Potion` (`0.0073` Frost).
- **Режим `Baseless` (0.9.2):** `value × BASELESS_PER_FROST` (× `1.775`) — в 0.9.1 множитель был `1`, и режим показывал те же цифры, что `Frost`. Контроль: `18 × Crystal Egg` → `0.0041` Frost / **`0.0072`** Baseless.

### 6.2. UI (`client/renderer/wfl-ui.js`)

- Третья вкладка `WFL` с SVG-иконкой двойных стрелок, без эмодзи.
- Панель: вердикт, две колонки, внутренний скролл чипсов, `+ Добавить`, кнопка «Спросить в трейд-чате».
- Попап поиска: EN/RU подстрочный поиск, переключатели `Обычный/N/M` и `No Pot/R/F/FR`, добавление в 1 клик.
- Значения загружаются через `GET /api/values` и кэшируются в `localStorage` (`voxly:wfl-values:v2`); при отсутствии сети используется кэш, затем встроенная база на сервере.
- Модификаторы петов (0.7.3) — яркие квадратные бейджи с белой жирной буквой: `M` фиолетовый градиент `#9333ea → #c026d3`, `N` лаймовый `#65a30d`, `F` голубой `#0284c7`, `R` малиновый `#db2777`; `F` и `R` — два отдельных мини-бейджа, а не слитная строка `FR`. Те же цвета подсвечивают активные кнопки выбора `N/M` и `R/F/FR`.
- «Спросить в трейд-чате» переключает на вкладку «Общий Трейд-чат RU», отправляет сообщение через стандартный `chat_message` (антиспам 2.5 с) и показывает ошибку сервера при отказе.
- **Value Mode (0.8.6):** под тулбаром — ряд `.wfl-mode-bar` с подписью `Value Mode` и пилюлей `.wfl-mode-seg` (`Frost` / `Ride Pot` / `Baseless`). Активный режим подсвечивается своим градиентом (Frost — голубой `#0ea5e9 → #38bdf8`, Ride Pot — янтарный `#f59e0b → #fbbf24`, Baseless — фиолетовый `#7c3aed → #a855f7`), кнопка получает `aria-pressed`. Клик → `WFLUI.setValueMode()`, режим пишется в `localStorage['voxly:value-mode']`, затем **мгновенно** перерисовываются цены чипов, итоги обеих сторон, строка вердикта (в ней появился ярлык единиц) и открытый попап поиска. Цены в чипах и поиске идут через общий `displayValue()`.

### 6.3. Вёрстка

Окно — **404 px** по ширине (0.9.35; до неё 380) и меняет высоту по вкладке (0.7.4): чат — **374 px**, `WFL` — **532 px**, `Общий Трейд-чат` — **534 px**, свёрнутое состояние (`▲`) — **46 px** (0.9.34). Минимальная ширина — **384 px** (`MIN_OVERLAY_WIDTH`), максимум высоты — 850 px. Ширина 404/384 выбрана под шапку с тремя кнопками: «Voxly vX.Y.Z | Сервер: 99 | Онлайн: 148» иначе уезжает под `.holo-actions`. Переключение делает renderer через IPC `set-window-height` (`{ wfl: bool, banner: bool }`); main-процесс хранит флаги `wflExpanded`/`updateBannerVisible` в `overlayHeight()` и сразу пересчитывает bounds через `applyOverlayHeight()`.

С версии **0.8.6** высота `WFL` — **447 px** (было 425): ряд `Value Mode` занимает 22 px, без прибавки девять слотов в колонках начали бы прокручиваться. С видимой плашкой обновления — `447 + 29 = 476 px`; чат по-прежнему 350 px.

Стандартная позиция — левый край, **`offsetX = 14`, `offsetY = 62`** (чуть ниже круглых кнопок Roblox; 0.7.3 стояла на 54). Позиция всё так же клампится в `workArea` дисплея.

Шапка (0.9.35) — Holo-капсула `.overlay-header.holo-wrap` с платой `.holo-bar` и одной строкой **`Voxly v<версия> | Сервер: N | Онлайн: N`** рядом с тремя кнопками `.holo-actions` (Магазин, Настройки, Свернуть). Раскладка жёстко защищена от наезда: `.holo-text` — `flex: 1 1 auto` + `min-width: 0` + `white-space: nowrap` (ужимается первой), `.holo-actions` — `flex: 0 0 auto` (не сжимаются), `.holo-btn` — 27×27, `.holo-ver` — 11 px, `.holo-count/.holo-stat` — 11.5 px. Логотип `.holo-title` — `inline-block`, `line-height: 1.35`, `padding-bottom: 2px` (хвостик `y` не режется). `<версия>` берётся из `app:get-config` (`app.getVersion()`); `Сервер: N` — счётчик комнаты `server_${placeId}_${jobId}` (минимум 1), `Онлайн: N` — общий онлайн (`totalOnline` из `online_count`/`joined`, не меньше счётчика комнаты).

Геометрия шапки проверяется рендером, а не регэкспами: `node tools/overlay-geometry-check.js` поднимает headless Electron из `client/node_modules` со своим CDP-портом, выставляет реальный content-size окна и считает **реальную** правую границу текста (`left + max(scrollWidth, width)` — `getBoundingClientRect().right` у flex-контейнера переполнение не видит). Сценарии: 404×374, 404×46 (свёрнуто), 384×374 (мин.), 404×374 с `Онлайн: 99`. Порог — зазор ≥ 8 px до кнопок, высота бренда ≥ 18 px, капсула внутри высоты окна. Скриншоты — `VOXLY_GEOM_SHOTS=<dir>`. Тот же прогон встроен в `client/test-overlay-ui.js` (отключается `VOXLY_SKIP_GEOMETRY=1`).

Индикатор обновления (0.9.36) больше не занимает места в потоке: плашка `#updateBanner` удалена, вместо неё в футере `.overlay-footer` стоит компактная кнопка `#btnUpdate` (`.update-btn`): `position: absolute; right: 8px; bottom: 4px`, габарит 18 px / текст 9.5 px / иконка 11 px — меньше соседнего Discord (20 px), который остаётся по центру. Состояния: `idle` — `hidden`, `available` — «ОБНОВИТЬ» с красной точкой, `downloading` — `NN%` с крутящейся иконкой, `installing` — «ПЕРЕЗАПУСК», `done` — «ГОТОВО», `error` — «ПОВТОРИТЬ» с причиной в `title`; всё рисует `renderUpdateButton()` в `client/renderer/app.js` по событиям `update_available` / `update_progress` / `update_error`. Поэтому `UPDATE_BANNER_HEIGHT` в `client/main.js` больше не влияет на высоту окна (`autoOverlayHeight()` её не прибавляет, константа оставлена для совместимости), а окна стали ниже на 29 px там, где раньше висела плашка.

Внешней прокрутки нет: `html, body { overflow: hidden }`; скроллятся только списки чипсов и результатов поиска. Чипсы петов сжаты до `min-height: 17px`, `padding: 1px 3px`, `gap: 2px`, поэтому **9 слотов в каждой колонке + кнопка «+ Добавить»** полностью помещаются в 425 px без прокрутки. Живой CDP-замер 0.7.4 (Electron, `--remote-debugging-port=9226`): `innerHeight` 350 → 425 → 350 при переключении вкладок; девять синтетических чипсов в каждой колонке дают `clientHeight = scrollHeight = 176` (переполнения нет); с включённой плашкой — 147 против 169, поэтому и добавлена компенсация 29 px.

## 7. VIP-сканер трейдов (0.6.0)

### 7.1. Индекс отпечатков (`server/iconIndexService.js`)

- Иконка предмета берётся с `https://amvgg.com/items/<Name>.webp` (apostrophes и пробелы перебираются как варианты имени: `S'mores Raccoon` → `Smores Raccoon.webp`).
- Скачивание: 5 параллельных запросов, таймаут 15 с, лимит 4 МБ; уже проиндексированные `id` повторно не качаются. Кэш — `server/data/icon-hashes.json` (атомарная запись `.tmp` → `rename`), обновление раз в 6 ч и при старте через 5 с.
- `sharp` декодирует webp и обязательно накладывает изображение на **чистый белый фон** (`flatten({ background: { r: 255, g: 255, b: 255 } })`): прозрачный альфа-канал при конвертации в RGB иначе становится чёрным `0,0,0` и искажает `aHash`/`dHash`/гистограмму, а фон занятой ячейки в игре светлый (RGB ≈ 230…255). Белый фон передаётся в `computeFingerprintFromRgb` явно, чтобы bounding box и гистограмма не зависели от оценки углов. Каждая иконка нормализуется по bounding box субъекта и сводится к отпечатку:
  - `aHash` — 16×16 средний хэш (32 байта);
  - `dHash` — горизонтальный difference hash 16×15 (30 байт);
  - `grid` — 8×8 цветовая сетка HSV, по 4 бита на hue/saturation/value (96 байт);
  - `hist` — нормированная RGB-гистограмма 4×4×4 по пикселям субъекта (64 байта).
- С 0.7.3 индексируются все категории базы: петы, яйца, еда/зелья и подарки (иконки у них лежат по тому же шаблону `/items/<Name>.webp`). `category` пишется в каждую запись, `GET /api/icon-hashes` отдаёт сводку `categories`.
- Для `Ride Potion` и `Fly Potion` amvgg отдаёт 404; в `server/data/fallback-icons/` лежат их реальные иконки (`ride-potion.webp`, `fly-potion.webp`), которые используются после исчерпания URL-кандидатов. В записи это видно как `url: "fallback:ride-potion.webp"`.
- Одинаковые отпечатки (легаси `Ride Potion` и `Ride-A-Pet Potion` — один и тот же предмет с одной иконкой) не дублируются: первая запись хранит отпечаток, остальные имена попадают в `aliases`. Иначе сканер видел два равных кандидата и отбрасывал слот по `MATCH_MARGIN`.
- `GET /api/icon-hashes` отдаёт компактный JSON (~440 КБ на 944 предмета) с `Cache-Control: max-age=21600`.

### 7.2. Захват экрана (`client/main.js`)

- `desktopCapturer.getSources({ types: ['screen'], thumbnailSize: <физический размер дисплея> })`; нужный монитор выбирается по `display.id`, куда указывает WinAPI-трекер.
- Кадр обрезается по **клиентской** области Roblox (`left/top/width/height` из `windowTracker.js`, физические пиксели) с пересчётом через фактический размер thumbnail (`kx/ky`), затем уменьшается до 1600 px по ширине и конвертируется BGRA → RGB.
- IPC `scan:trade` → `{ ok, open, offer[], want[], unmatched, emptySlots, image, index }`. Повторный вызов во время сканирования возвращает `BUSY`.
- `client/iconIndexClient.js` кэширует индекс в памяти 6 ч и на диске (`userData/icon-hashes.json`); при недоступном сервере сканер работает по кэшу (`stale: true`).

### 7.3. Разбор окна трейда (`client/tradeScanner.js`, калибровка 0.7.1)

- Область поиска — правая нижняя часть клиентской области Roblox: `x 25…100 %`, `y 25…99 %` (живой скриншот 1600×841 показал окно в `x 526…1073`, `y 267…574`, то есть выше и левее исходного ТЗ).
- Внешняя рамка окна — жёлтая (`RGB ≈ 255, 224, 105`, толщина ~5 px). Она ищется как **наибольшая связная компонента** (BFS, 4-связность) в ROI, а не проекцией строк: перекрытие окна оверлеем не разрывает рамку.
- Панель — серая, на живом кадре `RGB ≈ 179, 179, 179` (допуск `165…235`, разброс каналов `< 15`). Жёлтая рамка отступается построчно/постолбцово (до 5 % размера). Валидация панели — по серым полосам слева/справа от сеток, fallback — полоса под кнопками.
- Шапка с никами — тёмные плашки `RGB ≈ 51` (допуск `40…110`); её нижняя граница даёт верх сеток. Дополнительно верх/низ сеток уточняются по первому и последнему ряду «пикселей ячеек» (тёмные/зелёные/белые), поэтому геометрия не зависит от высоты шапки.
- Кнопки внизу панели: **слева красная `Decline`** (`R>190, G<90, B<90`), **справа зелёная `Accept`** (`G>170, R<110, B<100`). Каждая — наибольшая связная компонента в нижней зоне; проверяются порядок, горизонтальная форма (ширина/высота `> 1.3`), сопоставимость размеров и вертикальное выравнивание.
- Две сетки **3×3** («Я отдаю» / «Мне дают») делят ширину панели: отступ `3.5 %` по краям, центральный зазор **`18.5 %`** под иконку `TRADE` (живой кадр: сетки `551…750` и `849…1048`), внутренний отступ ячейки `2 %`.
- Типы ячеек — по статистике всей ячейки (0.7.5, порядок правил важен):
  - **кнопка `+` (первое правило)** — доля насыщенно-зелёных пикселей по **всей** ячейке `greenRatio > 0.28` (`isPlusGreen`: `G > 160 && R < 115 && B < 105 && G − R > 50`) → обязательный пропуск. Кнопка `+` — ярко-зелёный квадрат (`RGB ≈ 75,195,70`) с белым крестом и тёмно-серой окантовкой: и крест, и рамка размывают **средний** цвет ячейки, поэтому старое правило по среднему (`G > 155, R < 95, B < 95`) пропускало кнопку как занятую ячейку. Доля пикселей от размытия не зависит: у кнопки она ≈ 0.70…0.80, у зелёного пета на светлом тайле — заведомо ниже 0.28 (регресс-тест `testDilutedPlusButton`).
  - **пустая** — средний цвет на плоском сером слоте `RGB ≈ 149,153,147` (старые тайлы `≈127`), при `spread ≤ 22` и `СКО ≤ 14` → пропуск;
  - **кнопка `+` (легаси по среднему)** — средний цвет ячейки ярко-зелёный (`G > 155, R < 95, B < 95`) — страховка для кнопки, зелёный цвет которой вышел за пиксельный шлюз;
  - **занятая** — всё остальное. Доля белого фона больше не критерий: крупный тёмный пет закрывает почти весь тайл, но ячейка всё равно занята (0.6.3).
- Бейджи `M/N/F/R` стоят **в ряд по нижней кромке тайла**, а не жёстко в правом углу: одиночный глиф — `x 71…91 %`, а полный ряд `M+F+R` начинается от **`~26 %` ширины** и поднят выше (`y ≈ 58…77 %`). Поэтому полоса поиска — `x 22…100 %`, `y 55…100 %` ячейки. В 0.7.0 полоса `x ≥ 52 %, y ≥ 64 %` **обрезала левый бейдж** любой составной комбинации: `MR`/`MFR` читались как `R` или `F`, а `M` терялся.
- Внутри полосы работают **морфологическое закрытие 3×3** (заделывает шумовые дыры, не раздувая контур) и поиск **связных компонент**. Геометрия глифа: площадь `≥ 15 px`, заполнение bbox `≥ 0.42`, соотношение сторон `0.72…1.45`, сторона `7.5…30 %` ширины ячейки (живой глиф — 14–16 px на ячейке 77 px).
- **Белый глиф** — ключевой признак: внутри bbox реального бейджа есть белая буква (доля белого по внутренней области 15 % ≥ 0.08), у лапы/крыла её нет. Проверка применяется к компонентам, центр которых левее `62 %` ячейки (там же живут лапы `Diamond Griffin`, бывший ложный `F`), поэтому синтетические кольца в правом углу и полосные sanity-тесты остаются валидными.
- Цветовые шлюзы (живые замеры 0.7.1): `M` — `B > 160, R > 105, G < 140, B > R + 25` (`RGB ≈ 150, 75, 235`); `N` — `G > 165, G − R > 30, G − B > 70, B < 150` (`RGB ≈ 150, 202, 83`; старый шлюз `R < 120` отбрасывал живой лаймовый `N` целиком); `F` — `B > 175, R < 110, G < 200, B − G > 25` (`RGB ≈ 74, 164, 207`); `R` — `R > 195, G < 110, B 100…190, R − G > 100` (`RGB ≈ 235, 65, 135`). Допуск до палитры per-type: `M/N/F ≤ 85`, `R ≤ 110`; `F+R` → `fr`, `M` → mega, `N` → neon.
- **Бейджи вырезаются из отпечатка**: найденные bbox (с паддингом 2 px) заливаются фоном тайла до подсчёта `aHash/dHash/grid/hist`. В 0.7.0 фиолетовый `M` или лаймовый `N` попадали в кроп 12…74 % и утягивали матч к «похожему по цвету» пету.
- Отпечаток предмета считается по центру ячейки с отступом 12 % со всех сторон и 26 % снизу (без бейджей) и нормализуется по bounding box субъекта. Матчинг — по `aHash/dHash/grid/hist`, порог **`0.56`** (0.7.4; петы в слотах — анимированные 3D-модели, силуэт в живом кадре отличается от статичной иконки amvgg; пустые ячейки и `+` отсекаются раньше). Отрыв от второго места **не проверяется** (`MATCH_MARGIN = 0`): в живом трейде топ-1 и «неправильное» имя часто лежат в одной полосе 0.71–0.85, и жёсткий зазор `0.01` выкидывал занятые слоты целиком («не распознано: 2»). Ниже порога слот попадает в `unmatched`.
- `scan(bitmap, entries)` возвращает `{ open, reason, frame, buttons, offer[], want[], emptySlots, unmatched }`.

### 7.4. WFL-интерфейс и VIP-защита

- В верхней панели вкладки WFL — кнопка **`⚡ Автоскан`**, бейдж **`BETA`** (0.7.6, `.wfl-beta`: 14 px, 8 px/800, янтарная рамка) и строка статуса. Фонового цикла нет (0.9.30): каждый клик по `Автоскан` — один свежий снимок текущего окна трейда, кэши в `main.js` перед захватом сбрасываются (`resetScanCaches()` → `resetCaptureSourceCache()` + `tradeScanner.resetSlotCache()`), подпись прошлого результата в рендере обнуляется. Статус справа от кнопки — только лаконичный итог последнего нажатия (`(Beta) · распознано X / Y`) или предупреждение «Нужен Favorite Color: Black». В окне `VIP ✓` строка сканера — «Автоскан трейдов — Активен (Beta — в разработке)».
- Гейт: `window.VOXLY_TRADER.isActive()` читает `state.trader.isTrader`. Без VIP клик по кнопке открывает модалку активации и пишет в неё подсказку «Автоскан трейдов доступен только владельцам VIP-статуса».
- С VIP: найденные предметы заменяют колонки «Я отдаю» / «Мне дают» с тегами `M/N/F/R`, вердикт WFL пересчитывается сразу. Закрытие окна трейда калькулятор не очищает — только кнопка «Очистить».
- Ошибки (нет Roblox, нет окна трейда, пустой индекс, `BUSY`) показываются в строке статуса, а не молча.

## 8. Конфигурация клиента

`client/config.js`:

1. `ROBLOX_CHAT_SERVER_URL` — если задан;
2. `server-config.json` рядом с `.exe`:
   - для Portable electron-builder задаёт `PORTABLE_EXECUTABLE_DIR`;
   - для `win-unpacked`/NSIS — каталог `process.execPath`;
   - дополнительно проверяется текущий `cwd` (удобно для dev);
3. `https://jisxrk-85-15-176-102.a.2na.am`.

> Домен `jisxrk-85-15-176-102.a.2na.am` — внешний туннель к локальному backend `:3000`. Если сервер на машине с туннелем не запущен, домен отвечает `502 Bad Gateway`.
>
> **0.9.17:** правки в `server/` попадают к пользователям только после перезапуска локального `:3000` — `deploy-github.js` публикует клиент и релиз, но серверный процесс не трогает. Проверка того, что боевой сервер крутит новый код (а не только новую версию в `latest.json`): подключиться сокетами с `placeId` острова и хаба и убедиться, что трейд-сообщения доходят в обе стороны.

Файл:

```json
{ "serverUrl": "https://your-tunnel.example.com" }
```

Невалидный URL/JSON игнорируется с записью в консоль; пересборка не требуется.

## 9. Безопасность и отказоустойчивость

- Electron: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: false`, весь доступ через `preload.js`.
- Renderer не получает Node API: только `window.chatAPI` и `fetch` к серверу.
- Сервер валидирует и обрезает все входящие строки, лимит сообщения 200, антиспам 2.5 с, мут при 3 жалобах.
- Все сетевые операции обёрнуты в `try/catch`; таймауты amvgg 25 с, лимит HTML 15 МБ.
- `server-config.json` не входит в сборку: пользователь кладёт его сам рядом с exe.
- **DevTools (0.8.7).** В packaged-сборке `webPreferences.devTools: false`; `applyBrowserHardening()` (`client/main.js`) блокирует F12, Ctrl+Shift+I/J/C, Ctrl+U (`before-input-event`, с учётом `code` для RU-раскладки и `meta` для macOS), закрывает инспектор на `devtools-opened`, запрещает `window.open` и внешнюю навигацию, отключает системное контекстное меню. Флаг `ROBLOX_CHAT_DEVTOOLS=1` — только для локальной отладки.
- **VIP по HWID (0.8.7).** `server/vipAccess.js` — единственный источник прав: `resolveVip({ hwid, isTrader })` спрашивает активный ключ в `traderService` по HWID сокета; `checkJoinAccess()` отдаёт `VIP_REQUIRED` для Free; `sanitizeVipFlags()` документирует, что клиентский `isVip` игнорируется. Падение базы — fail-closed (VIP не выдаётся).
- **VIP не публикует jobId (0.8.7).** `server.js` при сборке `chat_message` пишет `jobId: isVip ? joinJobId : ''` и `join.jobId: ''` для Free — прямой переход на чужой сервер не обходится через историю чата. Ссылку `roblox://` VIP получает только через событие `vip_join` с повторной серверной валидацией `placeId`/`jobId`.
- **Возврат оверлея после «Reconnect» (0.8.8).** Кнопка `Reconnect` на экране `Disconnected — Error Code: 278` не перезапускает `RobloxPlayerBeta.exe`, поэтому ни трекер окна (PID/HWND те же), ни вотчер логов (путь тот же) не подавали события, и скрытый оверлей не возвращался. Механика восстановления:
  1. `logWatcher.js` распознаёт `rbxlx_signal_reconnect` (`REJOIN_MARK_RE`). Метка новее последнего `leave` ⇒ `inGame: true` сразу, без ожидания новой строки `Joining game`. Проверка стоит **после** блока join/leave — иначе он перезатирает флаг. `leave` после метки по-прежнему выключает оверлей.
  2. Лог `*_last.log` **перезаписывается** по тому же пути: `startLogWatcher` дополнительно сравнивает размер (`shrank` — новая сессия, `LOG_SIZE_JUMP` = 64 КБ — резкий рост) и считает `sessionMark = путь|размер|mtime|jobId|joinCount|rejoinCount`.
  3. `main.js::shouldRestoreOverlay(prev, next)` (из `logWatcher`) решает, когда звать `restoreOverlayForSession()`: `setAlwaysOnTop(true, 'screen-saver')` + `setVisibleOnAllWorkspaces()` + пересчёт позиции + `showInactive()`. Дополнительно `reassertOverlayTopMost()` вызывается на любое изменение окна Roblox (`found`/`visible`/`hwnd`/`minimized`).
  4. `preload.js` пробрасывает `overlay:visible` в рендерер (`chatAPI.onOverlayVisible`); `renderer/app.js` при `restored` переподключает комнату чата и снимает плашку «Восстанавливаем связь».
- **Жалобы: `you_banned` и канал (0.8.8).** `you_banned` — в белом списке сокет-событий `preload.js`, в оверлее показывается как `⛔ <причина>` (или «Ваш HWID/IP заблокирован модерацией»). В payload `submitReport` добавлено `channel: 'trade' | 'server'` — модератор видит, из какой вкладки пришла жалоба.
- **Ложные жалобы: лестница санкций по HWID (0.9.18).** Единственный источник правил — `server/reportsService.js`; `server.js` только применяет результат.
  - Счётчик `falseReportsCount` в `server/data/report-stats.json` на ключ `HWID` (фолбэк `ip:<ip>`). При отклонении как ложной: 1-я → предупреждение, 2-я → мут 1 ч + запрет репортов 24 ч, 3-я+ → мут 24 ч + запрет 7 дн. Превью меры для админки и для самого отклонения — `previewFalsePenalty(falseCount)`; текст уведомления — `buildFalsePenaltyNotice()`.
  - Мут за ложные жалобы живёт в `entry.chatMuteUntil` и попадает в `muteUntilFor()` через `falseReportMuteUntilFor(hwid)` — поэтому `chat_message` отвечает `MUTED` так же, как на админский мут, и ограничение переживает перезапуск сервера (не RAM-карта `mutedHwids`).
  - Анти-спам на `report_user`: `checkReporterAllowed` (`REPORTER_BLOCKED`) → `checkDuplicate` (1 жалоба на игрока за 10 мин, `DUPLICATE_REPORT`) → `checkDailyLimit` (3 за 24 ч, `REPORT_LIMIT`). Окно лимита скользящее, отказ всегда несёт `retryAfterMs` и `reportStatus`.
  - Доставка решения: онлайн-заявитель получает `system_warn { code: 'FALSE_REPORT_PENALTY', falseCount, level, mutedUntil, blockedUntil, reason }` (+ `you_muted`), офлайн — запись в `entry.pendingNotice` и выдача в `joined.pendingFalseNotices` ровно один раз (`takePendingNotices`). Доставленное вживую уведомление вычищается точечно `clearPendingNoticesFor(who, [reportId])` — не всей очередью, иначе гонка переподключения теряет предупреждение.
  - Статус для клиента: `joined.reportStatus` и сокет-хендлер `report_status` → `{ falseReportsCount, limit, sentLast24h, blocked, blockedUntil, chatMuteUntil, suspicious }`. Рендерер строит текст через `reportStatusText()` (0 → пусто, 1 → предупреждение 1/3, 2+ → 24 ч/7 дн, активный блок → таймер до даты).
  - Админка различает два действия: `POST /api/admin/reports/:id/reject` (со штрафом, `confirm` показывает точную меру) и `.../reject-no-penalty` (статус `rejected`, счётчик и мут не трогаются; `punishment.label = 'Отклонена без штрафа'`).
  - **Грабля:** `reject` со штрафом нельзя вызывать без `reportStatus` в ответах-отказах `report_user` — клиент после отказа обновляет плашку из ack, а не отдельным запросом.

## 10. Подписки TRADER (`server/traderService.js`)

### 10.1. Ключи

- Формат: `VOXLY-XXXX-XXXX-XXXX`; алфавит `A-Z0-9`, генерация через `crypto.randomInt` (криптостойко), 12 значащих символов.
- Хранилище: `server/data/trader-keys.json`, атомарная запись (`.tmp` → `rename`); путь переопределяется `TRADER_KEYS_FILE`.
- Поля записи: `key`, `days`, `createdAt`, `activatedAt`, `expiresAt`, `boundHwid`, `boundUsername`, `revoked`.
- Допустимый срок — 1…3650 дней (`3650` = «Навсегда»), партия — до 50 ключей.

### 10.2. Активация и привязка

1. Первая активация: `activatedAt = now`, `expiresAt = now + days × 86400000`, запоминаются `boundHwid` и `boundUsername`.
2. Повторная активация тем же HWID идемпотентна (`ALREADY_ACTIVE`) и не продлевает срок.
3. Чужой HWID → `KEY_BOUND` («Ключ уже привязан к другому ПК»).
4. Отозванный ключ → `KEY_REVOKED`, истёкший → `KEY_EXPIRED`; неизвестный → `KEY_NOT_FOUND`, битый формат → `BAD_KEY`.
5. При подключении Socket.IO сервер сам отдаёт статус по HWID (`joined.trader`), поэтому после перезапуска ПК или переустановки приложение автоматически остаётся TRADER.
6. Лимит активаций: 12 попыток за 10 минут на HWID.

### 10.2.A. VIP-гейт по HWID (`server/vipAccess.js`, 0.8.7)

Единственное место, где решается «этот сокет — VIP?»:

| Функция | Назначение |
|---|---|
| `resolveVip({ hwid, isTrader, traderService })` | `{ ok, isVip, hwid }`; при `isTrader === undefined` спрашивает базу; исключение базы → `isVip: false` |
| `checkJoinAccess({ hwid, isTrader })` | `VIP_REQUIRED` для Free, `NO_HWID` без HWID, `{ ok: true }` для VIP |
| `sanitizeVipFlags(payload, { isVip })` | возвращает проверенный флаг + `clientClaimedVip` (для логов); клиентский `isVip` не применяется |
| `VIP_REQUIRED` / `NO_HWID` | замороженные ответы с человекочитаемым `reason` |

Использование: `socket.on('vip_join')` — возврат `roblox://` только VIP; `chat_message` — `isVip` для рамки и `jobId: isVip ? … : ''`.

### 10.3. Веб-админка `/admin`

- Пароль: `ADMIN_PASSWORD` → `server/admin.config.json` → автогенерация `voxly-<hex>` с сохранением в файл. Ссылка и пароль печатаются в консоли сервера при старте.
- Вход: `POST /api/admin/login` → bearer-токен в памяти (12 ч); не более 8 попыток за 10 минут на IP.
- Файлы: `server/admin/index.html`, `admin.css`, `admin.js` (тёмная тема, без внешних зависимостей).
- Опрос данных: 8 с, `AbortController` с таймаутом 8 с, параллельные `fetch` через `Promise.all`, рендер только при изменении подписи состояния (`stateSignature`) и без наложения опросов (`state.refreshing`); при скрытой вкладке polling не идёт.
- Карточки статистики: **Онлайн сейчас**, **Активных TRADER-подписок**, **Всего ключей**, **Жалоб за сессию**.
- Генератор: срок 7 / 30 / 90 / 3650 дней, количество 1 / 5 / 10, копирование ключей в один клик.
- Таблица: поиск по ключу, нику и HWID; статусы `Новый` / `Активен до ДД.ММ.ГГ` / `Истёк` / `Отозван`; привязанный ник/HWID; кнопка **«Отозвать (Бан ключа)»**.

### 10.3.1. Десктоп-менеджер `Voxly Server Admin` (0.9.19)

Боевой запуск сервера — **без консольного окна**: portable-приложение `server-admin/`.

- Сборка: `cd server-admin && npx electron-builder --win portable --config electron-builder.yml` → `server-admin/dist/Voxly-Server-Admin.exe` (в копии проекта — `Voxly-Server-Admin.exe` в корне). Иконка окна/панели задач/трея — фирменная (`server/voxly-server.ico` → `server-admin/assets/app.ico`).
- Процесс: `main.js` спавнит `node server.js` с `windowsHide: true`, `cwd=server/`, перехватом `stdout`/`stderr` в кольцевой буфер на 500 строк. Порт занят чужим экземпляром → режим `external` (подключение без запуска второго сервера).
- Автовход в `/admin`: менеджер генерирует `ADMIN_DESKTOP_TOKEN` (24 байта) и передаёт его дочернему процессу через окружение. Страница `/admin` шлёт `POST /api/admin/desktop-login { desktopToken }`; сервер принимает токен **только с loopback и только если переменная задана в окружении процесса** (`adminAuth.loginWithDesktopToken`, `timingSafeEqual`). Пароль вручную нужен лишь для стороннего браузера.
- Окно: `×` сворачивает в трей (сервер живёт), завершение — «Выход (остановить сервер)» в шапке/трее; `requestSingleInstanceLock`, чтобы не плодить процессы. Перезапуск — мягкий (`SIGTERM` → таймаут 6 с → `taskkill /T /F` → respawn), окно не закрывается.
- Живые логи — выдвижная панель «Логи»; кнопка «Открыть в браузере» отдаёт URL в системный браузер.
- `start-server.bat` остаётся аварийным/отладочным вариантом (без GUI), ярлык на рабочем столе ведёт на `.exe`.

### 10.4. Консоль сервера

При запуске печатается рамка со ссылкой на админку, паролем и списком команд. `readline` включается только при TTY (в тестах stdin — pipe, консоль не перехватывается).

| Команда | Действие |
|---|---|
| `help` | рамка-подсказка |
| `gen 30 5` | сгенерировать 5 ключей на 30 дней |
| `list` | все ключи: статус, срок, владелец |
| `revoke <KEY>` | отозвать ключ |
| `stats` | онлайн, активные TRADER, ключи, жалобы за сессию |

### 10.5. Брендинг в чате и клиенте

- Сервер добавляет `isTrader: true|false` в каждое сообщение (проверка по HWID в момент отправки).
- Клиент рисует `<span class="trader-tag">TRADER</span>` (градиент `#f59e0b → #ef4444`, `8 px`, `height: 12px`, `padding: 0 4px`, `line-height: 1`, `display: inline-flex`) и золотой ник `#fbbf24` с `font-weight: 700`. С 0.9.15 бейдж выровнен по центру cap-height ника через **`vertical-align: 2.5px`**: `vertical-align: <len>` ставит baseline бокса на baseline строки + len, поэтому положительное значение поднимает бейдж, а `middle` и `-Npx` опускали его ниже ника (в 0.9.14 строка даже раздувалась с 20.25 до 22 px). Значение замерено `getBoundingClientRect()` в собранном окне при ширине 380 px: центр бейджа совпадает с центром заглавных букв (13 px ник, `line-height: 1.25`, cap-height 10) с точностью до 0 px, и в обычных, и в VIP-пузырях. Та же правка — у `.vxl__badge-vip` в демо на сайте (`site/style.css`); регрессия закрыта `client/test-chat-ui.js` и `client/test-wfl-grouping.js`. Не возвращайте `middle`: тест требует положительный `vertical-align`.
- Смена сервера (другой `jobId`, телепорт в Trading Hub) в ленту **не пишется**: с 0.9.14 уведомление `🔄 Roblox: новый сервер XXXX` удалено. Комната по-прежнему переключается (`chatAPI.switchRoom(buildAuth())`), ключ `placeId|jobId` обновляется, поэтому шапка `Сервер: N | Онлайн: M` показывает новый сервер. В ленте остаётся только reconnect-строка `🔄 Roblox: переподключение к серверу`.
- В шапке оверлея — компактная кнопка `TRADER` (градиент при активном статусе, `TRADER ✓`); по клику открывается модальное окно с преимуществами, полем ключа и кнопкой «Активировать», а при активной подписке — дата окончания, остаток дней и «Авто-сканер трейдов: Готов к работе (скоро в обновлении)».

## 10.A. Рамки ника и рефералы (0.8.0)

### 10.A.1. Ник-рамки (`server/frameStyles.js`)

- Набор фиксирован в коде: `default/sky/emerald/rose` (все), `vip_gold/vip_neon/vip_mega/vip_diamond` (только TRADER). CSS-классы `frame-<id>` живут в `client/renderer/style.css`; сервер не рассылает цвета — подделка payload не даёт своего стиля.
- `resolveFrameStyle(value, isTrader)` — точки проверки: `join` (handshake `auth.frameStyle`), `set_frame_style`, каждый `chat_message` (клиент может прислать рамку вместе с текстом). VIP без статуса → `default` + `downgraded: true`; неизвестный/пустой id → `default`.
- Сокет запоминает рамку в `user.frameStyle` и отдаёт её в каждом сообщении; клиент рисует класс `frame-<id>` на строке и в превью пикера (`#frameGrid`, `#framePreviewBadge` в модалке VIP).

### 10.A.2. Реферальная система (`server/referralService.js`)

- Код `VOX-XXXXXX` детерминирован от HWID (`sha256('voxly-referral|<hwid>')` по алфавиту без `0/O/1/I`) — при переустановке и перезапуске не меняется; индекс `codes` восстанавливается из `hwids` при чтении файла.
- Правила: `applyCode()` отвергает свой код (`SELF_REFERRAL`), повторный ввод (`ALREADY_APPLIED`), неизвестный код и взаимный обмен (`MUTUAL_REFERRAL`). Один HWID — один чужой код на всю жизнь.
- Квалификация: `addPlayTime()` копит **дельты** секунд от клиента (30-секундный тик, только при `inGame && connected`); порог `QUALIFY_SECONDS = 900`. Одна дельта ограничена `MAX_PLAUSIBLE_SECONDS = 6 ч`, поэтому 15 минут нельзя накрутить одним запросом. После порога: приглашённому `+12 ч` (`friend_bonus`), пригласившему `+24 ч` за каждые 3 квалифицированных (`referrer_reward`, счётчик `rewardMilestone` переживает перезапуск).
- Награды применяет сетевой слой через `traderService.extendHwid()` → запись `BONUS-<hwid>` в `trader-keys.json` (не видна в списке ключей и `stats`, `getStatusForHwid` отдаёт её как обычный VIP с `key: null`).
- Прогресс приглашённого: `referral_progress` клиенту; карточка и таблица в админке (`/api/admin/referrals`).

### 10.A.3. «Охота за петом» (`client/renderer/pet-hunt-core.js` + `pet-hunt-ui.js`)

- Матчинг UMD-модуля: английская форма + plural (`Cow/cows`, `Box/boxes`); русские теги `ruNames` приводятся к **основе** (`корова` → `коров`, `яйцо` → `яйц`), к которой допускается одно окончание из `RU_SUFFIXES` (`(?:ами|ями|ого|…|у|ю|ы|и|а|я|е|ой|ей|ов|ев)?`), затем guard `(?!\\p{L})`. Поэтому «корову»/«коровами»/«яйца» находятся, а «cowboy»/«ковер»/«яйцевидный» — нет.
- Панель видна только во вкладке трейд-чата (`VOXLY_APP_STATE().currentTab`), до 3 предметов, состояние в `localStorage` (`voxly:pet-hunt:v1`), звук-тумблер `voxly:pet-hunt:sound`. Автодополнение — `GET /api/values` с EN/RU-поиском (точное → префикс → подстрока).
- Совпадение в чужом сообщении трейд-чата: класс `pet-hunt-hit`, бейдж `🎯 ОХОТА`, двухнотный сигнал Web Audio (`createOscillator`, синус 880→1320 Гц, затухание 0.32 с, без файлов).
- **Компактный режим (0.8.6).** Панель — ровно одна строка `.pet-hunt-head`: `🔍 Охота за петом VIP` + бейдж `VIP` + 🔔 + `+`. Блок `.pet-hunt-lock` и дублирующая строка «🔒 Доступно со статусом TRADER (VIP)» удалены — текст живёт в единственной константе `VIP_LOCK_TEXT`. У не-VIP кнопка `+` **не** `disabled` (иначе клик не доходил): `requireVip()` возвращает тост `🔒 Доступно со статусом TRADER (VIP)` через `window.__voxlyToast` (фолбэки: `chatAPI.notify` → статусная строка), форма добавления **не открывается**, VIP-модалка не всплывает. Колокольчик гасит событие в capture-фазе и показывает тот же тост, дедуплицируя двойной клик по `<label>` (окно 250 мс).

### 10.A.4. Фоновая проверка обновлений (`client/main.js`)

После первичной проверки (`UPDATE_CHECK_DELAY_MS = 3000`) стартует `updatePollTimer = setInterval(checkForUpdates, UPDATE_POLL_INTERVAL_MS = 30 * 60 * 1000)` с `.unref()`, очищается в `will-quit` рядом с `updateTimer`. `checkForUpdates()` идемпотентен (`updateInFlight`), поэтому повторные тики при загрузке обновления безопасны.

### 10.A.5. Копирование ника и быстрый переход `Go` (0.8.5)

- **Ник в 1 клик.** `renderMessages()` в `client/renderer/app.js` вешает на `.msg-author` класс `author-copyable`, `title="Нажми, чтобы скопировать ник Roblox"` и обработчик `copyAuthorNick(message.author)`. Копирование — `navigator.clipboard.writeText(nick)` с откатом на скрытую `<textarea>` + `document.execCommand('copy')` (нет разрешения/старый движок). Успех показывает тост `Ник ${nick} скопирован!` — один элемент `#overlayToast.overlay-toast` в `document.body`, `pointer-events: none`, автоскрытие 1.8 с; повторный клик перезапускает таймер.
- **Кнопка `Go`.** Рендерится в ветке сообщения только при `state.currentTab === 'trade'` и только через `window.VoxlyJoin.canRenderGo({ jobId, isVip: state.trader.isTrader, isOwn })` — то есть для **чужих** сообщений с валидным UUID и при **активном** VIP. Бесплатным пользователям кнопка не создаётся вообще (чат не засоряется). Адрес берётся из `message.join` (`placeId`/`jobId`), с откатом на `message.placeId`/`message.jobId`.
- **Валидация и протокол.** `client/renderer/join-link.js` (UMD, `window.VoxlyJoin`) повторяет серверные правила: `placeId` обязан быть из `ADOPT_ME_PLACE_IDS` (`920587237` / `132388544979740` / `101395111990323`), `jobId` = `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`. Клик → `chatAPI.joinServer(placeId, jobId)` (`preload.js`) → IPC **`app:join-server`** → главный процесс заново проверяет оба поля (`isAdoptMePlaceId()`, коды `BAD_PLACE_ID` / `BAD_JOB_ID`) и вызывает `shell.openExternal('roblox://placeId=' + encodeURIComponent(placeId) + '&gameInstanceId=' + encodeURIComponent(jobId))`. Рендерер не может отправить в `shell.openExternal` произвольную ссылку.
- **Ошибки.** Невалидный `jobId`/`placeId`, отсутствие `chatAPI` или сбой `openExternal` показываются тем же тостом («Сервер этого игрока неизвестен», «Не удалось открыть Roblox») — переход никогда не бросает исключение в лог рендерера.
- **Стили.** `.msg-author.author-copyable` (pointer + подчёркивание при hover), `.go-btn` (`#16a34a` фон, `#22c55e` рамка, 15 px высота, 10 px/700), `.overlay-toast` (`bottom: 54px`, `z-index: 40`, зелёная рамка). Шапка 380 px не менялась, новых кнопок в шапке нет.

### 10.A.6. «Общий Трейд-чат» под высокий онлайн (0.9.19)

- **Высота окна.** `client/main.js`: `OVERLAY_HEIGHT 350` («Текущий сервер»), `WFL_OVERLAY_HEIGHT 508` (0.9.31: бюджет вкладки по CSS = 507 px — рамка окна 2 + шапка 38 + табы 32 + панель 12 + тулбар 20 + режим 22 + вердикт 42 + нижняя кнопка 28 + 6 зазоров по 6 px + колонка 8+2+13+4+206+4+6+26; «+ Добавить» видны целиком, зазор до «Спросить в трейд-чате» ~7 px — в 0.9.29 при 532 px была пустая полоса ~25 px), `WFL_HINT_HEIGHT 30` (динамическая плашка о чёрной теме), `TRADE_OVERLAY_HEIGHT 510`. `autoOverlayHeight()` выбирает базу по флагам `wflExpanded` → `tradeExpanded` → по умолчанию 350; `+29` при видимом баннере обновления и `+30`, пока видна плашка о цвете темы. Renderer передаёт свою вкладку и видимость плашки через `chatAPI.setWindowHeight(wfl, banner, trade, hint)` → IPC `set-window-height`; main пересчитывает высоту по `bannerChanged || tradeChanged || hintChanged`.

- **0.9.32 — футер и новые высоты.** Под полем ввода появился `.overlay-footer` (24 px: `height: 24px` при `padding: 0 8px 4px`) с кнопкой `Discord` (`#btnDiscord`, SVG 13 px + подпись, hover `#5865f2`); в свёрнутом режиме футер скрыт вместе с остальным содержимым. Футер стоит в потоке, поэтому все базы выросли ровно на 24 px: `OVERLAY_HEIGHT 350 → 374`, `WFL_OVERLAY_HEIGHT 508 → 532` (бюджет 507 + 24 = 531, зазор до футера 1–8 px), `TRADE_OVERLAY_HEIGHT 510 → 534`. Кнопки «+ Добавить» и «Спросить в трейд-чате» остаются полностью видимыми на WFL-вкладке.

- **0.9.32 — Holo-шапка и трей.** Шапка переведена на стиль Holo: плита `#12121a`, анимированная градиентная обводка `::before` (`135deg, #a3e635 → #22d3ee → #a855f7 → #a3e635`), пульсирующий `.orb#statusDot`, градиентный `Voxly` + `#holoVersion`, разделители `1px #27272a`, счётчики `Сервер: N` / `Онлайн: M` (`#holoServerCount`, `#holoOnlineCount`). Справа `.holo-actions` из трёх кнопок `.holo-btn` (30×30, radius 9, `#18181f`, рамка `#27272a`): **Магазин** `#btnShop` (SVG-сумка, голубая подсветка, открывает `#traderModal`, VIP-статус — класс `.active` + `title`), **Настройки** `#btnSettings` (шестерёнка, фиолетовая подсветка + `rotate(35deg)`), **Свернуть** `#btnCollapse` (SVG-шеврон `#btnCollapseIcon`, ▲/▼ сменой `d`, `transition: transform 0.25s`). Шапка — `-webkit-app-region: drag`, кнопки — `no-drag`. Кнопок `VIP ✓` и Discord в шапке больше нет.

- **0.9.32 — авто-сворачивание в трей.** `robloxMinimizedHidden` в `main.js`: если окно Roblox свёрнуто (`IsIconic` → `robloxState.minimized`), оверлей скрывается один раз (`mainWindow.hide()`), Socket.IO-соединение и состояние чата не трогаются; при развороте окна игры флаг снимается и оверлей возвращается с пересчётом позиции (`restoreOverlayForSession` / обычный `updateOverlayVisibility`). Ручное восстановление — `restoreOverlayFromTray()` (клик по иконке трея, двойной клик, пункт «Показать оверлей»), статус трея при этом — «Оверлей в трее — окно Roblox свёрнуто». Пока игра остаётся свёрнутой, повторного авто-скрытия нет — ручное восстановление не конфликтует с авто-сворачиванием.
- **0.9.33 — капсула шапки по эталону.** Обводка — реальная обёртка `.overlay-header.holo-wrap` (`padding: 1px`, `border-radius: 14px`, градиент `135deg #a3e635 → #22d3ee → #a855f7 → #a3e635`, `background-size: 300% 300%`, `holo-border` 0→50→0 % за 6 s linear), внутри плата `.holo-bar` (`#12121a`, radius 13, `height: 36px`, `padding: 0 6px 0 10px`); капсула отделена `margin: 4px 6px 0`. Приём `::before` + `mask-composite` удалён (маска резала рамку). Логотип — `90deg #a3e635 → #22d3ee` + `background-clip: text`, 800. Орб 10 px с двойным свечением и `scale(.75)`-пульсом. Версия `#52525b` в `Consolas`, разделители `1px × 16px #27272a`, счётчики `#71717a`/`b #e4e4e7`. Кнопки `.holo-btn` 30×30, radius 9, `#18181f` + `1px #27272a`, иконки 17 px `stroke-width 2`, hover — подъём `translateY(-2px)`, радиальная подсветка `::before` (магазин `#22d3ee`, шестерёнка `#a855f7` + `rotate(30deg)`); открытое окно держит подсветку классом `.is-open`. Табы и `#updateBanner` с `margin: 0 6px`.
- **0.9.33 — авто-сворачивание.** `windowTracker.js` проверяет `IsIconic($h)` ДО фильтра по минимальному размеру клиентской области: свёрнутое окно отдаёт `ClientRect 0×0`, и раньше оно просто отбрасывалось, поэтому `minimized` никогда не доезжал до main. Флаг в `main.js` — `hiddenByRobloxMinimize`: одна попытка скрытия при `minimized`, авто-возврат с пересчётом позиции при развороте, сброс флага в `restoreOverlayFromTray()` (ручной показ не считается автоматическим, скрытое руками не «воскресает»). Состояние `found === false` свёрнутым не считается.

- **Ручной размер.** Окно `resizable: !0` с `minWidth 360` / `minHeight 400` / `maxHeight 850`. Событие `resize` пишет `customOverlayHeight = clampOverlayHeight(bounds.height)`, а все программные изменения идут через `setOverlayBounds()` с флагом `resizingProgrammatically` — иначе собственный `setBounds` считался бы ручным. Смена вкладки сбрасывает ручную высоту к автоподбору.
- **Фильтр ленты (`client/renderer/trade-filter-core.js`).** UMD-модуль без DOM: `buildIndex(items)` (теги = `name` + `ruNames`), `expandQuery()` (RU↔EN в обе стороны, словоформы), `splitSides()` (стрелки `→ -> => ➡ ⟶ —> ⇒`), `matches(message, {query, side, hunt}, {index, huntHit, author})`. Стороны: `want` — первая часть («Отдаю …»), `offer` — вторая («→ Мне дают …») либо любое упоминание; `hunt` пропускает только сообщения с `petHuntHit`.
- **Границы слов.** RegExp собирается из форм через `(?<![\p{L}\p{N}])(?:…)(?![\p{L}\p{N}])` — «черепаху» находится, «ows» внутри «cows» — нет. Многословные формы допускают до 3 символов между словами («бат-дракон»).
- **Индекс.** `ensureTradeIndex()` в `app.js` тянет `/api/values` (набор `items`), кэширует `tradeIndex` на сессию, делает одну повторную попытку через 3 с при сбое; при вводе в поиск запрос догружает индекс и перерисовывает ленту.
- **Пауза автоскролла.** `autoScrollPinned` снимается по `scroll` вне нижней зоны (`isFeedAtBottom()`, допуск 24 px) и по `mouseenter` над лентой; `pendingNew` копит сообщения, `updateNewPill()` рисует `⏸ Пауза · ↓ N`, клик — `scrollFeedToBottom()`.
- **Чипы AMVGG.** `.trade-tags` над полем ввода (`+ Add`, `+ Small Add`, `Upgrade`, `Downgrade`); `insertTradeTag()` вставляет с пробелом и не дублирует уже стоящий тег.
- **Серверные лимиты (`server/server.js`).** Для `channel: 'trade'` (комната `game_universe_<universeId>`): `TRADE_RATE_LIMIT_MS 15 s` (`TRADE_RATE_LIMIT_VIP_MS 8 s`), `TRADE_DUPLICATE_WINDOW_MS 60 s` (`..._VIP_MS 30 s`). Хранилища — `tradeRateLimits`/`tradeLastMessages` с префиксом `trade:<hwid>`; локальный чат по-прежнему `RATE_LIMIT_MS 2.5 s` в `rateLimits`/`lastMessages`. Отказ (`RATE_LIMIT`/`DUPLICATE`) несёт `waitMs`, окно и `retryAfterSec` и в `system_warn`, и в ack.
- **Модуль в сборке.** `client/build-staging.js::RENDERER_FILES` включает `trade-filter-core.js` — без этого файл копировался в asar без минификации и без IIFE.
- **Тесты.** `server/test-trade-rate.js` (живые кулдауны, 15/8 и 60/30), `client/test-trade-chat.js` (статика, чистый матчинг, Electron-прогон с preload-заглушкой моста).

## 11. Проверка

```bash
cd server && npm test                            # moderation + values/WFL + TRADER + иконки + updater
cd client && npm test                            # scanner + fixtures + config + overlay-ui + autostart (0.7.8)
cd client && node test-window-reconnect.js        # регрессии 0.7.9/0.8.8: tooltip-окна + reconnect/Reconnect (23 проверки)
cd client && node test-staging-boot.js             # 0.8.9: staging-рендерер (IIFE, коллизии имён, preload-мост) — 12 проверок
cd client && node test-window-tracker.js          # ручной прогон трекера при открытом Roblox
cd client && node --check main.js tradeScanner.js iconIndexClient.js updater.js
cd client && npm run test:config
cd client && npm run test:scanner                 # синтетический скриншот трейда
```

Живая проверка renderer через CDP:

```bash
CDP_PORT=9223 node <skill>/scripts/cdp-eval.js "document.title"
```

## 12. Сборка

```bash
cd client
npm run build            # = node build-staging.js && electron-builder --win nsis portable
```

### 12.1. Staging-минификация (0.8.7)

`client/build-staging.js` копирует whitelisted файлы в `client/build-staging/` и минифицирует через esbuild **наш** JS: модули главного процесса (`main.js`, `preload.js`, `updater.js`, `config.js`, `autostart.js`, `logWatcher.js`, `robloxWatcher.js`, `windowTracker.js`, `winRules.js`, `tradeScanner.js`, `iconIndexClient.js`) и `renderer/*.js` в порядке загрузки из `index.html`. Флаги: `minifyWhitespace`, `minifySyntax`, `minifyIdentifiers`, `keepNames: true` (имена функций сохраняются в стектрейсах), `legalComments: 'none'`, `charset: 'utf8'`. Исходники в `client/` не изменяются; `build-staging/` в `.gitignore`.

**Рендерер дополнительно оборачивается в IIFE (0.8.9).** Все `renderer/*.js` грузятся обычными `<script src>` в **общую глобальную область** (не ES-модули), поэтому `minifyIdentifiers` независимо в каждом файле выдавал короткие имена. В 0.8.8 `wfl-core.js`, `join-link.js` и `app.js` получили по `const a` → `Uncaught SyntaxError: Identifier 'a' has already been declared`, `app.js` не исполнялся, и оверлей навсегда оставался на `Voxly • Подключение...`. Теперь каждый минифицированный файл рендерера пишется как `(function(){ … })();` — собственный scope на файл, коллизии имён между файлами исключены; `window.WFLUI` / `VoxlyPetHuntUI` / `VoxlyJoin` продолжают работать. Модули главного процесса не оборачиваются: им нужен CJS-скоуп и `require`.

**`item-visuals.js` в `RENDERER_FILES` (0.9.10).** Список `RENDERER_FILES` обязан совпадать с порядком `<script src>` в `renderer/index.html`, иначе файл уезжает в сборку по «ксерокс»-ветке («все остальные файлы renderer/ копируются как есть») — без esbuild, без IIFE и, что важнее, рядом копируется любой брошенный мусор. Именно так в 0.9.9 в asar попал `renderer/item-visuals.js.bak` от 0.9.4, а живой рендерер исполнялся в старой редакции: бейджи до имени, без мини-иконок. Теперь `item-visuals.js` стоит в `RENDERER_FILES` между `wfl-core.js` и `wfl-ui.js`.

Дополнительно перед копированием «прочих» файлов стоит `STAGING_SKIP_RE = /(\.bak|\.orig|\.old|\.tmp|\.swp|~)$/i`: временные и резервные копии не попадают в `build-staging/` и, следовательно, в asar. Регресс закрыт `test-chat-render.js` (проверка `build-staging/renderer` на мусор, IIFE-обёртку и размер).

### 12.2. asar (0.8.7)

`package.json → build.asar: true`, `files: [{ from: 'build-staging', to: '.', filter: ['**/*'] }]` (объект `from/to` обязателен — иначе файлы попадают в корень архива с лишним префиксом и `electron-builder` падает с `Application entry file "main.js" ... does not exist`). `asarUnpack: ['**/*.node', '**/node_modules/sharp/**']` — только нативные бинарники.

**Контроль содержимого asar (0.9.10).** После сборки проверяется не только наличие файла, но и его редакция: `renderer/item-visuals.js` в архиве должен начинаться с `(function(){`, быть меньше исходника более чем в два раза (esbuild-проход состоялся), содержать `RENDER_API_VERSION`, а в `renderer/` не должно быть `*.bak` / `.tmp` / `.orig`. `package.json` внутри asar обязан нести текущую `version`. `app.js` сверяет `VoxlyItemVisuals.RENDER_API_VERSION` с `ITEM_VISUALS_API_VERSION` (`0.9.10`) перед вызовом `renderInto()`: при расхождении (в asar уехала старая IIFE) лента рисует сообщение обычным текстом вместо «[F][R] Owl».

**Проверка содержимого asar — только в `%TEMP%`:** `asar extract*` пишет в текущий каталог и молча перезаписывает файлы (см. `04-LEARNINGS/anti-patterns.md`, 2026-12-02).

Артефакты (0.8.0):

- **0.8.0**: `client/dist/Voxly-Overlay.exe` — постоянное имя Portable-сборки (**81 802 375 байт**, `MZ`, `FileVersion/ProductVersion = 0.8.0`, sha256 `24bde0a9e3f2ee8091b242f54c0a97d6ce67f3f855e23b6166d66706be25925e`); копия с тем же хешем лежит в `server/updates/Voxly-Overlay.exe`, `latest.json` указывает на неё (`size: 81802375`); GitHub release `v0.8.0` с тем же asset.
- `client/dist/Roblox RU Chat Overlay-Setup-0.8.0-x64.exe` (NSIS) и `client/dist/win-unpacked/` — собраны тем же прогоном `npm run build`;
- `server/updates/latest.json` → `0.8.0`; живая проверка: `GET /api/version` отдаёт `version 0.8.0` и `size 81802375`, а `/updates/<файл>` отвечает `200 application/octet-stream` с `Content-Length 81802375` и `Accept-Ranges: bytes`; перезапуск сервера не нужен — `updateService` пересканирует папку на каждый запрос;
- содержимое asar: `renderer/pet-hunt-core.js` и `renderer/pet-hunt-ui.js` включены через `renderer/**/*`; `package.json` внутри — `0.8.0`; `renderer/index.html` содержит `petHunt` и блок рефералов;
- UA пересобранного клиента: `roblox-chat-overlay-client/0.8.0`.

## 13. Авто-обновление Portable (0.7.0)

### 13.1. Источник версии на сервере (`server/updateService.js`)

Порядок выбора того, что отдаёт `GET /api/version`:

1. `server/updates/latest.json` (`{ version, fileName, notes }`) — если указанный `.exe` реально лежит в папке и его версия не старше самого свежего файла. **С 0.7.8** `fileName: "Voxly-Overlay.exe"` всегда выигрывает у версионированных архивов: файл без номера версии не сравнивается по имени;
2. самый свежий `server/updates/*.exe`, в имени которого есть `major.minor.patch` (например `Roblox RU Chat Overlay-Portable-0.7.3-x64.exe`);
3. `client/package.json` — метаданные без файла (`downloadUrl: null`), чтобы сервер знал текущую версию до первой публикации.

Артефакт `Voxly-Overlay.exe` — единственное постоянное имя Portable-сборки (`client/package.json → build.portable.artifactName`). Версия из такого имени не извлекается: `scanExeFiles()` пропускает его отдельной ветке, а `getLatest()` подставляет версию из `latest.json` (fallback — `client/package.json`). Поэтому архивы старых версий на диске не «перебивают» актуальный файл. `listFiles()` (список в админке) по-прежнему показывает только версионированные файлы.

`size` берётся из `stat`, `notes` — из `latest.json`. Папка `server/updates/` целиком в `.gitignore`, кроме `.gitkeep` и `latest.json`; exe-файлы не коммитятся. `UPDATES_DIR` переопределяет путь (используется тестами).

Статика `/updates` отдаётся `express.static` с принудительными заголовками `Content-Type: application/octet-stream`, `Content-Disposition: attachment`, `Content-Length` и поддержкой Range — прогресс в клиенте считается по `content-length`.

### 13.2. Клиент (`client/updater.js` + `client/main.js`)

- Через **3 секунды** после `ready` (таймер `updateTimer`, очищается в `will-quit`) main-процесс делает `GET ${SERVER_URL}/api/version` с заголовком `tuna-skip-browser-warning: 1` и проверяет `Content-Type: application/json` (HTML-заглушка Tuna отбрасывается как `BAD_CONTENT_TYPE`).
- Версии сравниваются строго как `major.minor.patch` (`parseSemver`/`compareSemver`); `0.7` или `v0.7.0` считаются невалидными.
- Если `remote.version` строго новее `app.getVersion()` — в renderer уходит `update_available { version, size, notes }`, main запоминает `downloadUrl`/`fileName`.
- **С 0.7.8** обновление всегда сохраняется как `Voxly-Overlay.exe` (`updater.normalizeUpdateFileName()`), даже если сервер отдал версионированное имя, и подменяет установленный exe **на месте** — имя файла не меняется, ярлыки на рабочем столе и в автозагрузке остаются валидными.
- Кнопка «Обновить» → IPC `update:install`: файл качается в `os.tmpdir()/voxly-update-*/` потоком, в renderer идут `update_progress { version, percent }`, проверяется размер и первые два байта `MZ`; при ошибке файл удаляется и уходит `update_error`.
- **SHA-256 (0.8.7).** `checkForUpdate()` читает `sha256` из `/api/version` (нормализация: 64 hex, допускается префикс `sha256:`). `downloadUpdate({ expectedSha256 })` считает хеш потоково (`computeFileSha256`, 1 МиБ-блоки, `crypto.createHash`) по закрытому `.part` **до** `renameSync` — при несовпадении бросает `HASH_MISMATCH`, вызывающая сторона вызывает `removeFileQuietly()` (файл + `.part`) и удаляет временную папку. `verifyDownloadedFile()` — вторая линия после переименования. Если сервер не прислал хеш — проверка помечается `skipped: true` (обратная совместимость), но размер и `MZ` уже проверены.
- **Очистка temp (0.8.7).** `cleanupStaleUpdates(dir = os.tmpdir(), keepMs = 600000)` в `app.whenReady()` удаляет брошенные `voxly-update-*` папки, `*.tmp`/`*.old`/`*.part` с `voxly` в имени и `voxly-update-*.{bat,vbs,log}`; записи новее 10 минут не трогает (рядом может идти живое обновление). Никогда не бросает — занятые файлы пропускаются.
- Portable (`app.isPackaged` + `PORTABLE_EXECUTABLE_FILE`): создаётся `voxly-update-<pid>-<ts>.bat` в `os.tmpdir()`, который ждёт завершения PID (до 60 с, `tasklist` + `ping`), копирует новый exe поверх текущего (`copy /Y`), запускает его (`start ""`) и удаляет временные файлы; приложение вызывает `app.quit()` через 800 мс.
- Dev-режим и `win-unpacked` (нет `PORTABLE_EXECUTABLE_FILE`): файл только скачивается, папка открывается через `shell.showItemInFolder` — среда разработки не ломается.
- Сетевые запросы одноразовые (`agent: false`), таймаут 30 с (проверка версии — 15 с).

### 13.3. Интерфейс оверлея

Плашка `#updateBanner` встроена между шапкой и вкладками (flex, `flex-shrink: 0`, высота ≈26 px) и видна только при обновлении:

| Состояние | Текст | Кнопка |
|---|---|---|
| `available` | `Доступна версия vX.X.X` | `Обновить` |
| `downloading` | `Загрузка обновления... N%` | `Загрузка` (disabled) |
| `error` | причина ошибки | `Повторить` |
| `done` (fallback) | `Обновление скачано — папка загрузки открыта` | `Скрыть` |

В свёрнутом режиме (`.collapsed`) плашка скрыта. Состояние подхватывается при старте через `update:get-state`, поэтому событие, отправленное до готовности renderer, не теряется.

### 13.4. Админка

Блок **«Обновления клиента»** показывает версию на сервере, имя файла и размер, источник (`latest.json` / авто-скан / `client/package.json`) и все найденные exe. Кнопка **«Перезагрузить список»** (`POST /api/admin/updates/refresh`) перечитывает папку — перезапуск сервера не нужен.

### 13.5. Ограничения

- Portable `.exe` не подписан EV-сертификатом: SmartScreen может показать предупреждение при первом запуске новой версии.
- Самоподмена выполняется только для Portable-сборки; NSIS-установка и `win-unpacked` получают fallback.
- Если сервер недоступен или `/api/version` вернул заглушку, клиент пишет ошибку в консоль и продолжает работу на текущей версии.

## 13.6. Публикация релиза на GitHub (`server/scripts/deploy-github.js`, 0.7.8)

Без зависимостей, только `https`/`fs`/`path`. Токен и репозиторий берутся из `server/github.secret.json` (`{ "token": "ghp_...", "repo": "owner/repo" }`), файл в `.gitignore`.

```bash
node server/scripts/deploy-github.js                 # версия из client/package.json
node server/scripts/deploy-github.js --dry-run       # план без записи
node server/scripts/deploy-github.js --skip-site     # только релиз + asset
```

Порядок: сайт (`site/**` → корень репозитория, `index.html` первым) через `PUT /repos/:repo/contents/:path` → релиз `vX.Y.Z` (`POST /repos/:repo/releases`, при наличии — переиспользуется) → asset `Voxly-Overlay.exe` потоком в `POST https://uploads.github.com/.../assets?name=...` → проверка `https://voxly-overlay.github.io/` и `HEAD` на `browser_download_url` (302 → 200).

**Сайт без версий (0.7.8).** `site/index.html` не содержит номеров версий и дат: бейдж — `Официальный RU-оверлей для Adopt Me!`, кнопки — `Скачать бесплатно для Windows`, все ссылки — `https://github.com/<repo>/releases/latest/download/Voxly-Overlay.exe` (работает благодаря постоянному имени asset). Поэтому `verify()` `waitForPages()` **6 попыток по 15 с** (ожидание пересборки Pages) и сравнивает «вечные» маркеры из локального `index.html` (`expectedMarkers()`): ссылки `last/download` и текст бейджа. Сущности HTML не декодируются — Pages отдаёт `&nbsp;` как есть, и декодирование давало ложный FAIL.

Идемпотентность: файлы сравниваются по содержимому без учёта CRLF (иначе GitHub Pages перекодирует перевод строк и получается вечный «изменено»), asset перезаливается только при другом размере. Токен вырезается (`***`) из любых текстов ошибок.

## 14. Лаунчер сервера и автозапуск клиента (0.7.6)

### 14.1. `start-server.bat`: защита от `EADDRINUSE`

Перед каждым запуском `node server.js` (метка `:server_loop`, значит и после автоперезапуска) лаунчер проверяет порт:

```bat
set "PORT_BUSY="
for /f "tokens=*" %%L in ('netstat -aon ^| find ":3000" ^| find "LISTENING"') do set "PORT_BUSY=%%L"
if not defined PORT_BUSY goto :start_node
```

Если порт занят, bat печатает `[OK] Server already running on port 3000.` и адрес веб-админки, ждёт нажатия клавиши (`pause >nul`) и выходит с кодом `0`, **не** убивая работающий сервер и не запуская `node` в цикле падений. Файл — ASCII + CRLF (см. правила лаунчера в 0.7.2): кириллица в echo не используется.

### 14.2. Автозапуск с Windows (`client/autostart.js` + `client/main.js`)

- **Почему не `app.setLoginItemSettings()`**: обёртка Portable распаковывает приложение в temp-каталог, `process.execPath` внутри живёт только до выхода обёртки, а `PORTABLE_EXECUTABLE_FILE` указывает на настоящий `.exe`. Запись в `Run`-ключ или ярлык на temp-путь сломались бы после первого же обновления.
- **Как устроено**: PowerShell `WScript.Shell` создаёт настоящий `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Voxly.lnk` с `TargetPath = PORTABLE_EXECUTABLE_FILE || process.execPath`, `WorkingDirectory` = папка exe, `WindowStyle = 7` (свёрнуто, чтобы оверлей стартовал скрытым). Флаг выбора пользователя хранится в `<userData>/autostart.json`; диагностическая копия пути — `<userData>/autostart/startup-link.json`.
- **Состояние галочки** считается по факту: `isEnabled()` читает `TargetPath` через WScript.Shell и сравнивает с текущим путём exe. Пользователь перенёс папку с приложением — галочка снимается сама, следующий клик «включить» переписывает ярлык.
- **Ограничение**: `autostartAvailable()` требует `win32` + `app.isPackaged` + известную цель — в dev-режиме и `win-unpacked` пункт меню задизейблен, ярлыки в temp не пишутся.
- **Синхронизация ярлыка при каждом запуске (0.7.8)**: `ensureShortcut(userDataDir, startupDir, targetPath)` читает `TargetPath` существующего `Voxly.lnk` и, если он указывает на другой или несуществующий файл, перезаписывает ярлык на текущий `resolveTargetExecutable()`. Именно это лечило живую ошибку «не удаётся найти `...-0.7.4-x64.exe`» при перезагрузке Windows. Условия безопасности: ярлык правится только при `flag === true` (автозапуск включён) и только если целевой exe реально существует — Windows никогда не направляется на отсутствующий файл. Функция идемпотентна: при совпадающем пути возвращает `changed: false` и ничего не пишет.
- **Первый запуск**: `applyFirstRunDefault()` возвращает `{ ok, enabled, changed }`. Первый запуск (флаг `null`) включает автозагрузку; последующие запуски вызывают `ensureShortcut()` и больше не включают выключенный пользователем автозапуск. Ошибки (нет PowerShell, отказ доступа) логируются и не мешают старту оверлея.
- Тесты: `client/test-autostart.js` (в составе `npm test`) прогоняет реальный PowerShell-цикл на временном `Startup`-каталоге, включая сценарий с ярлыком на удалённый `Voxly-Portable-0.7.4-x64.exe` (перезапись), проверку идемпотентности и отказ оживлять ярлык при выключенном автозапуске.
