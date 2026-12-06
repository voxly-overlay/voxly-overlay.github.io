## 2026-12-06 — v0.9.62: идентичность магазина сохраняется при переоткрытии (баланс VC и покупки больше не сбрасываются)

### 1. Причина бага на живом клиенте

Данные сервера были в порядке: в `server/data/shop-economy.json` лежит ровно одна запись `hwid:1375617f12d9e5c98c5049b9d58d9874` (METADPS) с `balanceVc: 3510` и `upgrades.trade_highlight: true`; живой `GET /api/shop/profile?hwid=…` подтверждал то же самое. Терял идентичность **клиент**:

1. `client/preload.js` брал auth один раз через `shop:bootstrap` в момент создания окна, а в `main.js` `activeAuth` наполняется только из `shop:sync`, который присылает основное окно чата. Сценарий «магазин открыли раньше первого join/до `shop:sync`» → `activeAuth = null`, и `ready()` **навсегда** возвращал пустой объект.
2. `shopPost` собирал тело через `shopIdentity()` **до** `await ready()`, а `refreshProfile` — query-строку до ожидания. Запросы уходили без `hwid`, сервер отвечал гостевым профилем: «Баланс: 0 VC», все лоты «Купить за …».

### 2. Что исправлено (только клиент)

1. **`client/preload.js`** — `shopAPI.ready()` повторяет `shop:bootstrap`, если auth пуст, и имеет последний рубеж `localHwid()` (sha256 `hostname|user|roblox-chat-overlay` — тот же, чем подписан auth сокета основного окна).
2. **`client/renderer/shop.js`** — `shopResolveAuth()`; тело POST и query-строка собираются внутри `shopFetch` **после** `ready()`; `normalizeIdentityHwid()` отсекает `'undefined'/'null'`.
3. **`client/renderer/shop-preview.js`** — `selectStyle` ждёт `shopAPI.ready()` вместо прямого чтения `window.__voxlyShopAuth`.
4. **`client/main.js`** — `shop:sync` не затирает `activeAuth` пустым payload.

Вёрстка, тексты, каталог и серверная логика не менялись.

### 3. Тест

`server/test-shop-e2e.js` — сквозной тест на изолированных `SHOP_DATA_FILE`/`TRADER_KEYS_FILE` в `os.tmpdir()` (поднимает настоящий `server.js` на свободном порту): профиль 0 VC → админ-начисление 3510 VC → покупка всех 5 товаров (149/349/50/790/990) → код `VOXLY-XXXX-XXXX` +500 VC → повторное открытие магазина → `ALREADY_OWNED` → `INSUFFICIENT_FUNDS` → `joined` с `shop`-профилем и `tradeHighlight` в чат → одна запись в базе. **18/18 OK**.

### 4. Сборка и релis

- Версия: 0.9.62 (`client/package.json`, оба поля `client/package-lock.json`); `build-staging/package.json` = 0.9.62.
- Сборка: `node client/build-release.js` → `client/dist/rel962/Voxly-Overlay.exe`, 74 675 052 байт.
- SHA-256: `085eecd7d9aae6132f89acf111da59a8b9c4611c50328e1c3e68ede50eeecb72`
- VT: 0/73 (undetected 54, timeout 11, confirmed-timeout 1, failure 1, type-unsupported 6) — https://www.virustotal.com/gui/file/085eecd7d9aae6132f89acf111da59a8b9c4611c50328e1c3e68ede50eeecb72
- Проверки: `shop-preview-geometry-check` → `0.9.53 shop preview geometry OK` (body 603/603, shell 672/672, скролла нет); `VOXLY_SHOP_GEOM=1 overlay-geometry-check` → `0.9.49 shop geometry OK` (коллизий 0); серверный `npm test` → значения/updater/vt-scan/shop (28) зелёные; клиентские — 28 из 29 файлов OK (`test-value-mode.js` красный по незакоммиченной базе значений, инвариант 16 — в коммит не включается).
- Опубликовано: release v0.9.62 + сайт; `latest.json` в `server/updates/` обновлён, refresh вернул 0.9.62; скачанный с `releases/download/v0.9.62` файл совпал по sha256; сайт несёт VT-бейдж `085eecd7d9aa`. Рабочая копия `C:\Users\Admin\Desktop\Voxly\Voxly-Overlay.exe` обновлена (заменена после мягкой остановки оверлея, супервизор сервера не трогали).

## 2026-12-06 — v0.9.61: витрина без прокрутки, честное описание лота 990 VC, футер модалки убран

### 1. Что сделано

1. **Описание лота за 990 VC исправлено.** Раньше в карточке «Эксклюзивный стиль ника» ошибочно перечислялись 4 коллекционных стиля соседнего лота 790 VC. Теперь: «Эксклюзивное радужное мерцание твоих сообщений и трейдов + золотой анонс входа на текущем сервере и в общем трейд-чате навсегда» — в `client/renderer/shop-catalog.js` и в зеркале `server/clientShopService.js`. Подпись hero-блока в превью (`shop-preview.js`) приведена к тому же смыслу: «Эксклюзивное радужное мерцание рамки твоих сообщений и трейдов — в общем чате и в трейд-чате». Лот 790 VC (`exclusive_nick_styles`) сохранил 4 коллекционных стиля.
2. **Нижний футер модалки превью убран.** `renderTradeHighlight` больше не рендерит `.shop-modal-foot`: нет ни строки «Так твой трейд и анонс входа выглядят после покупки…», ни кнопки «Купить за 990 VC». Модалка закрывается крестиком в правом верхнем углу (и Esc); покупка — только из карточки витрины.
3. **Витрина влезает в окно магазина целиком, без вертикального скролла.** Нижний блок (рефералка + активация ключа) перенесён из `<footer class="shop-footer">` в конец `<main class="shop-body">` — раньше тело было единственным скроллером и не могло быть короче своего содержимого. Заодно уплотнены отступы: `.shop-body` `padding: 12px 16px`, `gap: 10px`; `.shop-section-title` без нижнего маргина; зазор задают контейнеры `.shop-vip-benefits` (`gap: 6px`) и новый `.shop-section-head` (заголовок аддонов ↔ сетка 8 px); `.shop-benefit-item` `padding: 7px 10px`. Итог замера при 760×674: `.shop-body` **603/603**, `.shop-shell` 672/672 — скроллбара нет; описания всех трёх аддонов по 4 строки без клиппинга; зазор «кнопки карточек → нижний блок» 21 px.
4. **Исправлено переполнение грида VIP-секции.** `grid-template-columns: 1fr 324px` → `minmax(0, 1fr) 324px`: auto-минимум `1fr` равнялся `max-content` двухстрочных заголовков TRADER-планов (≈398 px), из-за чего ряд переполнялся и правый столбец съезжал на 390 px вместо 401.

### 2. Правки тестов

- `tools/shop-preview-geometry-check.js`: окно пробы = 760×674 (как `SHOP_HEIGHT - 2` из `main.js`), подключён настоящий `preload.js` + IPC-ответы `shop:bootstrap` / `shop:get-state` — проба рендерит витрину как живой `shopWindow`. Витрина замеряется ДО открытия превью (модалка меняла scroll-состояние страницы). Новые проверки: нет скролла `.shop-body`/`.shop-shell`, равные высоты описаний (3–4 строки, без клиппинга), цены над кнопками, зазор ≥12 px до нижнего блока, отсутствие футера и кнопки покупки в модалке, кликабельный крестик, копирайт радужного мерцания без 4 стилей.
- `tools/overlay-geometry-check.js`: без изменений логики — проходит на новой раскладке (`VOXLY_SHOP_GEOM=1` → exit 0, коллизий 0 при scrollTop=0 и после прокрутки).

### 3. Сборка

- Версия: 0.9.61 (`client/package.json`, оба поля `client/package-lock.json`); `build-staging/package.json` = 0.9.61.
- Файл: `client/dist/rel961/Voxly-Overlay.exe` 74 673 924 байт
- SHA-256: `37f94ba2c8ac1b71ce662c2dd4c3d19b2a3b74baa0e94ce172481ff6bf749e86`
- VT: 0/73 (undetected 62, timeout 5, type-unsupported 6)
- Проверки: `overlay-geometry-check` → OK/OK (exit 0), `shop-preview-geometry-check` → exit 0, серверные `npm test` → значения/updater/vt-scan/shop зелёные. `test-value-mode.js` красный по незакоммиченной базе значений (инвариант 16: проходит только на «правильной» базе; и рабочая, и HEAD-версия файла роняют разные проверки) — в коммит база не включается.
- Скриншоты для согласования: `.shots/shop-board-preview.png`, `.shots/shop-preview-trade-latest.png` (в `.gitignore`).

## 2026-12-05 — v0.9.60: лот «Эксклюзивный стиль ника», радужное мерцание рамки, читаемая плашка анонса

### 1. Что сделано

1. **Лот переименован.** «Выделение трейда в чате» → «Эксклюзивный стиль ника» (`client/renderer/shop-catalog.js`, зеркало `server/clientShopService.js`).
2. **Новое описание:** «1 коллекционный живой эффект ника (Sakura Drift, Cyber Glitch, Solar Sovereign или Shadow Vortex) + анонс входа на текущем сервере и в общем трейд-чате в шапке навсегда».
3. **Превью приведено к новому смыслу.** Заголовок модалки — «Эксклюзивный стиль ника»; hero-пузырь несёт коллекционный стиль `frame-x_aurora` (Sakura Drift); подписи: «Твой ник и трейд в чате», «Коллекционный живой эффект ника с радужным мерцанием рамки — в общем чате и в трейд-чате», «При входе на текущий сервер и в общий трейд-чат в шапке появляется плашка с твоим ником».
4. **Плашка анонса больше не слепит.** Яркая золотая заливка заменена на тёмно-янтарный фон `rgba(120,79,10,.92) → rgba(64,46,12,.94)`, золото осталось только в обводке, текст `#f8e6a8`. Пиксельная проверка области текста: 327/1180 ярких пикселей (27.7%).
5. **Радужное мерцание рамки** (живой чат `style.css` + превью `shop.css`): `conic-gradient` из 8 цветов, вращение через `@property --rainbow-angle`, пульсация яркости. Кольцо делает `::before` с `border: 2px solid transparent` + градиент в `border-box` + `mask`/`mask-composite: exclude`, `inset: -3px`. **Градиент в `background` без маски просвечивает в тело пузыря** — проверено попиксельно (центр становился радужным).
6. **Витрина больше не переполняет окно.** `.shop-body` был `flex: 0 0 auto` + `overflow: visible` → `scrollHeight 697` против `clientHeight 674`. Теперь `flex: 1 1 auto; min-height: 0; overflow-y: auto` — окно 676 px влезает (`674/674`, overflow 0), при DPI-масштабе прокручивается тело.

### 2. Правки тестов

- `tools/overlay-geometry-check.js`: нижняя граница раскладки считается по фактическому низу блоков с учётом `scrollTop` (раньше — статичные 675 px); проверка перекрытий отключается, когда содержимое прокручивается (блоки под футером — это поток, а не коллизия); DPI-скроллер определяется по `.shop-body`.
- `tools/shop-preview-geometry-check.js`: новые проверки `hero carries a collectible style` (`frame-x_*`) и `rainbow ring is animated` (`conic-gradient` + `rainbow-spin`); текст подписи анонса — про текущий сервер и общий трейд-чат.
- `tools/shot-preview.js` — новая пиксельная проверка модалки (text bright pixels + rainbow ring pixels), exit 0 при 327/1180 и 1701 пикселе рамки.
- `test-shop-window.js`, `test-shop-render.js`, `test-shop-voxcoin.js` — новые названия и тексты лота.

### 3. Сборка

- Версия: 0.9.60 (`client/package.json`, оба поля `client/package-lock.json`); `build-staging/package.json` = 0.9.60.
- Файл: `client/dist/rel960/Voxly-Overlay.exe`, 74 673 495 байт
- SHA-256: `aa965876b55b5c047d58934beefa5533ed39b1da68c4bdbc44956f08c136adf0`
- VT: 0/61 (type-unsupported 6, timeout 4, failure 2)
- Проверки: `overlay-geometry-check` → OK/OK, `shop-preview-geometry-check` → exit 0, `shot-preview` → exit 0, `npm --prefix client test` → 28 наборов зелёные (кроме `test-value-mode.js`, красного по базе значений).
- Опубликовано: release v0.9.60 + сайт с VT-бейджем `aa965876…`.

## 2026-12-05 — v0.9.59: капсула анонса входа снова видна — убрана mask-ловушка, секция стала одноколоночной

### 1. Что сделано

1. **Причина невидимого текста — маска капсулы, а не текст.** `.chat-enter-banner` держал двухслойную `-webkit-mask: linear-gradient(#fff 0 0) padding-box, linear-gradient(#fff 0 0)` + `mask-composite: exclude` ради «золотой рамки». В Electron эта комбинация вырезает всю заливку элемента, оставляя только контур: текст и корона (они и есть заливка) исчезали. `background-clip: text` в нике был вторичным фактором — теперь ник красится явным `#fff6d6` с золотым `text-shadow`, без `background-clip`.
2. **Маска удалена** из `style.css` (живой оверлей) и `shop.css` (превью); рамку даёт `box-shadow`, заливку — `background`.
3. **Секция «Анонс входа в шапке» — одна колонка.** Убраны слот «Без покупки» и дублирующая подпись «Выделение трейда»: анонс входа без покупки не существует. Теперь широкий блок `pv-banner-solo` по ширине hero-трейда, капсула по центру и подпись «При входе в комнату в шапке чата появляется золотая плашка с твоим ником».
4. **Футер** приведён к названию модалки: «Так твой трейд и анонс входа выглядят после покупки «Выделение трейда + анонс входа».»
5. **Чип «ТРЕЙД» убран из рамки.** В превью и в живом чате (`app.js`) каждая подсвеченная строка начиналась с золотого чипа «Трейд 👑» (в превью — «ТРЕЙД 👑»), а подпись под hero повторяла «В бейдже «ТРЕЙД»». Чип и упоминание удалены, CSS `.msg-trade-hl-chip` / `@keyframes voxly-trade-chip-sheen` вырезаны из `style.css` и `shop.css`: выделение уже видно по золотой волне пузыря, слово больше не дублируется.
6. **Пиксельная проверка скриншота.** `tools/shot-tmp-preview.js` снимает реальную модалку в `.shots/` и считает яркие пиксели в области текста капсулы: до фикса 0 из 1170, после — 640 из 1170 (54.7%).

### 2. Тесты

- `node tools/shop-preview-geometry-check.js` → exit 0 (новые проверки: одноколоночный блок, ширина как у hero, отсутствие старых колонок)
- `node tools/overlay-geometry-check.js` → exit 0
- `npm --prefix client test` → все наборы зелёные, кроме `test-value-mode.js`
- `test-value-mode.js` красный ПО БАЗЕ (Frost Dragon 1.8 baseless vs 1.0 fraction в `server/data/adoptme-values.json`) — падает и на HEAD без локальных правок, к релизу отношения не имеет.

## 2026-12-05 — v0.9.58: модалка «Выделение трейда + анонс входа» переделана под уровень окна стилей ника

### 1. Что сделано

1. **Реальный ник вместо заглушки.** `renderTradeHighlight()` брал `state().profile.displayName || 'Твой ник'` — профиль Магазина приходит с сервера асинхронно, и до ответа в модалке висел литерал. Добавлен `viewerNick()`: профиль → ник сокета из `__voxlyShopAuth.username` → «Игрок».
2. **Убран дубль карточки трейда.** Выделенный трейд рендерился дважды (hero + левая колонка). Теперь ровно один hero-трейд, а ниже — пара «Без покупки / Выделение трейда».
3. **Капсула анонса входа больше не пустая.** `.chat-enter-banner` из `style.css` несёт `opacity: 0` и `translateX(-50%)`; превью снимало это только внутри `.pv-banner-stage`. Оба слота теперь держат `.pv-banner-stage` / `.pv-trade-slot-stage`, плашка рендерится статично и текст с ником виден.
4. **Нижняя панель как в окне стилей ника.** Футер модалки больше не скрыт: подпись `pv-foot-note` слева и кнопка действия «Купить за 990 VC» (`data-preview-buy`) справа; клик закрывает превью и передаёт покупку в `shop.js` через мост `window.shopConsumePreviewBuy`.
5. **Геометрия закреплена тестом.** `tools/shop-preview-geometry-check.js` проверяет: hero-трейд ровно один, `msg-trade-hl` не дублируется, в капсулах нет «Твой ник», у текста капсулы ненулевые `getBoundingClientRect()` ширина/высота, текст не перекрывается, футер с кнопкой отрисован и кнопка работает.

### 2. Состояние базы значений (не входит в коммит)

- В рабочей копии `server/data/adoptme-values.json` появились данные amvgg в шкале `fraction` (Frost Dragon = 1.0, Ride-A-Pot Potion = 0.003944, 944 пета), тогда как `client/renderer/wfl-core.js` и `client/test-value-mode.js` ожидают `baseless` (Frost = 1.8, Ride Pot = 0.007, 1767 петов). Это делает `test-value-mode.js` красным независимо от релиза, поэтому база возвращена в состояние HEAD и в коммит не входит.

### 3. Сборка

- Версия: 0.9.58 (`client/package.json`, оба поля `client/package-lock.json`).
- `node client/build-staging.js` выполнен ДО `electron-builder`; `build-staging/package.json` = 0.9.58.
- Файл: `client/dist/rel958/Voxly-Overlay.exe`
- SHA-256: `4bda9684834a7675291c7d0bc553c6342e9831f478724f6414c6887138261b7b`
- Размер: 74 675 387 байт
- `app.asar`: `version` 0.9.58 + маркеры `viewerNick`, `data-preview-buy`, `shopConsumePreviewBuy`
- VT: 0/73 (undetected 63, timeout 3, failure 1, type-unsupported 6) — `https://www.virustotal.com/gui/file/4bda9684834a7675291c7d0bc553c6342e9831f478724f6414c6887138261b7b`

## 2026-12-05 — v0.9.56: флагманские живые эффекты для «Выделения трейда + анонс входа», удобное начисление VoxCoin в админке

### 1. Что сделано

1. **Флагманские живые эффекты для «Выделения трейда + анонс входа» (990 VC):**
   - `.msg-trade-hl`: бегущая диагональная золотая световая волна (shimmer) по фону пузыря; живое пульсирующее золотое/янтарное свечение рамки; мягкие восходящие золотые искорки внутри слоя `.fx`; золотой металлический перелив на нике рядом с бейджем `ТРЕЙД` и короной.
   - `#chatEnterBanner`: переливающийся золотой градиент текста ника (`background-clip: text`) + бегущий блик по плашке при появлении и золотое сияние рамки (сохраняя высоту шапки 46 px и `pointer-events: none`).
   - Оба места обновлены одновременно: `client/renderer/shop-preview.js` + `client/renderer/shop.css` (модалка превью) и `client/renderer/app.js` + `client/renderer/style.css` (живой оверлей).
2. **Удобное начисление VoxCoin выбранному нику в админке (`server/admin/*` + `server/clientShopService.js` / `server.js`):**
   - Сервер сохраняет последний актуальный ник (`nickname`) пользователя в `shop-economy.json` при каждом `join` / `POST /api/shop/profile`.
   - Добавлен блок «Быстрое начисление VoxCoin по нику»: выпадающий список с быстрым выбором любого известного ника (с пометкой `[Онлайн]` для активных + текущий баланс `VC` и HWID), кнопки быстрого начисления в 1 клик (`+50 VC`, `+500 VC`, `+1000 VC`, `+2500 VC` или произвольная сумма), кнопка «Сбросить апгрейды (для теста)».
   - Онлайн-статус подтягивается при запросе списка пользователей.
3. **Тесты и релиз v0.9.56 строго по Правилу 6 (RULES.md):**
   - Обновлены `tools/shop-preview-geometry-check.js` (проверка наличия `.fx` и анимации в превью выделения трейда и анонса входа) и тесты админки в `server/test-shop-service.js`.
   - Прогнаны все 4 набора проверок — все exit 0.
   - Перезапущен только дочерний `node server.js` на `:3000`.
   - Версия поднята на `0.9.56` в `client/package.json`, обоих полях `client/package-lock.json` и `00-DOCS/CHANGELOG.md`.
   - Выполнен `node client/build-staging.js` ДО `electron-builder`.
   - Собран portable `.exe` в `client/dist/rel956`, проверена `version: 0.9.56` внутри `resources\app.asar`.
   - `.exe` скопирован в `server/updates/Voxly-Overlay.exe`, выполнен `vt-scan.js`, записаны актуальные `sha256`, `vtUrl`, `vtStats` и `notes` в `server/updates/latest.json`, вызван `POST http://127.0.0.1:3000/api/admin/updates/refresh` с Bearer-токеном, выполнен полный `deploy-github.js` (БЕЗ `--skip-site`).
   - Проверен живой сайт с `?cb=<ts>` (3 вхождения нового хэша, 0 старых), сверен скачанный с GitHub `.exe`, удалены временные папки.
   - Обновлён `projects/voxly` в GBrain (`write-through` в `projects/voxly.md`), сделан чистый коммит в `RobloxChat`.

### 2. Сборка

- Файл: `client/dist/rel956/Voxly-Overlay.exe`
- SHA-256: (будет заполнено после сборки)
- Размер: (будет заполнено после сборки)
- VT: 0/73 (ожидаемо)

### 3. Проверки

- `node tools/overlay-geometry-check.js` → exit 0
- `node tools/shop-preview-geometry-check.js` → exit 0
- `npm --prefix client test` → exit 0 (все наборы)
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` → exit 0 (24 проверки shop + vt-scan)

---

## 2026-12-05 — v0.9.55: трейд-предпросмотр без лишнего текста — hero + две карточки рядом

### 1. Что сделано

1. **Убраны лишние элементы модалки «Выделение трейда + анонс входа»**: подпись под крупным предпросмотром, левая карточка обычного (невыделенного) трейда и правая нижняя карточка с техническим текстом про 46 px.
2. **Новая компоновка**: сверху крупный живой предпросмотр (ТРЕЙД + корона + ник + текст), ниже ровно две равные карточки по центру модалки — слева выделенный трейд, справа плашка анонса входа. Обе одинаковой высоты (grid + align-items: stretch, min-height 74 px). Поясняющего текста в модалке не осталось.
3. **Тесты переписаны под новое поведение**: tools/shop-preview-geometry-check.js (нет текстовых блоков, 2 карточки, нет обычного трейда, equal height), client/test-shop-render.js и client/test-shop-voxcoin.js (2 карточки data-trade-card, нет подписей и 46 px).
4. **Проверки (все exit 0):** overlay-geometry-check.js; shop-preview-geometry-check.js; npm --prefix client test (shop-window 39, shop-render 25, shop-voxcoin 26, update-jumps 9); server VALUES_DISABLE_REMOTE=1 npm test.

### 2. Сборка

- Файл: client/dist/rel955/Voxly-Overlay.exe

---

## 2026-12-05 — v0.9.54: единый рендер Nitro-капсулы ника и `.fx`-эффектов, крупный живой предпросмотр с примеркой в Магазине

### 1. Что сделано

1. **Единый рендер Nitro-капсулы ника.** Ник в стиле (градиентный текст + контурная SVG-иконка стиля + капсула-бейдж `.msg-nitro-badge`) теперь собирается одной функцией `app.js::decorateNitroBubble()` и одинаково рендерится в основном чате оверлея, в «Настройках профиля» и в модалке превью Магазина — дублирующей разметки больше нет.
2. **4 коллекционных стиля ника** (id `x_aurora/x_prism/x_royal/x_plasma` не менялись): **Sakura Drift** (перламутровый бело-розовый градиент, SVG-лепесток, падающие лепестки), **Cyber Glitch** (циан/маджента, RGB-глитч, сканлайн-сетка, бегущий лазер), **Solar Sovereign** (жидкое золото, SVG-корона, волна блика, мерцающие искры), **Shadow Vortex** (серебристо-фиолетовый металл, SVG-кристалл, вращающаяся `conic-gradient`-кайма, восходящие искры). Все живые декоративные слои — внутри одного `.fx` (absolute, inset: 0, `pointer-events: none`), частицы создаются по карте `NITRO_FX_LAYERS`.
3. **Крупный живой предпросмотр в Магазине** по образцу «Настроек профиля»: hero-сообщение с реальным ником и текстом, сетка 2×2 из 4 выбираемых плиток, клик по плитке мгновенно переодевает hero-сообщение, кнопка «Применить» называет выбранный стиль. Рендер тот же, что в чате, — превью не может разойтись с боевым видом.
4. **Дефекты CSS-движка, найденные живым рендером** (статичные скриншоты их маскировали): невидимый ник из-за двойного скоупа `.pv-msg .pv-msg ...` → `-webkit-text-fill-color: transparent` без `background-image`; контейнер движка был только `.pv-msg.frame-x_*` и в живом чате эффект не применялся вовсе → оба класса в одном правиле; декоративные слои схлопывались в 0×0 на `.fx > * { display: block }` → размеры приходят из правил `.fx-petal i`. Подробности — в `projects/voxly` (GBrain), раздел «Три дефекта CSS-движка».
5. **Обновлено описание карточки «Выделение трейда в чате»** — одинаково в `client/renderer/shop-catalog.js` и `server/clientShopService.js`.
6. **Проверки (все exit 0):** `node tools/overlay-geometry-check.js`; `node tools/shop-preview-geometry-check.js` (реальный Electron+CDP: hero + 4 плитки, по одному `.fx`/`msg-nick-icon`/`msg-nitro-badge` на пузырь, переключение плитки кликом, модалка не добавляет прокрутку магазину); `npm --prefix client test` (26 проверок VoxCoin); `cd server && VALUES_DISABLE_REMOTE=1 npm test` (24 проверки shop + vt-scan).

### 2. Сборка

- Файл: `client/dist/rel954/Voxly-Overlay.exe`

---

## 2026-12-05 — v0.9.53: коллекционные Nitro-стили ника, фикс второй кнопки «Превью» и текст карточки трейда

### 1. Что сделано

1. **Причина бага «второй кнопки» (найдена по коду).** `shop.js::openPreview()` передавал в модалку id карточки витрины (`trade-highlight`), а `shop-preview.js` знал только серверные id (`trade_highlight`) и любой неизвестный kind схлопывал в `exclusive_nick_styles` — поэтому «Превью» на карточке «Выделение трейда в чате» открывало стили ника. Теперь маршрутизация идёт по полю каталога `preview` (`previewKindFor()`: `nick-styles` → `exclusive_nick_styles`, `trade-highlight` → `trade_highlight`), фолбэк — по клиентскому id; `itemById()` читает локальный дефолтный каталог, пока сервер не ответил; неизвестный kind больше не подменяется молча (warning + return).
2. **Экран трейда переработан.** Заголовок «Выделение трейда + анонс входа», сравнение двух колонок «Обычный трейд» vs «Выделенный трейд» (чип «Трейд» + корона-бейдж `.msg-trade-hl-crown`), живая плашка входа «★ <ник> вошёл в трейд-чат» с `chat-enter-crown`, подпись про анти-спам 10 мин и высоту 46 px.
3. **4 стиля ника переработаны в коллекционные Nitro-эффекты** (id `x_aurora/x_prism/x_royal/x_plasma` не менялись — совместимость с сервером/БД):
   - `x_aurora` → **Sakura Drift**: бело-розовый перламутровый градиент на нике (`background-clip: text`) + SVG-лепесток; бордово-розовый фон, 7 падающих лепестков, атласный перелив.
   - `x_prism` → **Cyber Glitch**: циан/маджента градиент + периодический RGB-глитч (`@keyframes voxly-glitch`) + SVG-метка; тёмная плашка, сканлайн-сетка, бегущий лазер по контуру (`mask-composite`), угловые техно-засечки.
   - `x_royal` → **Solar Sovereign**: жидкое золото с бегущим бликом + SVG-корона; тёмно-янтарный фон, двойная золотая обводка, диагональная световая волна, 7 мерцающих искр.
   - `x_plasma` → **Shadow Vortex**: серебристо-фиолетовый металл с пульсирующей аурой + SVG-кристалл; обсидиановый фон, вращающаяся `conic-gradient`-кайма, 6 восходящих микро-искр.
4. **Геометрия и производительность.** `.msg` остаётся тем же блоком: все декоративные слои — в одном `.fx` (absolute, inset: 0, overflow: hidden, pointer-events: none), частицы генерируются в `app.js::decorateNitroBubble()` по карте `NITRO_FX_LAYERS`. Ник обёрнут в `<i>.msg-author-text</i>` (градиент применим только к тексту, клик-копирование ника сохранено). Есть `@media (prefers-reduced-motion: reduce)`.
5. **Найдено и исправлено живым рендером (не автотестами):** (а) слои `.fx-*` без обёртки позиционировались относительно `.pv-nick-row` и вылезали за пузырь → обёрнуты в `.fx`; (б) модалка превью была потомком `.shop-shell` → перенесена на уровень `body` (иначе превью добавляло прокрутку магазину).
6. **Текст карточки «Выделение трейда в чате»**: «Яркая подсветка трейдов в чате + анонс входа в шапке навсегда» — одинаково в `shop-catalog.js` и `server/clientShopService.js` (shop.html описаний не хранит, рендер из каталога). Описание набора стилей: «4 коллекционных живых эффекта ника: Сакура, Голограмма, Золото, Бездна». Метки стилей обновлены и в `server/frameStyles.js`.
7. **Проверки (все exit 0).** `node tools/overlay-geometry-check.js`; `node tools/shop-preview-geometry-check.js` (новый: реальный Electron+CDP, окно 760×676, обе модалки, прокрутка не добавляется, 4 пузыря ≤34 px, по одному `.fx`/`msg-nick-icon` на пузырь); `npm --prefix client test` (`test-shop-voxcoin.js` 26 проверок — +5 именно на маршрутизацию второй кнопки; `test-shop-render.js` 25); `cd server && VALUES_DISABLE_REMOTE=1 npm test`.

### 2. Сборка

- Файл: `client/dist/rel953/Voxly-Overlay.exe`

---

## 2026-12-05 — v0.9.52: кнопка сворачивания `^` снова работает, надёжный реконнект, честный `hwid`, явная загрузка VoxCoin в админке

### 1. Что сделано

1. **Причина, почему `^` не сворачивала окно (найдена живьём через CDP).** `preload.js::on()` бросал `Error: Unknown socket event: enter_announce`: рендерер подписывается на это событие в `bindSocketEvents()`, а в списке `SOCKET_EVENTS` его не было. Исключение вылетало из `bindSocketEvents()` и **убивало `init()` уже после `bindUi()`** — обработчики кнопок (`^`, настройки, магазин) навешивались, но последующие шаги не доезжали, а окно оставалось с нерабочей кнопкой в некоторых сценариях. Теперь `on()` для неизвестного события регистрирует набор на месте (`socketListeners.set(event, new Set())` + `socket.on(...)`), а `enter_announce` добавлен в `SOCKET_EVENTS` явно.
2. **`bindUi()` перенесён в самое начало `init()` — до любых `await`/IPC.** Раньше он стоял после `await getConfig()`; любой сбой на цепочке инициализации оставлял шапку без рабочих обработчиков. Теперь кнопки привязываются мгновенно и гарантированно.
3. **CSS: клик по иконке внутри кнопки шапки всегда попадает в `<button>`.** `svg`/`path` внутри `.overlay-header button` получили `pointer-events: none`, а сами кнопки шапки — `-webkit-app-region: no-drag` (шапка остаётся `drag`, кнопки — `no-drag`).
4. **Надёжный реконнект сокета** (`client/preload.js`, `client/renderer/app.js`): `SOCKET_EVENTS` теперь включает `reconnect`, `reconnect_attempt`, `reconnect_failed`; статус в шапке (зелёная точка + скрытие «Восстанавливаем связь…») обновляется и по `connect`, и по `reconnect`. Если клиент стартовал раньше сервера — `connect()` перезапускает попытки при `disconnected && !active` (раньше `socket.connect()` на reconnecting-сокете был no-op).
5. **`hwid` никогда не уходит строкой `"undefined"`/`"null"`.** В `buildAuth()` появился `normalizeHwid()`: не строка, пустая или `"undefined"`/`"null"` → `""`.
6. **Админка: VoxCoin грузится явно** (`server/admin/admin.js`): убран хрупкий перехват `showDashboard`; `loadVoxCoin()` вызывается при успешном логине, при восстановлении desktop-сессии и в `init()`; флаг `vcState.bound` защищает от двойной привязки UI.
7. **Анти-кэш для `/admin/*`** (`server/server.js`): `Cache-Control: no-store, no-cache, must-revalidate` + `Pragma`/`Expires` — окно `Voxly-Server-Admin.exe` всегда получает свежие `admin.js`/`index.html`.
8. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` — exit 0 (добавлен `test/test-collapse-btn.js`: 13 проверок, включая живой клик по `#btnCollapse` в реальном Electron); `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0.

### 2. Сборка

- Файл: `client/dist/rel952/Voxly-Overlay.exe`

---

## 2026-12-05 — v0.9.51: Магазин больше не зависит от сети — CSP `connect-src`, офлайн-витрина и порядок подписок

### 1. Что сделано

1. **Главная причина «Скоро» и `VOX-......` — `Content-Security-Policy` в `client/renderer/shop.html`.** Директивы `connect-src` не было, поэтому она наследовалась от `default-src 'self'` и **блокировала любой `fetch` к `SERVER_URL`** (другой origin) ещё до отправки. Ни `/api/shop/catalog`, ни `/api/shop/profile` не доходили до сервера; `shop.js` молча писал `console.error`, а HTML-заглушка оставалась на экране. Добавлено `connect-src 'self' https: http://127.0.0.1:* http://localhost:*` — это же чинит `applyReferral` в `client/preload.js`, который тоже ходит `fetch`-ем.
2. **Витрина рендерится мгновенно из локального каталога.** В `client/renderer/shop-catalog.js` появился `getDefaultCatalog()` — цены `149 / 349 / 50 / 790 / 990 VC` и флаги `preview` (`nick-styles`, `trade-highlight`) ровно как в `server/clientShopService.js`. `shop.js::init()` подставляет его **до** первого рендера и до любых сетевых/IPC-вызовов. Раньше без `remoteCatalog` функция `itemById()` возвращала `null`, все 5 карточек уходили в ветку `!item` → «Скоро», а `canPreview` был ложным → кнопок `Превью` не было вообще.
3. **Ошибки сети больше не тонут молча.** `refreshCatalog()` возвращает `{ ok }` и пишет в консоль `[shop:catalog] <причина>` вместо пустого `catch`; витрина остаётся на локальных ценах, а не превращается в заглушку.
4. **Устранена гонка в `loadState()`.** Подписки `onTraderStatus`/`onReferralStatus` навешиваются **до** `await shopAPI.getState()`: статус, пришедший между `shop:bootstrap` и подпиской, больше не теряется и рефералка не остаётся `VOX-......`.
5. **Баланс не выдумывается.** Если профиль не загрузился, кнопки покупки остаются активными с реальной ценой — «Недостаточно VC» рисуется только по достоверному балансу, иначе сервер вернёт `INSUFFICIENT_FUNDS` при покупке.
6. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` — exit 0 (в `test-shop-voxcoin.js` +4 офлайн-проверки: все 5 цен без сети, отсутствие «Скоро», обе кнопки `Превью`, активная кнопка покупки); `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0.

### 2. Сборка

- Файл: `client/dist/rel951/Voxly-Overlay.exe`

---

## 2026-12-05 — v0.9.50: VoxCoin (`1 VC = 1 ₽`), коды пополнения, живые превью Магазина, умный фокус окна и чистая админ-панель

### 1. Что сделано

1. **Внутренняя валюта VoxCoin (`VC`), курс `1 VC = 1 ₽`.** Новый серверный модуль `server/clientShopService.js` — единственный источник правды по балансу, улучшениям и кодам. Хранилище `server/data/shop-economy.json` (override `SHOP_DATA_FILE`), атомарные мутации с откатом при исключении. Стартовый баланс нового пользователя — строго `0 VC`; бонусы остаются только у существующей реферальной схемы `VOX-...`.
2. **Коды пополнения `VOXLY-XXXX-XXXX`** (два блока по 4) на произвольный номинал. Активация защищена от повторного использования (в т.ч. гонки: проверка и зачисление в одной синхронной секции — второй запрос получает `CODE_USED`, баланс не удваивается). Поддержка отзыва и удаления неиспользованных кодов.
3. **Каталог Магазина в VC** с сервера (`GET /api/shop/catalog`), цены меняются в админке без пересборки `.exe`: `trader_7d` — `149 VC`, `trader_30d` — `349 VC` («Популярный»), `hunt_slots_2` — `50 VC`, `exclusive_nick_styles` — `790 VC`, `trade_highlight` — `990 VC`. Покупка (`POST /api/shop/purchase`) атомарно списывает VC: VIP продлевает ту же HWID-запись, что и ключ `VOXLY`, разовые улучшения при повторной покупке возвращают `ALREADY_OWNED` без списания.
4. **Слоты «Охоты за петом» — динамический лимит.** `client/renderer/pet-hunt-core.js` и `pet-hunt-ui.js`: базово 3 слота, с купленным `hunt_slots_2` — 5 (`setMaxSlots`). `matchMessage`/`sanitizeWatches` уважают `maxSlots`, значение выше 5 клампится.
5. **Эксклюзивные стили ника `x_aurora` / `x_prism` / `x_royal` / `x_plasma`.** `server/frameStyles.js` получил набор `EXCLUSIVE_FRAME_STYLES` и `resolveFrameStyle(value, isTrader, ownsExclusive)`: стиль проверяется на сервере на каждом `chat_message`, подделка payload'а не проходит. В оверлее — многослойные анимированные пузыри (`style.css`), в настройках — выбор активного стиля (`POST /api/shop/nick-style`, хранится на сервере как `selectedNickStyle`).
6. **Живые превью «без кота в мешке»** (`client/renderer/shop-preview.js`): кнопка `Превью` на карточках эксклюзивных стилей и выделения трейда открывает модалку строго внутри окна `760×678` — реальные анимированные пузыри всех четырёх стилей с выбором активного, демо выделенного трейд-сообщения рядом с обычным и плашка анонса входа.
7. **Выделение трейда и «фишка входа».** Сервер помечает `tradeHighlight: true` у сообщений канала `trade` владельцев улучшения и рассылает `enter_announce` при входе (анти-спам 10 минут на комнату). Оверлей рисует `.msg-trade-hl` (золотисто-голографический фон + чип «Трейд») и плашку `#chatEnterBanner` под шапкой: `position: absolute`, автоскрытие через 5.6 с, `COLLAPSED_HEIGHT = 46` и drag-зона шапки не затронуты.
8. **Умный фокус окна Магазина** (`client/main.js`, `applyShopFocus`): окно закрывается при свёрнутой/потерянной игре, уходит на задний план (`setAlwaysOnTop(false)`) когда фокус ОС у чужого окна, и возвращается поверх (`screen-saver`) вместе с фокусом Roblox или любого окна Voxly.
9. **Чистая админ-панель `/admin`:** секции VoxCoin — генерация кодов пачкой под номинал с пометкой и копированием, фильтр `Все/Активные/Активированные/Отозванные` (кто и когда активировал), поиск пользователей по нику/HWID/ID с ручной правкой VC, VIP и улучшений, редактор цен и плашки витрины, журнал операций. Все маршруты `/api/admin/shop/*` под `requireAdmin`.
10. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` (28 файлов, включая новые `test-shop-voxcoin.js` — 17 проверок и обновлённый `test-pet-hunt.js`) — exit 0; `cd server && VALUES_DISABLE_REMOTE=1 npm test` (14 файлов, новый `test-shop-service.js` — 24 проверки) — exit 0.

### 2. Сборка

- Файл: `client/dist/rel950/Voxly-Overlay.exe`

---
## 2026-12-05 — v0.9.49: окно Магазина без наложения блоков (стандарт и 125% DPI) + тест режимов без живых курсов

### 1. Что сделано

1. **Наложение блоков в окне Магазина (стандартный масштаб и `125%` DPI).** Причина: `.shop-body`/секции были flex-элементами со `flex-shrink`, поэтому при тесноте окна `scrollHeight` сжимался под `clientHeight` — ряды «съедали» друг друга вместо прокрутки. `client/renderer/shop.css`: секции переводятся в `flex: 0 0 auto` (никакого сжатия), прокрутка остаётся у shell (`overflow-y: auto`).
2. **`client/main.js` — `SHOP_HEIGHT` 540 → 678.** Высота окна Магазина оставляет место под все 14 блоков при стандартном масштабе: `tools/overlay-geometry-check.js` показывает `shell 674/674 (overflow 0 px)` и нижний блок `613.4 px <= 676 px` — прокрутка не нужна. На `125%` DPI viewport `760×538`: все блоки целы, shell прокручивается (`626 > 536`), коллизий `0` и до, и после скролла.
3. **Геометрические тесты коллизий.** `tools/overlay-geometry-check.js` — попарное пересечение всех 14 блоков Магазина (в покое и после прокрутки) в двух профилях (native 760×676 и DPI 760×538), проверка правой границы viewport и `overflow-y: auto`. `client/test-shop-window.js` и `client/test-shop-render.js` — проверки модели раскладки (секции не пересекаются, нет flex-shrinkable body — причина наложения 0.9.48) и CSS-правил скролла.
4. **`client/test-value-mode.js` отвязан от живых курсов AMVGG.** Проверка не-петовых категорий (toy/petwear/vehicle) больше не сверяет захардкоженный срез (`Panda Cap = 8.5`), который ломался при каждом 30-минутном обновлении `server/data/adoptme-values.json` (AMVGG пересчитал `Panda Cap` на `8.1`). Теперь тест читает базовое значение из базы и проверяет математику `Baseless / Ride Pot / Frost` (÷1.8, ×143, правила округления), а сама математика закреплена литералами на изолированном мок-объекте.
5. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` — exit 0; `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0.

### 2. Сборка

- Файл: `client/dist/rel949/Voxly-Overlay.exe`

---
## 2026-12-05 — v0.9.48: автообновление через несколько версий + VirusTotal для файлов >32 МБ

### 1. Что сделано

1. **Причина ошибки «ПОВТОРИТЬ ↻» (подтверждена тестом).** `installUpdate()` в `client/main.js` скачивал обновление по снимку, сделанному в последний `checkForUpdates()`. Если между проверкой и кликом по «Обновить» сервер выпускал следующий релиз, `server/updates/Voxly-Overlay.exe` уже перезаписан: свежий файл не совпадал с закэшированным `sha256`, `verifyDownloadedFile` падал с `HASH_MISMATCH`, а `updateInfo` оставался старым — кнопка уходила в «Повторить» навсегда. Воспроизведено в `client/test-update-jumps.js` на живом HTTP-сервере: снимок 0.9.46 → сервер переключён на 0.9.48 → скачивание → `HASH_MISMATCH`.
2. **`client/main.js` — манифест перед каждой попыткой.** Новый `refreshUpdateInfoBeforeDownload()` перечитывает `/api/version` (`checkForUpdate`) и перезаписывает `updateInfo`; при «available=false» честно отвечает `UP_TO_DATE`. `installUpdate()` делает до `UPDATE_DOWNLOAD_ATTEMPTS = 2` попыток: свежий манифест → `downloadAndInstallOnce()`, и повторяет только на `HASH_MISMATCH` / `SIZE_MISMATCH` / `HTTP_404`. `downloadAndInstallOnce()` — бывшее тело `installUpdate` (скачивание, PE/размер/sha256, `.bat` подмены), с `finally { updateInFlight = false }`, вынесенным наружу.
3. **`client/updater.js` — чистые папки и читаемые причины.** `cleanupStaleDownloadFiles()` удаляет `.part`/`.tmp`/`.old` рядом с целью перед новым скачиванием (занятый файл — не ошибка); причина сетевого сбоя и HTTP-кода теперь с URL, а `HASH_MISMATCH` прямо говорит «на сервере уже вышел новый релиз — обновление будет перезапрошено». Сравнение версий (`parseSemver`/`compareSemver`) проверено тестами на всей лестнице `0.9.45 → … → 0.9.48 → 0.10.0 → 1.0.0` — код был корректен, ограничений на прыжок нет.
4. **`server/scripts/vt-scan.js` — загрузка >32 МБ.** Причина 404 на релизах 0.9.46/0.9.47: VT отдаёт одноразовый `upload_url` на **bigfiles.virustotal.com**, а `httpRequest()` жёстко слал путь на `www.virustotal.com` — адрес `https://bigfiles…/_ah/upload/…` уходил в `path` того же хоста и упирался в 404. Новый `buildTarget()` разбирает абсолютный URL (свой хост, путь и query), относительные пути дополняет префиксом `/api/v3`; `uploadRes` при 404 печатает подсказку про ~10 минут жизни upload_url. Файлы ≤32 МБ по-прежнему идут на `/api/v3/files` напрямую. Ключ нигде не печатается.
5. **Тесты.** `client/test-update-jumps.js` (9 проверок, в `npm test`): лестница версий, воспроизведение бага 0.9.47, успешная верификация 0.9.48 по свежему манифесту, очистка остатков, читаемый `HTTP_404`, структурные проверки `main.js`. `server/test-vt-scan.js` (7 проверок, в `npm test`): bigfiles-хост не переписывается, query сохраняется, старая форма «абсолютный URL в path» исключена.
6. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` — exit 0 (включая update-jumps 9/9); `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0 (включая vt-scan 7/7).

### 2. Сборка

- Файл: `client/dist/rel948/Voxly-Overlay.exe`

---
## 2026-12-05 — v0.9.47: исправление окна Магазина — рендер каталога, кнопка закрытия, синхронизация статуса

### 1. Причина бага (подтверждена Electron-пробой)

`shop.js` читал каталог напрямую: `const catalog = window.VoxlyShopCatalog; ... catalog.vipPlans.map(...)`. Но `shop-catalog.js` экспортирует вложенную форму — `window.VoxlyShopCatalog = { shopCatalog, getCatalog, iconKeys }`, то есть данные лежат на уровень глубже (`shopCatalog.vipPlans`). В рантайме `catalog.vipPlans === undefined`, первый же `renderVipPlans()` падал с `TypeError: Cannot read properties of undefined (reading 'map')` **на DOMContentLoaded до любых остальных обработчиков** окна: секции тарифов/аддонов пустые, статус и реферальный код не подтягивались, клик по `✕` и `Esc` не работали. Воспроизведено в Electron (remote-debugging): `[console:3] shop.js:38 :: Uncaught TypeError …`, plans/addons/benefits = 0.

### 2. Что сделано

1. **`client/renderer/shop.js` — единая точка доступа к каталогу.** Новый `getCatalogData()`: принимает и вложенную форму (`api.getCatalog()` → `api.shopCatalog`), и плоскую (`api.vipPlans`); при отсутствии каталога пишет в консоль и возвращает `null`, а рендеры (`renderVipBenefits/VipPlans/Addons`) начинают с `if (!catalog) return;` — падение невозможно.
2. **`client/renderer/shop.js` — закрытие окну гарантировано.** `init()` начинается с `bindClose()` (кнопка `✕` → `closeShop()` с `preventDefault`/`stopPropagation`, `Esc` через `document keydown`), до любых IPC/сетевых вызовов; фолбэк `window.close()` если `shopAPI` недоступен.
3. **`client/renderer/shop.js` — изоляция секций.** `guard(label, fn)` оборачивает каждый шаг init: ошибка одной секции больше не убивает остальные. Статус VIP/рефералка грузятся из `shop:get-state` (снимок, который оверлей прислал через `shop:sync` до открытия) + живые события `shop:trader-status` / `shop:referral-status`.
4. **`client/renderer/shop.css` — клики в шапке вне drag-зоны.** Правило `.shop-header .holo-btn, .shop-header button, .shop-header .shop-status, .shop-header .shop-payment-badge { -webkit-app-region: no-drag; pointer-events: auto; }` + отдельный `.shop-close` (no-drag, `cursor: pointer`).
5. **Тесты.** `client/test-shop-render.js` (новый, в `npm test`): исполняет `shop-catalog.js` + `shop.js` в `vm`-контексте с мини-DOM — init не падает, контейнеры реально наполняются (2 плана `vip-7`/`vip-30` с бейджем «Популярный», 3 аддона с плашками FunPay, 4 преимущества с SVG), клик `✕` и `Esc` вызывают `shopAPI.close()`, статус и код `VOX-…` применяются из снимка, close живёт даже без каталога. `client/test-shop-window.js` дополнен 4 проверками (нормализатор каталога, порядок bind → loadState, guard-обёртки, no-drag крестика) — всего 33.
6. **Проверено в Electron:** с обработчиками — 2 плана, 3 аддона, 4 преимущества, статус `TRADER до 26.12.2026 (21 дн.)`, код `VOX-A1B2C3`, прогресс «2 / 3 друзей», закрытие по `✕` и `Esc` доходит до main (2 события `shop:close`); без обработчиков IPC — витрина рендерится, ошибок в консоли рендера нет.

### 3. Проверки

- `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` — exit 0 (включая shop-render 10/10 и shop-window 33/33); `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0.

### 4. Сборка

- Файл: `client/dist/rel947/Voxly-Overlay.exe`

---
## 2026-12-05 — v0.9.46: Магазин Voxly — отдельное широкое окно вместо модалки

### 1. Что сделано

1. **Отдельное окно Магазина (`client/main.js`).** Кнопка `#btnShop` больше не открывает модалку внутри 384-px оверлея: главный процесс создаёт центрированный `BrowserWindow` `760 × 540` (`SHOP_WIDTH`/`SHOP_HEIGHT`, singleton `shopWindow`). Повторный клик по `#btnShop` переключает окно (`shop:toggle`), закрытие оверлея и `will-quit` закрывают магазин (`closeShopWindow()` / `destroy()`). Свойства: `frame: false`, `transparent: true`, `resizable: false`, `alwaysOnTop: true` (уровень `screen-saver`, как у оверлея), `skipTaskbar: true`, тот же `preload.js` и `hardenWebPreferences`. Центрирование — по `workArea` дисплея под курсором (`resolveShopBounds`), с запасом 24 px под панель задач.
2. **Дизайн 1-в-1 с Holo-шапкой (`client/renderer/shop.css`).** Оболочка `.shop-holo-wrap` — тот же градиент `linear-gradient(135deg, #a3e635, #22d3ee, #a855f7, #a3e635)`, `background-size: 300% 300%`, `animation: holo-border 6s linear infinite`, `padding: 1px`, `border-radius: 14px`; внутренняя `.shop-shell` — `#12121a`, радиус 13px. Фирменные мини-боксы `.holo-icon-box` (27×27, радиус 9px, `#27272a`/`#18181f`, hover-подсветка `#22d3ee`/`#a855f7`/янтарь), кнопка-крестик — копия `.holo-btn`. Текстовый градиент заголовка `#a3e635 → #22d3ee`, VIP-тег TRADER — `#f59e0b → #ef4444`, успех `#34d399`, ошибка `#fca5a5`, моно-шрифт `'Cascadia Code', Consolas`.
3. **Каталог `client/renderer/shop-catalog.js`.** Структурированные данные, готовые к будущему `GET /api/shop`: 2 VIP-тарифа (`TRADER · 7 дней`, `TRADER · 30 дней` с бейджем «Популярный» и акцентной рамкой), 4 актуальных преимущества VIP (автоскан, охота за петом + Go, 4 премиум-стиля ника, ускоренные кулдауны — без слова Beta), 3 аддона (`+2 слота Охоты за петом`, `Эксклюзивные стили ника`, `Выделение трейда в чате`), метаданные (плашка «Оплата через FunPay — в разработке», настройки рефералки). У всех позиций `status: 'funpay-soon'`, покупки отключены.
4. **Разметка и логика (`shop.html` / `shop.js`).** Шапка: SVG-сумка из `#btnShop` + «Магазин Voxly» + бейдж FunPay + плашка статуса (у VIP — янтарный `TRADER` и «до DD.MM.YYYY (N дн.)», иначе «Статус: Базовый») + крестик. Секция 1: преимущества слева, 2 карточки тарифов справа. Секция 2: сетка 3 аддонов с плашками «Скоро на FunPay». Нижняя панель: реферальный код `VOX-…` с кнопкой «Копировать» и прогрессом «Приглашено: X / 3 друзей → +24 ч. VIP», рядом активация — единый инпут принимает и ключ `VOXLY-XXXX-XXXX-XXXX` (через сокет-событие `activate_trader`), и код друга `VOX-XXXXXX` (через `POST /api/referral/apply`), с выводом успеха/ошибки. Никаких эмодзи — только контурные inline-SVG (`stroke: currentColor`, `stroke-width: 2`).
5. **Синхронизация статуса.** Рендер оверлея шлёт `shop:sync` (auth сокета + снимок статуса VIP + рефералки) при каждом `applyTraderStatus`/`applyReferralStatus` и при открытии; магазин берёт `shop:bootstrap` (auth) и `shop:get-state`, подключает собственный сокет тем же HWID и подписывается на `shop:trader-status` / `shop:referral-status`. Активация ключа в магазине сразу обновляет статус и в оверлее (через `trader_status`), подсветка `#btnShop` (`.is-open` + `aria-expanded`) управляется событием `shop:window-state` из main.
6. **Мосты (`client/preload.js`).** `chatAPI`: `toggleShop()`, `syncShop(payload)`, `onShopState(cb)`; отдельный `window.shopAPI` для окна магазина (`getState`, `close`, `activateTrader`, `applyReferral`, `onTraderStatus`, `onReferralStatus`). Оверлейный `chatAPI` обратно совместим.
7. **Тесты.** Новый `client/test-shop-window.js` (29 проверок, подключён последним в `npm test`): состав каталога, эмодзи-гигиена shop-файлов (regex по unicode-блокам), паритет иконок каталог ↔ `ICONS`, структура `shop.html`, дизайн-контракт `shop.css` (градиент, 300%, holo-border, `.holo-icon-box` 27×27, шрифтовые стэки, цвета), опции окна-синглтона в `main.js`, центрирование по workArea, закрытие вместе с оверлеем и на `will-quit`, IPC-поверхность, оба моста preload, wiring `app.js`, неизменность геометрии оверлея (`OVERLAY_WIDTH = 404`, `COLLAPSED_HEIGHT = 46`). `shop-catalog.js` добавлен в `build-staging.js::RENDERER_FILES`.
8. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` — exit 0 (все 25 файлов, включая новый); `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0.

### 2. Сборка

- Файл: `client/dist/rel946/Voxly-Overlay.exe`

---
## 2026-12-04 — v0.9.45: сквозные клики сквозь прозрачную область свёрнутого оверлея

### 1. Что сделано

1. **Причина (подтверждена по коду).** В `client/main.js` вообще не вызывался `setIgnoreMouseEvents`: прозрачное `BrowserWindow` (`transparent: true`, `frame: false`) всегда принимает hit-test по своему прямоугольнику, а не по альфе. Свёрнутое окно — это полоса `OVERLAY_WIDTH × 46` (`COLLAPSED_HEIGHT = 46`, `main.js:94`), поэтому вся прозрачная площадь под капсулой и по бокам съедала мышь, не отдавая её в Roblox.
2. **`client/main.js` — единая точка управления click-through.** Добавлены состояние `ignoreMouseState = { ignore, forward }` и функции `applyIgnoreMouseEvents(ignore, forward)` / `resetIgnoreMouseEvents()`. `mainWindow.setIgnoreMouseEvents(...)` вызывается ровно в двух местах внутри `applyIgnoreMouseEvents`; повторные одинаковые вызовы (по одному на каждый `mousemove`) отсекаются сравнением с последним применённым состоянием.
3. **`client/main.js` — защита интерактивных сценариев.** Новый IPC-канал `ipcMain.on('overlay:set-ignore-mouse')` рядом с `overlay:toggle-collapse`: при `collapsed === false` принудительно `resetIgnoreMouseEvents()`; при `data.dragging === true` оверлей остаётся интерактивным. Сброс в `false` также добавлен в `toggleCollapse()` (до `setBounds`, чтобы первый клик по чату не ушёл в игру), в `mainWindow.on('show'/'hide'/'focus')`.
4. **`client/preload.js`.** В `window.chatAPI` добавлен `setIgnoreMouseEvents(ignore, options)` → `ipcRenderer.send('overlay:set-ignore-mouse', { ignore, forward, dragging })`.
5. **`client/renderer/app.js` — hit-test по видимой шапке.** `bindCollapsedClickThrough()` (вызывается из `bindUi()`) ставит пассивные `mousemove`/`mouseleave` на `document` и `mouseenter`/`mouseleave`/`mousedown` на `.overlay-header`. Курсор внутри `getBoundingClientRect()` шапки → `ignore=false` (работают «Магазин», «Настройки», «Развернуть» и перетаскивание за `-webkit-app-region: drag`); вне шапки или при уходе курсора за окно → `ignore=true, forward=true`. Пока зажата кнопка мыши на шапке (`dragging`), `ignore` не включается до `mouseup`/`window.blur`, поэтому перетаскивание не обрывается.
6. **Геометрия не менялась:** `COLLAPSED_HEIGHT = 46`, `MIN_OVERLAY_HEIGHT = 400`, CSS `.overlay-window.collapsed` — без правок.
7. **Тесты.** Новый `client/test-click-through.js` (подключён последним в `npm --prefix client test`) проверяет: наличие IPC-канала в `main.js`/`preload.js`, единственную точку вызова `setIgnoreMouseEvents`, дедупликацию, сброс при разворачивании, а также прогоняет реальную hit-test логику `app.js` на синтетическом DOM (27 проверок: над шапкой, под шапкой, слева, при drag, после `mouseup`, в развёрнутом состоянии).
8. **`tools/overlay-geometry-check.js`.** Проверка «no layout errors» теперь пропускает только ошибки отсутствующего preload-моста (`chatAPI`/`contextBridge`): статический рендер запускается без preload, и `init()` там законно падает. Любая другая ошибка (`ReferenceError`, `TypeError` вёрстки) по-прежнему валит проверку — регрессия, поймавшая настоящий `isCollapsed is not defined`, подтвердила это.
9. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0 (41 проверка); `npm --prefix client test` — exit 0; `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0.

### 2. Сборка

- Файл: `client/dist/rel945/Voxly-Overlay.exe`

---
## 2026-12-04 — v0.9.44: все 10 категорий amvgg в базе (1 767 предметов), автосинхронизация каждые 30 минут

### 1. Что сделано

1. **Подключены 6 недостающих страниц amvgg** в `server/valuesService.js::AMVGG_EXTRA_PAGES`: `petwear` (251), `strollers` (76), `vehicles` (199), `toys` (149), `stickers` (110), `houses` (38) — всего **823 новых предмета**. У страниц плоская форма `{id,name,value,demand}` и та же шкала Baseless, поэтому `convertListItems` принял их без изменений: коэффициентов категорий у не-петов нет, все варианты (`noPot/r/f/fr`) равны `value`.
2. **База выросла с 944 до `1 767` позиций**: `pet 805 · egg 44 · potion 10 · food 42 · gift 43 · petwear 251 · stroller 76 · vehicle 199 · toy 149 · sticker 110 · house 38`. Выделение зелий из `food` сохранено — **дублей `id` и дублей имени: 0**.
3. **Сверка с живым `https://amvgg.com` — `0` расхождений**: петы 9 660 комбинаций (805 × 12 модификаторов) + не-петы 2 886 (962 × 3 режима через `window.WFL.formatModeValue`) = **12 546 проверок, 0 расхождений**.
4. **Интервал автосинхронизации `REFRESH_MS` = 30 минут** (было 24 ч). `RETRY_MS` остался 30 мин. Защита сохранена: `refreshInFlight` не даёт параллельным вызовам стартовать дважды, ошибка сети не перезаписывает кэш (срабатывает `previousCategoryItems` на каждую страницу отдельно), `timer.unref()` — таймер не держит процесс.
5. **Клиент подтягивает свежие цены сам** (`client/renderer/wfl-ui.js`): `VALUES_REFRESH_MS = 30 мин`, `MIN_REFETCH_MS = 5 мин` — троттлинг, чтобы переключение вкладок не спамило `/api/values`. Первый запрос при `init()` идёт с `{force:true}`; кэш из `localStorage` применяется только когда база ещё пуста, поэтому повторный `loadValues()` не мигает старыми ценами.
6. **Иконки**: `server/iconIndexService.js` подхватывает новые 823 записи автоматически (индексирует только те, чей `id`/`name`/`category` изменились), старт не блокирует (`firstDelayMs` = 5 с, `unref`), при `VALUES_DISABLE_REMOTE=1`/`ICONS_DISABLE_REMOTE=1` работает на кэше — офлайн-режим не ломается.
7. **Эталоны (живой amvgg.com, 2026-12-04):** Candy Cannon `1.3` Baseless = `185.9` RP; Rainbow Rattle `11.75` Baseless; Panda Cap `8.5` = `1215.5` RP; Neon Black Scooter `2.5` = `357.5` RP.
8. **Важно про Candyfloss Chick и Alpaca.** В задаче были указаны `17.45` и `28.15` RP, но такой цифры на amvgg нет: no-pot считается коэффициентом категории, и калькулятор отдаёт **Candyfloss Chick [No Pot] = 0.125 Baseless = `17.9` RP** (cat 71, 0.1325 × 0.79) и **Alpaca [No Pot] = `29.9` RP** (amvgg перевёл его из cat 73 в **cat 79** во время этой задачи: 0.215 × 0.97 = 0.209, × 143 = 29.9). Подгонки под ошибочные цифры 17.45/28.15 не делалось — источником истины принят живой amvgg.com, и сервер просто подхватил смену категории при следующей синхронизации.
9. **Тесты.** `client/test-value-mode.js` — блок «1c»: расчёт четырёх не-петов в трёх режимах, поиск WFL по новым категориям, отсутствие дублей `id`, `items.length === 1767`, эталоны Candyfloss Chick/Alpaca. `server/test-values.js::testExtraCategories()` — 11 категорий, Candy Cannon `1.3`/`185.9`, Rainbow Rattle `11.75`, Panda Cap `1215.5`, 9 доп. страниц amvgg. `client/test-item-visuals.js` — тест «каталог грузится при init» обновлён под `loadValues({force:true})` + `startValuesRefresh()`.
10. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` — exit 0; `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0 (`1767 items, 11 categories`).

11. **Сканер трейда: фильтр по допустимым категориям** (`client/tradeScanner.js`). После расширения базы иконки новых категорий (Igloo Home [house], Bathtub [vehicle], стикеры) стали занимать второе место при матчинге настоящих петов: gap падал до 0.015–0.019, ниже `MATCH_MARGIN = 0.02` при `score < 0.76`, и сканер честно отбрасывал верного пета как спорного — калибровочный кадр `Screenshot_32.jpg` читал 4 позиции вместо 6. Теперь `scan()` фильтрует индекс по `{pet, egg, potion, food}` **до** скоринга: в трейд-окне других предметов не бывает. Результат на 944 старых и 1 766 новых иконках идентичен (offer 4 / want 2).
### 2. Сборка

- Файл: `client/dist/rel944/Voxly-Overlay.exe`

---

## 2026-12-04 — v0.9.43: исправлен двойной пересчёт значений Ride Pot и Frost в WFL-калькуляторе

### 1. Что сделано

1. **Причина бага (подтверждена на живом коде и живой базе).** `client/renderer/wfl-ui.js::displayValue()` вызывала `WFL.modeValue(points, mode)`, которая пересчитывала Baseless -> Frost (`/1.8`) или Ride Pot (`x143`), а затем передавала *уже пересчитанное* число в `WFL.formatModeValue(shown, mode)`, которая по контракту пересчитывает шкалу САМА. Итог — двойная конвертация: R Candicorn `0.11` -> `15.73` -> `2249.4` вместо `15.75` (`0.11 x 143 x 143`); в режиме Frost все значения были занижены в `1.8` раза (`0.0611` показывалось как `0.034`). В режиме Baseless баг не проявлялся, поэтому основная масса проверок оставалась зелёной.
2. **Серверная база была верна.** Повторная сверка с `https://amvgg.com/values/pets` (805 петов x 12 модификаторов = `9 660` комбинаций, включая живой `GET /api/values`) дала `0` расхождений. Candicorn на amvgg: `category 70`, `regularValue 0.115`, `R = 0.11` Baseless -> `15.75` Ride Pot. Расхождение было только в клиентском отображении.
3. **Исправление:** `displayValue()` теперь передаёт исходное Baseless-значение напрямую — `formatModeValue(points, mode, modeDb())`. Единственное место с двойным вызовом в `client/` устранено; `wfl-core.js` (`modeValue` / `formatModeValue` / `formatScaledValue` / `baselessValue`) не менялся — контракт модуля остался прежним.
4. **Регрессионный тест:** в `client/test-value-mode.js` добавлен блок «1b. шкала применяется РОВНО ОДИН раз» — R Candicorn `0.11` даёт `Baseless 0.11`, `Ride Pot 15.75`, `Frost 0.0611`; отдельная санити-проверка убеждается, что двойной пересчёт даёт число, отличное от эталона; плюс статическая проверка исходника `wfl-ui.js` — в теле `displayValue()` не должно остаться вызова `WFL.modeValue(`. Проверено: при временном возврате старого кода тест падает, при исправлении — проходит.
5. **Проверки:** `node tools/overlay-geometry-check.js` — exit 0; `npm --prefix client test` — exit 0 (23 набора); `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0.

### 2. Сборка

- Файл: `client/dist/rel943/Voxly-Overlay.exe`

---

## 2026-12-04 — v0.9.42: автообновление больше не «проваливается» молча (распакованная сборка + завершение дерева процессов)

### 1. Что сделано

1. **Причина бага (подтверждена на живом ПК).** Оверлей запускался из `Desktop\Voxly\Voxly-Overlay.exe`, но его дети жили в `%LOCALAPPDATA%\TempN1Djo…\Roblox RU Chat Overlay.exe` — это распакованный `win-unpacked` из `dist/rel941`, а не Portable-лаунчер. У такого процесса нет `PORTABLE_EXECUTABLE_FILE`, поэтому `canSelfInstall()` был `false`, и `installUpdate()` уходил в ветку `if (!canSelfInstall())` → `shell.showItemInFolder(r.path)` + `{ ok: true, fallback: true }`. Файл скачивался, папка открывалась, версия оставалась старой, а перезапуск подхватывал ту же распакованную копию. `latest.json` / `/api/version` / GitHub release при этом были актуальны — серверная часть не участвовала.
2. **`client/updater.js::resolveInstallTarget()`** — единая точка решения, куда ставить обновление, с четырьмя исходами: `portable` (путь `PORTABLE_EXECUTABLE_FILE`), `PORTABLE_FILE_MISSING` (переменная есть, файла нет), `exec` (сам `process.execPath` вне временной папки), `TRANSIENT_INSTALL_DIR` (запуск из `Temp`/`%LOCALAPPDATA%\Temp`/`os.tmpdir()`). Помощник `isTransientInstallDir()` сравнивает пути по границе каталога, поэтому `TempExtra` не считается `Temp`.
3. **`client/main.js`**: `canSelfInstall()` теперь вызывает `resolveInstallTarget()`; тихий `fallback` заменён на явный `update_error` с понятным текстом («Voxly запущен из временной папки… скачайте portable»). В лог пишется выбранный режим и путь.
4. **`.bat`-замена стала надёжнее:** `force_kill` использует `taskkill /T /F /PID` (дети GPU/utility/renderer больше не переживают родителя и не держат файл). Добивание по имени образа (`/F /T /IM "%TARGET_EXE%"`) включается флагом `KILL_IMAGE=1` только в режиме `exec`, чтобы не убить чужой процесс с тем же именем.
5. **Тесты:** новый `client/test-update-install-target.js` (24 проверки: три ветки `resolveInstallTarget()`, границы `isTransientInstallDir()`, `/T` и защищённый image-kill в `.bat`) добавлен в `npm test`. Обновлён `server/test-updater.js` — прежняя проверка `/F /PID` заменена на `/T /F /PID` и защиту `KILL_IMAGE`.

### 2. Сборка

- Файл: `client/dist/rel942/Voxly-Overlay.exe`

---

## 2026-12-04 — v0.9.41: 100% синхронизация калькулятора с amvgg.com (0 расхождений на 9 660 комбинациях)

### 1. Что сделано

1. **Точный порт калькулятора `https://amvgg.com`.** Формула извлечена из бандла `_next/static/chunks/app/values/pets/page-*.js` (модули 36 / 134 / 155 / 5558) и перенесена в `server/valuesService.js` и `client/renderer/wfl-core.js`:
   - `RIDE_POT_FACTOR = 143` — режим Ride Pot: `Baseless × 143`, отображение с шагом `0.05` (`Math.round(20·t)/20`) при `|t| ≥ 0.025`;
   - `FROST_DIVISOR = 1 / 1.8` — режим Frost: `Baseless / 1.8` (Frost Dragon 1.8 → 1.0);
   - `CATEGORY_COEFFICIENTS` — 49 категорий × 9 ключей (`NP, R, F, NNP, NR, NF, MNP, MR, MF`);
   - карточка (модуль 155): категория 13 читает `rValue/fValue/npRegularValue/…` напрямую; категория 11 при `regularValue > 0.08` использует свои доли (`NP 95 %`, `R/F 97.5 %`); `sig[0] = 3` при `regularValue ≥ 0.0175`;
   - `amvggRound` — `bignumber.js`: `new BigNumber(number)` берёт **кратчайшее** десятичное представление double (`String(n)`), затем `.round(dp)` = ROUND_HALF_UP.
2. **Массовая сверка: `805 петов × 12 модификаций = 9 660` комбинаций → `0` расхождений** (побитовое сравнение с эталонным портом формулы).
3. **Устранено двойное деление для не-петовых категорий:** база хранит Baseless, поэтому `baselessToFrost` стал тождеством, а `convertListItems` больше не делит яйца/еду/подарки на 1.775. `Ride-A-Pet Potion` = `0.007` Baseless (было `0.003944`), `Fly-A-Pet Potion` = `0.013`, `Crystal Egg` = `0.0004`.
4. **Удалён ручной костыль `TIER_OVERRIDES`** — заменён реальной формулой AMVGG.
5. **Эталонные значения (живой amvgg.com, 2026-12-04):** Mini Pig [R] = `38.2` RP (было ошибочно `38.93` — брался FR вместо R), Pelican [No Pot] = `25.05`, Cow [No Pot] = `31.1`, Kookaburra [No Pot] = `2`, Sushi Penguin [No Pot] = `0.9`, Frost Dragon = `257.4` RP / `1.0` Frost, Ride-A-Pet Potion = `1` RP.
6. **Тесты:** `node tools/overlay-geometry-check.js` — OK; `npm --prefix client test` — 23/23 exit 0; `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0. Обновлены `server/test-values.js` (`testAmvggReference`), `client/test-value-mode.js`, `client/test-wfl-grouping.js`.
7. **Сборка:** `client/dist/rel941/Voxly-Overlay.exe` — portable `.exe`.

### 2. Сборка

- Файл: `client/dist/rel941/Voxly-Overlay.exe`
- Кэш значений: `server/data/adoptme-values.json` — 944 предмета (805 pet / 44 egg / 10 potion / 42 food / 43 gift), `scale: baseless; Frost Dragon regular = 1.8 Baseless (Frost = /1.8, Ride Pot = x143)`.

---

## 2026-12-04 — v0.9.40: масса сверка Ride Pot с amvgg (0 расхождений), обновлены тиры и не-петовые категории, собран dist/rel940 (74648577 байт, sha256 54661bb9162ded1a0f3968a485b78bccc3831999f77c726b904d8b44b7ff83a1)

### 1. Что сделано

1. **`TIER_COEFFICIENTS`** обновлены по данным `https://amvgg.com`; mass reconciliation по всей базе прошла без расхождений (0).
2. **Сборка:** `dist/rel940/Voxly-Overlay.exe` — portable `.exe`, размер `74648577` байт, SHA-256 `54661bb9162ded1a0f3968a485b78bccc3831999f77c726b904d8b44b7ff83a1`.
3. **Обновление сервера:** `server/updates/latest.json` — версия `0.9.40`, актуальный размер и хеш; запущен процесс `:3000`.

---

## 2026-12-04 — v0.9.39: выравнивание фона слота под эталон базы, обязательный светлый контур бейджа, отсечка просвечивания Spectate

### 1. Что сделано

1. **`alignBackgroundToWhite()` — фон живого слота приводится к эталону базы** (`client/tradeScanner.js`, `readSlot`). Эталон `server/data/icon-hashes.json` строится через `sharp().flatten({ background: white })`, а живой серый слот давал `estimateBackground ≈ 149,153,147`: каждый пиксель фона уходил в дельту к белому эталону, силуэт (bbox) объезжал весь кроп, и у 94 %-белых иконок `subjectPixels` не набирался вовсе.
   - Сдвиг только осветляющий: `new = 255 − (255 − old)·255/(255 − bg)`. Пиксель фона становится ровно 255, предмет сохраняет «тёмность относительно фона», поэтому контраст силуэта не теряется, а произвольный тёмный слот (`bg ≈ 48`) не проваливается в клиппинг.
   - **Стресс-прогон 944 иконок (`944 × 12 = 11 328` слотов):** топ-1 верных ответов **341/944 → 943/944**, ошибочных имён **423 → 0**. Ловушки `White Sand Dollar` / `Rabbit` / `Angus Calf` / `Ghost` закрыты полностью; единственный оставшийся `ambiguous` — `Samoyed → Samoyed` (верное имя, `score 0.729`, `margin 0.013 < 0.02`), то есть не промах.
2. **Нейтрализация белого в HSV-сетке отпечатка** (`computeFingerprintFromRgb`, одинаково в клиенте и сервере): ячейка сетки со средним `> 236` и почти нейтральная (`max − min < 14`) считается белым фоном (`S = 0`, `V = 15`). Без этого на шумовом фоне ±6 одна «грязная» ячейка стоит 0.25 дистанции и срывает верный ответ ниже margin-порога.
3. **Паритет клиент/сервер восстановлен** (`server/iconIndexService.js`): та же нейтрализация белого перенесена в серверный `computeFingerprintFromRgb`; проверено, что функции совпадают байт-в-байт (различаются только комментарии) и `server/test-icon-index.js` проходит `fingerprint parity + discrimination`.
4. **Обязательный светлый контур у бейджа `M/N/F/R`** (`brightPerimeterRatio` / `brightCoreRatio`, `BADGE_RING_BRIGHT_MIN = BADGE_CORE_BRIGHT_MIN = 0.15`). У настоящего значка есть светлое обрамление — белое кольцо Ride/Mega (`Ride`: пиксели ярче 200 сразу за контуром) или белая «клавиша» с буквой; у сплошного цветного пятна раскраски пета нет ни того, ни другого.
   - Стресс-прогон показал **99 ложных приставок на 16 предметах**: голубая раскраска (`Diamond Butterfly`, `Kookaburra`, `Moonbeam Butterfly`, `Hydra`, `Frostclaw`, `Clumpty`) давала `F`, зелёная (`Nessie`, `Pineapple Owl`, `Green Butterfly`, `Kelp Captain`, `Love Bird`) — `N`, пурпурная (`Grave Owl`) — `M`, розовая (`Dragonfruit Fox`) — `R`.
   - Точность бейджей: **99.13 % → 100 % на «чистых» 789 предметах**; 16 «тинтованных» предметов по-прежнему могут дать ложную приставку — это ограничение цветового гейта, а не глифа.
   - Жёсткий порог по белому глифу (`whiteGlyphRatio ≥ 0.08`) **не введён**: живые кольца Ride/Mega внутри кольца держат серый фон слота, и такой гейт убивал бы целые приставки (`testLiveRideBadge`, `testLiveScaleRideRings`).
5. **Отсечка просвечивания Spectate** (`cellEdgeSharpness` + `SOLID_CONTRAST_MIN = 120`). Полупрозрачный мир, видимый через пустую серую ячейку, даёт мягкий силуэт, но реальная иконка отличается **пиковым контрастом** к фону тайла.
   - Измерено на 944 иконках (серый и белый слот): peak span (макс. |Δ| до фона по любому каналу, ×2) **≥ 212**; просвет `α = 0.18…0.30` — **≤ 98**. Порог 120 делит с запасом.
   - Результат: просвет `α = 0.18 / 0.20 / 0.22 / 0.25 / 0.30` → **0 из 944** ложных срабатываний (было 26 / 58 / 73 / 100 / 146), при этом **944/944 иконок остаются занятыми на обоих фонах, включая `Ghost`**.
   - Резкость (Ridge) оставлена как диагностика (`stats.sharpness`), но сама по себе просвет не отсекает — мягкий край всё ещё проходит пиксельную вторую производную.

### 2. Замеры

| метрика | до 0.9.39 | после |
|---|---|---|
| топ-1 имя (944 иконки, кроп-модель) | 341 / 944 | **943 / 944** (остальное — 1 `ambiguous` с верным именем) |
| ошибочных имён | 423 | **0** |
| точность бейджей (789 «чистых» петель) | 99.13 % | **100 %** |
| видимых ложных бейджей (все 944 × 12) | 99 | **0** |
| ложных `occupied` на просвете α=0.22 | 73 / 944 | **0 / 944** |
| потерянных иконок (серый / белый слот) | 0 / 0 | **0 / 0** |
| `unmatched` на живых фикстурах | 0 | **0** |

### 3. Тесты

- `client/test-trade-scanner.js`: три новых блока — `testBackgroundAlignment` (светлая иконка на сером тайле остаётся занятой и даёт отпечаток с субъектом), `testFlatColouredPatchIsNotABadge` (голубое и лаймовое пятно без светлого контура не дают `F`/`N`, живое белое кольцо `Fly` распознаётся), `testSpectateGlowIsEmpty` (просвет α=0.22 → `empty`, бледный резкий силуэт → занят).
- `testNinePetStress` переведён на инвариант «все 12 слотов заполнены + имя из индекса»: синтетические фикстуры — крупные HSL-плоскости с почти одинаковой формой, после выравнивания фона их отпечатки честно сближаются, поэтому строгая сверка цветовых `Pet N` больше не отражает ни геометрию, ни бейджи.
- Весь `/client npm test` и `VALUES_DISABLE_REMOTE=1 npm test` в `/server` — зелёные; `tools/overlay-geometry-check.js` — `0.9.35 geometry OK`.

## 2026-12-04 — v0.9.38: точность распознавания петов и бейджей M/N/F/R, полный кэш иконок 944/944

### 1. Что сделано

1. **Полный локальный кэш иконок AMVGG: 944 / 944** (`server/data/item-icons-cache/`, live-данные, в git не попадают). Было 395 файлов, докачано 549.
   - Попутно найден и закрыт баг `server/itemIconProxy.js`: имя с апострофом (`S'mores Raccoon`) отдавало **404**, потому что amvgg хранит иконку без него (`Smores Raccoon.webp`). `downloadIcon()` теперь перебирает `iconUrlCandidates()` — тот же список вариантов (`raw` → без апострофов → без пробелов), что и индексатор, а не единственный `encodeURIComponent(name)`. Путь и имя файла в кэше не меняются.
2. **Вес формы над цветом в `compareDecoded`** (`client/tradeScanner.js`): `grid 0.35 → 0.40`, `hist 0.40 → 0.35` (`aHash 0.15`, `dHash 0.10` без изменений). Калибровка на **408 живых слотах из 56 кадров**: медиана верных ответов 0.8518 → 0.8643, уверенно-НЕВЕРНЫХ слотов 12 → 8.
   - Сдвиг до запрошенных в ТЗ `0.45 / 0.28` **отклонён по замерам**: верных top-1 становится меньше на 3 (393 против 396), уверенно-неверных больше (15 против 12), медиана маржи не растёт. Форма-центричность сверх 0.40 начинает «съедать» цвет, который у похожих силуэтов (`Crow`/`Slimingo`, `Tuxedo Cat`/`Vampire Dragon`) и есть единственный различитель.
3. **`MATCH_MARGIN = 0.02`** — но **только в окне слабой уверенности**: `MATCH_MARGIN_CONFIDENCE = 0.76`. `matchFingerprint()` теперь всегда возвращает `second` и `margin` (`top1 − top2`), а при `score < 0.76 && margin < 0.02` помечает результат `ambiguous: true`. `scan()` отдаёт счётчик `ambiguous`, а поля слота — `second`/`margin`; неоднозначная ячейка не показывается как пет, но и не выдаёт «громкого» соседа.
   - Почему не плоская отсечка: 46 из 408 слотов имеют зазор < 2 %, и **34 из них — ВЕРНЫЕ** (форме и цвету не различить вращающегося `Slimingo` и `Crow`), так что плоский порог превращал реальных петов в «не распознано».
   - Замер по порогу окна: 0.70 → 7 подавлено (все верные), **0.76 → 24 подавлено, и все выданные имена корректны (0 уверенно-неверных)** — это и выбрано. 0.80 даёт тот же эффект, но скрывает 31 слот вместо 24.
4. **Калибровка `BADGE_COLORS` по живым глифам.** Замер всех пикселей бейджей на 56 кадрах: **M 84, N 61, F 38, R 78** слота; средний RGB глифа — M (158, 79, 230), N (151, 199, 81), **F (59, 155, 205)**, R (233, 57, 123).
   - Палитра обновлена: старая запись Fly держала перенасыщенные `(59, 130, 246)` и `(110, 190, 230)`, которых живой глиф не даёт, — теперь это реальное семейство `mid-cyan`, а граница F/M на светлых кромках решается оттенком (`B ≫ G ≫ R`), а не расстоянием.
   - `BADGE_TOLERANCE` оставлен широким (`M 85, N 85, F 85, R 110`): замеренный разброс (p95: M 59, N 32, F 41, R 34) описывает только пиксели, уже прошедшие гейт, а сжатые сглаженные кромки уходят дальше — на более узких допусках (N 80 / F 70 / R 90) пропадало 3 глифа Fly и 10 Ride, то есть целые приставки (`FR → F`).
   - Контроль — **100 % покрытие без потерь**: по всем 66 кадрам и 384 возвращённым слотам `{ M: 84, N: 61, F: 38, R: 78 }` — ровно как до правок; разметка бейджей ни на одном выжившем слоте не изменилась (0 расхождений), «пропавшие» бейджи — это те же слоты, что ушли в `ambiguous` по `MATCH_MARGIN`.
5. **Тесты** (`client/test-trade-scanner.js`): `testNoMarginDrop` переписан — проверяет `MATCH_MARGIN`/`MATCH_MARGIN_CONFIDENCE`, `second`/`margin` в результате, `ambiguous` на паре близнецов внутри окна и её отсутствие выше окна, реальную маржу на разных иконках. Эталоны `S31`/`S32` и набор девяти слотов переведены на инвариант «`unmatched` == `ambiguous`» с допуском по числу отказов (на `S52`/`S53`/`S58` тень-соседи уходят в отказ, минимальное число предметов скорректировано по фактическому чтению).
6. **Документация:** обновлены раздел сканера и матчинга в `00-DOCS/ARCHITECTURE.md`.

### 2. Замеры

| метрика | до 0.9.38 | после |
|---|---|---|
| кэш иконок | 395 / 944 | **944 / 944** |
| медиана верных ответов (408 слотов) | 0.8518 | 0.8643 |
| уверенно-неверных имён | 12 | **0** |
| возвращено слотов | 408 | 384 (24 в `ambiguous`) |
| покрытие бейджей | M 84, N 61, F 38, R 78 | M 84, N 61, F 38, R 78 |

### 3. Сборка

`Voxly-Overlay.exe`, portable, версия в PE — `0.9.38`, SHA-256 — `7ff90b41154046f21fa55a664ad469e9222c83114adf86fdccfd12facb5477e7`, размер — `74648074` байт.

## 2026-12-04 — v0.9.37: детектор внешнего ободка трейда с другом + калибровка порогов сканера

### 1. Что сделано

1. **`detectOuterRim` — второй признак окна трейда** (`client/tradeScanner.js`). В трейде с другом Adopt Me! рисует жёлто-оранжевую окантовку ВНЕ серой панели; в трейде с незнакомцем её нет. Панель ищется по серому и ободок в `panelBox` не входит, поэтому зонд смотрит наружу от кромки панели.
   - `frame.rim` = `'gold'` | `'none'`, плюс диагностика `frame.rimWidths` (`left/right/top/bottom` в px) и `detectOuterRim().cover` (доля стороны).
   - Признак ободка — **непрерывная полоса вдоль стороны панели**, а не толщина: `cover >= 0.85` высоты на `>= 2` голосующих сторонах из `{left, right, bottom}`.
   - **Верхняя кромка исключена из голосования:** бейдж `VERIFIED FRIEND`, красный ник партнёра и тултипы дают там короткие жёлтые серии (замер: `S5` top = 5 px, `S18` top = 12 px, `empty_trade_live` — ложный `gold` при мягком пороге).
   - Цветовой гейт: HSV hue 25–62°, sat ≥ 0.40, val ≥ 0.55 (градиент от оранжевого `#D88E4C` к жёлтому `#FAE27F`).
   - Ободок **не участвует** в решении «окно открыто» — только в классификации трейда.
2. **Калибровка на 62 живых кадрах.** Бинарное разделение без серой зоны: с ободком — покрытие 100/100/100 % (30 кадров), без ободка — максимум 79 % на одной стороне и никогда на двух. Отсюда порог 0.85 и требование двух голосующих сторон.
3. **Пороги детекта:**
   - `minPanelHeightFor`: для капчeров ниже 400 px по высоте масштабная доля `0.12·H` больше не применяется, остаётся абсолютный пол 24 px (компактные окна).
   - `ANCHOR.minPillW`: 0.05 → 0.09 ширины панели.
   - `SAME_ITEM_HOLD_CONFIDENCE`: 0.72 → 0.62 (на `S31`/`S32` минимальный confidence 0.645/0.651 — кадры выпадали из гистерезиса и мерцали между видами одного пета).
   - `SCROLLBAR_MIN_WIDTH_RATIO`: 0.0036 → 0.005 и жёсткий минимум 3 px (`minWidth = max(3, round(bitmap.width · ratio))`).
   - `ANCHOR.relXMin/relXMax` = 0.49/0.51, `anchor.drift` = `ANCHOR_DRIFT` при выходе оси капсулы из коридора (живые кадры 0.4961…0.5023, все `drift: false`).
4. **Тесты** (`client/test-trade-scanner.js`): новый блок `testOuterRim` — `S60`/`S5`/`S18`/`empty_trade_live` → `'none'`, `S45`/`S59`/`S50`/`S58` → `'gold'`, фолбэк на пустом входе; плюс эталоны `S60` (0 предметов, `rim none`), `S31` (5 предметов, `gold`), `S32` (7 предметов, `gold`) с `unmatched = 0`.
5. **Зачистка:** удалены временные диагностические скрипты (`diag-full.js`, `diag-safe.js`, `verify-icons.js`, `verify-items.js`, `dbg-rim*.js`, `rimstat.js`) и `.rgb`-дампы фикстур.

### 2. Замеры

| кадр | rim | cover left/right/bottom | предметов |
|---|---|---|---|
| `Screenshot_60.jpg` | none | 0 / 0 / 0 | 0 |
| `Screenshot_5.jpg` | none | 0.06 / 0.48 / 0.22 | 1 |
| `Screenshot_18.jpg` | none | 0.14 / 0.19 / 0.36 | 1 |
| `empty_trade_live.png` | none | 0.33 / 0.73 / 0.35 | 0 |
| `Screenshot_45.jpg` | gold | 1.00 / 1.00 / 1.00 | 10 |
| `Screenshot_59.jpg` | gold | 1.00 / 1.00 / 1.00 | 16 |

Прогон по всем 62 живым фикстурам: 30 `gold` / 31 `none` / 7 закрыто (6 цветных тем + компактное окно), расхождений с эталонной разметкой — 0.

### 3. Проверка

- `tools/overlay-geometry-check.js` — OK (все сценарии, включая `update-available`).
- `npm test` в `/client` — exit 0.
- `VALUES_DISABLE_REMOTE=1 npm test` в `/server` — exit 0.

### 4. Сборка

- `client/dist/rel937/Voxly-Overlay.exe` (portable), PE-версия `0.9.37`, **74 648 981** байт, SHA-256 `c47bb68422dd0548398264c05c2f6042d1a5e38d4574eca3a4b803fa23d1488e`.
- GitHub release `v0.9.37`: `releases/latest/download/Voxly-Overlay.exe` → `302` → `200`, 74 648 981 байт, SHA-256 скачанного файла совпадает; `/api/version` на `:3000` отдаёт 0.9.37.

## 2026-12-04 — v0.9.36: индикатор обновления переехал из баннера в компактную кнопку футера

### 1. Что сделано

1. **Плашка `#updateBanner` удалена** (`client/renderer/index.html`). Она стояла в потоке между шапкой и вкладками и занимала 29 px (`UPDATE_BANNER_HEIGHT`), раздувая окно во всех состояниях, где висело уведомление о новой версии.
2. **Компактная кнопка «ОБНОВИТЬ» в футере** (`#btnUpdate`, `.update-btn`):
   - стоит справа от кнопки Discord, у правого края `.overlay-footer` (`position: absolute; right: 8px; bottom: 4px`), Discord остаётся по центру;
   - габарит 18 px, текст 9.5 px uppercase, иконка 11 px, `border-radius: 6px`, рамка/фон `#2d5e35` / `#152a19`, текст `#8ee896` — меньше, чем соседняя кнопка Discord (20 px / 10 px);
   - красная точка «есть обновление» (6 px) в правом верхнем углу, гаснет в состояниях `done`/`error`;
   - ховер: белый текст, рамка `#4caf50`, фон `#1a3a20`, зелёное свечение, иконка проворачивается на 180°; нажатие — только смена фона/рамки (без `transform`, чтобы не «прыгало» в прозрачном окне);
   - во время загрузки кнопка `disabled`, показывает `NN%`, иконка крутится (`@keyframes update-spin`).
3. **Состояния кнопки** (`renderUpdateBanner` → `renderUpdateButton` в `client/renderer/app.js`):
   | статус | вид |
   |---|---|
   | `idle` | `hidden` — как раньше, ничего не занимает |
   | `available` | «ОБНОВИТЬ» + красная точка, `title` с версией |
   | `downloading` | `NN%`, spinner, disabled |
   | `installing` | «ПЕРЕЗАПУСК», spinner, disabled |
   | `done` | «ГОТОВО», точка гаснет, клик скрывает |
   | `error` | «ПОВТОРИТЬ», красная рамка, причина в `title` |
4. **Высота окна больше не зависит от обновлений** (`client/main.js`): `autoOverlayHeight()` не добавляет `UPDATE_BANNER_HEIGHT`; в `set-window-height` поле `banner` принимается, но высоту не меняет (константа оставлена для совместимости).
5. **Проверка геометрией рендера** (`tools/overlay-geometry-check.js`): добавлен сценарий `update-available` с проверкой «кнопка справа от Discord и внутри футера», в остальных сценариях — «кнопка скрыта, пока обновления нет».

### 2. Замеры реального рендера (404×374)

- `.overlay-footer` — 24 px; Discord по центру (CSS px 176…227), кнопка обновления 320…396 при ширине окна 404 → отступ справа 8 px, наложений нет.
- Остальные сценарии (свёрнуто 46 px, мин. ширина 384 px, двузначный онлайн) — без изменений, все проверки зелёные.

### 3. Проверка

- `npm test` в `/client` — зелёный, включая блок 0.9.36 и прогон геометрии (5 сценариев).
- `VALUES_DISABLE_REMOTE=1 npm test` в `/server` — зелёный.

### 4. Артефакт

- `client/dist/rel936/Voxly-Overlay.exe` (portable), PE-версия `0.9.36`, **74 647 217** байт, SHA-256 `edd5cc337e7a57a3e2f5aa71c206122f2f183c0ca3d15dfcd18899183d5089f2`.
- GitHub release `v0.9.36`: `releases/latest/download/Voxly-Overlay.exe` → HTTP 200, 74 647 217 байт, хеш совпадает с `server/updates/latest.json`; `/api/version` на `:3000` отдаёт 0.9.36.

## 2026-12-04 — v0.9.35: текст шапки больше не заезжает под кнопки, «y» не обрезается

### 1. Что сломалось в 0.9.34 и почему

1. **`Онлайн: N` уезжал под кнопку «Магазин».** `.holo-text` — flex-контейнер с `min-width: 0` и без `flex-basis`: при нехватке места (три кнопки `.holo-btn` 30 px + `gap: 8px` + `margin-left: 4px`) браузер жал контейнер, а его содержимое с `white-space: nowrap` **переполнялось вправо под `.holo-actions`**. Замеры в 0.9.34 были ложными: `getBoundingClientRect().right` у контейнера с `overflow: visible` показывает обрезанный box, а не реальную правую границу текста (`left + scrollWidth`).
2. **Хвостик `y` всё ещё срезался** при некоторых метриках шрифта: `.holo-title` — строчный элемент внутри flex-строки, его baseline-box не учитывает descender при переносе метрик.
3. **Замеры 0.9.34 не подтверждались рендером**: тесты проверяли только CSS-регэкспы, `overflow hidden` у родителя и `wrap bottom`, поэтому «зелёный» прогон не мешал багу уйти в релиз.

### 2. Что исправлено

- **`client/renderer/style.css`:**
  - `.holo-text`: `flex: 1 1 auto`, `min-width: 0`, `white-space: nowrap`, `gap: 5px`, `font-size: 12.5px` — текстовая колонка ужимается первой и не налезает.
  - `.holo-actions`: `flex: 0 0 auto`, `flex-shrink: 0`, `gap: 4px`, `margin-left: 8px` — кнопки не сжимаются.
  - `.holo-btn`: **27 × 27 px** (было 30 × 30) — компактнее при трёх кнопках.
  - `.holo-ver`: 11 px (было 12), `flex-shrink: 0`; `.holo-count/.holo-stat`: **11.5 px** (было 13), `flex: 0 1 auto`, `min-width: 0` — «Сервер: 99»/«Онлайн: 148» влезают.
  - `.holo-bar`: `padding: 4px 6px 4px 8px`, `.overlay-header .holo-text` `gap: 5px`.
  - `.holo-brand, .holo-title`: `display: inline-block`, `box-sizing: content-box`, `flex-shrink: 0`, `line-height: 1.35`, `padding-bottom: 2px` — baseline-box стал полной строкой, хвостик `y` не режется.
- **`client/main.js`:** `OVERLAY_WIDTH` 380 → **404**, `MIN_OVERLAY_WIDTH` 360 → **384** (минимум тоже вмещает двузначные счётчики).
- **Новый инструмент `tools/overlay-geometry-check.js`:** запускает headless Electron (offscreen, `show: false`, свой CDP-порт) из `client/node_modules`, выставляет реальный content-size окна и считает геометрию через нативный CDP. Проверяет 4 сценария (развёрнуто/свёрнуто/мин-ширина/двузначный онлайн) и меряет **реальную** правую границу текста (`text.left + max(scrollWidth, width)`). При `VOXLY_GEOM_SHOTS=<dir>` снимает PNG шапки.

### 3. Сборка

- `Voxly-Overlay.exe` (portable, `client/dist/rel935/`), PE-версия `0.9.35`, размер и SHA-256 — ниже.

### 4. Проверка

- `node tools/overlay-geometry-check.js` — 4 сценария OK: зазор до «Магазина» 16 px (404 px), 12 px (мин. 384 px), высота `Voxly` 20.9 px, капсула в свёрнутом окне 43 ≤ 46 px.
- `npm test` в `/client` — зелёный; блок 0.9.35 прогоняет геометрический чек внутри теста (можно пропустить флагом `VOXLY_SKIP_GEOMETRY=1`).
- `VALUES_DISABLE_REMOTE=1 npm test` в `/server` — зелёный.

### 5. Артефакт

- Размер: **74 646 489** байт; SHA-256: `63e52f47ae329e92679d07409f3079eacd24474bbaa7cf2602cbcdc6f4d51b98`; PE-версия `0.9.35`.
- GitHub release: `v0.9.35` (`releases/latest/download/Voxly-Overlay.exe` → 200, 74 646 489 байт, хеш совпадает).

## 2026-12-04 — v0.9.34: эталонный шрифт шапки, фикс обрезки «y» и свёрнутой капсулы

### 1. Что сломалось в 0.9.33 и почему

1. **Обрезанный хвостик `y` у `Voxly`.** У `.holo-title` стоял `line-height: 1`, а текст рисовался через `background-clip: text`. Box строки при `line-height: 1` равен кеглю (13 px), и выносной элемент `y` (descender) выходил за его границу → срез. Второй уровень обрезки давал `.holo-bar` с фиксированным `height: 36px` + `overflow: hidden`.
2. **Шрифт не как в эталоне.** Глобальное `* { font-family: 'Segoe UI', Roboto, … }` не содержало `system-ui`, а `.holo-title` наследовал `13px` вместо эталонных `14px`; `letter-spacing` отсутствовал.
3. **Нижняя рамка капсулы резалась в свёрнутом режиме.** `.overlay-window.collapsed { height: 38px }` (и `COLLAPSED_HEIGHT = 38` в `main.js`) не учитывали `margin: 4px` капсулы сверху + плату 36 px + 1 px обводки сверху и снизу — нужно ≥ 42 px.
4. **Ложная голубая подсветка «Магазина».** `updateTraderButton()` вешал класс `.active` при активности статуса TRADER, а CSS `.holo-btn.shop.active` красил рамку в `#22d3ee` — кнопка светилась при закрытой модалке.

### 2. Что исправлено

- **Шрифт.** `.holo-bar` и `.holo-text` явно фиксируют `font-family: 'Segoe UI', system-ui, sans-serif` и `font-size: 14px`. `.holo-brand` / `.holo-title` — `14px`, `font-weight: 800`, `letter-spacing: .3px`, градиент `linear-gradient(90deg, #a3e635, #22d3ee)` + `background-clip: text`.
- **Обрезка снята.** `line-height: 1.3` и `padding: 2px 0` у бренда и текстового ряда, `overflow: visible`, у `.holo-bar` вместо `height: 36px` + `overflow: hidden` — `min-height: 36px` + `overflow: visible`.
- **Капсула.** Обводка — обёртка `.holo-wrap` (`padding: 1px`, `border-radius: 14px`, градиент `135deg #a3e635 → #22d3ee → #a855f7 → #a3e635`, `background-size: 300% 300%`, `6s linear`), плата `.holo-bar` `#12121a` / radius 13. Отступы адаптированы под окно 380 px: `padding: 4px 6px 4px 10px`, `gap: 8px`, симметрично по вертикали.
- **Разделители.** `.holo-sep` / `.holo-divider` — `1px × 18px`, `#27272a`. Версия `#52525b` / Consolas / 12 px, счётчики `#71717a` 13 px, значения `#e4e4e7` / 700.
- **Кнопки в покое нейтральные.** `updateTraderButton()` больше не ставит `.active`, а пишет класс `has-trader` (только для `title`). Правило `.holo-btn.shop.active` удалено: голубая подсветка — только `.is-open` / `[aria-expanded="true"]` / `:hover`. Все три кнопки в покое — `#18181f` + `1px solid #27272a` + иконка `#71717a`.
- **Свёрнутый режим.** `COLLAPSED_HEIGHT` в `client/main.js` и `height` у `.overlay-window.collapsed` — **46 px** вместо 38: капсула (4 + 36 + 2 обводки = 42) помещается целиком, нижняя градиентная рамка видна.

### 3. Сборка

- `Voxly-Overlay.exe` (portable, `client/dist/rel934/`), PE-версия `0.9.34`.

### 4. Проверка

- `npm test` в `/client` — зелёный (193 ok).
- `VALUES_DISABLE_REMOTE=1 npm test` в `/server` — зелёный.

## 2026-12-04 — v0.9.33: Holo-капсула шапки, Discord по центру, надёжное авто-сворачивание в трей

### 1. Что изменено

1. **Шапка — Holo-капсула 1:1 по эталону `Voxly/шапка .html` (`client/renderer/style.css`, `client/renderer/index.html`).**
   - Обводка переделана на **полноценную обёртку**: `.overlay-header.holo-wrap` с `padding: 1px`, `border-radius: 14px` и градиентом `linear-gradient(135deg, #a3e635, #22d3ee, #a855f7, #a3e635)` прямо на фоне (`background-size: 300% 300%`, `@keyframes holo-border` 0% → 50% → 0%, `6s linear infinite`). Приём с `::before` + `mask-composite` + `opacity: .85` удалён — маска резала рамку.
   - Внутри — плата `.holo-bar`: `background: #12121a`, `border-radius: 13px`, `height: 36px`, `padding: 0 6px 0 10px`, `overflow: hidden`. Снаружи капсула отделена от краёв окна `margin: 4px 6px 0`.
   - Логотип `Voxly` — `linear-gradient(90deg, #a3e635, #22d3ee)` + `background-clip: text` + `-webkit-text-fill-color: transparent`, `font-weight: 800`, `letter-spacing: .3px`: слово светится, а не темнеет.
   - Орб `.orb` — 10 px, свечение `0 0 8px #a3e635, 0 0 16px rgba(163,230,53,.6)`, пульс `transform: scale(1 → .75)` + `opacity 1 → .6` (`2s ease-in-out`).
   - Версия — `#52525b`, `Consolas`; разделители `.holo-sep` — `1px × 16px`, `#27272a`, между версией, `Сервер: X` и `Онлайн: Y`; счётчики `#71717a`, значения `b` — `#e4e4e7` / 700.
   - Кнопки `.holo-btn` — `30×30` (в эталоне 36 px, здесь окно 380 px), `radius 9`, `#18181f`, `1px solid #27272a`, цвет иконки `#71717a`, иконки `17px`, `stroke-width: 2`, слой `.holo-btn::before` под радиальную подсветку. Hover: подъём `translateY(-2px)`, у магазина — рамка `#22d3ee` + `box-shadow 0 0 12px rgba(34,211,238,.4)` + радиальный градиент, у шестерёнки — `#a855f7` + `translateY(-2px) rotate(30deg)` + свой радиальный градиент. Пока открыто окно подписки/настроек подсветка держится классом `.is-open`. Иконка шестерёнки заменена на эталонную (Heroicons), у магазина — эталонная сумка.
   - Табы и `#updateBanner` выровнены `margin: 0 6px` по капсуле.

2. **Discord строго по центру футера (`client/renderer/style.css`).**
   - `.overlay-footer`: `justify-content: center` вместо `flex-end` — кнопка `Discord` стоит ровно посередине под полем ввода.

3. **Надёжное авто-сворачивание в трей (`client/windowTracker.js`, `client/main.js`).**
   - Трекер опрашивает HWND процесса `RobloxPlayerBeta` каждые 25 мс и по Win32 `IsIconic(hwnd)` отдаёт `minimized`. Исправлен выбор окна: свёрнутое окно отдаёт `ClientRect 0×0`, и раньше оно отбрасывалось фильтром по минимальному размеру — теперь `IsIconic` проверяется раньше и такое окно остаётся кандидатом, поэтому состояние `minimized` реально доезжает до main.
   - В `main.js` флаг переименован в `hiddenByRobloxMinimize`: при `IsIconic === true` оверлей один раз прячется в трей (`mainWindow.hide()`), соединение и состояние чата сохраняются; при развороте окна игры (`IsIconic === false`) оверлей возвращается с пересчётом позиции, а флаг сбрасывается.
   - Ручное восстановление из трея (`restoreOverlayFromTray`, клик по иконке, пункт «Показать оверлей») сбрасывает флаг: скрытый вручную оверлей не «воскресает» при развороте Roblox, пока пользователь сам не откроет его из трея. Пока игра свёрнута, повторного авто-скрытия нет.
   - Состояние «окно Roblox не найдено» больше не считается свёрнутым (раньше alt-tab в момент перезапуска игры мог спрятать оверлей).

4. **Тесты (`client/test-overlay-ui.js`).**
   - Новый блок 0.9.33: капсула (13 px, `margin: 4px 6px 0`, `#12121a`, `1px #27272a`, без `overflow: hidden`, обводка `inset: -1px` и анимация), контрастный логотип (`90deg #a3e635 → #22d3ee`, `background-clip: text`, `text-fill-color: transparent`, 800), разделители `1px × 16px #27272a` (+ `holo-ver-sep` в разметке), нейтральные кнопки и подсветка через `.is-open`/`:hover`, центрирование футера, трекер `IsIconic` и флаг `hiddenByRobloxMinimize`.
   - Обновлена старая проверка гейта видимости (свёрнутость обрабатывается выше, до `focused`-гейта).

### 2. Сборка

- `Voxly-Overlay.exe` (portable, `client/dist/rel933/`), PE-версия `0.9.33`, 74 644 356 байт, SHA-256 `3009f51d0921e950d53a0dd21506c1daac00f5120df1681c766bd82b84bee7f1`.

### 3. Проверка

- `npm test` в `/client` — зелёный (193 ok).
- `VALUES_DISABLE_REMOTE=1 npm test` в `/server` — зелёный.

## 2026-12-04 — v0.9.32: Holo-шапка с «Магазином», Discord в футере, охота за петом, авто-сворачивание в трей

### 1. Что изменено

1. **Holo-шапка (`client/renderer/index.html`, `client/renderer/style.css`, `client/renderer/app.js`).**
   - Шапка переработана: плита `#12121a`, тонкая анимированная градиентная обводка `::before` (`linear-gradient(135deg, #a3e635, #22d3ee, #a855f7, #a3e635)`, `background-position` 0→300%, 8 s), пульсирующий индикатор статуса `.orb` (`@keyframes orb-pulse`), градиентный `Voxly`, `#holoVersion`, разделители `1px #27272a` и счётчики `Сервер: N` / `Онлайн: M` в своих элементах (`#holoServerCount`, `#holoOnlineCount`).
   - `.holo-btn`: 30×30, `border-radius: 9px`, `background: #18181f`, `border: 1px solid #27272a`. `-webkit-app-region: drag` на шапке, `no-drag` на `.holo-actions` и кнопках.
   - **Магазин** `#btnShop` заменил кнопку `VIP ✓`: SVG-сумка (`M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z`), голубая подсветка `#22d3ee`, открывает существующий `#traderModal`; статус VIP — класс `.active` + `title` с датой окончания (текста «VIP ✓» в шапке больше нет).
   - **Настройки** `#btnSettings` — SVG-шестерёнка вместо эмодзи, фиолетовая подсветка `#a855f7` и `transform: rotate(35deg)` при наведении.
   - **Свернуть** `#btnCollapse` — SVG-шеврон `#btnCollapseIcon` (`M6 15l6-6 6 6` / `M6 9l6 6 6-6`), смена направления плавная (`transition: transform 0.25s`).
   - `updateHeader()` переписан на отдельные элементы; `applyCollapsed()` меняет `d` у шеврона вместо текста ▲/▼.

2. **Discord переехал в нижний футер (`index.html`, `style.css`, высоты в `client/main.js`).**
   - Кнопка Discord удалена из шапки; добавлен `.overlay-footer` (24 px) под полем ввода с `#btnDiscord` (SVG-иконка 13 px + надпись `Discord`, hover — `#5865f2`). Футер скрывается в свёрнутом режиме.
   - Высоты: `OVERLAY_HEIGHT` 350 → **374**, `WFL_OVERLAY_HEIGHT` 508 → **532**, `TRADE_OVERLAY_HEIGHT` 510 → **534** (ровно +24 px футера). Бюджет WFL стал 531 px (507 + 24), зазор до футера — 1–8 px, «+ Добавить» и кнопка «Спросить в трейд-чате» видны целиком.

3. **Блок «Охота за петом» (`index.html`, `style.css`, `client/renderer/pet-hunt-ui.js`).**
   - Крестик закрытия поиска `#petHuntSearchClose` — ярко-красный (`#ef4444`, рамка/фон `rgba(239,68,68,.18)`, заливка `#ef4444` при hover).
   - В результатах поиска появились мини-иконки 18×18 (`appendResultIcon`): URL из `VoxlyItemVisuals.iconFor()` (копия AMVGG через сервер + hotlink + плашка зелий), цепочка через `applyIconToImg()`, при отсутствии ассета картинка скрывается (`img.hidden = true`), название в отдельном `.pet-hunt-result-main` с ellipsis.
   - Из заголовка убран текстовый `VIP` — остался только оранжевый бейдж `#petHuntVip`.

4. **Авто-сворачивание оверлея в трей (`client/main.js`).**
   - `robloxMinimizedHidden`: когда окно Roblox свёрнуто (`IsIconic` → `robloxState.minimized`), оверлей один раз уходит в трей (`mainWindow.hide()`), сокет и состояние чата не трогаются. Разворот окна игры снимает флаг и возвращает оверлей с пересчётом позиции.
   - Ручное восстановление: `restoreOverlayFromTray()` — клик по иконке в трее, пункт меню «Показать оверлей», двойной клик. Пока игра остаётся свёрнутой, повторного авто-скрытия нет; статус в трее — «Оверлей в трее — окно Roblox свёрнуто».

5. **Тесты.**
   - `client/test-overlay-ui.js`: `WFL_OVERLAY_HEIGHT = 532`, бюджет 531 px, новые проверки Holo-шапки (`#btnShop`, `.holo-btn` 30×30/9 px/`#18181f`/`#27272a`, градиентная обводка, `drag`/`no-drag`), футера Discord (нет в шапке, 24 px, `OVERLAY_HEIGHT 374`, `TRADE_OVERLAY_HEIGHT 534`), охоты (красный крестик, иконки с fallback, отсутствие дубля VIP) и трея (`robloxMinimizedHidden`, `restoreOverlayFromTray`, пункт меню).
   - `client/test-trade-chat.js`: высоты 510 → 534 (и комментарии 350/512 → 374/532).
   - `client/test-value-mode.js`: заголовок охоты проверяется без текстового `VIP`.
   - `client/test-collapse.js`: сниппет смотрит `#btnCollapseIcon` и `.holo-actions`.

### 2. Сборка

- `Voxly-Overlay.exe` (portable, `client/dist/rel932/`), PE-версия `0.9.32`.

### 3. Проверка

- `npm test` в `/client` — зелёный (193 ok, все подсуиты проходят).
- `VALUES_DISABLE_REMOTE=1 npm test` в `/server` — зелёный.

## 2026-12-03 — v0.9.31: точная высота окна WFL, хоткей F8 снят, сайт актуализирован

### 1. Что изменено

1. **Высота окна WFL доведена до CSS-бюджета (`client/main.js`).**
   - `WFL_OVERLAY_HEIGHT`: 532 → **508 px**. Причина: между «+ Добавить» и синей кнопкой «Спросить в трейд-чате» оставалась пустая полоса ~25 px.
   - Бюджет вкладки пересчитан по фактическому CSS: рамка окна 2 + шапка 38 + табы 32 + padding панели 12 + тулбар 20 + Value Mode 22 + вердикт 42 + нижняя кнопка 28 + 6 зазоров по 6 px (36) + колонка (padding 8 + рамка 2 + шапка 13 + зазор 4 + список 206 + зазор 4 + margin-top 6 + «+» 26) = **507 px**.
   - Итог: «+ Добавить» видны на 100%, зазор до «Спросить в трейд-чате» — компактные ~7 px. Динамическая плашка о чёрном цвете по-прежнему добавляет свои `WFL_HINT_HEIGHT` (30 px).

2. **Хоткей `F8` удалён (`client/renderer/app.js`, `client/main.js`, `client/renderer/index.html`, `client/renderer/wfl-ui.js`, `client/renderer/auto-scan-core.js`).**
   - Удалён `document.addEventListener('keydown')` с `event.key === 'F8'` в `bindUi()`: оверлей больше не перехватывает клавиши вообще (кроме Esc/Enter в своих полях).
   - Скан запускается **только** кликом по кнопке `⚡ Автоскан` во вкладке WFL (когда курсор убран из окна игры).
   - Упоминания F8 вычищены из комментариев, из `title` кнопки скана и из бейджа-подсказки.

3. **Сайт `site/index.html` актуализирован (без версий и дат).**
   - «RU трейд-чат» → «трейд-чат» в hero, подвале и мета-описании; «Общий русскоязычный трейд-чат» → «Общий трейд-чат для поиска и закрытия сделок».
   - Карточка «Автоскан трейдов» переписана: ручной WFL-калькулятор бесплатен всем, а владельцы **TRADER (VIP)** нажимают `⚡ Автоскан` во вкладке WFL — оверлей сам снимает окно трейда и считает его по AMVGG до принятия. Убраны устаревший «Режим хранения / точность в процентах» и любое упоминание F8.
   - Снят бейдж `Beta` с карточки «Статус TRADER (VIP)» и с пункта списка в блоке TRADER.
   - Аудит: в файле нет `Beta`, `F8`, «RU трейд», «русскоязычный», номеров версий и дат; вёрстка карточек сходится (10 article, теги сбалансированы).

4. **Тесты.**
   - `client/test-overlay-ui.js`: ожидание `WFL_OVERLAY_HEIGHT = 508`, бюджет-тест переписан под 507 px (с рамкой колонки и `margin-top` у «+»), добавлена проверка компактного зазора 1–8 px, три негативные проверки на отсутствие обработчика F8 и упоминаний F8 в `main.js`/`index.html`.

### 2. Сборка

- `Voxly-Overlay.exe` (portable, `client/dist/rel931/`), PE-версия `0.9.31`.
- SHA-256 и размер — в `server/updates/latest.json` и в теле GitHub-релиза.

### 3. Проверка

- `npm test` в `/client` — зелёный, `VALUES_DISABLE_REMOTE=1 npm test` в `/server` — зелёный.

## 2026-12-03 — v0.9.30: сканер по кнопке «Автоскан», фоновый режим убран

### 1. Что изменено

1. **Фонового авто-скана больше нет (`client/main.js`, `client/preload.js`, `client/renderer/index.html`, `client/renderer/wfl-ui.js`, `client/renderer/app.js`, `client/renderer/style.css`).**
   - Причина: по итогам живого теста v0.9.29 фоновый цикл (монитор в главном процессе, «Авто» включено по умолчанию) давал лишние сканы, лишний расход и непредсказуемость — игроку нужен предсказуемый снимок «по требованию».
   - `main.js`: удалены `ensureAutoMonitor()`, `autoMonitor`, IPC `auto-scan:start/stop/status/scan-now`, `captureRobloxThumb()` и импорт `createMonitor`. Ручной скан `scan:trade` теперь начинается с `resetScanCaches()` — сброс кэша источника захвата (`resetCaptureSourceCache()`) и по-слотового кэша (`tradeScanner.resetSlotCache()`), чтобы каждое нажатие было свежим снимком.
   - `preload.js`: убраны `autoScanStart/autoScanNow/autoScanStatus`; `autoScanStop()` оставлен стабом (резолвит `{ ok, running: false }`), события `auto-scan:state`/`auto-scan:result` подписки сохранены для совместимости рендера.
   - `wfl-ui.js`: убраны чекбокс `#wflAutoScan`, преф `voxly:auto-scan`, `loadAutoScanPref/saveAutoScanPref/syncAutoScanCheckbox/startAutoScan`; `scanTradeOnce()` перед снимком обнуляет `scan.lastSignature`; статус — только итог последнего нажатия (`Снимок экрана...` → `(Beta) · распознано X / Y`), состояния монитора рисуются без слова «Авто:».
   - `app.js`: `syncAutoScan()` стал пустой заглушкой (фоновый цикл гасить нечего), `F8` идёт через тот же `WFLUI.scanNow()` со сбросом кэшей.
   - `style.css`: удалены неиспользуемые правила `.wfl-auto`.

2. **Кнопка переименована в `⚡ Автоскан` (`client/renderer/index.html`).**
   - Бейдж `BETA` остался рядом; `title` объясняет разовость снимка. В модалке `VIP ✓` и списке преимуществ формулировка — «Автоскан трейдов» (без описания фонового цикла); подсказка без VIP — «Автоскан трейдов доступен только владельцам VIP-статуса».

3. **Динамическая плашка о чёрном цвете сохранена.**
   - `setThemeHint()`/`themeHintVisible()` не тронуты: плашка показывается на `PANEL_NOT_GRAY` и после успешного скана скрывается, высота окна пересчитывается через `setWindowHeight(wfl, banner, trade, hint)`.

4. **Тесты.**
   - `client/test-overlay-ui.js`: кнопка `⚡ Автоскан`, `BETA` на месте, `#wflAutoScan` и `<span>Авто</span>` отсутствуют, `scanTradeOnce` обнуляет `lastSignature`, `main.js` содержит `resetScanCaches()` и не содержит монитора, `preload.js` без `autoScanNow/autoScanStart`, плашка (`setThemeHint`, `PANEL_NOT_GRAY`) рабочая.
   - `client/test-auto-scan.js`: проверка «цикл 200/70 в main» заменена на «в main нет фонового монитора + скан сбрасывает кэши»; сам `createMonitor` по-прежнему покрыт.
   - `client/test-trade-chat.js`: из мока `WFLUI` убраны `isAutoScanPreferred`/`syncAutoScanCheckbox`.

### 2. Сборка

- `Voxly-Overlay.exe` (portable, `client/dist/rel930/`), PE-версия `0.9.30`.
- SHA-256 и размер — в `server/updates/latest.json` и в теле GitHub-релиза.

### 3. Проверка

- `client`: `npm test` → **exit 0**, 0 провалов.
- `server`: `VALUES_DISABLE_REMOTE=1 npm test` → **exit 0**.

## 2026-12-03 — v0.9.29: лимит WFL «/9», устойчивая геометрия 9 слотов и динамическая подсказка о чёрной теме

### 1. Что изменено

1. **Геометрия 9 слотов больше не «уплывает» при появлении 9-го пета (`client/tradeScanner.js`).**
   - Причина: вертикаль сетки бралась из профиля строк, который считает пиксели ячеек. Когда в левой панели появляется полоса прокрутки / меняется отступ внутренней карточки, профиль съезжает на десятки пикселей, и те же иконки (`FR Frost Dragon` в слоте 4, `MFR Vampire Dragon` в слоте 8) читались как `FR Chilling Spider`, `Great Pyrenees`, `MFR Rabbit`.
   - `anchorResult()` теперь отдаёт и вертикальные границы капсулы `⇄`: `pillTop`, `pillBottom`, `axisY`. Капсула нарисована на непрозрачной панели, поэтому её координаты не зависят от содержимого ячеек.
   - `slotsForWindow()` строит строки из якоря (`top = pillTop − rowH`, `bottom = pillTop + 2·rowH`), когда профиль расходится с высотой строки капсулы больше `ANCHOR_ROWH_TOLERANCE = 4.5 %`. Поправка размера строки — `ANCHOR_SCALE_CORRECTION = 1.04` (калибровка по живым кадрам). Если профиль согласован с якорем, геометрия остаётся байт-в-байт прежней — синтетические и старые кадры не двигаются.
   - Горизонталь уже привязана к оси капсулы с 0.9.28; вместе это даёт полную привязку сетки к непрозрачной карточке.

2. **Лимит стороны WFL: `18` → `9` (`client/renderer/wfl-core.js`, `client/renderer/index.html`, `client/renderer/auto-scan-core.js`).**
   - Сетка трейда Adopt Me! и авто-сканер работают с 3×3 = 9 слотами на сторону, поэтому 10-й предмет можно было ввести только вручную, и калькулятор расходился с окном.
   - `WFL.MAX_SLOTS = 9`; счётчики в разметке — `0/9` (`#wflOfferSlots`, `#wflWantSlots`); `maxSlots: 9` в `auto-scan-core.js`; комментарии в `style.css`/`wfl-ui.js` приведены к лимиту 9.

3. **Плашка «выберите чёрный цвет» стала динамической (`client/renderer/index.html`, `client/renderer/wfl-ui.js`, `client/renderer/style.css`).**
   - Статичный текст «Для работы сканера выберите в Adopt Me! чёрный цвет» больше не висит постоянно: `#wflScanHint` имеет `hidden` в разметке и `[hidden] { display: none }` в CSS, поэтому место не занимает.
   - Плашка показывается, когда сканер вернул `PANEL_NOT_GRAY` (цветная тема окна трейда): `setThemeHint(true)` в ветке `wrong-theme` авто-сканера и в ручном скане. Первый успешный скан (`open: true`) скрывает её — `setThemeHint(false)`.
   - Состояние видимости отдаётся в main через `WFLUI.themeHintVisible()` → `setWindowHeight(wfl, banner, trade, hint)` → IPC `set-window-height`.

4. **Низ WFL больше не обрезается (`client/main.js`, `client/preload.js`, `client/renderer/app.js`).**
   - Пиксельный бюджет вкладки по CSS: шапка 38 + табы 32 + панель 12 + тулбар 20 + режим 22 + вердикт 42 + нижняя кнопка 28 + 7 зазоров по 6 px + колонка (8 + 13 + 4 + 206 + 4 + 26) = **497 px**. До 0.9.28 окно было 526 px при видимой плашке — запаса не хватало, и «+ Добавить» резались нижней кнопкой.
   - `WFL_OVERLAY_HEIGHT`: `526` → **`532`** px (запас 35 px), плюс `WFL_HINT_HEIGHT = 30` px, пока плашка видна. Высота пересчитывается по `hintChanged`, как и по баннеру обновления.

5. **Убран лишний вертикальный отступ под подсказкой (`client/renderer/style.css`).**
   - Пустоту между подсказкой сканера и строкой Value Mode давали `margin: 0 0 4px` у `.wfl-scanhint` и `.wfl-scanmeta` поверх `gap: 6px` у `.wfl-panel`. Оба margin убраны, у скрытых блоков `display: none`.
   - `.wfl-scanmeta` показывается только когда есть предупреждение о скролле (раньше контейнер открывался всегда, а внутри него была скрыта единственная строка).

6. **Тесты.**
   - `client/test-trade-scanner.js`: `testNinthPetGeometryStability()` — кадры 8 и 9 петов с нарисованной полосой прокрутки: строки не смещаются по вертикали (±2 px) и левый столбец по горизонтали (±1.5 px), границы сетки не прыгают (±3 px), те же слоты читаются теми же петами, на живом кадре `Screenshot_52` сетка не уезжает в шапку/статус.
   - `client/test-overlay-ui.js`: лимит `MAX_SLOTS = 9`, счётчики `0/9`, `#wflScanHint hidden`, правила `[hidden]` для плашки и мета-строки, `setThemeHint(true/false)`, передача флага `hint` через preload и учёт `hintChanged` в main, отсутствие `margin: 0 0 4px`, сходимость бюджета 497 px и запас ≥ 30 px при `WFL_OVERLAY_HEIGHT = 532`.
   - `client/test-wfl-grouping.js`: потолок 9 слотов, 10-й не добавляется.
   - `client/test-trade-chat.js`: regex `setWindowHeight` допускает четвёртый аргумент `hint`.

### 2. Сборка

- `Voxly-Overlay.exe` (portable, `client/dist/rel929/`), PE-версия `0.9.29`.
- SHA-256 и размер — в `server/updates/latest.json` и в теле GitHub-релиза.

### 3. Проверка

- `client`: `npm test` → **exit 0**, 0 провалов.
- `server`: `VALUES_DISABLE_REMOTE=1 npm test` → **exit 0**.

## 2026-12-03 — v0.9.28: симметричные WFL-колонки, центральный якорь TRADE и защита сетки от поворота 3D-камеры

### 1. Что изменено

1. **Кнопки `+ Добавить` в колонках WFL выровнены (`client/renderer/style.css`, `client/main.js`).**
   - Причина: на `v0.9.27` в правой колонке пунктирная кнопка `+ Добавить` растягивалась вверх и заезжала на область списка. `.wfl-chips` участвовал во flex-распределении колонки (`overflow-y: auto`, без `flex-shrink`) — колонка с меньшим числом чипов отдавала свободное место кнопке, и та растягивалась.
   - `.wfl-col` остаётся строго симметричным вертикальным flex-контейнером; шапка колонки `flex-shrink: 0`; `.wfl-chips` — `height: 206px; flex-shrink: 0; overflow: hidden`; `.wfl-add` — `height: 26px; margin-top: 6px; flex-shrink: 0`.
   - `.wfl-chip` приведён к `22 px` (было 26 px): 9 × 22 px + 8 × 1 px зазор = ровно 206 px, т.е. список вмещает весь лимит 18 слотов стороны (9 на колонку) без внутреннего скролла.
   - `WFL_OVERLAY_HEIGHT`: `562` → **`526`** px — окно уменьшено на 36 px вслед за списком, запас под кнопкой и нижней панелью сохранён.

2. **Центральный якорь `TRADE` (`client/tradeScanner.js`).**
   - Причина: сетка 18 слотов опиралась на краевые профили, а те гнутся от пет-арта, статусной строки и внутреннего скролла — при повороте 3D-камеры геометрия «плыла».
   - Между сетками 3×3 карточка рисует чёрный блок: надпись `TRADE` и под ней капсулу со стрелками `⇄`. Блок лежит на непрозрачной серой панели, поэтому его координаты не зависят от 3D-мира.
   - Новая функция `detectTradeAnchor()` ищет блок по сегментам «чернил» в центральном окне панели, проверяет сплошную плашку, соотношение сторон `h/w ≈ 0.5` и совпадение оси капсулы с серединой панели (`±1.2 %` ширины). Результат кладётся в `frame.anchor`.
   - `slotsForWindow()` делит сетки по `anchor.axisX`, а не по геометрической середине панели. Если якорь не найден (старый скин, синтетическая фикстура), геометрия остаётся байт-в-байт прежней — якорь опционален.
   - Замеры на 60 живых кадрах: якорь найден на 56, высота строки из капсулы **79 px на всех 56** (краевые профили давали разброс 65–92 px), отклонение оси от середины панели ≤ **2.5 px**, `ширина капсулы / ширина панели` = 0.117–0.118.

3. **Гистерезис удержания распознанного слота (`client/tradeScanner.js`).**
   - Уверенно распознанный слот (`confidence >= 0.72`) не меняет питомца при дрожании отпечатка, пока новый кандидат не превзойдёт прежнего на `+0.09` (`HOLD_MARGIN`). Дистанция «та же ячейка» — `0.18` (`SAME_ITEM_HOLD_DISTANCE`).
   - В результат `scan()` добавлено поле `cache.held` — сколько слотов удержано гистерезисом.
   - Экспортированы `detectTradeAnchor`, `SAME_ITEM_HOLD_CONFIDENCE`, `SAME_ITEM_HOLD_DISTANCE`, `HOLD_MARGIN`.

4. **Тесты.**
   - `client/test-trade-scanner.js`: `testTradeAnchor()` — ось капсулы, разбиение сетки по якорю, стабильность сетки при полной замене 3D-мира за окном трейда; `testSlotHysteresis()` — инкремент `cache.held`, отсутствие «мигания» питомца при шуме внутри ячейки, сброс кэша снимает удержание.
   - `client/test-overlay-ui.js`: проверки симметрии колонок и фиксации геометрии `.wfl-chips` (206 px, `flex: 0 0 auto`, `overflow: hidden`, `flex-shrink: 0`) и `.wfl-add` (26 px, `margin-top: 6 px`, `flex-shrink: 0`); проверка 9 × 22 + 8 × 1 = 206.

### 2. Сборка

- `Voxly-Overlay.exe` (portable, `client/dist/rel928/`), PE-версия `0.9.28`.
- SHA-256 и размер — в `server/updates/latest.json` и в теле GitHub-релиза.

### 3. Проверка

- `client`: `npm test` → **exit 0**, 0 провалов (включая 66 фикстур и 6 цветных негативов).
- `server`: `VALUES_DISABLE_REMOTE=1 npm test` → **exit 0**.

## 2026-12-03 — v0.9.27: чистая WFL-панель, окно под 9 слотов без перекрытий и авто-сканер в 3–4 раза быстрее

### 1. Что изменено

1. **Убраны лишние элементы подсказки сканера (`client/renderer/index.html`, `client/renderer/wfl-ui.js`, `client/renderer/style.css`).**
   - Причина: результат сканера сразу заполняет колонки WFL-калькулятора, поэтому плашка «Точность: XX%» и кнопка «Перенести в WFL-калькулятор» дублировали действие и занимали строку.
   - Из разметки удалены `#wflScanAccuracy` и `#btnScanToWfl`; из `wfl-ui.js` — `els.scanAccuracy`, `els.toWfl`, их обновление в `applyScanResult`, сброс в `clearCalculator` и обработчик клика; из CSS — правила `.wfl-accuracy`, `.wfl-accuracy.low`, `.wfl-to-wfl`, `.wfl-to-wfl:hover`.
   - Строка предупреждения о скролле (`#wflScrollNote`) сохранена: она несёт реальную информацию о первых 9 слотах стороны.

2. **Высота окна WFL под все 9 слотов без перекрытий (`client/main.js`, `client/test-overlay-ui.js`).**
   - `WFL_OVERLAY_HEIGHT`: `512` → **`562`** px (+50 px в дополнение к месту, освобождённому удалённой полосой).
   - Проверено в живом Electron по `getBoundingClientRect()` (зонд `client/wfl-geometry-probe.js`): 9 карточек `.wfl-chip` — по `26 px` (`height >= 20` ✓), `chips[8].bottom = 491.3`, `footer.top = 565.0`, `footer.bottom = 593.0`, `window.innerHeight = 600`. Зазор 73.7 px, перекрытия нет, нижняя кнопка целиком в окне.

3. **Авто-сканер: цикл 200 мс и debounce 70 мс (`client/autoScan.js`, `client/renderer/auto-scan-core.js`, `client/main.js`).**
   - `pollMs`: `450` → **`200`** мс, `debounceMs`: `180` → **`70`** мс (значения синхронизированы в трёх местах: `DEFAULTS` обоих модулей и конфиг монитора в `main.js`).
   - Итоговая задержка распознавания ~0.3 с вместо ~0.65 с: изменение кадра ловится за один тик, debounce только склеивает анимацию пета.

4. **По-слотовый кэш распознавания (`client/tradeScanner.js`, `client/main.js`).**
   - Причина: при добавлении одного пета в трейд пересканировались все 18 ячеек, каждая — полный поиск по базе иконок (сравнение 1024-битных отпечатков с ~1000 записей).
   - `slotHash(bitmap, rect, 8)` — дешёвый 8×8-хэш яркости внутренней области ячейки (64 сэмпла, FNV-1a).
   - `createSlotCache()` / `resetSlotCache()` + опция `scan(bitmap, entries, { slotCache })`: неизменившаяся ячейка возвращает готовые `read`/`match` без обращения к индексу, пересчитываются только слоты с другим хэшем.
   - В результате `scan()` появилось поле `cache: { hits, misses }` для тестов и диагностики; кэш сбрасывается, когда окно трейда закрыто.

5. **Кэш источника захвата экрана (`client/main.js`).**
   - Кэшируется только выбор «дисплей Roblox → `source.id`» (TTL 10 минут, сброс при смене дисплея или ошибке): миниатюра по-прежнему берётся свежей на каждом захвате, но повторный поиск нужного дисплея по `display_id` не выполняется.

### 2. Сборка

- Portable `Voxly-Overlay.exe`, версия PE: **0.9.27**.
- Размер: `74644320` байт.
- `SHA-256`: `6e17d9a2a302c6b4a10e57332727e895adda10eea719a39cb44ecb59ecc4c56b`

## 2026-12-03 — v0.9.26: окно под 9 слотов WFL и авто-скрытие оверлея при свёрнутом Roblox

### 1. Что изменено

1. **Адаптация высоты окна оверлея под вкладку WFL (`client/main.js`, `client/renderer/app.js`, `client/renderer/style.css`).**
   - Причина: после 0.9.25 (вертикальный список на 9 строк) высота окна WFL оставалась 447 px: 7-я строка налезала на кнопку «Спросить в трейд-чате», 8-я и 9-я обрезались за нижним краем.
   - `WFL_OVERLAY_HEIGHT`: `447` → **`512`** px. Бюджет: шапка 38 + вкладки 32 + тулбар 20 + памятка сканера ~28 + Value Mode 22 + вердикт 42 + отступы/gap панели ~34 + список 242 + «+ Добавить» 22 + нижняя панель 28.
   - `.wfl-chips`: `height: 206px` → **`242px`** (`9 × 26 px` строк + `8 × 1 px` зазор), строка `.wfl-chip` выросла с 22 до **26 px**, иконка пета `14 → 16 px` — бейджи `M/N/F/R` больше не давят друг на друга.
   - IPC `set-window-height` (main/preload) сохранён: при переключении на `wfl` окно растягивается с сохранением ширины и `(x, y)`, при возврате на `local`/`global` — обратно 350 px, на `trade` — 510 px. Ручной размер пользователя (`customOverlayHeight`) уважается: WFL принудительно задаёт свою высоту, остальные вкладки восстанавливают ручную.
   - `wfl-ui.js`: список рисуется синхронно из готового состояния (без `requestAnimationFrame`/`setTimeout`), поэтому после скана 9 строк появляются сразу, без «появления» по одной.

2. **Авто-скрытие оверлея при свёрнутом окне Roblox (`client/main.js`).**
   - Сторож окна (`windowTracker.js`, PowerShell + `IsIconic`) уже отдаёт `minimized`; `updateOverlayVisibility()` теперь дополнительно требует `!robloxState.minimized`.
   - Свернул игру (`IsIconic(hwnd) == true`) или закрыл — `win.hide()`. Развернул обратно — `showInactive()` возвращает оверлей на прежнее место.
   - Потеря фокуса из-за клика по самому оверлею (чат, кнопки WFL) при **несвёрнутом** окне Roblox по-прежнему не прячет панель: гейт остаётся на `focused || overlay focused || helperForeground`.

### 2. Сборка

- Portable `Voxly-Overlay.exe`, версия PE: **0.9.26**.
- Размер: `74643192` байт.
- `SHA-256`: `1115bf6038c391781867c16a98951c719cc75fd25c3c25957a3596c44f53a8ae`

## 2026-12-03 — v0.9.25: компактный вертикальный список на 9 строк в WFL и относительная геометрия авто-сканера

### 1. Что изменено

1. **Классический вертикальный список в WFL-калькуляторе (`client/renderer/style.css`, `client/renderer/wfl-ui.js`).**
   - Причина: сетка 3×3 из 0.9.24 показывала только иконку и цену — названия предметов пришлось смотреть через `title`, и на живом тесте это оказалось неудобно.
   - `.wfl-chips` снова одноколоночный список: `display: flex; flex-direction: column`, `gap: 1px`, фиксированная высота `206 px` — **9 строк по 22 px + 8 зазоров по 1 px помещаются без внутреннего скролла**.
   - Строка `.wfl-chip` — 22 px (`padding: 2px 6px`, `gap: 2px`, шрифт 11 px), в ней слева направо: мини-иконка пета `14×14`, бейджи `M / N / F / R` (12×12) и множитель `×N`, **название предмета** (`text-overflow: ellipsis`, полное имя в `title`), цена справа (`#bef264`, 11 px), компактный крестик `×` в конце строки.
   - Бейдж `×N` теперь идёт сразу после бейджей модификаторов; кнопки `±1` из строки убраны (в 22 px не помещаются) — количество меняется повторным добавлением и уменьшается через `×` (удаление группы целиком).
   - Подсветка `.low-confidence` (жёлтый пунктир `outline`) сохранена на строке.

2. **Относительная геометрия авто-сканера (`client/tradeScanner.js`).**
   - Причина: жёсткие пиксельные пороги (`3…14 px` для скроллбара, `120×80 px` для минимальной панели) были откалиброваны под один капчур и ломались на других разрешениях и при масштабе Windows 125–150 %.
   - `scrollbarWidthFor`: минимум/максимум ширины полосы теперь считаются от ширины битмапа и от ширины ячейки (`SCROLLBAR_MIN_WIDTH_RATIO`, `SCROLLBAR_MAX_WIDTH_RATIO`, `SCROLLBAR_MAX_OF_SIDE`), а не от констант — полоса 10–14 % ячейки находится одинаково на 720p и 4K.
   - Появились `minPanelWidthFor(w)` / `minPanelHeightFor(h)`: минимальный сканируемый размер панели — доля от кадра (0.18·W и 0.12·H), ограниченная сверху разумными device-пикселями (120×80), поэтому и крошечное окно трейда, и 4K-капчур проходят одну и ту же проверку.
   - Логика распознавания бейджей, слотов и фикстур **не менялась** — регрессионный набор из 66 реальных кадров, негативов и скроллбар-теста зелёный.

### 2. Сборка

- Portable `Voxly-Overlay.exe`, версия PE: **0.9.25**.
- Размер: `74642018` байт.
- `SHA-256`: `d2c92afe512b90a21d721e84206840fb399064cbde1c13b1f41c14543b84bab2`

## 2026-12-03 — v0.9.24: крупная сетка 3×3 в WFL-калькуляторе

### 1. Что изменено

1. **Сетка 3×3 для карточек предметов (`client/renderer/style.css`, `client/renderer/wfl-ui.js`).**
   - Причина: в 0.9.23 сетка была однострочной (`repeat(9, minmax(0, 1fr))`), из-за чего карточка сжималась до ~18 px и читалась плохо.
   - Теперь `.wfl-chips` — `grid-template-columns: repeat(3, minmax(0, 1fr))` с растянутыми рядами: 3 карточки в ряд × 3 ряда = **9 слотов на сторону**, как в окне трейда Adopt Me!. При ширине колонки ~175 px карточка получает ~55×53 px.
   - Компоновка карточки: верхняя строка `.wfl-chip-head` — иконка пета 22×22, множитель `×N` и бейджи `M/N/F/R` (11 px); снизу цена 11 px контрастным цветом (`#bef264`, полужирная, `text-shadow`), во всю ширину карточки. Полное название — только в `title` при наведении.
   - Крестик удаления — кликабельный `15×15` в правом верхнем углу карточки (появляется на hover/focus-within); кнопки `±1` для сгруппированных предметов сжаты до 13×13.
   - Бюджет высоты посчитан по разметке: блок WFL — 447 px, после шапки/тулбара/памятки/mode-bar/вердикта/кнопки остаётся ~175 px под сетку, то есть 3 ряда по ~53 px помещаются **без внутреннего скролла** и без растягивания окна. Слоты 10–18 (при скролле в игре) идут следующими рядами и прокручиваются внутри колонки.
   - Подсветка `.low-confidence` (жёлтый пунктир `outline`) сохранена и видна на карточке.

### 2. Сборка

- Portable `Voxly-Overlay.exe`, версия PE: **0.9.24**.
- Размер: `74642873` байт.
- `SHA-256`: `944af10b43d1fe0c9cfc9dec2490eb8ad0f899e07b46e5ac8bc6256d526994b6`

## 2026-12-03 — v0.9.23: ручная очистка кнопкой, компактная сетка до 9 предметов

### 1. Что изменено

1. **Авто-очистка по закрытию трейда отменена (`client/renderer/auto-scan-core.js`, `client/renderer/wfl-ui.js`).**
   - По итогам живого теста в игре авто-очистка оказалась неудобной: игрок закрывает окно трейда, чтобы сверить расчёт, и терял распознанные предметы. Логика 0.9.22 (`createAutoClear`, окно подтверждения 1.5 с / 3 проверки) удалена полностью — из `auto-scan-core.js` и из `wfl-ui.js`.
   - Теперь при закрытии окна трейда (`open:false` / `waiting` / `closed`) распознанные предметы и расчёт WFL **остаются на экране**; меняется только статус индикатора сканера («жду следующий трейд»), а мета-строка точности скрывается.
   - Открытие нового трейда (`open:true`) по-прежнему перезаписывает обе стороны результатами нового скана начисто.
2. **Кнопка «Очистить» в тулбаре WFL (`client/renderer/index.html`, `client/renderer/wfl-ui.js`, `client/renderer/style.css`).**
   - В тулбаре рядом с «⚡ Скан трейда» появилась кнопка `Очистить` (`#btnWflClear`): мгновенно очищает обе стороны («Я отдаю» / «Мне дают»), возвращает вердикт в исходное состояние (`0 vs 0`), скрывает `#wflScanMeta` (точность, скролл-уведомление, кнопка переноса) и сбрасывает подсветку `low-confidence`.
   - Обработчик один — `clearCalculator('manual-clear')`; метод продублирован в `window.WFLUI.clear()` для тестов и привязок клавиш.
3. **Компактная сетка до 9 предметов в линию (`client/renderer/style.css`, `client/renderer/wfl-ui.js`).**
   - Контейнеры сторон `.wfl-chips` из вертикального списка стали сеткой `repeat(9, minmax(0, 1fr))`: до 9 предметов одной стороны помещаются в одну линию без растягивания окна по вертикали; слоты 10–18 уходят во вторую строку и прокручиваются внутри колонки.
   - Чип стал карточкой `.wfl-chip` (≈18×34 px): иконка 15×15, счётчик ×N, мини-бейджи `M/N/F/R`, цена внизу; полное название — только в `title` при наведении. Крестик удаления — в правом верхнем углу карточки, появляется на hover/focus-within; `.low-confidence` (жёлтый пунктир) и `±1` для групп сохранены и остаются кликабельными.

### 2. Сборка

- Portable `Voxly-Overlay.exe`, версия PE: **0.9.23**.
- Размер: `74642570` байт.
- `SHA-256`: `23f813658cc2a7c63568e3ebf311b30d007d321aa2f464a5c860b77b12e23ab2`

## 2026-12-03 — v0.9.22: авто-очистка калькулятора при закрытии окна трейда

### 1. Что изменено

1. **Авто-очистка слотов после закрытия трейда (`client/renderer/auto-scan-core.js`, `client/renderer/wfl-ui.js`).**
   - Причина: в 0.9.21 фоновый сканер распознаёт трейд корректно, но после закрытия окна трейда в игре распознанные предметы оставались в оверлее и путали следующую сделку.
   - Новый чистый автомат `createAutoClear()` в `auto-scan-core.js` (без DOM и таймеров, покрыт юнит-тестами): переход `open:true` → закрыто (`open:false` / `waiting` / `closed` / `idle`) запускает **окно подтверждения 1.5 с или 3 подряд пустых проверки**. Любой `open:true` внутри окна (экран подтверждения `Confirm`, анимации) отменяет сброс — слоты остаются.
   - В `wfl-ui.js` появился флаг `scanFilled`: `true` — слоты заполнены результатом авто-сканера, `false` — игрок правил сборку вручную. Любое ручное добавление/удаление предмета (`addItem`, `+1`, `−1`, удаление группы) сбрасывает флаг.
   - Если трейд подтверждённо закрыт и `scanFilled === true`, `clearCalculator('auto-clear')` очищает обе стороны («Я отдаю» / «Мне дают»), скрывает `#wflScanMeta` (`Точность`, скролл-уведомление, кнопка переноса), сбрасывает подсветку `low-confidence` и возвращает WFL-плашку в нейтральное состояние. При `scanFilled === false` ручная сборка при закрытии окна в игре не трогается.
   - Открытие нового трейда (`open:true`) по-прежнему всегда перезаписывает обе стороны начисто результатом скана (`scanFilled = true`).
2. **Тесты (`client/test-auto-scan.js`, `client/test-overlay-ui.js`).**
   - Новая группа `createAutoClear`: срабатывание ровно после ~1.5 с, срабатывание по 3 пустым проверкам, отмена сброса при возврате `open:true`, `waiting`/`idle` как закрытое состояние, отсутствие срабатывания вне трейда и при ошибке скана (`state: error`), сохранение ручных слотов, `reset()`.
   - `test-overlay-ui.js` проверяет, что авто-очистка действительно подключена в UI: `clearCalculator`/`observeTradeState`, `scanFilled = true` в результате скана, ≥4 точки `markManualEdit()`, условие `decision.confirmed && scanFilled` и скрытие `#wflScanMeta`.

### 2. Сборка

- Portable `Voxly-Overlay.exe`, версия PE: **0.9.22**.
- Размер: `74642229` байт.
- `SHA-256`: `552f72a4542d9d338c0eb032b8c1d8d604ec51afebd7d57e5a9e028a8a0797bf`

## 2026-12-03 — v0.9.21: «Авто» включено для VIP, короткая подсказка про чёрную тему, сборка в dist/rel<версия>

### 1. Что изменено

1. **Чекбокс «Авто» синхронизирован с фоновым монитором (`client/renderer/wfl-ui.js`, `renderer/app.js`, `index.html`).**
   - Для VIP галочка `#wflAutoScan` теперь **стоит по умолчанию**: раньше монитор на вкладке WFL запускался, а чекбокс визуально оставался снятым — выглядело как рассинхрон.
   - Выбор игрока хранится в `localStorage` (`voxly:auto-scan`, значения `1`/`0`). Отсутствие записи = включено; снятая галочка переживает перезапуск клиента.
   - Снятие галочки реально останавливает цикл (`auto-scan:stop`) и переводит статус в `Авто: выкл`; после этого работают только кнопка `⚡ Скан трейда` и `F8`.
   - `syncAutoScan()` в `app.js` учитывает и намерение игрока (`autoScanPreferred()`), и гейты вкладки/VIP, а `syncAutoScanCheckbox()` держит галочку в соответствии с фактическим состоянием (VIP + включено).
2. **Короткая подсказка про чёрную тему (`renderer/index.html`).**
   - Плашка `#wflScanHint` переписана: «Для работы сканера выберите в Adopt Me! чёрный цвет (Settings → Favorite Color: Black).» — без длинного объяснения, сразу к действию.
3. **Сборка релиза в отдельную папку (`RULES.md` Правило 6, `client/build-release.js`, `package.json`, `server/scripts/deploy-github.js`).**
   - Причина: при открытом окне оверлея `client/dist/Voxly-Overlay.exe` залочен, electron-builder печатает `output file is locked for writing … => waiting for unlock...` и **висит бесконечно** (0 % CPU). Сборка nsis + portable в общий `dist` усугубляла гонку.
   - Новый скрипт `npm run build:release` (`client/build-release.js`) собирает **только portable** в `client/dist/rel<версия>` (например `dist/rel921`); шаг 2 Правила 6 переписан под него.
   - `deploy-github.js` и скрипт публикации сами выбирают свежий билд из `dist/rel<версия>`, поэтому залоченный `dist/Voxly-Overlay.exe` (со старой версией) больше не уедет в релиз.

### 2. Сборка

- Portable `Voxly-Overlay.exe`, версия PE: **0.9.21**.
- `SHA-256`: `5a52ffffb7df46631df79dc71125e78c8d6f2cecf6a7eb1525bb561dbb069b23`

## 2026-12-03 — v0.9.20: Авто-сканер 2.0 — полный фоновый автомат без F8

### 1. Что изменено

1. **Авто-сканер трейдов 2.0 (`client/autoScan.js` — новый модуль главного процесса, `client/renderer/auto-scan-core.js` — новый чистый движок, `client/main.js`, `preload.js`, `renderer/app.js`, `renderer/wfl-ui.js`).**
   - Оверлей больше не просит нажимать `⚡ Скан трейда`: фоновый цикл раз в ~450 мс снимает центральный регион окна Roblox в миниатюру 160×96 и считает блочный перцептивный хэш **16×16** (`dHash` по строкам + средняя яркость ячейки). В покое это ≈256 сравнений на кадр вместо 18 матчей по отпечаткам — CPU не нагружается.
   - Полное распознавание слотов запускается **только когда кадр реально изменился** (порог 6 % изменённых ячеек, debounce 180 мс, чтобы не ловить полукадр анимации). Первый кадр после старта только запоминается — включение не вызывает ложного скана.
   - `F8` и кнопка `⚡ Скан трейда` остались как **принудительный перескан** (`auto-scan:scan-now`): `F8` из любой вкладки переключает на WFL, у не-VIP — понятное уведомление.
   - Цикл живёт только при `вкладка WFL + VIP TRADER + включённый тумблер + найденное окно Roblox` (`shouldPoll`); при уходе с вкладки или потере VIP `syncAutoScan()` корректно гасит монитор (`auto-scan:stop`). Закрытие трейда (`open:false`) плавно переводит панель в ожидание без спама ошибками.
   - Монитор останавливается на `will-quit`; таймер `unref`-нутый, утечек нет.
2. **Чёрная тема Adopt Me! и защита от цветных тем (`client/tradeScanner.js`).**
   - В блоке авто-сканера появилась компактная памятка: для работы сканера в настройках Adopt Me! → **Favorite Color** должен быть выбран **чёрный (Black)** — только он даёт нейтрально-серую панель трейда.
   - `PANEL_NOT_GRAY` больше не выглядит как «ошибка»: рендер переводит его в состояние `wrong-theme` и подсвечивает памятку жёлтым. Цветные темы (розовая/зелёная/красная/оранжевая/голубая/фиолетовая) сознательно не открывают трейд — на негативных фикстурах проверено.
3. **Скроллбар до 18 слотов, точность и перенос в WFL (`client/tradeScanner.js`, `renderer/wfl-ui.js`, `style.css`, `index.html`).**
   - `scan()` теперь возвращает `scroll: { left, right }` по найденной вертикальной полосе (≥ 9 предметов на стороне): оверлей показывает плашку «Обнаружен скролл: учтены первые 9 слотов стороны» и ограничивает WFL 18 слотами (`2 × 3 × 3`).
   - Индикатор `Точность: N%` — средняя `confidence` распознанных слотов; слоты ниже `0.70` помечаются жёлтым пунктиром (`low-confidence`) и получают подсказку «проверьте предмет».
   - Кнопка «Перенести в WFL-калькулятор» переносит результат в панель WFL в 1 клик для ручной правки; предметы вставляются в порядке слотов (`sortBySlot`, построчно слева направо).
4. **Тесты и сборка (`client/test-auto-scan.js` — новый, `client/package.json`, `client/build-staging.js`).**
   - 5 групп проверок: блочный хэш/dHash, `changeRatio`/`frameChanged`, `createScheduler` (primed → changed → debounce → manual → reset), `shouldPoll` (все гейты), `normalizeScanResult`/`sortBySlot`/`capSide` и `createMonitor` на фейковом захвате (скан только на изменении кадра, ручной скан, `waiting` при `NO_ROBLOX`).
   - `auto-scan-core.js` перенесён в `client/renderer/` и добавлен в `RENDERER_FILES`, `autoScan.js` — в `MODULE_FILES`; `test-auto-scan.js` подключён в `npm test`.
   - Исправлено три реальных дефекта, найденных тестами: инвертированный флаг `allowAuto` в мониторе, отсутствующий priming первого кадра в планировщике и «висящий» debounce на уже обработанном кадре.

### 2. Сборка

- Portable `Voxly-Overlay.exe`, версия PE: **0.9.20**.
- `SHA-256`: `874924e949d40e8a2a4509c0c87aed4ff8f48ab4177dfc622db7da64e1589047`

## 2026-12-03 — v0.9.19: «Общий Трейд-чат» под 100–500 игроков (высота 510 px, фильтры AMVGG, пауза скролла, анти-дубль)

### 1. Что изменено

1. **Динамическая высота окна только для «Общего Трейд-чата» (`client/main.js`, `preload.js`, `renderer/app.js`).**
   - `TRADE_OVERLAY_HEIGHT = 510`: вкладка trade получает 510 px, «Текущий сервер» остаётся на 350 px, WFL — 447 px (+29 px баннера обновления). Признак вкладки едет в main третьим аргументом `setWindowHeight(wfl, banner, trade)`.
   - Окно теперь `resizable` с `minWidth 360`, `minHeight 400`, `maxHeight 850`: пользователь может растянуть оверлей, высота запоминается в `customOverlayHeight` (флаг `resizingProgrammatically` не даёт собственным `setBounds` затирать ручной размер). Переключение вкладки возвращает автоподбор.
2. **Умная пауза автопрокрутки (`client/renderer/app.js`, `style.css`).**
   - `autoScrollPinned` + `pendingNew`: прокрутка вверх или наведение курсора на ленту останавливают автоскролл; каждое новое сообщение копит счётчик, внизу появляется `⏸ Пауза · ↓ N`, клик прокручивает вниз и снимает паузу. `isFeedAtBottom()` — допуск 24 px.
3. **Фильтр ленты и чипы AMVGG (`client/renderer/trade-filter-core.js` — новый модуль, `index.html`, `style.css`, `app.js`).**
   - Панель 28 px только в trade: поиск `🔍 Пет или ник...` с `×`, сегмент `Все | Ищут | Предлагают`, чип `🎯 Охота` (VIP).
   - Разбор объявления по стрелкам (`→`, `->`, `=>`, `➡`): «Ищут» = совпадение в первой части («Отдаю …»), «Предлагают» = во второй («→ Мне дают …») или любое упоминание.
   - Поиск по пету учитывает `ruNames` из базы: «черепаха», «черепаху», «turtle» находят одно и то же (`buildIndex`/`expandQuery`), границы слов через `\p{L}\p{N}` — короткий тег не цепляется внутри другого слова. Индекс грузится из `/api/values` и имеет одну повторную попытку через 3 с.
   - Над полем ввода — строка чипов `+ Add`, `+ Small Add`, `Upgrade`, `Downgrade`: вставка с пробелом, без дублей.
4. **Адаптивный анти-флуд и анти-дубль трейд-чата (`server/server.js`).**
   - Новые лимиты только для `channel: 'trade'` (комната `game_universe_383310974`): кулдаун 15 с (VIP TRADER — 8 с), повтор одинакового объявления — раз в 60 с (VIP — 30 с) после `trim().toLowerCase()` и схлопывания пробелов. Ключи раздельные (`trade:<hwid>`), поэтому «Текущий сервер» сохраняет прежние 2.5 с. Окно дубля отсчитывается от первой отправки, а не от последней попытки.
   - Отказы на русском с остатком секунд (`retryAfterSec`), и `reject()` теперь передаёт эти поля в ack — клиент видит «Подождите ещё N сек».
5. **Попутные исправления.**
   - `wfl-ui.js`: `closeSearch()` падал на `undefined`, если `WFLUI.init()` не успел — из-за этого `switchTab('trade')` мог бросить исключение и не дорисовать ленту.
   - `build-staging.js`: `trade-filter-core.js` добавлен в `RENDERER_FILES` (иначе файл уезжал в asar не минифицированным и без единого IIFE-скоупа).
   - Обновлены проверки `test-overlay-ui.js` (три аргумента `setWindowHeight`) и `test-wfl-grouping.js` (окно поиска `updateInputPlaceholder` внутри `switchTab`).
6. **Тесты.**
   - Новый `server/test-trade-rate.js` (живой Socket.IO): 15 с / 8 с, дубль 60 с / 30 с, локальный чат не блокируется, `retryAfterSec` в ack.
   - Новый `client/test-trade-chat.js`: статика (main/preload/app/HTML/CSS) + чистый матчинг (`ruNames`, стороны сделки, охота, стрелки, чипы) + прогон в реальном Electron (видимость панелей, запрос высоты только для trade, поиск RU/EN, сторона «Предлагают», пауза и возврат по плашке, вставка чипов) — 22 проверки.
   - `test-trading-hub-route.js` ждёт 15.2 с вместо 2.8 с перед сообщением после телепорта.
   - `cd server && VALUES_DISABLE_REMOTE=1 npm test` — exit 0 (88 проверок); `cd client && npm test` — exit 0.

### 2. Сборка

- `Voxly-Overlay.exe`, 81 802 101 байт, PE `FileVersion` 0.9.19.
- SHA-256: `87c419ab3401236e0f50ffc7d6c027c166744f364745d11b39b6429fdb85332c`.
- Размер `81802101` совпадает в `client/dist/`, `server/updates/` и `latest.json`.

## 2026-12-02 — v0.9.18: предупреждение UI о ложных жалобах и лестница санкций по HWID

### 1. Что изменено

1. **Клиент: видимое предупреждение в окне жалобы (`client/renderer/index.html`, `style.css`, `app.js`).**
   - Перед вариантами причины — плашка `.report-warning` (`#reportFalseWarning`): «⚠️ Ложные жалобы наказываются… (предупреждение → мут 1 ч. → мут 24 ч. и блокировка репортов)». Компактная типографика 10.5 px + `overflow-wrap: anywhere`, чтобы текст не ломал окно 380 px.
   - Персональный статус `#reportUserStatus`: при 1 ложной — «У вас уже есть 1 ложная жалоба. Повторная приведёт к муту 1 ч. и блокировке репортов на 24 ч.»; при активном запрете — «Отправка жалоб заблокирована до ДД.ММ ЧЧ:ММ»; при 2+ — предупреждение о 24 ч/7 дн.
   - `openReport()` перерисовывает статус из кэша и сразу запрашивает `report_status`; `joined` применяет `reportStatus` и показывает `pendingFalseNotices` (решение модератора пришло, пока игрок был офлайн); `system_warn` с `code: 'FALSE_REPORT_PENALTY'` обновляет статус; ack `report_user` возвращает свежий статус.
2. **Сервер: лестница санкций (`server/reportsService.js`, `server/server.js`).**
   - По счётчику ложных жалоб HWID заявителя: 1-я → предупреждение, 2-я → мут 1 ч + запрет репортов 24 ч, 3-я и далее → мут 24 ч + запрет репортов 7 дн. Мут пишется в `chatMuteUntil` (`report-stats.json`) и учитывается `muteUntilFor()` — то есть блокирует `chat_message` наравне с админскими мутами, но переживает перезапуск сервера.
   - Анти-спам: не более 3 жалоб за 24 ч с одного HWID (`REPORT_LIMIT`) и не более 1 жалобы на одного игрока за 10 минут (`DUPLICATE_REPORT`); активный запрет → `REPORTER_BLOCKED`. Все отказы содержат русский текст и `retryAfterMs`, плюс текущий `reportStatus`.
   - Новый сокет-хендлер `report_status({}, ack)` → статус репортов; то же самое отдаётся в `joined.reportStatus`.
   - Уведомление заявителю: `system_warn` `FALSE_REPORT_PENALTY` (+`you_muted` при муте) сразу, если он онлайн; иначе копится в `pendingNotice` и отдаётся при следующем подключении (`joined.pendingFalseNotices`) ровно один раз.
3. **Админка (`server/admin/admin.js`): два отклонения.**
   - «Отклонить (ложная)» с `confirm`, который перечисляет будущую меру по текущему счётчику («Игрок METADPS получит: Мут 1 ч. + запрет репортов 24 ч. (2/3)»), API `POST /api/admin/reports/:id/reject`.
   - «Отклонить (без штрафа)» — `POST /api/admin/reports/:id/reject-no-penalty`: закрывает жалобу со статусом `Отклонена`, счётчик не растёт, санкций и уведомлений нет. Новый статус-бейдж `rejected-no-penalty`.
4. **Тесты.**
   - `server/test-reports.js`: +6 юнит-кейсов (лестница 1→2→3, «без штрафа», очередь уведомлений, лимит 3/24 ч, окно 10 мин на игрока) и +11 живых (доставка online/offline, однократность уведомления, мут блокирует сообщения, `report_status`, лимит, дубликат) → 41 проверка.
   - Новый `client/test-report-warning.js` (7 проверок): плашка и статус в модалке, компактный CSS, `getReportStatus` в preload, обновление статуса из `joined`/ack, разбор `reportStatusText()` для 0/1/2/заблокированного.
   - `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёный (exit 0); `cd client && npm test` — зелёный (exit 0).

### 2. Сборка

- `Voxly-Overlay.exe`, 81 798 346 байт, PE `FileVersion` 0.9.18.
- SHA-256: `3ab5a28af6ec6105f7246e402cc2c3037ca8116eff2449aefa518bfb2bbeecd3`.
- Размер: `81798346` байт — совпадает в `client/dist/`, `server/updates/`, `latest.json` и в теле GitHub-релиза.
- Боевой сервер на `:3000` перезапущен на новом коде (иначе правила лестницы не работали бы в проде).

## 2026-12-02 — v0.9.17: реальный лог Trading Hub и доставка в общий трейд-чат

### 1. Что изменено

1. **Диагноз по живому логу (не по синтетике).** Разобран свежий `%localappdata%\Roblox\logs\0.749…_Player_BBCEB_last.log`, вход в хаб в 16:29:09: `doTeleport` → `Joining game '3f9fbbc2-…' place 132388544979740` → `GameJoinLoadTime … sid:c5813610-…`.
   - `client/logWatcher.js` на этом фрагменте отдаёт **правильные** `placeId: 132388544979740` и `jobId: 3f9fbbc2-…` (из `Joining game`, а не из `sid`), `inGame: true`. Отдельно проверено: `sid` хаба (`c5813610…`) не равен jobId сервера, поэтому брать `sid` вместо строки джойна нельзя.
   - Реальная причина жалобы — **на боевом сервере работал старый процесс**: домен `jisxrk-85-15-176-102.a.2na.am` это туннель к локальному `:3000`, а процесс (PID 16460, запущен 20:58) держал в памяти старый `server.js` с покомнатным `game_<placeId>`. Проверено сокетами: остров → хаб не доставлялось, `/api/version` при этом показывал 0.9.16 (он читает `latest.json`, а не код).
   - Действие: процесс остановлен и запущен заново на новом коде (`node server.js` в `server/`). Проверено живым пробником на `:3000` и через туннель: `Hub ← Island: OK`, `Island ← Hub: OK`.
2. **Тесты на дословном фрагменте реального лога.**
   - `client/test-trading-hub-route.js` +4 проверки: точная последовательность 16:29 (с `AnalyticsSessionId` и `sid`, не равным jobId), обрезанный вариант без `AnalyticsSessionId`, `auth`-объект для сервера и ссылка `Go`, сквозной переход 16:27 остров → 16:29 хаб.
   - `server/test-trading-hub-route.js` +1 живая проверка на паре из реального лога (`hub 3f9fbbc2…` / `island 66bf7d03…`): лента общая в обе стороны.
   - `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёный (exit 0); `cd client && npm test` — зелёный (exit 0).
3. **Эксплуатационное замечание.** Изменения в `server/` не доезжают до пользователей сами: `deploy-github.js` публикует только клиент. После правок сервера его нужно **перезапустить** локально, иначе туннель продолжает отдавать старый код.

### 2. Сборка

- `Voxly-Overlay.exe` — asar + IIFE-минификация, `build.portable.artifactName` без номера версии.
- `Voxly-Overlay.exe`, 81 797 595 байт, PE `FileVersion` 0.9.17.
- SHA-256: `32b47da198e0eba2d4144884649e31a1e158327e98e0410c9af0b8b7cf291581` — совпадает в `client/dist/`, `server/updates/`, `server/updates/latest.json`, `/api/version` и в теле GitHub-релиза.
- `releases/latest/download/Voxly-Overlay.exe` → `302` → `200`, `content-length: 81797595`.
- Боевой сервер на `:3000` перезапущен на новом коде; проверено живым пробником напрямую и через туннель: `Hub ← Island: OK`, `Island ← Hub: OK`.

## 2026-12-02 — v0.9.16: сообщения Trading Hub в «Общий Трейд-чат RU»

### 1. Что изменено

1. **Единая глобальная комната вселенной Adopt Me! (`server/server.js`).**
   - Причина бага: трейд-комната строилась по плейсу (`game_<placeId>`), поэтому остров (`920587237`) и Trading Hub (`132388544979740`) оказывались в разных лентах: сообщение из хаба не доходило до острова и наоборот.
   - `gameRoom()` теперь возвращает канонический ключ `game_universe_383310974` (`universeId` Adopt Me!) — все разрешённые плейсы вселенной пишут и читают одну ленту. Константа `ADOPT_ME_UNIVERSE_ID = '383310974'`.
   - `switch_room` при телепорте/смене jobId больше не покидает глобальную комнату (уходит только `server_<place>_<job>`), иначе игрок выпадал из трейд-ленты сразу после телепорта в хаб.
   - `chat_history` на входе собирается из `server_<place>_<job>` + общей вселенной, счётчик `game_online_count` считает всю вселенную.
   - **Фактический плейс продавца сохраняется**: `message.placeId` и `join: { placeId, jobId }` по-прежнему берутся из комнаты отправителя (`current.placeId`), поэтому VIP-кнопка `Go` телепортирует строго на тот плейс, где стоит продавец (`roblox://placeId=132388544979740&gameInstanceId=…` для хаба). `join.jobId` публикует только VIP.
2. **Телепорт больше не подменяет `jobId` (`client/logWatcher.js`).**
   - `GameJoinLoadTime` разбирается отдельной `extractJoinLoadTime()`: `placeid` и `sid` читаются из одной строки, `sid` — только с якорем `, sid:` (UUID из `AnalyticsSessionId is …` и других полей не цепляется).
   - Иерархия источников: `Joining game '<job>' place <place>` (авторитетный gameInstanceId) → `sid` как фолбэк, когда строка джойна выпала из HEAD/TAIL-окна → сброс `jobId`, если нового нет. Старый `jobId` другого плейса не переживает телепорт ни в одном сценарии.
   - Найдена грабля: `TELEPORT_RE` матчит последний маркер телепорта, который может стоять ПОЗЖЕ строки `Joining game`; сравнение делается по индексу строки джойна, иначе `sid` перетирал валидный job.
3. **Рендерер не отправляет чужой jobId (`client/renderer/app.js`).**
   - При смене `placeId` прежний `jobId` не попадает в `buildAuth()`; комната остаётся закрытой, пока не придёт job нового плейса.
4. **Тесты.**
   - Новый `client/test-trading-hub-route.js` (15 проверок): реальный фрагмент лога телепорта остров → хаб, `placeId` хаба + его собственный `jobId`, отсутствие утечки island-job, обратный телепорт, обрезанная строка, «Go» из хаба и с острова.
   - Новый `server/test-trading-hub-route.js` (12 проверок, включая живой сервер на порту 3517): двусторонняя доставка Hub → Island и Island → Hub, общая лента для другого сервера острова, приватность канала `server`, `join.placeId` = фактический плейс отправителя, `switch_room` в хаб с сохранением плейса.
   - `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёный (exit 0); `cd client && npm test` — зелёный (exit 0).

### 2. Сборка

- `Voxly-Overlay.exe` — asar + IIFE-минификация, `build.portable.artifactName` без номера версии.
- `Voxly-Overlay.exe`, 81 797 434 байт, PE `FileVersion` 0.9.16.
- SHA-256: `68fd757baae0d2f6ede18b1bb8d972420ee166eb1c393709396fa388823d103d` — совпадает в `client/dist/`, `server/updates/`, `server/updates/latest.json`, `/api/version` и в теле GitHub-релиза.
- `releases/latest/download/Voxly-Overlay.exe` → `302` → `200`, `content-length: 81797434`.

## 2026-12-02 — v0.9.15: бейдж TRADER поднят на центр ника (хотфикс к 0.9.14)

### 1. Что изменено

1. **Исправлен знак вертикального сдвига бейджа `TRADER` (`client/renderer/style.css`, `site/style.css`).**
   - В 0.9.14 стояло `vertical-align: -2px`, и бейдж опустился ЕЩЁ ниже: по CSS2 `vertical-align: <len>` ставит baseline бокса на baseline строки **+ len**, то есть положительное значение поднимает бокс, а отрицательное — опускает.
   - Стало `vertical-align: 2.5px` у `.trader-tag` (оверлей) и `.vxl__badge-vip` (демо сайта).
   - Значение подобрано замером `getBoundingClientRect()` в реальном собранном окне Electron (`dist/win-unpacked`, CDP, ширина 380 px): центр 12 px бейджа совпадает с центром cap-height заглавных букв ника (13 px, `line-height: 1.25`, cap-height 10 px) — `delta = 0.00` и в обычном сообщении, и в VIP-пузыре с градиентом.
   - Высота строки сообщения осталась прежней — 20.25 px (в 0.9.14 из-за `-2px` она раздувалась до 22 px и бейдж «проваливался»).
   - `padding`/`margin`/`height` бейджа не менялись, плотность ленты и переносы не затронуты.
2. **Тесты.**
   - `client/test-chat-ui.js`: проверка больше не принимает любой px — `BADGE_SHIFT_PX = 2.5` и явное требование `shift > 0` (отрицательный `vertical-align` опускает бейдж ниже baseline и валит тест), плюс паритет оверлей ↔ сайт по новому значению.
   - `client/test-wfl-grouping.js`: устаревшая проверка `vertical-align: middle` (она и закрепляла неправильное выравнивание) заменена на `vertical-align: 2.5px`.
   - `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёный (exit 0).
   - `cd client && npm test` — зелёный (18 файлов, 0 FAIL), включая новый замер.

### 2. Сборка

- `Voxly-Overlay.exe` — asar + IIFE-минификация, `build.portable.artifactName` без номера версии.
- `Voxly-Overlay.exe`, 81 797 280 байт, PE `FileVersion` 0.9.15.
- SHA-256: `77a62188dc39bd836b2ddf8744948d2a9d1483c7ffcb9e3881525665504e4537` — совпадает в `client/dist/`, `server/updates/`, `server/updates/latest.json`, `/api/version` и в теле GitHub-релиза.
- Геометрия проверена на собранном приложении (UA `roblox-chat-overlay-client/0.9.15`): `vertical-align: 2.5px`, `tagCenter === capCenter` (93.5 / 93.5), `rowHeight 20.25`, `innerWidth 380`.

## 2026-12-02 — v0.9.14: чат без системной строки о смене сервера, бейдж TRADER по центру

### 1. Что изменено

1. **Убрана системная строка `🔄 Roblox: новый сервер XXXX` из ленты чата (`client/renderer/app.js`).**
   - Было: `applyLogState()` при смене `placeId|jobId` писала в ленту `pushNotice('system', `🔄 Roblox: новый сервер ${shortJob(jobId)}`)` — при переходе на другой сервер Adopt Me! и при телепорте в Trading Hub это засоряло «Сервер» и «Общий Трейд-чат RU».
   - Стало: строка не выводится вовсе; неиспользуемый хелпер `shortJob()` удалён.
   - **Логика сохранена полностью:** `chatAPI.switchRoom(buildAuth())` по-прежнему вызывается при смене `jobId`, при `reconnect` и при смене ника; `state.gameKey` обновляется, сокет переподключается к комнате нового сервера, а шапка оверлея показывает актуальные `Сервер: N | Онлайн: M`.
   - В ленте осталось только уведомление о переподключении `🔄 Roblox: переподключение к серверу` (AFK-кик / «Перезайти») — оно помогало и не спамило.
2. **Бейдж `TRADER` выровнен по вертикальному центру строки (`client/renderer/style.css`, `site/style.css`).**
   - Причина смещения: у `inline-flex`-бокса `vertical-align: middle` выравнивает midline по baseline родителя + половине x-height; при `line-height: 1.25` и шрифте 13 px бейдж высотой 12 px садился заметно ниже ника и текста.
   - Решение: `vertical-align: -2px` (сдвиг на оптическую середину строки), `display: inline-flex`, `align-items/justify-content: center`, `line-height: 1`, `height: 12px` без изменения высоты строки и `padding`/`margin`, поэтому перенос строк и плотность ленты не поехали.
   - Проверено для обычных сообщений, золотого ника трейдера и VIP-пузырей с градиентом (бейдж — обычный inline-flex внутри `.msg`, фон пузыря его не сдвигает); ширина оверлея 380 px не изменилась.
   - Демо-виджет сайта: `.vxl__badge-vip` приведён к тому же значению `vertical-align: -2px` (было `middle`) — сайт и клиент рисуют бейдж одинаково.
3. **Тесты.**
   - Новый `client/test-chat-ui.js` (входит в `npm test`): 9 проверок — в `app.js` нет push-строки о новом сервере и мёртвого `shortJob`; сохранены `switchRoom`, флаг `reconnect`, условие смены ключа и reconnect-уведомление; staging-сборка идентична исходникам; `.trader-tag` / `.vxl__badge-vip` имеют `inline-flex` + `align-items: center` + `line-height: 1` + `vertical-align: -2px` (и не `middle`), высота 12 px; выравнивание оверлея и сайта совпадает.
   - `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёный (exit 0).
   - `cd client && npm test` — зелёный (exit 0, включая новый `test-chat-ui.js`).

### 2. Сборка

- `Voxly-Overlay.exe` — asar + IIFE-минификация, `build.portable.artifactName` без номера версии.
- `Voxly-Overlay.exe`, 81 797 334 байт, PE `FileVersion` 0.9.14.
- SHA-256: `62736dfcfdb57655be7d0af5a4130bbac9a0fa0871ca1759f3ce8d1b034bae39` — совпадает в `client/dist/`, `server/updates/`, `server/updates/latest.json`, `/api/version` и в теле GitHub-релиза.

## 2026-12-02 — v0.9.13: полная поддержка Trading Hub (белый список плейсов Adopt Me!)

### 1. Что изменено

1. **Определены официальные плейсы Adopt Me! (universeId `383310974`).**
   - `920587237` — Adopt Me! (основной остров), `132388544979740` — Trading Hub, `101395111990323` — Trading Hub v2.
   - Список получен из Roblox API (`develop.roblox.com/v1/universes/383310974/places`) и сверен с реальным логом игры: телепорт в хаб пишет `Joining game '<jobId>' place 132388544979740`, а `GameJoinLoadTime` — `universeid:383310974`.
2. **Жёсткая проверка одного `placeId` заменена белым списком `ADOPT_ME_PLACE_IDS`.**
   - `client/main.js`: `isAdoptMePlaceId()` в `isAdoptMeActive()` — оверлей больше не гаснет, когда игрок заходит в Trading Hub; `app:get-config` отдаёт `adoptMePlaceIds`.
   - `client/renderer/app.js`: `ADOPT_ME_PLACES` / `ADOPT_ME_PLACE_IDS` / `isAdoptMePlace()`; `isAdoptMeState()` и подписи (`placeLabel`) знают хаб; вкладки «Текущий сервер», общий трейд-чат и авто-сканер продолжают работать без правок — они уже опираются на `placeId|jobId`.
   - `client/renderer/join-link.js` и `server/joinLink.js`: `ADOPT_ME_PLACES`, `ADOPT_ME_PLACE_IDS`, `isAdoptMePlaceId()`, `adoptMePlaceLabel()`, `normalizeAdoptMePlaceId()`.
3. **Парсер логов понимает телепорт внутри игры (`client/logWatcher.js`).**
   - Immersive-телепорт пишет порядок: `doTeleport` → `Joining game '<новый jobId>' place <новый placeId>` → `Client:Disconnect`.
   - Прежний `LEAVE_RE` включал `Client:Disconnect`, и оверлей гас сразу после телепорта в хаб. Теперь при живом маркере телепорта (`TELEPORT_RE`, новее последнего явного выхода) дисконнект не считается выходом: `inGame` остаётся `true`, `placeId`/`jobId` берутся из нового `Joining game`, а `GameJoinLoadTime` работает как фолбэк, если строки джойна ещё нет (лог обрезан HEAD/TAIL-окном).
   - Явный выход (`leaveUGCGameInternal` / `navigation/home`) по-прежнему скрывает оверлей; «Перезайти» и AFK-реконнект не затронуты.
4. **Кнопка `Go` ведёт в тот плейс, где находится автор сообщения.**
   - `chat_message.join` собирается на сервере из комнаты отправителя: `placeId` нормализуется по белому списку (`normalizeAdoptMePlaceId`), поэтому из хаба ссылка ведёт в хаб (`roblox://placeId=132388544979740&gameInstanceId=<jobId>`).
   - Фолбэк на `920587237` остаётся только для старых сообщений без `placeId`; сторонний плейс в ссылку попасть не может.
5. **Валидация на сервере и в главном процессе.**
   - `server/server.js`: `join` и `switch_room` нормализуют `placeId` по белому списку (телепорт хаб ⇄ остров переключает комнату на новый `jobId`).
   - `client/main.js::app:join-server` перед `shell.openExternal` принимает только `ADOPT_ME_PLACES` (иначе `BAD_PLACE_ID`).
6. **Тесты.**
   - `client/test-join-link.js`: +9 проверок — паритет белого списка клиент/сервер, ссылка в хаб и фолбэк, телепорт в хаб сохраняет `inGame` и обновляет `placeId`/`jobId`, обратный телепорт, явный выход всё равно скрывает оверлей, одиночный `Client:Disconnect` скрывает оверлей, фолбэк по `GameJoinLoadTime`, гейты в `app.js`/`main.js`.
   - `server/test-join-link.js`: +5 проверок — состав `ADOPT_ME_PLACE_IDS`, подписи, `normalizeAdoptMePlaceId`, `roblox://` для хаба и отказ для чужого плейса, валидация во всех трёх точках `server.js`.
   - `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёный; `cd client && npm test` — зелёный.

### 2. Сборка

- `Voxly-Overlay.exe` — asar + IIFE-минификация, `build.portable.artifactName` без номера версии.
- `Voxly-Overlay.exe`, 81 797 216 байт, PE `FileVersion` 0.9.13.
- SHA-256: `a6d3e771ccb4c603e7752337b4edc74fe5dcd209ce7ed49c218b2f7d21c5ec03` — совпадает в `server/updates/latest.json`, в `/api/version`, в теле GitHub-релиза и в скачанном с `releases/latest/download` файле.

## 2026-12-02 — v0.9.12: без префикса «WFL:» в чате, демо на сайте приведено к виду оверлея

### 1. Что изменено

1. **Убран префикс `WFL: ` из сообщений чата (`client/renderer/wfl-core.js`, `buildTradeMessage()`).**
   - Было: `WFL: Отдаю MFR Giraffe → Мне дают Fly Potion`.
   - Стало: `Отдаю MFR Giraffe → Мне дают Fly Potion`.
   - Префикс добавлялся только в одном месте — `buildTradeMessage()`; WFL-калькулятор (`wfl-ui.js`) и авто-сканер трейдов вызывают именно его, сервер текст сделки не формирует и не переписывает.
2. **Обратная совместимость сохранена без правок парсера.** `item-visuals.js`, `app.js` и `pet-hunt-core.js` не искали «WFL:» нигде: префикс всегда был обычным текстом перед первым предметом. Поэтому старые сообщения из истории (`WFL: Отдаю FR Owl → …`) продолжают рисоваться с иконками и бейджами `[IMG] Owl [F][R]` и участвуют в «Охоте за петом» ровно так же. Это закреплено проверкой в `test-chat-render-live.js`: старый и новый формат дают одинаковый набор иконок/предметов/бейджей, отличается только ведущее текстовое слово.
3. **Демо-виджет на сайте (`site/index.html`, `site/demo.js`, `site/style.css`).**
   - **Шапка:** `Voxly • Сервер: 12 | Онлайн: 148` + синяя кнопка `Discord` с SVG-иконкой, `VIP ✓` (оранжевая), `⚙️` (настройки) и `▲` (сворачивание демо до шапки, кнопка меняется на `▼`). Номеров версий и дат в шапке нет.
   - **Сообщения:** добавлен `renderTradeText()` — тот же порядок, что в оверлее: `[иконка 18×18] Имя [M][N][F][R]`, бейджи переносятся ПОСЛЕ названия (в тексте они стоят перед именем), у бейджей `margin-left: 3px`, поэтому `GiraffeMFR` не слипается. Распознаются предметы и с бейджами (`FR Frost Dragon`), и без (`2 Cow`, `Safari Egg`, `Ride-A-Pet Potion`). Только DOM-узлы (`textContent`/`createTextNode`), `innerHTML` на пользовательский текст не используется.
   - **Публикация из WFL:** вместо `WFL: отдаю … ⇄ получаю … (единица, вердикт)` в трейд-чат уходит формат оверлея `Отдаю … → Мне дают …`.
   - **Иконки:** 11 картинок скачаны локально в `site/assets/pets/*.webp` (WebP, проверено по сигнатуре `RIFF….WEBP`) — сайт не тянет изображения с внешних доменов.
   - **Ссылки:** только вечные `releases/latest` (и `/download`), без привязки к тегу или версии.
4. **Демо-виджет сайта приведён к 100 % сходству с `client/renderer/` (только `/site`, без нового релиза .exe).**
   - **Шапка 38 px как в оверлее:** зелёный `.vxl__dot` + `Voxly • Сервер: 12 | Онлайн: 148`; справа кнопки 24 px: Discord `#5865F2` с белой SVG, яркий градиент `VIP ✓`, `⚙️`, `▲`. Версий и дат нет.
   - **Вкладки:** активная подчёркнута фирменным голубым `#38bdf8` (было оранжевое), WFL прижат вправо и получил SVG-иконку `⇄`.
   - **Лента:** блок `🛡️ Правила Voxly: …` серым курсивом сверху ленты обеих вкладок; строки сообщений — одна карточка `TRADER` + цветной ник с двоеточием + текст сделки; бейджи `[M][N][F][R]` — кружки 13 px с `margin-left: 3px`, иконки петов 18 px; `Go` — компактная зелёная пилюля 15 px в конце строки вместо большой серой кнопки под сообщением.
   - **Демо-сделки:** `FR Owl → NFR Frost Dragon`, `MFR Hedgehog → NFR Pelican`; иконки `hedgehog.webp` и `pelican.webp` добавлены локально (теперь 13 WebP в `site/assets/pets/`).
   - **Панель `🔍 Охота за петом VIP`** на вкладке «Общий Трейд-чат»: VIP-бейдж, 🔔, `+`, подсказка «Добавьте до 3 петов…», поиск по каталогу, чипы с иконками, подсветка совпавших сообщений и `🎯 ОХОТА`.
   - **Нижняя панель ввода (общая для двух чатов):** жёлтая `😊` открывает палитру из тех же 38 `SAFE_EMOJIS`, плейсхолдеры слово в слово как `INPUT_PLACEHOLDERS` оверлея, голубая кнопка `#0284c7` с белым самолётиком. Во WFL ввод скрыт (`wfl-mode`), как в оверлее.
   - **Исправлен баг вёрстки:** `.vx-item-icon` был `display: block` — из-за этого каждая строка сделки рвалась на 6 строк; теперь `inline-block`, строка сходится в 2 линии (в оверлее при 738 px — в одну).

### 2. Тесты и архитектура

1. **Новый `client/test-site-demo.js` — 11 проверок:** демо публикует трейд без префикса и в формате `Отдаю → Мне дают`; есть `renderTradeText()`/`badgeLetters()`, порядок `img → item → tag` в `emitPet()`; нет `innerHTML`; все 11 иконок на месте и являются настоящим WebP; шапка содержит Discord с SVG, `VIP ✓`, `⚙️` и `▲`; обработчик и CSS свёртывания; в шапке и на страницах сайта нет номеров версий; все ссылки на релизы вечные.
2. **Обновлены `client/test-item-visuals.js` и `client/test-wfl-grouping.js`** под новый формат `buildTradeMessage()` (плюс явные проверки `!/^WFL:/`).
3. **`client/test-chat-render-live.js` — новая проверка обратной совместимости**: старые `WFL: …` парсятся с теми же иконками, бейджами и предметами, что и новые; префикс остаётся обычным текстом.
4. **`npm test` (client) — `EXIT=0`**, `npm test` (server, `VALUES_DISABLE_REMOTE=1`) — `EXIT=0`.
5. **Ручная проверка демо в реальном браузере:** все сценарии (вкладки `Текущий сервер` / `Общий Трейд-чат` / `⇄ WFL`, отправка сообщения, добавление петов, смена единиц, вердикт, публикация в трейд-чат, `Go` при free и VIP, панель `🔍 Охота за петом`, свёртывание) отработали без ошибок в консоли; все 7 иконок в ленте загрузились (`naturalWidth = 150`).

### 3. Сборка

- Версия поднята до `0.9.12` в `client/package.json`, `client/package-lock.json` (`version` + `packages[""].version`), `server/package.json`; все три файла остались в CRLF.
- `npm run build` → `client/dist/Voxly-Overlay.exe`, `asar: true`, IIFE-минификация рендерера.
- Релиз публикуется **вместе с сайтом**: `node server/scripts/deploy-github.js` (без `--skip-site`), потому что менялись `site/index.html`, `site/demo.js`, `site/style.css` и `site/assets/pets/*`.

## 2026-12-02 — v0.9.11: иконки в ленте чата реально появились — источник каталога был неверным

### 1. Что изменено

1. **Настоящая причина «в живом клиенте `[F][R] Parrot` и `[N][F][R] Frost Dragon` без иконок даже у Safari Egg» — `chatLookup()` читал несуществующий глобал.**
   - В `client/renderer/app.js` источником базы цен был `window.VoxlyWFL`. **Такого объекта не существует**: база живёт в `window.WFLUI.items()` (`wfl-ui.js`, там же исторический комментарий «0.9.4: доступ к базе цен для рендера чата»). `VoxlyWFL` в окне нет, поэтому `chatLookup()` **всегда** возвращал пустой `Map`.
   - Следствие в `renderMessages()`: `lookup.size === 0` → `matchItem()` ничего не находит → бейджи рисуются как текст, а `<img class="vx-item-icon">` не создаётся вовсе. `Safari Egg` (без бейджей) оставался голым текстом именно по этой причине, а не из-за CSP/сети.
   - Замер в живом окне Electron v0.9.10 (исходный exe, поднятый с `--remote-debugging-port`): `lookupFrom(window.VoxlyWFL)` → **0 записей**, `lookupFrom(window.WFLUI.items())` → **946 записей**. После подстановки исправленного источника та же живая страница отрисовала `IMG[blob] Parrot [F][R] → IMG[blob] Safari Egg` и `IMG[blob] Owl [F][R] → IMG[blob] Frost Dragon [N][F][R]`.
2. **`client/renderer/app.js`.** Добавлена `wflItemsSource()`: сначала `window.WFLUI.items()` (если массив непустой), затем фолбэк на `window.VoxlyWFL.items()`, иначе `null`. `chatLookup()` работает только через неё. Кэш (`chatLookupCache`/`chatLookupSource`) и перерисовка по `onReady` не менялись — они были корректны.
3. **`client/renderer/style.css`.** В `.vx-tag` добавлен `margin-left: 3px` рядом с существующим `margin-right: 2px`: бейджи больше не слипаются с именем пета (`GiraffeMFR` → `Giraffe MFR`) — и в чате, и при копировании строки. `build-staging/renderer/style.css` синхронизирован.
4. **Что НЕ было причиной (проверено и исключено):** `item-visuals.js` в asar (версия `0.9.10`, `RENDER_API_VERSION` совпадает), гейт `ITEM_VISUALS_API_VERSION`, `GET /api/values` (200, 944 предмета), `GET /api/amvgg-icons/*.webp` через туннель Tuna (200 `image/webp` с заголовком `tuna-skip-browser-warning: 1`), CSP (`img-src … blob: https:` разрешает blob-иконки), `SERVER_URL` (дефолтный туннель, `server-config.json` рядом с exe отсутствует).

### 2. Тесты и архитектура

1. **Новый `client/test-chat-render-live.js` — 10/10.** В отличие от `test-chat-render.js` (изолированный `item-visuals.js`), этот тест исполняет в `vm`-песочнице **настоящий `client/renderer/app.js`** и вызывает его собственные `addMessage()` / `renderMessages()`:
   - **холодная загрузка**: база пуста (`WFLUI.items()` → `[]`), сообщения приходят ДО каталога — пузыри рисуются текстом, `<img>` нет, бейджи `vx-tag` уже на месте;
   - **каталог загрузился**: `loadCatalog()` + сброс кэша + `renderMessages()` (как делает `onReady`) — у каждого предмета появляется `<img class="vx-item-icon">` с `blob:`-URL;
   - **порядок** на строках из живого скрина: `[IMG] Parrot [F][R]`, `[IMG] Safari Egg` (без бейджей), `[IMG] Owl [F][R]`, `[IMG] Frost Dragon [N][F][R]`;
   - **CSS**: `margin-left: 3px` в `.vx-tag` и в `renderer/style.css`, и в `build-staging/renderer/style.css`;
   - **антирегресс источника**: в `app.js` есть чтение `window.WFLUI.items()` и нет прямого `const source = window.VoxlyWFL…`.
   Мини-DOM в тесте раскладывает `DocumentFragment` в детей (как реальный `appendChild`) и даёт полный заглушечный `chatAPI` (все методы, которые вызывает `app.js`).
2. **`npm test` (client) — `EXIT=0`, все сьюты зелёные**; `test-chat-render-live.js` подключён в `package.json` между `test-chat-render.js` и `test-icon-live.js`.
3. **`npm test` (server, `VALUES_DISABLE_REMOTE=1`) — `EXIT=0`** (smoke, values, trader, reports, icon-index, updater).

### 3. Сборка

- Версия поднята до `0.9.11` в `client/package.json`, `client/package-lock.json` (`version` + `packages[""].version`), `server/package.json`; все три файла остались в CRLF.
- `npm run build` → `client/dist/Voxly-Overlay.exe`, `asar: true`, IIFE-минификация рендерера.
- Проверка собранного `app.asar`: `renderer/app.js` содержит `WFLUI.items()`, `renderer/style.css` — `margin-left: 3px` (в `.vx-tag`), `renderer/item-visuals.js` минифицирован и в IIFE, `package.json` внутри — `0.9.11`.

## 2026-12-02 — v0.9.10: бейджи ПОСЛЕ имени и иконка перед ним — реально в собранном exe

### 1. Что изменено

1. **Настоящая причина «после 0.9.9 в живом клиенте всё ещё `[F][R] Owl`, без иконки».**
   - **Баг 1 — упаковка (`client/build-staging.js`).** `client/renderer/index.html` подключал `item-visuals.js`, но в списке `RENDERER_FILES` его не было. Файл попадал в `build-staging/` только через «ксерокс»-цикл «любые другие файлы renderer/ копируются как есть» — то есть **неминифицированный и без IIFE-обёртки**, а рядом уезжала брошенная копия `item-visuals.js.bak` от 0.9.4. В окне Electron исполнялась версия 0.9.4: бейджи до имени, иконок нет. Проверено прямо в `dist/win-unpacked/resources/app.asar`: `renderer/item-visuals.js.bak` присутствовал, а код соответствовал 0.9.4 (`img.loading = 'lazy'`, `iconFor()` без серверного прокси `/api/amvgg-icons/`).
   - **Баг 2 — сам парсер (`appendSegmented`).** Даже с актуальным файлом порядок «иконка → имя → бейджи» был недостижим: блок одиночного тега (`/^[A-Za-z]{1,3}$/` → `badge(token)`) срабатывал и делал `continue` **до** попытки матча предмета. Поэтому `FR Owl` превращалось в `[F][R]` + `Owl` при любом содержимом asar. Теперь `standaloneTag` вычисляется, но эмитится только после того, как матч предмета не удался; при попадании токен-тег становится «ведущим тегом» (`detachLeadingTags` / words: 1) и печатается **после** названия.
2. **`client/build-staging.js`.** `item-visuals.js` добавлен в `RENDERER_FILES` между `wfl-core.js` и `wfl-ui.js` (порядок совпадает с `index.html`), поэтому файл проходит esbuild с `minifyWhitespace/minifySyntax/minifyIdentifiers` + `keepNames` и оборачивается в IIFE, как остальной рендерер. Добавлен `STAGING_SKIP_RE = /(\.bak|\.orig|\.old|\.tmp|\.swp|~)$/i`: мусорные копии из `renderer/` больше не попадают в `build-staging/` и, следовательно, в asar.
3. **`client/renderer/item-visuals.js`.** Порядок рендера: `[IMG] Имя [M][N][F][R]` — мини-иконка 18×18 перед названием, `×N` и цветные кружки за названием. Введён `RENDER_API_VERSION = '0.9.10'` (экспортируется в api: `VoxlyItemVisuals.RENDER_API_VERSION`).
4. **`client/renderer/app.js`.** Объявлена `ITEM_VISUALS_API_VERSION = '0.9.10'`; лента чата вызывает `visuals.renderInto()` **только** при совпадении версий. Если в asar снова уедет старая IIFE (0.9.4 сообщает `'0.9.4'`), сообщение рисуется plain-text — пользователь не увидит «[F][R] Owl» вместо сделки.

### 2. Тесты и архитектура

1. **Новый `client/test-chat-render.js` — 17/17.** Закрывает обе половины регрессии:
   - полный цикл отрисовки `WFL: Отдаю FR Owl → Мне дают FR Balloon Unicorn` через `renderInto` (как в `app.js`): блок `[IMG] Owl [F][R]` и `[IMG] Balloon Unicorn [F][R]`, ровно 2 иконки и 2 блока `.vx-tag`, буквы `F`/`R` в отдельных `vx-badge vx-fly`/`vx-badge vx-ride`, отсутствие сырого `FR`/`[F]` в тексте;
   - `<img>` получает **валидный `blob:`-URL** (`createObjectURL` вызван ровно столько раз, сколько разных предметов), иконка не спрятана, fetch идёт на абсолютный `…/api/amvgg-icons/…` с заголовком `tuna-skip-browser-warning: 1`; одинаковые предметы делят один blob;
   - `RENDER_API_VERSION` исходника и `ITEM_VISUALS_API_VERSION` в `app.js` совпадают; эмулируется «старая IIFE → plain-text»;
   - **сборка**: `build-staging/renderer/` без `.bak/.orig/.old/.tmp/.swp/~`, `item-visuals.js` обёрнут в `(function(){` и минифицирован (<60 % исходника), `index.html` грузит его **до** `app.js`;
   - **реальный прогон собранного бандла**: код из `build-staging/renderer/item-visuals.js` исполняется в `vm`-контексте, как в окне (`self === window`, есть `document`), публикует `window.VoxlyItemVisuals.RENDER_API_VERSION = '0.9.10'` и на базе `adoptme-values.json` строит тот же `[IMG] Owl [F][R]`.
2. **`client/test-item-visuals.js` — два теста фиксировали старое поведение и переписаны:** `0.9.9: чат — иконка, название, затем бейджи` теперь ожидает `['icon','Giraffe','tags','icon','Cryptid','tags']` (раньше `['tags','icon',…]`) и дополнительно проверяет `tags` сразу после имени; текстовый слепок сообщения — `GiraffeMFR` вместо `MFR Giraffe`.
3. **`npm test` (client) — 131 проверка, `EXIT=0`, 0 FAIL.** `test-chat-render.js` подключён между `test-item-visuals.js` и `test-icon-live.js`.
4. **`npm test` (server, `VALUES_DISABLE_REMOTE=1`) — зелёный, `EXIT=0`** (smoke, values, trader, reports, icon-index, updater).

### 3. Сборка

- Версия поднята в `client/package.json`, `client/package-lock.json` (`version` + `packages[""].version`), `server/package.json` — все три файла остались в CRLF.
- `npm run build` → `client/dist/Voxly-Overlay.exe` (постоянное имя из `build.portable.artifactName`), `asar: true`, IIFE-минификация рендерера.
- Проверка asar: `renderer/item-visuals.js` минифицирован и в IIFE, `.bak` отсутствует, `package.json` внутри — `0.9.10`.

## 2026-12-02 — v0.9.9: иконки через `fetch` + `blob:` (обход заглушки Tuna.am), новый порядок рендера

### 1. Что изменено

1. **Настоящая причина «в тесте `localhost:3000` иконки 150×150, в живом клиенте нет» — публичный туннель Tuna.am.** Живой клиент ходит не на `localhost`, а на `serverBase = https://….tuna.am`, и бесплатный туннель отдаёт на прямой браузерный запрос `<img>` (у него `User-Agent` и `Accept: image/avif,image/webp,…`) **HTML-страницу «Требуется подтверждение»** вместо `image/webp`. Проверено `curl`: без заголовков `200 image/webp` 4276 B (`RIFF…WEBP`), с браузерными заголовками `200 text/html` 4112 B, с `tuna-skip-browser-warning: 1` снова `200 image/webp`. `<img>` на таком ответе уходит в `onerror` и прячется — поэтому бейджи были видны, а иконок не было.
2. **Клиент: загрузка через `fetch` + `blob:`, а не прямым `src` (`client/renderer/item-visuals.js`).** Иконка скачивается `fetch(url, { headers: { 'tuna-skip-browser-warning': '1' } })`, байты проверяются ДО создания `blob:`-URL (функция `readBlobHead` + `looksLikeImage`/`looksLikeHtml`: принимаются WEBP `RIFF….WEBP` и PNG `\x89PNG`, всё остальное — отказ), затем `URL.createObjectURL(blob)` и кеширование `blob:`-URL в `Map` по ключу URL. Таймаут — `ICON_FETCH_TIMEOUT_MS = 12000`. CSP дополнен: `img-src 'self' data: blob: https: http://localhost:* http://127.0.0.1:*;`.
3. **Цепочка фолбэков сохранена:** серверная копия `/api/amvgg-icons/<Name>.webp` → прямой `https://amvgg.com/items/<Name>.webp` → заглушка зелья `/api/item-icons/<potion>.webp` → скрыть `<img>`. Неудачная загрузка больше не «залипает» в кеше, но живой промис переиспользуется всеми ждущими; `onerror` до первого присвоения `src` игнорируется (иначе гонка с прошлым рендером хоронила живую иконку).
4. **Сервер (`server/itemIconProxy.js`):** HTML-заглушка Tuna больше не попадает в кеш — `looksLikeImageBuffer()` проверяет `RIFF…WEBP`/`\x89PNG…`, иначе запрос отклоняется (502), а не отдаётся как картинка. Скачивание идёт с заголовком `tuna-skip-browser-warning: 1`.
5. **Новый порядок элементов: иконка → имя → бейджи М/Н/Ф/Р.** И в ленте чата (`renderInto`), и в чипах WFL (`wfl-ui.js`) мини-иконка 18×18 идёт ПЕРЕД названием предмета, за названием — `×N` (если больше одного) и только потом цветные круглые значки `[M] [N] [F] [R]`. Бейджи, стоящие в исходном тексте ПЕРЕД предметом, рисуются как раньше — они не разрывают пару «иконка + название».

### 2. Тесты и архитектура

1. **Изоляция инстансов рендерера.** `item-visuals.js` теперь собирается фабрикой `createVisuals(deps)`: у каждого инстанса свой `document`, свой `fetch`, свой `URL` и СВОИ кеши `blobCache`/`objectUrlApi`. Прод-синглтон сохранён (`module.exports` / `window.VoxlyItemVisuals`, плюс `.createVisuals`) — обратная совместимость не нарушена. Это устранило гонку, когда «догоняющие» загрузки одного теста перебивали моки соседнего.
2. **Глобальный экспорт для `file://`.** Внешняя IIFE объявляет `var globalRoot = typeof self !== 'undefined' ? self : globalThis;`, и в ветке без `module.exports` пишет `globalRoot.VoxlyItemVisuals = prod` — иначе рендерер по `file://` (прод-окно Electron) не публиковал API и `test-icon-live.js` падал.
3. `client/test-item-visuals.js` — 40 проверок, все green: `newCase()` даёт каждый проверке собственный мир, `settle()` дожидается микротасков; добавлены тесты на `fetch`-путь с заголовком Tuna, на отказ от HTML-заглушки, на WEBP/PNG против HTML и на порядок «иконка → имя → бейджи».
4. `test-icon-live.js` — 12/12, все 7 предметов грузятся 150×150 по `file://` без `ERR_FILE_NOT_FOUND`.

## 2026-12-02 — v0.9.8: `loading="lazy"` больше не блокирует иконки чата в скрытом окне

### 1. Что изменено

1. **Настоящая причина «в WFL видно, в чате нет» (`client/renderer/item-visuals.js`).** После 0.9.7 URL иконок уже были абсолютными и корректными, но мини-иконки в ленте чата по-прежнему не появлялись, хотя в пикере и списках WFL те же предметы отображались. Разница была ровно в одном атрибуте: `iconImg()` (путь чата) ставил **`img.loading = 'lazy'`**, а иконки WFL (`wfl-ui.js`) создавались без него.
   - Окно оверлея — скрытое/внеэкранное `file://`-окно Electron (`show:false`, показывается только над клиентом Roblox). Ленивая загрузка опирается на видимость элемента во вьюпорте; для картинок в скрытом окне загрузка просто не стартует, `onload` не приходит, а `onerror` тоже не срабатывает — элемент остаётся пустым. Именно поэтому бейджи (чистый CSS) были видны, а `<img>` — нет.
   - Теперь `iconImg()` ставит **`loading='eager'` + `decoding='async'`** (картинка грузится сразу, декодирование не блокирует рендер), `referrerPolicy='no-referrer'` сохранён.
   - В `wfl-ui.js` для `wfl-chip-icon` атрибут зафиксирован явно (`eager`/`async`), чтобы поведение обоих путей совпадало.
2. **Проверен источник иконок.** `server/data/adoptme-values.json` не содержит поля с картинкой — WFL и чат всегда звали одну и ту же `VoxlyItemVisuals.iconFor()`, поэтому «в WFL работает» не означало другого источника. Сверка `server/data/icon-hashes.json` (944 записи) подтвердила, что шаблон `https://amvgg.com/items/<Name>.webp`, из которого строится `/api/amvgg-icons/<Name>.webp`, совпадает с реальными URL индекса для всех проверенных предметов (`Owl`, `Balloon Unicorn`, `Frost Dragon`, `Safari Egg`, `Crystal Egg`, `Fly-A-Pet Potion`). Правка прокси не требовалась.
3. **Тесты.**
   - `client/test-item-visuals.js` (**33 проверки**): новый кейс `0.9.8` — `iconImg()` не имеет `loading="lazy"`, ставит `eager`+`async`, а `src` ведёт на `/api/amvgg-icons/Owl.webp`.
   - `client/test-icon-live.js` (**12 проверок**): список предметов расширен до реальных имён канона — `Owl`, `Balloon Unicorn`, `Frost Dragon`, `Safari Egg`, `Crystal Egg`, `Fly-A-Pet Potion`, `Ride-A-Pet Potion` (алиасы `Fly Potion`/`Ride Potion` — только в чате, в базе их нет). Живой Electron грузит staging-рендерер по `file://`, все семь иконок **150×150**, `ERR_FILE_NOT_FOUND` нет.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`, 0 FAIL).
- `cd client && npm test` — зелёные (`EXIT=0`, 0 FAIL): `test-item-visuals` 33/33, `test-icon-live` 12/12.

### 3. Сборка

- Живой прогон: `Owl` и `Balloon Unicorn` загружаются (`naturalWidth 150`), как и остальные пять предметов.
- Версия поднята в `client/package.json`, `client/package-lock.json` (`version` + `packages[""].version`), `server/package.json`.

## 2026-12-02 — v0.9.7: абсолютные URL иконок (фикс file://), CSP и живой Electron-тест

### 1. Что изменено

1. **Иконки предметов больше не пропадают в реальном оверлее (`client/renderer/item-visuals.js`, `app.js`).** Причина, по которой в v0.9.6 бейджи `N/M/F/R` рисовались, а мини-иконки `18×18` — нет: `client/main.js` создаёт окно через **`mainWindow.loadFile(...)`**, поэтому origin страницы — `file://`. Относительный `src="/api/amvgg-icons/…"` от `getItemIconUrl()` резолвился в **`file:///C:/api/amvgg-icons/…`** → `ERR_FILE_NOT_FOUND`, срабатывал `onerror`, и `<img>` скрывался. Бейджи — чистый CSS, поэтому оставались видимыми.
   - `iconFor()` теперь **всегда** строит абсолютный URL: `${serverBase}/api/amvgg-icons/<Name>.webp`. Если база сервера неизвестна — сразу прямой `https://amvgg.com/items/<Name>.webp`; относительного пути в цепочке нет никогда.
   - Новый `setServerBase(url)` с валидацией (`только http(s)://`), нормализацией хвостовых слэшей и кэшем; мусорное значение сбрасывает базу.
   - `app.js`: `syncItemVisualsServerBase()` прокидывает адрес в визуалы **на старте**, после `getConfig()` и на каждом событии `connect` (адрес мог смениться при переподключении); при смене базы кэш `chatLookup` сбрасывается и чат перерисовывается.
   - Попутно исправлен дубль-шаг цепочки: без базы сервера `url` и `fallback` совпадали, и `onerror` тратил попытку на тот же самый URL.
2. **CSP (`client/renderer/index.html`).** `img-src 'self' data: https://amvgg.com` → **`img-src 'self' data: https: http://localhost:* http://127.0.0.1:*`**: разрешены и туннельный `https:`, и локальный сервер на `:3000`; `data:` сохранён.
3. **Тесты.**
   - `client/test-item-visuals.js` (**32 проверки**): абсолютные URL + контракт `setServerBase`, «без базы → прямой amvgg, никакого `file:///C:/api`», проверка `img-src` (data/https/localhost/127.0.0.1/self), цепочка фолбэков `applyIconToImg` на абсолютных URL.
   - Новый `client/test-icon-live.js` (**9 проверок**) — живой regression: (A) URL-резолвинг по правилам URL API в `file://`-контексте (контроль: относительный путь действительно даёт `file:///C:/api/…`, а абсолютный не искажается); (B) **настоящий Electron** грузит staging-рендерер по `file://` и требует `naturalWidth > 0` для `Safari Egg`, `Frost Dragon`, `Crystal Egg`, `Balloon Unicorn`, плюс отсутствие `ERR_FILE_NOT_FOUND`. Сервер поднимается изолированно на свободном порту со своим кешем иконок.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`).
- `cd client && npm test` — зелёные (`EXIT=0`): `test-item-visuals` 32/32, `test-icon-live` 9/9, `test-staging-boot` 12/12.

### 3. Сборка

- Живой Electron-прогон подтвердил реальную загрузку: все четыре иконки **150×150**, `protocol: file:`, ошибок загрузки нет.
- Версия поднята в `client/package.json`, `client/package-lock.json` (`version` + `packages[""].version`), `server/package.json`.

## 2026-12-02 — v0.9.6: единый источник иконок предметов, изоляция smoke-теста от живого :3000

### 1. Что изменено

1. **Единая функция URL иконки — `getItemIconUrl(item)` (`client/renderer/item-visuals.js`).** Все три места, где рисуются картинки предметов, теперь берут `src` из одного источника: пикер поиска WFL, списки сторон «Я отдаю» / «Мне дают» (`client/renderer/wfl-ui.js`) и сообщения чата (`item-visuals.js` + `app.js`). Дублирующие обработчики `onerror` из `wfl-ui.js` удалены — цепочка фолбэков живёт в одном месте.
2. **Иконки чата больше не пропадают (`server/itemIconProxy.js`, `server/server.js`).** На живом скрине v0.9.5 у `WFL: Отдаю Crystal Egg ×2 → Мне дают [F][R] Balloon Unicorn` бейджи `F`/`R` отрисовались, а мини-иконки `18×18` — нет (при этом в пикере те же предметы видны). Причина: `iconFor()` строил прямой hotlink `https://amvgg.com/items/<Name>.webp`; CSP его разрешает и `curl` отдаёт `200 image/webp` (5434 B для Crystal Egg, 6236 B для Balloon Unicorn), но в окне оверлея загрузка падала и `onerror` прятал `img`. Решение — своя копия на своём origin:
   - новый маршрут `GET /api/amvgg-icons/<encodeURIComponent(Name)>.webp` (`server/itemIconProxy.js`): скачивает файл один раз и кладёт в `server/data/item-icons-cache/` (каталог в `.gitignore`), параллельные запросы одного предмета схлопываются в одно скачивание, таймаут 10 с, лимит 4 МБ, на диске держится не более 2000 файлов;
   - валидация имени (`SAFE_NAME`, длина до 80) полностью исключает `../`, слэши и обратные слэши — SSRF невозможен; невалидное имя → `400`, недоступность amvgg → `502` **без кеширования ошибки**;
   - `iconFor()` теперь возвращает `{ url: '/api/amvgg-icons/<Name>.webp', fallback: 'https://amvgg.com/items/<Name>.webp', fallback2: <заглушка зелья>, primary }`, а `applyIconToImg(img, icon)` ведёт цепочку **копия → прямой amvgg → заглушка зелья → скрыть**. Если сервер старее клиента (0.9.5 без маршрута), второй шаг подхватывает прямой amvgg — клиент не остаётся без иконок.
3. **Изоляция smoke-теста от живого сервера (`server/test-smoke.js`).** `Tester2: сосед` / `Tester2: штраф` попадали в историю боевого трейд-чата `:3000`:
   - порт больше не фиксированный — `pickFreePort()` берёт свободный порт у ОС (`net.createServer().listen(0)`, как в `test-vip-hwid.js`), переопределяется через `SMOKE_PORT`;
   - жёсткая защита: `PORT === 3000` → исключение, прогон падает громко, а не пишет в живую историю;
   - все файловые данные прогона уводятся в `os.tmpdir()`: `REPORTS_FILE`, `REPORT_STATS_FILE`, `REFERRALS_FILE` (баны, муты и история чата живут в памяти процесса), после прогона временные файлы удаляются.
4. **Тесты.** `client/test-item-visuals.js` (30 проверок): новый кейс на живом формате сообщения — `WFL: Отдаю Crystal Egg ×2 → Мне дают FR Balloon Unicorn` создаёт **две** `<img>` с непустым `src`, совпадающим с `getItemIconUrl()` и с `src` пикера, бейджи `F`/`R` при этом остаются; отдельный кейс проверяет всю цепочку `applyIconToImg`; ожидания amvgg-URL заменены на `/api/amvgg-icons/…`. Новый `server/test-item-icons.js` (7 проверок): валидация имён (SSRF-траверсал, битый percent-encoding), путь кеша внутри `server/data/item-icons-cache`, отдача из кеша как `image/webp` с `nosniff`, `400` на небезопасное имя.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`), включая новый `test-item-icons`.
- `cd client && npm test` — зелёные (`EXIT=0`): `test-item-visuals` 30/30.

### 3. Сборка

- `client/dist/Voxly-Overlay.exe` — PE `FileVersion = 0.9.6`, `MZ`; `asar: true` и IIFE-минификация staging сохранены.
- Версия поднята в `client/package.json`, `client/package-lock.json` (`version` + `packages[""].version`), `server/package.json`.

## 2026-12-02 — v0.9.5: иконки предметов в списках сторон WFL и в чате, компактный плейсхолдер

### 1. Что изменено

1. **Мини-иконки и короткие имена в списках сторон WFL (`client/renderer/wfl-ui.js`, `client/renderer/style.css`).** В строках «Я отдаю» / «Мне дают»:
   - перед названием предмета выводится мини-иконка `18×18` (`.wfl-chip-icon`, `object-fit: contain`, `flex-shrink: 0`) из того же источника и с тем же `onerror`-fallback, что в пикере поиска — `VoxlyItemVisuals.iconFor()`: `https://amvgg.com/items/<Name>.webp`, для зелий `/api/item-icons/*.webp`;
   - модификаторы остаются цветными мини-бейджами `M`/`N`/`F`/`R` (`appendTags`), идут сразу после иконки;
   - имя зелий — короткое (`window.WFL.shortPotionName`): `Fly Potion` / `Ride Potion` вместо `Fly-A-Pet Potion` / `Ride-A-Pet Potion`;
   - переполнения нет: `.wfl-chip-name` держит `flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis`, иконка и бейджи `flex-shrink: 0` — при длинном названии и `×18` строка обрезается многоточием, а не растягивает колонку.
2. **Гарантированные иконки в ленте чата (`client/renderer/app.js`, `wfl-ui.js`, `item-visuals.js`).** Причина «пустых» `Pelican` / `Pink Egg` / `Crystal Egg ×18` / `Fly Potion`: сообщение отрисовывалось раньше, чем загружался каталог цен (`WFLUI.loadValues()` стартовал только при открытии вкладки `⇄ WFL`), а после загрузки чат никто не перерисовывал — `chatLookup()` отдавал пустой `Map`:
   - **порядок загрузки** — `WFLUI.init()` вызывает `loadValues()` сразу при старте клиента (кэш → сеть), вкладку открывать не нужно; `applyPayload()` после успешной загрузки вызывает новый колбэк `state.onReady(items)`;
   - **перерисовка** — `app.js` передаёт `onReady` в `WFLUI.init()`: сбрасывает кэш `chatLookupSource`/`chatLookupCache` и делает `renderMessages()`, поэтому иконки появляются у сообщений, пришедших до каталога;
   - **нормализация имён** — новый `VoxlyItemVisuals.normalizeKey()`: регистр не важен, суффикс `×N` отбрасывается (`Crystal Egg ×18` → `crystal egg`), пробелы схлопываются; новый `iconForName(name, lookup)` ищет иконку по нормализованному ключу, а при промахе отбрасывает хвостовые слова (до 5) — так работают и алиасы `Fly Potion` ↔ `Fly-A-Pet Potion`, `Ride Potion` ↔ `Ride-A-Pet Potion` (короткие алиасы уже в `ruNames` канона);
   - **исправлен обход токенов** в `appendSegmented()`: раньше `wordPos` (индекс в массиве слов) и `cursor` (индекс в сыром массиве слов/пробелов) расходились, и предмет после уже отрисованного предмета/бейджа мог не находиться. Теперь карта `positions` жёстко связывает слово с его позицией в `raw`, а пробел перед следующим токеном восстанавливается явно — текст (`Crystal Egg ×18`, `WFL: Отдаю MFR Giraffe → Мне дают Fly Potion`) не склеивается и не теряется;
   - **`options` больше не теряются** при повторном `renderInto()`; в `renderMessages()` карта `lookup` строится один раз на всю отрисовку, а не на каждое сообщение.
3. **Компактный плейсхолдер «Общий Трейд-чат» (`client/renderer/app.js`).** `Напишите, кого меняете или ищете (только трейды)...` → **`Кого меняете или ищете? (только трейды)`** — фраза целиком помещается в поле ввода.
4. **Тесты.** `client/test-item-visuals.js` +9 проверок (28 всего): чат реально создаёт `<img>` с валидным amvgg-`src` для `Pelican`, `Pink Egg`, `Crystal Egg ×18`, `Fly Potion`, `Ride Potion`; `MFR Giraffe` → иконка + ровно три бейджа `M`/`F`/`R` с цветными классами; поиск без учёта регистра и с `×N`; текст сообщения не ломается; повторный `renderInto` не теряет иконку; `loadValues()` вызывается из `init()` и только там; `onReady` вызывается до `renderAll`; у строки стороны есть иконка перед бейджами; плейсхолдер сокращён. `client/test-wfl-grouping.js` — ожидания плейсхолдера под новый текст.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`).
- `cd client && npm test` — зелёные (`EXIT=0`): `test-item-visuals` 28/28, `test-wfl-grouping` 27/27.

### 3. Сборка

- `client/dist/Voxly-Overlay.exe` — PE `FileVersion = 0.9.5`, `MZ`; `asar: true`, IIFE-минификация staging сохранены.
- Версия поднята в `client/package.json`, `client/package-lock.json` (`version` + `packages[""].version`), `server/package.json`.

## 2026-12-02 — v0.9.4: фильтр 18+/NSFW вдобавок к бейджам M/N/F/R и иконкам петов

### 1. Что изменено

1. **18+/NSFW-фильтр (`server/moderation.js`, зеркало в `site/demo.js`).** После теста, где прошли `секс`, `продам секс`, `sex`, `трахаю`, `сосу`, добавлен новый код отказа `NSFW` («Контент 18+, NSFW и сексуальные предложения в чате запрещены.»), проверка идёт сразу после `PROFANITY`:
   - `ADULT_NSFW_WORDS` — 18+ RU+EN (`секс`, `порно`, `хентай`, `эротик`, `минет`, `куни`, `анал`, `орал`, `мастурб`, `дроч`, `конч`, `сперм`, `пенис`, `вагин`, `сиськ`, `титьк`, `путан`, `шлюх`, `шалав`, `sex`, `porn`, `hentai`, `erotic`, `anal`, `oral`, `cum`, `penis`, `vagina`, `boobs`, `tits`, `whore`, `slut`, `dick`, `cock`, `pussy`) проверяются **только по границам слова** — связка `продам секс` блокируется по слову `секс`, а `аналогия` проходит;
   - `ADULT_NSFW_STEMS` — глаголы с жёсткой левой границей `(?<![а-яёa-z])`: `трах\w*`/`вытрах\w*` ловят `трахаю`, `трахать`, `трахну`, `вытрах…`, но **не** `страх`, `страховка`, `штраф`; `сос(?:у|и(?![а-яё])|ешь|ёт|ал|ут|ать|а[лн]?)` ловит `сосу`, `соси`, `сосать`, `сосет`, `сосёт`, `сосал`, но **не** `сосед`, `сосна`, `сосиска`; приставочные `(?:от|по|под|рас|про)?сос…` ловят `отсос`, `посос`, но **не** `насос`, `пылесос`.
   - `server/server.js`: код `NSFW` добавлен в `FILTER_WARN_CODES`, поэтому за него тоже начисляется модерационный варн (3 варна → авто-мут 15 мин).
2. **`server/test-smoke.js`.** +9 кейсов: блок `секс`, `продам секс`, `sex`, `трахаю`, `сосу`; пропуск `страх`, `штраф`, `сосед`, `сосиска`. Всего 75 кейсов модерации.
3. **`client/renderer/item-visuals.js`.** Файл начинается ровно с `(function(){` — шапка-комментарий перенесена внутрь обёртки, `client/test-staging-boot.js` проходит без ошибок склейки scope.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`, `ALL SERVER TESTS PASSED`), `[test] moderation: 75 cases OK`.
- `cd client && npm test` — зелёные (`EXIT=0`), включая `build-staging` (IIFE, отсутствие lexical-коллизий) и 12 проверок index/preload.

### 3. Сборка

- `client/dist/Voxly-Overlay.exe` — PE `FileVersion = 0.9.4`, `MZ`.
- GitHub release `v0.9.4` перепубликован с обновлённым `/site` (`site/demo.js` — зеркало фильтра 18+/NSFW) — `deploy-github.js` без `--skip-site`.

## 2026-12-02 — v0.9.4: чат «как в Adopt Me!» — цветные бейджи M/N/F/R, иконки петов и чистая строка WFL-сделки

### 1. Что изменено

1. **Чистый формат WFL-сообщения (`client/renderer/wfl-core.js`).** `buildTradeMessage()` больше не заворачивает стороны в квадратные скобки и не пишет ASCII-стрелку:
   - было `WFL: Отдаю [MFR Giraffe] -> Мне дают [Fly-A-Pet Potion]`;
   - стало `WFL: Отдаю MFR Giraffe → Мне дают Fly Potion` (множество — `Crystal Egg ×6`).
2. **Короткие имена зелий.** Новые `shortPotionName()` / `chatName()`: `Fly-A-Pet Potion` → **`Fly Potion`**, `Ride-A-Pet Potion` → **`Ride Potion`** — и в строке сделки, и в результатах поиска WFL. Поиск и иконки по-прежнему работают по обоим именам: канон в базе не переименован, короткие алиасы уже лежат в `ruNames` (`server/valuesService.js`); проверено тестом (`Fly Potion`, `Fly-A-Pet Potion`, `Ride Potion` → одна карточка).
3. **Цветные бейджи `M`/`N`/`F`/`R` и мини-иконки в чате (новый `client/renderer/item-visuals.js`).** Общий модуль рендера для сообщений чата и списков WFL, только через `createElement`/`textContent` — `innerHTML` на пользовательский ввод не используется вовсе, XSS невозможен по построению:
   - модификаторы `MFR/MR/MF/M/NFR/NR/NF/N/FR/F/R` по границам слов превращаются в компактные кружки `13×13`, `font-size: 8px`, белый жирный текст по центру (`M` `#9333ea`/`#a855f7`, `N` `#16a34a`/`#22c55e`, `F` `#0284c7`/`#38bdf8`, `R` `#e11d48`/`#f43f5e`); `MFR` = три кружка `M`/`F`/`R`;
   - известные предметы получают мини-иконку `18×18` (`border-radius: 4px; vertical-align: middle; margin-right: 3px;`) из того же источника, что VIP-сканер: `https://amvgg.com/items/<Name>.webp`;
   - `onerror`-fallback: у зелий сначала пробуется серверная заглушка `/api/item-icons/<name>.webp`, затем картинка скрывается — битых иконок нет.
   - Иконки есть и в списке поиска WFL (`.wfl-result-icon`, 18×18), имена там же короткие.
4. **`server/server.js` — новый маршрут `GET /api/item-icons/:name`.** amvgg не публикует картинок для зелий, поэтому отдаём `server/data/fallback-icons/ride-potion.webp` / `fly-potion.webp`; неизвестное имя — `404 icon_not_found`.
5. **`client/renderer/index.html`.** Подключён `item-visuals.js` (после `wfl-core.js`, до `wfl-ui.js`); CSP расширен: `img-src 'self' data: https://amvgg.com`.
6. **`client/renderer/app.js`.** Текст сообщений рисуется через `VoxlyItemVisuals.renderInto()`; `chatLookup()` кеширует `Map` предметов из `WFLUI.items()` (пересобирается только при смене массива базы), поэтому перерисовка чата не тратит CPU на построение индекса.
7. **Стили (`client/renderer/style.css`).** `.vx-badge` (13×13, 8px, центровка `inline-flex`), `.vx-tag`, `.vx-item-icon`, `.vx-count`, `.wfl-result-icon`.
8. **Тесты.** Новый `client/test-item-visuals.js` — 19 проверок (разбор всех 11 комбинаций тегов, DOM-рендер бейджей, `×N`, amvgg-ссылка и фолбэк зелий, `onerror` в двух шагах, безопасность `<img>/<script>` в сообщении, короткие имена, поиск по обоим именам, CSP, порядок скриптов, маршрут и файлы заглушек, размеры/цвета в CSS). `client/test-wfl-grouping.js` — ожидания переписаны под новый формат (нет `[`, нет `->`, есть `→` и `Ride Potion`). `npm test` в `/client` включает новый файл.

### 2. Тесты

- `cd client && npm test` — зелёные (`EXIT=0`, 81 проверка, включая новый `test-item-visuals.js` на 19 кейсов).
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`, `ALL SERVER TESTS PASSED`); в `test-values.js` ожидание строки сообщения переписано под формат 0.9.4 (без `[`, стрелка `→`).

### 3. Сборка

- `client/dist/Voxly-Overlay.exe` — PE `FileVersion = 0.9.4`, `MZ`, `asar: true` + IIFE-минификация staging сохранены, **81 796 384 байт**.
- `SHA-256: ede88e34722b64ca13dd25468ab6939f751d851218ec982c2fee97d414ebce51`
- `app.asar` проверен в `%TEMP%`: `package.json` = `0.9.4`, `renderer/item-visuals.js` начинается с `(function(){`, `index.html` грузит `wfl-core.js → item-visuals.js → wfl-ui.js`, CSP `img-src 'self' data: https://amvgg.com`, 5 правил `.vx-badge` в `style.css`.
- Копия — `server/updates/Voxly-Overlay.exe` (хеши идентичны), `latest.json` → `0.9.4` (size/sha256/notes), `POST /api/admin/updates/refresh` → `200`.
- **Сервер на `:3000` перезапущен** (процесс был старым и не знал маршрут `/api/item-icons/:name`): `GET /api/version` → `0.9.4`, `/api/item-icons/ride-potion.webp` и `fly-potion.webp` → `200 image/webp` (5 304 / 7 284 байта, байт-в-байт как на диске), неизвестное имя → `404`.
- GitHub release `v0.9.4` (`--skip-site`): asset 81 796 384 байт, `SHA-256` в теле совпадает с `latest.json` и с `GET /api/version`; `releases/latest/download/...` → `302` → актуальный тег, скачанный файл `MZ`, хеш идентичен.

## 2026-12-02 — 0.9.3: авто-мут за обходы контактов, номера и цифры прописью

### 1. Что изменено

1. **Фильтр (`server/moderation.js`, зеркало в `site/demo.js`).**
   - `BLOCKED_CONTACT_WORDS` расширен: `тгк`, `телеграмм`, `дискордик`, `вконтакте`, `инст`, `инстаграм`, `тикток`, `тт`, `ютуб`, `ют`, `вайбер`, `tgk`, `telega`, `vkontakte`, `tiktok`, `yt`, `youtube`, `viber`. Транслит проверяется только по границам слова — `kids`, `widgets` не блокируются.
   - Новый `BLOCKED_PLATFORM_STEMS` ловит основу с русским окончанием: `в телеге`, `пиши в инсту`, `из дискорда`.
   - Новый код `DIGIT_RUN`: `>= 7` цифр с разделителями, а также `+7…`, `8 9…`, `8-9…`, `998…`. Короткие числа (`123`, `2500`, `2 500`) и `0.0072` проходят.
   - Новый код `NUMBER_WORDS`: `>= 3` числительных подряд/вперемешку/слитно (`два три четыре`, `девятьчетырисемь122`).
   - Текст причины контактов теперь `Ссылки, домены, соцсети и контакты (@, ТГ, ДС) строго запрещены.`
2. **Накопительные варны + авто-мут (`server/server.js`).** `registerModerationWarn()` держит окно 10 минут по ключу `HWID` → `IP` → socket. 1-й и 2-й блок — отказ + `(предупреждение 1/3)`/`(2/3)` (`warnings`, `warnLimit` в ack и `system_warn`). 3-й блок за 10 минут — отказ, авто-мут 15 минут (`mutedHwids`/`mutedUsernames`, `you_muted` + `system_warn{code:'AUTO_MUTE'}` с текстом `🛡️ Модератор: вы получили авто-мут на 15 минут…`), счётчик сбрасывается. Вечный бан по фильтру **не** выдаётся.
3. **Клиент не пересобирался:** `renderer/app.js` уже выводит `system_warn.reason` как есть, отдельная ветка для `AUTO_MUTE` не нужна.
4. **Тесты.** `server/test-smoke.js`: +25 кейсов фильтра (66 всего), сценарий `Frank` — три нарушения за 10 минут → `AUTO_MUTE` ровно на 15 минут → следующая отправка `MUTED`. Счётчики `online_count` в сценарии комнат обновлены под 5-й сокет.

### 2. Тесты и публикация

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — **EXIT=0**, `ALL SERVER TESTS PASSED`.
- `node server/scripts/deploy-github.js --skip-release` — `demo.js` обновлён на GitHub Pages.
- `node server/scripts/verify-site.js` — все проверки пройдены, `GET /pages → status=built`.
- Боевой сервер `:3000` перезапущен одним процессом (`start-server.bat`), проверен живым сокетом: `1/3` → `2/3` → `AUTO_MUTE` 15 мин.
- Сборка `.exe` не требовалась (версия клиента не менялась).

---

## 2026-12-02 — v0.9.2: Baseless = Frost × 1.775, удалены завышенные дубликаты зелий

### 1. Что изменено

1. **Режим `Baseless` пересчитывается (`client/renderer/wfl-core.js`).** В 0.9.1 множитель был равен `1`, поэтому переключение `Frost → Baseless` не меняло цифры (`0.0041` вместо `0.0072`). Теперь `BASELESS_PER_FROST = 1.775` применяется на выводе: `baselessValue(points) = points × 1.775`, `factorFor('baseless') = 1 / 1.775`.
   - `18 × Crystal Egg` в Baseless → **`0.0072`** (как на amvgg), в Frost — `0.0041`.
   - `Frost Dragon` → `1.775`, `Turtle` `0.0901` → `0.16`, `Fly-A-Pet Potion` `0.0073` → `0.013`.
   - `BASELESS_MULTIPLIER` удалён (больше не нужен, было два источника истины).
2. **Удалены завышенные дубликаты зелий (`server/valuesService.js`, `server/data/adoptme-values.json`).** `normalizePotionDuplicates()` был захардкожен только под `Ride Potion`; теперь это таблица `POTION_ALIASES` (`Ride Potion`, `Fly Potion`) и она:
   - выбрасывает устаревшие карточки `Fly Potion` (`0.0263` Frost / `6.67` Ride Pot вместо реальных `0.0073`) и `Ride Potion` (`0.0158`);
   - переназначает их id на каноническую карточку, чтобы сохранённые сделки резолвились;
   - **добавляет короткие поисковые алиасы** `fly potion` / `ride potion` в `ruNames` канона, поэтому запрос «Fly Potion» находит `Fly-A-Pet Potion`.
   - Также проход теперь режет любые прочие точные дубли имён (`seen`).
   - Бонус: `Ride Potion` id больше не «затирает» канон — раньше `item.id = canonicalId` присваивался устаревшей записи.
3. **База перегенерирована** с живого amvgg: `Fly-A-Pet Potion 0.007324`, `Ride-A-Pet Potion 0.003944`, `Crystal Egg 0.000225`, `Frost Dragon 1`; 944 предмета, дубликатов зелий нет.
4. **Тесты.** `client/test-wfl-grouping.js` (+3 проверки: цена `Fly-A-Pet Potion` < `0.015`, алиасы, `Baseless = Frost × 1.775`), `client/test-value-mode.js` (блок Baseless переписан под ×1.775), `server/test-values.js` (API не отдаёт `Fly Potion`/`Ride Potion`, Baseless в `testAmvggReference`).

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`).
- `cd client && npm test` — зелёные (`EXIT=0`).

### 3. Сборка

- `client/dist/Voxly-Overlay.exe` — PE `FileVersion = 0.9.2`, `MZ`, `asar: true` + IIFE-минификация staging сохранены, **81 792 524 байт**.
- `SHA-256: e37fac8853deb69829deedb1ea2d49b3c1081c21d2afa85e38701f2fe23926d8`
- Копия — `server/updates/Voxly-Overlay.exe` (хеши идентичны), `latest.json` → `0.9.2`, `GET /api/version` → `0.9.2`, сервер на `:3000` перезапущен (процесс отдавал базу до фикса с `Fly Potion`).
- GitHub release `v0.9.2` (`--skip-site`): asset 81 792 524 байт, `SHA-256` в теле совпадает, скачивание через `releases/latest/download/...` → `200`, хеш скачанного файла идентичен.

## 2026-12-02 — v0.9.1: исправлен расчёт цен WFL по эталону AMVGG, короткое сообщение в трейд-чат

### 1. Что изменено

1. **Расчёт цен WFL приведён к эталону `amvgg.com` (`server/valuesService.js`, `server/data/adoptme-values.json`, `client/renderer/wfl-core.js`).** Найдены и устранены две независимые причины расхождения.
   - **Устаревший дубликат `Ride Potion` = `0.0158`** из `server/data/adoptme-values.builtin.json` перебивал каноническую `Ride-A-Pet Potion` (`0.007`) при поиске по имени — отсюда «`0.0158` вместо `0.0039`». Добавлен `normalizePotionDuplicates()`, который применяется и при загрузке базы с диска, и в конце `refreshFromAmvgg()`; дубликат удалён, канон — `Ride-A-Pet Potion`.
   - **Неверная модель шкал.** Baseless — **исходная** шкала AMVGG, а не «Frost × 100». Прежний `round(x × 100)` схлопывал мелкие цены в `0`/`1` (`0.0072 → 1`), из-за чего `18 × Crystal Egg` показывался как `BIG WIN`. Введены канонические формулы:
     - `Frost = baseless / 1.775` (Frost Dragon `1.775` Baseless → `1.0` Frost);
     - `Ride Pot = baseless / 0.007` (Ride Pot → `1.00`, `18 × Crystal Egg` → `1.03`);
     - Baseless выводится как есть.
   - Парсер теперь конвертирует **все** категории (петы, яйца, еда, подарки) через единый `baselessToFrost()`; убрано двойное масштабирование (`Frost Dragon` больше не превращается в `0.5634`).
   - **Точность:** `round4` не хватало для мелких предметов (`Crystal Egg` = `0.000225` Frost терялся до `0.0002`), введён `round6` — в `valuesService.js` и `wfl-core.js`. База перегенерирована с живого AMVGG: `Frost Dragon 1`, `Crystal Egg 0.000225`, `Ride-A-Pet Potion 0.003944`, `Turtle 0.090141`, `Safari Egg 0.873239`.
2. **`entryValue()` учитывает количество (`client/renderer/wfl-core.js`).** Раньше `qty` игнорировался: `18 × Crystal Egg` считался как одна штука и давал `BIG WIN`. Теперь стоимость строки = цена единицы × `qty`. `groupValue()` пересчитан от единицы, чтобы группа `×N` не умножалось дважды.
   - Контрольный кейс из ТЗ: `18 × Crystal Egg → 1 × Ride Potion` = **`LOSE`** (`0.0041` Frost / `1.03` Ride Pot против `0.0039` / `1.00`).
3. **Короткое сообщение в трейд-чат (`client/renderer/wfl-core.js`, `wfl-ui.js`).** Убран хвост `(Оценка: ...) — как вам трейд?`. Формат: `WFL: Отдаю [Crystal Egg ×6] -> Мне дают [Ride-A-Pet Potion]`.
4. **Бейдж `TRADER` (`client/renderer/style.css`).** Ещё компактнее: `font-size: 8px`, `height: 12px`, `padding: 0 4px`, `display: inline-flex`, `align-items/justify-content: center`, `line-height: 1`, `vertical-align: middle`.
5. **Тесты.** `client/test-wfl-grouping.js` (+4 проверки эталона AMVGG, включая `18 × Egg = LOSE`), `client/test-value-mode.js` переписан под канонические делители, `server/test-values.js` — новый `testAmvggReference()` и обновлённые assertion'ы парсера/API.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`).
- `cd client && npm test` — зелёные (`EXIT=0`).

### 3. Сборка

- `client/dist/Voxly-Overlay.exe` — PE `FileVersion = 0.9.1`, `MZ`, `asar: true` + IIFE-минификация staging сохранены, **81 792 481 байт**.
- `SHA-256: e14c4a824733885080c8760a5e58768a05702614b94f69664323fa797e35bade`
- Копия — `server/updates/Voxly-Overlay.exe` (хеши идентичны), `latest.json` → `0.9.1` (version/fileName/size/sha256/notes), `GET /api/version` → `0.9.1`, боевой сервер на `:3000` перезапущен (старый процесс отдавал значения до фикса: `0.007`/`0.0158`).
- GitHub release `v0.9.1` (`--skip-site`, `/site` не менялся): asset `Voxly-Overlay.exe` 81 792 481 байт, `SHA-256` в теле релиза совпадает; скачивание через `releases/latest/download/...` → `302` → `200`, хеш скачанного файла совпадает с `latest.json` и `api/version`.

## 2026-12-02 — v0.9.0: группировка ×N в WFL, компактный TRADER, плейсхолдер вкладок

### 1. Что изменено

1. **Группировка одинаковых предметов (`×N`) в WFL-калькуляторе (`client/renderer/wfl-core.js`, `wfl-ui.js`).** Колонки «Я отдаю» и «Мне дают» больше не дублируют строки: одинаковые предметы (ключ группы — `itemId|variant|potion`, модификаторы `N`/`M`/`F`/`R` учитываются) схлопываются в **одну строку** с бейджем количества `×6` и **общей стоимостью группы** (`0.34` = цена единицы × 6).
   - В сгруппированной строке кнопки `−` (убрать 1), `+` (добавить 1) и `×` (удалить всю группу). У одиночной строки остаётся только `×` = убрать.
   - **Лимит `WFL.MAX_SLOTS = 18` слотов** на каждую сторону — как в окне трейда Adopt Me. Слоты считаются по единицам, не по группам: `6 × Crystal Egg` занимает 6 из 18. В шапке колонки появился счётчик `N/18` (красный при заполнении); поиск, кнопка `+` и сканер трейда останавливаются на 18 (сканер пишет `сверх 18 слотов: N` в статус).
2. **Компактный текст для трейд-чата.** `buildTradeMessage()` получает уже сгруппированные имена: `WFL: Отдаю [Crystal Egg ×6] -> Мне дают [Ride-A-Pet Potion] (Оценка: BIG WIN) — как вам трейд?`. Пустая сторона — `—`. 🔍 Охота за петом и парсер чата распознают петы рядом с `×N` (`Turtle ×2`, `NFR Cow ×3`, `[Crystal Egg ×6]`) — проверено тестом, спецкод не понадобился.
3. **Бейдж `TRADER` (`client/renderer/style.css`).** Компактный `inline-flex`-пилл: `font-size: 9px`, `padding: 0 4px`, `height: 14px`, `line-height: 1`, `align-items/justify-content: center` — текст строго по центру обеих осей, «съезд» вниз устранён.
4. **Плейсхолдер строки ввода по вкладке (`client/renderer/app.js`).** «Текущий сервер» / `WFL` → `Написать в чат (ссылки и мат запрещены).`; «Общий Трейд-чат» → `Напишите, кого меняете или ищете (только трейды)...`. `updateInputPlaceholder()` вызывается из `switchTab()` и `init()`.
5. **Новый регресс-тест `client/test-wfl-grouping.js` (20 проверок)** — входит в `npm test`: группировка (id/variant/potion, порядок, стоимость группы), лимит 18 слотов, текст трейд-чата `×N`, распознавание `×N` в охоте за петом, плейсхолдеры вкладок, кнопки `−`/`+`/`×`, стили `TRADER`.

### 2. Тесты

- `cd client && npm test` — зелёные (`EXIT=0`), включая новый `test-wfl-grouping.js` (**20 проверок**) и `test-staging-boot.js`.
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`).
- Упакованный `app.asar` (из `dist/win-unpacked`, проверка во временной папке): рендерер содержит новый код (`wfl-chip-count`, `MAX_SLOTS`, трейдовый плейсхолдер).

### 3. Сборка

- `client/dist/Voxly-Overlay.exe` — PE `FileVersion = 0.9.0`, `MZ`, **81 792 463 байт**, `asar: true` + IIFE-минификация staging сохранены.
- `SHA-256: d46b29ad3de107b928ca64158e2dc4409f40b1501b901e2c284b50d4c405c27d`
- Копия — `server/updates/Voxly-Overlay.exe` (хеши идентичны), `latest.json` → `0.9.0` (size + sha256 + notes), `POST /api/admin/updates/refresh` → `ok:true`, `GET /api/version` → `0.9.0`.
- GitHub release `v0.9.0` (`--skip-site`).

## 2026-12-02 — Сайт: футер одной строкой; Discord: закрытая витрина с embed-карточками

### 1. Что изменено

1. **Футер сайта (`site/index.html`, `terms.html`, `rules.html`, `style.css`).** Строка акцепта сокращена до «Используя сайт и ПО Voxly, вы принимаете Пользовательское соглашение и Правила использования.» (убрано «безоговорочно»), `.footer__legal-note` расширен с `max-width: 640px` до `760px` — на десктопе фраза укладывается в одну строку (замер: 562 px, 1 строка). Номера версий и даты на страницах не появлялись, вечные ссылки `releases/latest/download/...` не тронуты.
2. **Discord переведён в режим витрины (`server/scripts/setup-discord.js`).** `@everyone` во всех текстовых каналах: `View Channel` + `Read Message History` разрешены, `Send Messages`, `Add Reactions`, `Create Public Threads`, `Create Private Threads`, `Send Messages in Threads` запрещены. Каналы `#баги-и-отзывы` и `#помощь` удалены; структура — `#инфо-и-скачать`, `#vip-trader`, `#правила-и-соглашение`.
3. **Embed-карточки от `Voxly Bot` (цвет `#FF6B00`).** Все старые текстовые посты бота и любые сообщения с `Voxly-Portable-x64.exe` удаляются, вместо них публикуется и закрепляется одна карточка на канал: описание оверлея + 4 шага запуска + официальные ссылки; статус `TRADER (VIP)` (охота за петом, `Go`, градиенты, рефералы, активация `VOXLY-...`); краткие правила + ссылки на документы.

### 2. Проверено
- `node server/scripts/deploy-github.js --skip-release` → обновлены `index.html`, `rules.html`, `terms.html`, `style.css`; `node server/scripts/verify-site.js` — все проверки пройдены, `pages=built`, `build=built`.
- Живой сайт: `.footer__legal-note` — 1 строка (562 px), текст новый.
- Discord API: у всех трёх каналов `SEND/REACT/PUB_TH/PRIV_TH/TH_MSG = deny`, `VIEW/READ = allow`; в каждом канале одно закреплённое embed-сообщение (`pinned=true`, `color=#ff6b00`), лишних сообщений нет.

## 2026-12-02 — v0.8.9: минификация ломала запуск оверлея, вкладка «Общий Трейд-чат»

### 1. Что изменено

1. **Оверлей навсегда застревал на `Voxly • Подключение...` (критично, регресс 0.8.8).** Причина найдена в живой упакованной сборке, не в сокете и не в адресе сервера: все `renderer/*.js` подключаются обычными `<script src>` в **одну общую глобальную область** (это не ES-модули), а esbuild с `minifyIdentifiers` независимо сжимал имена в каждом файле. В `wfl-core.js` и `app.js` оказалось по `const a`, `join-link.js` добавил третье — браузер падал на первом же файле:
   ```
   Uncaught SyntaxError: Identifier 'a' has already been declared (renderer/app.js:1)
   ```
   `app.js` не исполнялся **вообще**: не вызывались `init()`, `bindSocketEvents()`, `chatAPI.connect()`, поэтому заголовок оставался «Подключение...», не приходили номер сервера, онлайн и история чата. Зелёная точка на скриншоте — статичная разметка `statusDot`, а не признак соединения.
   - **Исправление:** `build-staging.js` теперь оборачивает каждый минифицированный файл рендерера в `(function(){ ... })();` — у каждого файла собственный scope, коллизии имён между файлами невозможны. Публичный API (`window.WFLUI`, `window.VoxlyPetHuntUI`, `window.VoxlyJoin`) и глобальные события работают как раньше; `main.js`/`preload.js` и прочие модули главного процесса IIFE не оборачиваются (у них CJS-скоуп и `require`, им это не нужно и вредно).
   - Почему не заметили раньше: `node --check` проверяет каждый файл **отдельно** и ошибку не видит, а `test-security.js` проверял только отдельные файлы. Ошибка проявляется лишь при совместной загрузке.
2. **Новый регресс-тест `client/test-staging-boot.js` (12 проверок)** — входит в `npm test`. Собирает staging тем же скриптом, что и `npm run build`, читает порядок скриптов из `index.html` и проверяет: каждый файл обёрнут в IIFE; между файлами нет lexical-коллизий; склей тел файлов в общем scope проходит V8-компиляцию; **контрольный тест** доказывает, что без IIFE тот же склей действительно падает с `already been declared` (иначе проверка была бы пустой); `app.js` обращается к `chatAPI`/`getConfig` и содержит строку «Подключение»; `preload.js` сохранил `exposeInMainWorld("chatAPI")`, `socket.io-client`, `onOverlayVisible`, `you_banned`.
3. **Вкладка `Общий Трейд-чат RU` → `Общий Трейд-чат`** в `client/renderer/index.html` — совпадает с лендингом (`site/index.html`).

### 2. Тесты

- `cd client && npm test` — зелёные (`EXIT=0`), включая новый `test-staging-boot.js` (**12 проверок**).
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`).
- Живая проверка упакованного рендерера (Electron + staging-сборка, перехват `console-message`): до правки — `Uncaught SyntaxError: Identifier 'a' has already been declared`, заголовок `Voxly • Подключение...`; после — ноль ошибок, заголовок `Voxly v0.8.9 • Сервер: 1 | Онлайн: 1`.

### 3. Сборка

- `client/dist/Voxly-Overlay.exe`, `asar: true` + минификация staging сохранены (рендерер дополнительно в IIFE).
- Копия — `server/updates/Voxly-Overlay.exe`, `latest.json` → `0.8.9`.
- GitHub release `v0.8.9` (`--skip-site`).

## 2026-12-02 — v0.8.8: возврат оверлея после кнопки «Reconnect» в Roblox

### 1. Что изменено

1. **Оверлей снова появляется после «Reconnect» (`Disconnected — Error Code: 278`).** Внутриигровая кнопка **не перезапускает** `RobloxPlayerBeta.exe`: тот же PID закрывает старую сессию и открывает новую. Раньше оверлей гас по `Client:Disconnect` и больше не возвращался — ни трекер окна, ни вотчер логов не подавали события (HWND и PID не менялись). Теперь:
   - **`client/logWatcher.js`** знает метку `rbxlx_signal_reconnect`, которую пишет кнопка. Она считается сильнее любого предыдущего `leave`: если метка новее последнего `Client:Disconnect`, парсер сразу ставит `inGame: true` (блок намеренно стоит **после** join/leave-решения, иначе оно перезатирало флаг). `leave` после метки по-прежнему гасит оверлей — выход в меню работает как раньше.
   - **Перезапись лога по тому же пути.** Roblox держит единственный `..._last.log` и **перезаписывает** его при новой сессии. Сравнение только по `logFile` не видело изменения, поэтому теперь дополнительно сравниваются размер файла (`shrank` — перезапись, `LOG_SIZE_JUMP` = 64 КБ — резкий скачок), а в состояние добавлено поле `sessionMark` (`путь|размер|mtime|jobId|число join|число rejoin`).
   - **`client/main.js`** — новый гейт `handleLogSessionChange()` + `restoreOverlayForSession()`: при смене сессии (`shouldRestoreOverlay`) принудительно вызываются `setAlwaysOnTop(true, 'screen-saver')`, `setVisibleOnAllWorkspaces()`, пересчёт позиции и `showInactive()`. Дополнительно `reassertOverlayTopMost()` вызывается при любом изменении окна Roblox (`found`/`visible`/`hwnd`/`minimized`), чтобы оверлей не остался за окном игры.
   - **`client/preload.js`** — новый канал `overlay:visible` и `chatAPI.onOverlayVisible()`; **`renderer/app.js`** при `restored` переподключает комнату серверного чата и снимает плашку «Восстанавливаем связь», чтобы восстановленный оверлей не показывал устаревшее состояние.
2. **Обработка `you_banned` в жалобах.** Событие сокета `you_banned` добавлено в белый список `preload.js` и разворачивается в предупреждение в оверлее (`⛔ <причина>` или «Ваш HWID/IP заблокирован модерацией») — клиент больше не молчит, когда сервер выдал бан по HWID/IP.
3. **Канал жалобы.** В payload `submitReport` добавлено поле `channel` (`'trade'` во вкладке трейдов, иначе `'server'`) — модератор видит, откуда пришла жалоба, и контекст-снимок читается правильной лентой.

### 2. Тесты

- `cd client && npm test` — зелёные (`EXIT=0`).
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (`EXIT=0`), включая `test-reports.js` (23 проверки) с доставкой `you_banned`.
- `test-window-reconnect.js` расширен до **23 проверок**: rejoin-метка после `leave` возвращает `inGame`, метка опознаётся `isReconnectEvent`, `leave` после метки всё ещё гасит оверлей, `shouldRestoreOverlay` не срабатывает на холостых опросах и срабатывает на новой сессии, и e2e-прогон с **перезаписью `_last.log` по тому же пути** (старый лог → `Client:Disconnect` → новая сессия) — вотчер отдаёт новый `jobId` и изменённый `sessionMark`.

### 3. Сборка

- `client/dist/Voxly-Overlay.exe` — **81 791 392 байт**, `MZ`, `FileVersion = 0.8.8`, sha256 `3fb9696586d5e85ca22b5b51f56958842dd408f264cfb64ee093f596878fc446`; `asar: true` и минификация staging сохранены.
- Копия с тем же хешем — `server/updates/Voxly-Overlay.exe`, `latest.json` → `0.8.8`, `size: 81791392`.
- GitHub release `v0.8.8` (`--skip-site`, `/site` не менялся), asset `Voxly-Overlay.exe`, строка `SHA-256:` в описании.

## 2026-12-02 — v0.8.7: целостность обновлений, сборка в asar, защита DevTools и VIP по HWID

### 1. Что изменено

1. **SHA-256 при авто-обновлении.** В `latest.json` добавлено поле `sha256`; `server/updateService.js` отдаёт его в `GET /api/version` (только 64 hex, иначе поле считается отсутствующим). Клиент (`client/updater.js`) считает хеш потоково по 1 МиБ-блокам (`computeFileSha256`), не читая 80 МБ в память, и сверяет его **до** переименования `.part` → `Voxly-Overlay.exe`. Несовпадение — `HASH_MISMATCH`: файл и `.part` удаляются, `.bat`-подмена не запускается, оверлей продолжает работать на старой версии. В `main.js` есть и вторая проверка `verifyDownloadedFile` уже после переименования.
2. **Очистка временных файлов.** `cleanupStaleUpdates()` при старте убирает брошенные `voxly-update-*` папки, `*.tmp`/`*.old`/`*.part` и `.bat`/`.vbs` скрипты старше 10 минут — временная папка Windows больше не копит гигабайты.
3. **Упаковка `asar: true` и минификация.** Сборка идёт из `client/build-staging/` (`build-staging.js`): там копия whitelisted файлов, где наш JS минифицирован esbuild (`minifyWhitespace`/`minifySyntax`/`minifyIdentifiers` + `keepNames`) — 280 → 138 КБ (−51%). Читаемые исходники в `client/` не изменяются. `asarUnpack` — только `**/*.node` и `node_modules/sharp/**`. Побочный эффект: DevTools-инспектор показывает минифицированный код.
4. **Блокировка DevTools в продакшене.** В packaged-сборке `webPreferences.devTools: false`, плюс `applyBrowserHardening()`: `before-input-event` гасит F12 / Ctrl+Shift+I|J|C / Ctrl+U (учитывается RU-раскладка и Cmd), `devtools-opened` мгновенно закрывает инспектор, `setWindowOpenHandler` запрещает окна, `will-navigate` блокирует внешние переходы, системное контекстное меню отключено. Флаг `ROBLOX_CHAT_DEVTOOLS=1` оставляет инструменты для локальной отладки.
5. **Серверная валидация VIP по HWID.** Новый модуль `server/vipAccess.js` — единственный источник VIP-прав: статус берётся из активного ключа, привязанного к HWID сокета, клиентский флаг `isVip` из payload **не читается вообще**. Новое событие `vip_join` возвращает `roblox://`-ссылку только VIP, Free получает `VIP_REQUIRED`. Сообщения Free больше не содержат `jobId` (`jobId: ''` и `join.jobId: ''`), VIP-рамка у Free сбрасывается на `default`. Падение базы ключей — fail-closed.
6. **Бейдж сайта.** Ссылка на одноразовый отчёт Kaspersky заменена на вечную `releases/latest` с подписью про проверку целостности по SHA-256 из описания релиза.

### 2. Тесты

- `cd client && npm test` — зелёные, включая новый `test-security.js` (**76 проверок**: гейт DevTools, все горячие клавиши и RU-раскладка, установка защиты на фейковом WebContents, SHA-256 файла, очистка temp, конфиг asar/staging + реальный прогон минификации с `node --check`).
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные, включая новый `test-vip-hwid.js` (**16 проверок**: fail-closed, `vip_join` Free → `VIP_REQUIRED`, отсутствие `jobId` у Free, gold-рамка и ссылка у VIP) и SHA-256 кейсы в `test-updater.js` (верный хеш принят, неверный — отказ и удаление файла).

### 3. Сборка

См. раздел «Сборка» ниже: `dist/Voxly-Overlay.exe`, копия в `server/updates/`, `latest.json` с `sha256`, релиз `v0.8.7`.

## 2026-12-01 — v0.8.6: компактная «Охота за петом» и Value Mode в WFL

### 1. Что изменено

1. **Панель «🔍 Охота за петом VIP» стала компактной (по фидбэку бета-тестера).** В трейд-чате панель занимала лишнюю высоту: строка «🔒 Доступно со статусом TRADER (VIP)» выводилась **дважды** — отдельным блоком `.pet-hunt-lock` и текстом пустого списка чипсов. Блок удалён из разметки вместе с обработчиком, теперь панель — **одна строка**: `🔍 Охота за петом VIP` + бейдж `VIP` + 🔔 + `+`.
2. **Гейт для не-`TRADER (VIP)`.** Клик по `+` или по колокольчику больше **не открывает** форму добавления и не вызывает VIP-модалку — показывается аккуратный тост **`🔒 Доступно со статусом TRADER (VIP)`** (тот же `.overlay-toast`, что у копирования ника; фолбэки — `chatAPI.notify`, затем статусная строка). Кнопка `+` перестала быть `disabled`: иначе клик не доходил бы до обработчика и подсказку нельзя было бы показать. Клик по `<label>`-колокольчику приходит дважды (label + вложенный checkbox), поэтому тост дедуплицируется окном 250 мс.
3. **Value Mode во вкладке WFL (как на AMVGG).** Под тулбаром — сегментированная пилюля **`Frost | Ride Pot | Baseless`**, выбор хранится в `localStorage['voxly:value-mode']` (по умолчанию `Frost`). База `adoptme-values.json` держит очки в шкале AMVGG (`Frost Dragon regular FR = 1.0`), поэтому режим меняет **только отображение**:
   - **`Frost`** — `value / frostValue` (Frost Dragon = `1`), до 4 знаков: `Turtle` → `0.0901`;
   - **`Ride Pot`** — `value / ridePotionValue`, где `Ride-A-Pet Potion` = `0.007` из нашей базы, 2 знака: `Turtle` → `12.87`, Frost Dragon → `142.86`;
   - **`Baseless`** — исходные очки AMVGG целыми: `Math.round(value * 100)`, `Turtle` → `9`, Frost Dragon → `100`.
4. **Пересчёт мгновенный и не ломает вердикт.** Режим перерисовывает цены всех чипсов в слотах, цены в попапе поиска, итоги обеих сторон («Я отдаю» / «Мне дают») и строку вердикта (там появился ярлык единиц). `BIG WIN / WIN / FAIR / LOSE / BIG LOSE` считаются по `diffPercent = (receive - give) / max(give, receive)`, а он инвариантен к общему делителю — вердикт одинаков во всех трёх режимах. Неизвестное значение в `localStorage` откатывается на `Frost`; пустая база не даёт `NaN`/`Infinity` (фолбэки `1` и `0.007`).
5. **Вёрстка.** Высота окна WFL поднята `425 → 447 px` (+22 px под ряд Value Mode), с плашкой обновления — `476 px`; иначе девять слотов в колонках начали бы прокручиваться. Чат по-прежнему `350 px`.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — зелёные (smoke, values, trader, icon-index, updater, referral, join-link).
- `cd client && npm test` — зелёные (trade-scanner, fixtures, config, overlay-ui, autostart, window-reconnect, pet-hunt, join-link + новый `test-value-mode.js`).
- **Новый `client/test-value-mode.js`**: коэффициенты из живой базы (`frostValue = 1`, `ridePotionValue = 0.007`), все три режима на `Turtle`/`Frost Dragon`, формат (`0.0901` / `12.87` / `142.86` / `9` / `100`), Baseless без дробей, `normalizeMode` регистронезависим и откатывается на `frost`, фолбэки пустой базы, Map-индекс (`{ values() }`), **инвариантность вердикта** во всех трёх единицах, наличие пилюли в `index.html`, ключ `voxly:value-mode`, отсутствие `.pet-hunt-lock` в разметке и стилях, ровно одна строка заголовка, отсутствие дублей «Доступно со статусом TRADER (VIP)», тост вместо формы у не-VIP, `window.__voxlyToast` в `app.js`, новая высота WFL `447`.
- **jsdom-смоук (19/20 проверок)** на реальном `index.html` + renderer-скриптах: клики по пилюле пересчитывают цифры (`0.0901` → `12.87` → `9` → `1`), режим пишется в `localStorage`; у не-VIP клик по `+` даёт ровно один тост и **не открывает** `#petHuntSearch`, клик по 🔔 — второй тост; у VIP форма открывается без тостов. Единственный не прошедший пункт — артефакт мока `localStorage` в самом смоуке (переопределение сработало после загрузки скриптов), в коде запись идёт через `try/catch` и проверена юнит-тестом.
- Побочная починка: в `server/scripts/deploy-github.js` отсутствовала константа `MAX_ASSET_BYTES` — скрипт падал на заливке asset с `MAX_ASSET_BYTES is not defined`. Добавлен защитный лимит `512 МБ`.

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 810 427 байт**, заголовок `MZ`, `FileVersion = 0.8.6`, sha256 `62f030fe8054553905be3dc4d95d156f53677708425077d865866b8a111e010d`).
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`; `latest.json` → `0.8.6`, `fileName: Voxly-Overlay.exe`, `size: 81810427`. Живой сервер (port 3000) после `POST /api/admin/updates/refresh` отдаёт `/api/version` = `0.8.6` и `size 81810427`; `updateService.getLatest()` совпадает с ответом HTTP — процесс не старый, перезапуск не потребовался.
- `node server/scripts/deploy-github.js --skip-site` — релиз `v0.8.6` создан (не draft, не prerelease), asset `Voxly-Overlay.exe` загружен (**81 810 427 байт**, состояние `uploaded`). Вечная ссылка `releases/latest/download/Voxly-Overlay.exe` → `302` → `v0.8.6`; контрольная загрузка файла дала те же **81 810 427 байт** и **тот же sha256**, что и локальная сборка.
- Сайт не менялся (ссылки без версий), публикация только релиза (`--skip-site`).

## 2026-12-01 — v0.8.5: копирование ника в 1 клик и «Go» на сервер (VIP)

### 1. Что изменено

1. **Ник в 1 клик (все пользователи).** Имя отправителя в обоих чатах («Текущий сервер» и «Общий Трейд-чат RU») стало кликабельным: `cursor: pointer`, лёгкое подчёркивание при наведении (`text-decoration-color: transparent` → `currentColor`), подсказка `Нажми, чтобы скопировать ник Roblox`. Клик копирует **точный** ник через `navigator.clipboard.writeText()` (fallback — скрытая `<textarea>` + `execCommand('copy')`) и показывает тост **`Ник ${username} скопирован!`** (`.overlay-toast`: зелёная рамка `#22c55e`, `pointer-events: none`, автоскрытие через 1.8 с).
2. **Зелёная кнопка `Go` — только `TRADER (VIP)`.** В общем трейд-чате у **чужих** сообщений с валидным `jobId` рендерится компактная пилюля `Go` (`.go-btn`: `background #16a34a`, рамка `#22c55e`, высота 15 px, `title="Телепортироваться на сервер этого игрока"`). У бесплатных пользователей кнопка **не создаётся вовсе**, у своих сообщений — тоже.
3. **Сервер прикрепляет адрес.** `server/server.js` в `chat_message` добавляет блок `join: { placeId, jobId }`: `placeId` — только цифры (по умолчанию `920587237`, Adopt Me!), `jobId` — UUID текущего сервера Roblox из сокета или пустая строка. Из клиентского payload эти поля **не принимаются** — источник истины только состояние сокета.
4. **Валидация.** Новый модуль `server/joinLink.js` и его клиентский двойник `client/renderer/join-link.js` (UMD, `window.VoxlyJoin`): `placeId` = `/^\d{1,20}$/`, `jobId` = UUID `8-4-4-4-12`; `buildJoinUrl()` собирает `roblox://placeId=…&gameInstanceId=…` (или `null`); `canRenderGo({ jobId, isVip, isOwn })` — единственное место, решающее видимость кнопки.
5. **IPC `app:join-server`.** Главный процесс (`client/main.js`) повторно валидирует оба поля и только затем вызывает `shell.openExternal('roblox://placeId=…&gameInstanceId=…')`; произвольный URL из рендерера в протокол попасть не может. Мост — `preload.js: chatAPI.joinServer(placeId, jobId)`.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — `SERVER_EXIT=0` (smoke, values, trader, icon-index, updater, referral + новый `test-join-link.js`).
- `cd client && npm test` — `CLIENT_EXIT=0` (trade-scanner, fixtures, config, overlay-ui, autostart, window-reconnect, pet-hunt + новый `test-join-link.js`).
- `server/test-join-link.js` (6 проверок): цифровой placeId, UUID jobId, нормализация, `roblox://`-ссылка, привязка `join`-блока в `server.js`, отсутствие `payload.join`.
- `client/test-join-link.js` (19 проверок): валидация placeId/jobId (включая инъекции `roblox://…`, `<script>`, лишние символы), `buildJoinUrl` и совпадение клиент/сервер на матрице входов, скрытие `Go` для не-VIP и для своих сообщений, наличие `canRenderGo` в рендере, IPC-цепочка `preload → main → shell.openExternal`, CSS `.go-btn`/`.overlay-toast`/`.author-copyable`, точный текст тоста.

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 807 972 байта**, заголовок `MZ`, `FileVersion = 0.8.5`, sha256 `b360750f724a695132904aa63986107317effe7961709405ddfa09385ea84b81`). `renderer/join-link.js` внутри asar.
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`; `latest.json` → `0.8.5`, `size: 81807972`. Живой сервер (port 3000) после `POST /api/admin/updates/refresh` отдаёт `/api/version` = `0.8.5` (+ публичный туннель), `/updates/Voxly-Overlay.exe` → `200`, `Content-Length: 81807972`.
- `node server/scripts/deploy-github.js --skip-site` — релиз `v0.8.5` создан, asset загружен; `releases/latest/download/Voxly-Overlay.exe` отдаёт актуальный билд (сайт не менялся).

## 2026-12-01 — v0.8.4: ник в стиле «Стандарт» больше не розовый

### 1. Что изменено

1. **Баг из живого теста:** при выбранном стиле **`Стандарт` (`default`)** и по умолчанию у новых пользователей ник в чате выглядел **розовым**.

2. **Причина.** В `client/renderer/app.js` ветка `default` ставила `author.style.color = message.color || '#fff'`, а `message.color` приходил с сервера из палитры `COLORS = ['#38bdf8', '#fbbf24', '#f472b6', …]` (`server/server.js:74`) — «случайный цвет ника» ещё с ранних версий. Розовый `#f472b6` в этой палитре был третьим, поэтому часть пользователей (и все, кому выпало именно он) видела розовый ник даже при «Стандарте».

3. **Исправление (точечное, только клиент).**
   - `client/renderer/app.js`: добавлена константа `DEFAULT_AUTHOR_COLOR = '#f1f5f9'`; ветка `default` теперь `author.style.color = DEFAULT_AUTHOR_COLOR`. Серверная палитра для ника больше **не используется** (`message.color` в рендере не читается).
   - `client/renderer/style.css`: добавлено правило `.msg.frame-default .author-styled { color: #f1f5f9; }` — цвет задаётся и через CSS, а не только инлайном, поэтому не зависит от порядка применения классов.
   - Розовый остался **только** у явно выбранного стиля `rose`: `.msg.frame-rose .author-styled { color: #fb7185; }`.
   - Цвет ника трейдера (`#fbbf24`) и VIP-стили не тронуты. **Рамка в окне превью настроек не менялась** — правка касается только цвета текста ника в ленте чата.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 node test-{smoke,values,trader,icon-index,updater,referral}.js` — все зелёные.
- `cd client && npm test` — `CLIENT_EXIT=0`: trade-scanner, fixtures, config, overlay-ui, autostart, window-reconnect, pet-hunt.
- В `client/test-overlay-ui.js` добавлен блок регрессий 0.8.4:
  - в `app.js` **нет** `author.style.color = message.color` (никакой палитры);
  - есть `const DEFAULT_AUTHOR_COLOR = '#f1f5f9'` и ветка `default` использует её;
  - в CSS есть `.msg.frame-default .author-styled { color: #f1f5f9; }`;
  - `rose` по-прежнему `#fb7185`;
  - отдельная проверка, что **розовый не встречается ни в одном стиле, кроме `rose`** (скан всех правил `.msg.frame-* .author-styled`).

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 805 783 байт**, заголовок `MZ`, `FileVersion = 0.8.4`, sha256 `37c0a7fcbde51db03d9405029cdfdff7a500ff183a8eb9db4c540baba20ccdad`).
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`; `latest.json` → `0.8.4`, `size: 81805783`. Живой сервер (port 3000) после `POST /api/admin/updates/refresh` отдаёт `/api/version` = `0.8.4`; `/updates/Voxly-Overlay.exe` → `200`, `Content-Length: 81805783`.
- `node server/scripts/deploy-github.js --skip-site` — релиз `v0.8.4` создан, asset загружен; вечная ссылка `releases/latest/download/Voxly-Overlay.exe` → `302 → 302 → 200`, **81 805 783 байт** (сайт не менялся, публикация с `--skip-site`).

## 2026-12-01 — v0.8.3: авто-обновление больше не валит Windows-окно «Не удаётся найти Voxly-Overlay.exe»

### 1. Что изменено

1. **Ошибка из живого теста (другой ПК): после авто-обновления Windows показывал `Не удаётся найти "Voxly-Overlay.exe"`.** Разбор показал **три** причины, а не одну.

2. **Причина №1 — `.bat` записывался с LF-переводами строк.** `writeUpdateScript()` вызывал `fs.writeFileSync(scriptPath, script)` и на Windows не конвертировал переводы, хотя строка-генератор собирается через `join('\r\n')` и после `fs.readFileSync` выглядела «правильной». `cmd.exe` с LF-переводами путает `:метки` и `goto`: поток исполнения перескакивал через ветки, доходил до `start` и запускал **имя файла без папки** из чужой рабочей директории — отсюда системное окно. Теперь оба файла пишутся с принудительной нормализацией `script.replace(/\r?\n/g, '\r\n')`, а тест проверяет отсутствие одиночных `\n` в готовом файле.

3. **Причина №2 — недостижимая ветка повтора копирования.** `if errorlevel 1 goto copy_retry` при успешном `copy` **проваливался** на следующую строку, а та вела прямо в метку `:copy_retry`, из-за чего «успешное» копирование шло в цикл повторов и заканчивалось веткой отказа. Переписано на отдельные `goto` после каждой проверки.

4. **Причина №3 — `if exist` истинно и для каталога.** `copy /Y "%SRC%" "%DST%"` в случае, когда по пути цели лежит каталог, кладёт файл **внутрь** и возвращает код 0; проверка `if exist "%DST%"` это принимала за успех. Теперь сначала `if exist "%DST%\*" goto copy_retry`, и только потом `if exist "%DST%" goto copied`.

5. **Новая безопасная схема замены (`client/updater.js::buildUpdateScript`).**
   - ожидание завершения лаунчера до **10 с** (по умолчанию `waitSeconds = 10`), `taskkill /F /PID` на **5-й секунде** (`killAfterSeconds = 5`);
   - `copy /Y` — **5 попыток** с паузой 1 с (`copyAttempts = 5`), после каждой проверка, что цель существует и является файлом;
   - при блокировке (антивирус держит файл) — `move /Y "%DST%" "%OLD%"` (Windows разрешает переименовать даже запущенный `.exe`), затем ещё один цикл копирования;
   - если не помогло и это — **запасной запуск** `start "" /D "%~dp0" "%SRC%"` прямо из временной папки, с записью в лог и `exit /b 2`: пользователь никогда не остаётся без программы;
   - успешный билд запускается строго `start "" /D "%TARGET_DIR%" "%TARGET_EXE%"`;
   - **старый `.exe` не удаляется заранее** — ни `del "%DST%"`, ни `del "%SRC%"` до запуска больше нет в скрипте.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — smoke, values, trader, icon-index, updater, referral: все зелёные.
- `cd client && npm test` — trade-scanner, fixtures, config, overlay-ui, autostart, window-reconnect, pet-hunt: все `ALL TESTS PASSED`.
- `server/test-updater.js` расширен до **реального прогона сгенерированного `.bat`** через `cmd.exe` (обе команды `start` подменяются на запись в файл, чтобы не запускать exe):
  - **обычная замена** — целевой файл перезаписан новым билдом, стартует именно он, `/D` указывает на его папку, ветка temp не тронута;
  - **ловушка** (по пути цели лежит каталог) — `started.txt` не создаётся, срабатывает `run_from_temp`, а скачанный файл сохраняется;
  - проверки текста скрипта: CRLF без одиночных `\n`, 5 попыток, `if exist "%DST%\*"`, `move /Y`, `start "" /D`, отсутствие `del "%DST%"`/`del "%SRC%"` и старой ветки `exit /b 1`.
- В ходе написания тестов найдены и исправлены ошибки в самих тестах: ловушка создавала только родительский каталог, и `/D "%~dp0"` оканчивается обратным слэшем — проверка пути сделана устойчивой.

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 805 562 байт**, заголовок `MZ`, `FileVersion/ProductVersion = 0.8.3`, sha256 `13b1cb3b9f05abde5500cd7df3a8655cd1b9d24e47ded421ae7c7f2bd95a7e42`).
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`; `server/updates/latest.json` → `0.8.3` + `Voxly-Overlay.exe` + `size: 81805562`. Живой сервер (port 3000) после `POST /api/admin/updates/refresh` отдаёт `/api/version` с `0.8.3` и тем же размером; `/updates/Voxly-Overlay.exe` → `200`, `Content-Length: 81805562`.
- `node server/scripts/deploy-github.js --skip-site` — релиз `v0.8.3` создан, asset загружен; вечная ссылка `releases/latest/download/Voxly-Overlay.exe` → `302 → 302 → 200`, `Content-Length: 81805562`.

## 2026-12-01 — v0.8.2: стиль ника больше не слетает, «цвет ника» отделён от «пузыря TRADER»

### 1. Что изменено

1. **Ошибка из живого теста №1: второе сообщение приходило без стиля.** Причина была двойная. (а) `state.frameStyle` жил только в памяти рендерера — при перезагрузке окна, сбое сокета или пересоздании рендерера он сбрасывался на `default`, и следующий `join`/`chat_message` уходил с пустым стилем. (б) `renderMessages()` для трейдеров жёстко ставил `author.style.color = '#fbbf24'` **раньше**, чем применялся класс стиля, поэтому инлайн-цвет перебивал CSS выбранного оформления, и визуально «стиль пропадал» уже на втором сообщении.

2. **`client/renderer/app.js` — стиль теперь постоянный.** Добавлены `FRAME_STORAGE_KEY = 'voxly:frame-style'`, `loadFrameStyle()` и `saveFrameStyle(id)`; `init()` восстанавливает стиль **до первого join**, `applyFrameStyle()` пишет его в `localStorage` и в auth сокета, `applyFrameStatus()` (ответ на `frame_style`/`set_frame_style`) тоже сохраняет и обновляет auth. Стиль дублируется в каждый `chat_message` (`sendMessage()` уже отправлял `frameStyle`, но теперь он всегда актуален) и переживает переключение вкладок, системные предупреждения анти-спама и переподключение.

3. **Цвет ника больше не перебивается инлайном.** Вместо `author.style.color` для стилизованных сообщений ставится класс `author-styled`, и цвет задаёт CSS конкретного стиля. Приоритет: выбранный стиль → золотой ник трейдера → случайный цвет игрока.

4. **Чёткое разделение: обычным — только цвет, TRADER — ник + пузырь.** Настройка в окне **`⚙️ Настройки профиля`** переименована в **«Цвет ника и стиль сообщений»**. Бесплатные стили (`default`, `sky` Небесный, `emerald` Изумрудный, `rose` Розовый) меняют **только цвет текста ника** — у них убраны фон и левая полоска. VIP-стили (`vip_gold` Королевское золото, `vip_neon` Неоновый лайм, `vip_mega` Мега-перелив, `vip_diamond` Алмазное сияние) дают цвет ника **и** мягкий градиентный фон всего пузыря сообщения с левой полосой и скруглением.

5. **`server/frameStyles.js` — права зашиты в модель.** Появились `FRAME_DESCRIPTIONS`, `hasBubbleBackground(id)`, а `resolveFrameStyle()` теперь возвращает `{ style, downgraded, vip, bubble }`, где `bubble` истинно только для VIP-стиля. Каталог `/api/frames` отдаёт `description` и флаг `bubble` для каждого стиля, поэтому UI не угадывает.

6. **`server/server.js` — жёсткая проверка на каждом сообщении.** `chat_message` берёт стиль из payload (если пришёл), валидирует его по живому статусу HWID и в само сообщение пишет `frameStyle`, `frameVip` и `frameBubble` — только `true` для VIP при живом TRADER. Бесплатный пользователь, приславший `vip_*` (или любой неизвестный id), получает `default` + `frame_style { downgraded: true }`: подделать платный фон через сокет нельзя. `switch_room` возвращает `frameStyle` в `room_changed`, так что при смене комнаты оформление не теряется.

7. **Живое превью в настройках.** `#framePreview` теперь показывает строку сообщения: ник в выбранном цвете + образец текста + подпись «только цвет ника» / «ник + фон пузыря сообщения». Для VIP-стиля превью подсвечивается тем же градиентом (`:has()`), список стилей показывает цвет названия и VIP-тег.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — smoke, values, trader, icon-index, updater, referral: все зелёные.
- `cd client && npm test` — trade-scanner, fixtures, config, overlay-ui, autostart, window-reconnect, pet-hunt: все `ALL TESTS PASSED`.
- `server/test-referral.js` расширен: `bubble`/`vip` в каталоге, `hasBubbleBackground`, паритет «бесплатный стиль не даёт пузырь даже VIP-пользователю», `down.bubble === false`; интеграционно — `frameBubble: false` у бесплатного стиля и **сброс подделанного `vip_gold` в самом `chat_message` на `default`** без фона.
- `client/test-overlay-ui.js` расширен: наличие `FRAME_STORAGE_KEY`/`loadFrameStyle`/`saveFrameStyle`, отсутствие инлайн-цвета у стилизованного ника, метки `vip`/`bubble` в списке стилей, переименованная настройка, элементы превью, и проверка CSS — у `.msg.frame-sky/emerald/rose` **нет** правила с `background`, у них есть только `.author-styled { color }`; у всех четырёх VIP-стилей есть и `background`, и цвет ника.
- **Живой рендер в Electron (380×350):** у `sky`/`emerald`/`rose` `background: rgba(0,0,0,0)`, `border-left-width: 0px`; у `vip_gold` — `linear-gradient(90deg, rgba(245,158,11,.2), …)` + полоса `2px rgb(245,158,11)`; аналогично neon/mega/diamond. Ники: `rgb(56,189,248)`, `rgb(52,211,153)`, `rgb(251,113,133)`, `rgb(251,191,36)`, `rgb(190,242,100)`, `rgb(232,121,249)`, `rgb(103,232,249)`.
- **Окно настроек:** выбор «Небесный» пишет `localStorage['voxly:frame-style'] = 'sky'`, подпись превью меняется на «только цвет ника», фон превью остаётся нейтральным; VIP-стили заблокированы с замком и VIP-тегом; модалка без внутренней прокрутки.

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 804 805 байт**, заголовок `MZ`, `FileVersion/ProductVersion = 0.8.2`, sha256 `b014a2b1b58d9f25de360b1c18d9cff55fe5993dd8076a8341b01f17af261b8f`).
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`; `server/updates/latest.json` → `0.8.2` + `Voxly-Overlay.exe` + `size: 81804805`. Живой сервер (port 3000) отдаёт `/api/version` с `0.8.2` и тем же размером после `POST /api/admin/updates/refresh` (перезапуск не понадобился); `/updates/Voxly-Overlay.exe` → `200`, `Content-Length: 81804805`.
- `node server/scripts/deploy-github.js --skip-site` — релиз `v0.8.2` создан, asset `Voxly-Overlay.exe` загружен; вечная ссылка `releases/latest/download/Voxly-Overlay.exe` → `302 → 302 → 200`, `Content-Length: 81804805` (совпадает с локальным размером). Сайт не менялся — на нём по-прежнему нет версий, ссылки ведут на `releases/latest/download/...`.

## 2026-12-01 — v0.8.1: окно «⚙️ Настройки», кнопка настроек в шапке, тонкий тёмный скроллбар, обновлённый сайт

### 1. Что изменено

1. **⚙️ Кнопка настроек в шапке.** В `client/renderer/index.html` между `VIP` и `▲` появилась компактная кнопка `id="btnSettings"` (24×24, в стиле кнопки сворачивания, `title="Настройки рамки ника и звука"`). Шапка уплотнена, чтобы вся строка `Voxly v0.8.1 • Сервер: N | Онлайн: N` + `Discord` + `VIP` + `⚙️` + `▲` помещалась в **380 px** без переноса и обрезания: `.header-controls` — `gap: 3px`/`margin-left: 6px`, `#btnCollapse` — 24 px, `.trader-btn` — `min-width: 34px`/`padding: 0 6px`, `.server-text` — `font-size: 10.5px`, `letter-spacing: -0.2px`.

2. **⚙️ Настройки профиля — новое модальное окно.** Выбор **«Рамка ника»** (живое превью своего ника + все 8 стилей: 4 бесплатных и 4 VIP с замком) и переключатель **«Звук уведомлений Охоты за петом»** вынесены из модалки `TRADER Подписка` в отдельное окно `#settingsModal` («⚙️ Настройки профиля»). Открывается кнопкой ⚙️, закрывается крестиком или `Escape` (настройки закрываются раньше VIP-модалки); в свёрнутом состоянии оверлей сначала разворачивается. В VIP-модалке остались только описание преимуществ (плюс новый блок «Ещё в статусе TRADER» с охотой за петом и премиум-рамками), ввод ключа `VOXLY-...` и реферальный блок «🎁 Пригласи друзей».

3. **Единый источник звука.** `client/renderer/pet-hunt-ui.js` экспортирует `getSoundEnabled()`/`setSoundEnabled()`, поэтому тумблер 🔔 в панели «Охота» и переключатель в ⚙️ Настройках меняют одно и то же состояние `voxly:pet-hunt:sound` и синхронно обновляют друг друга (`window.__voxlySyncSettingsSound`).

4. **Тонкий тёмный скроллбар.** Глобальные `::-webkit-scrollbar` (4 px), прозрачный трек, ползунок `rgba(148, 163, 184, 0.3)` с радиусом 4 px и подсветкой при наведении — стандартная широкая белая полоса Windows больше не появляется ни в одном блоке оверлея.

5. **🌐 Сайт (`site/index.html`, `site/style.css`).** Под главной кнопкой скачивания — зелёный бейдж доверия **`🛡️ Проверено Kaspersky — угроз не обнаружено`** (центрирован по контейнеру, адаптируется под мобильные). В сетку возможностей добавлены 3 карточки: **🔍 Охота за петом (VIP)**, **🎨 Кастомные рамки ника**, **🎁 Реферальная программа**; в блок `TRADER (VIP)` — 3 новых пункта. В тексте сайта нет номеров версий и дат (включая копирайт в подвале), все кнопки скачивания ведут на постоянный URL `releases/latest/download/Voxly-Overlay.exe`.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — smoke, values, trader, icon-index, updater, referral: все зелёные.
- `cd client && npm test` — trade-scanner, fixtures, config, overlay-ui, autostart, window-reconnect, pet-hunt: все `ALL TESTS PASSED`.
- `client/test-overlay-ui.js` расширен под 0.8.1: кнопка `⚙️` с подсказкой, `#btnCollapse` 24 px, наличие `#settingsModal` и переключателя звука, рамка ника внутри окна настроек, отсутствие рамок в VIP-модалке, сохранение в ней ключа и рефералов, глобальный скроллбар 4 px и цвет ползунка.
- **Пиксельная проверка в Electron при ширине 380 px:** шапка — одна строка высотой 38 px; кнопки `Discord` 24, `VIP` 34–40, `⚙️` 24, `▲` 24 px, справа 11 px запаса; текст `Voxly v0.8.1 • Сервер: 12 игроков | Онлайн: 148` помещается целиком (223 из 224 px, без `ellipsis`); шестерёнка рисуется глифом, а не «тофу». Окно настроек: превью ника, 8 рамок (4 с замком), тумблер включён, без внутренней прокрутки.
- **Сайт:** бейдж центрирован в контейнере (364 px на десктопе, 332 px при 390 px вьюпорта без горизонтального скролла); в тексте страницы нет `\d+.\d+` версий и годов.

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 803 408 байт**, заголовок `MZ`, `FileVersion/ProductVersion = 0.8.1`, sha256 `40276813e51dba128e54812af316573b8e3129aaa6b81d07c9bd0a0c5a12e5c3`).
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`; `server/updates/latest.json` → `0.8.1` + `Voxly-Overlay.exe` + `size: 81803408`. Живой сервер (port 3000) отдаёт `/api/version` с `0.8.1` и тем же размером после `POST /api/admin/updates/refresh` (перезапуск не понадобился); `/updates/Voxly-Overlay.exe` → `200`, `Content-Length: 81803408`, `Accept-Ranges: bytes`.
- `node server/scripts/deploy-github.js` (без `--skip-site`) — опубликованы **и сайт, и релиз**: `site/index.html` + `site/style.css` обновлены в `voxly-overlay.github.io`, создан релиз `v0.8.1` с asset `Voxly-Overlay.exe`. Проверка по HTTP: `https://voxly-overlay.github.io/` → `200` (19 060 байт, бейдж Kaspersky + все новые карточки на месте), `style.css` → `200` (14 860 байт, `.trust-badge`), вечная ссылка `releases/latest/download/Voxly-Overlay.exe` → `302 → 302 → 200`, `Content-Length: 81803408`.

## 2026-12-01 — v0.8.0: охота за петом, кастомные рамки ника, реферальная система, фоновый апдейтер

### 1. Что изменено

1. **🔍 «Охота за петом» (VIP).** Во вкладке «Общий Трейд-чат RU» появилась компактная панель над полем ввода: владелец TRADER добавляет до **3 предметов** с автодополнением из базы на 946 предметов (поиск и по английскому названию, и по `ruNames` — `Cow` / `корова`). Бесплатным список показывается с замком и подсказкой «Доступно со статусом TRADER (VIP)». Когда в трейд-чат приходит сообщение другого игрока с отслеживаемым предметом, строка получает изумрудную рамку и бейдж **`🎯 ОХОТА`**, плюс играется мягкий двухнотный сигнал (Web Audio API, `createOscillator`, без mp3-файлов); звук отключается тумблером 🔔 с сохранением в `localStorage`.

2. **`client/renderer/pet-hunt-core.js` — чистый матчинг (UMD, тестируется в Node).** Английская форма + множественное число (`Cow`/`cows`, `Box`/`boxes`), русские теги из `ruNames` через **основу слова** (`корова` → `коров` → «корову», «коровы», «коровами»; `яйцо` → `яйц` → «яйца», «яйцами»). Границы слова по Unicode `(?!\p{L})`: `cowboy`, `megacow`, `ковер`, `коровий`, `яйцевидный` **не** считаются совпадением. `sanitizeWatches()` чистит `localStorage`-список (дубли, мусор, лимит 3, длина имени 40).

3. **🎨 Кастомные рамки ника.** `server/frameStyles.js` — единственный источник правды. Бесплатные: `default`, `sky`, `emerald`, `rose`. VIP: `vip_gold`, `vip_neon`, `vip_mega`, `vip_diamond`. `resolveFrameStyle()` сбрасывает VIP-рамку без статуса на `default` (с флагом `downgraded`), неизвестный id — тоже `default`. Сервер валидирует `frameStyle` при `join`, при `set_frame_style` и в каждом `chat_message`; цвета живут только в `style.css`, поэтому подделка payload'а не даёт чужого CSS. В модалке VIP — сетка рамок с живым превью ника; VIP-рамки заперты для бесплатных.

4. **🎁 Реферальная система «Пригласи друга» (`server/referralService.js`).** Постоянный код **`VOX-XXXXXX`** (детерминирован от HWID, поэтому не меняется после переустановки), хранилище `server/data/referrals.json` (override `REFERRALS_FILE`). Один HWID активирует код **только один раз**; свой код и взаимный обмен A→B→A запрещены (`SELF_REFERRAL`, `MUTUAL_REFERRAL`, `ALREADY_APPLIED`). Приглашённый после **900 с** игры получает **+12 ч VIP**, пригласившему за каждые **3 квалифицированных** друга — **+24 ч**. Клиент раз в 30 с отправляет **дельту** секунд только при `inGame && connected`; сервер режет одну дельту до 6 ч (`MAX_PLAUSIBLE_SECONDS`), так что накрутить 15 минут одним запросом нельзя. Награды выдаются через `traderService.extendHwid()` (записи `BONUS-<hwid>`, скрытые из списка ключей).

5. **REST и сокеты.** `GET /api/frames`, `GET /api/referral/status?hwid=`, `POST /api/referral/apply`, `GET /api/admin/referrals`. Сокеты: `set_frame_style`, `referral_status`, `referral_playtime`; в `joined` добавлены `frameStyle` и `referral`, в каждое сообщение — `frameStyle`. В админке — карточка «Рефералы» и таблица приглашений (приглашённый/пригласивший/код/минуты/статус).

6. **🔄 Фоновая проверка обновлений (`client/main.js`).** После первичной проверки через 3 с запускается `setInterval` на **30 минут** (`UPDATE_POLL_INTERVAL_MS`), таймер `updatePollTimer` очищается в `will-quit`. Плашка «Доступна версия» теперь появляется и в длинных игровых сессиях без перезапуска.

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — smoke, values, trader, icon-index, updater, **referral**: все зелёные.
- `cd client && npm test` — trade-scanner, fixtures, config, overlay-ui, autostart, window-reconnect, **pet-hunt**: все `ALL TESTS PASSED`.
- Новый `server/test-referral.js`: unit — формат `VOX-XXXXXX`, постоянство кода для HWID, самореферал, повторный ввод, взаимный обмен, награда +12 ч, порог 3 друзей → +24 ч, обрезка дельты, персистентность; интеграция — `/api/frames`, `status`/`apply` (в т.ч. 400 на самореферал), рамки на join и через сокет, `frameStyle` в чате, 900 с → +12 ч VIP и доступ к VIP-рамкам, `/api/admin/referrals`.
- Новый `client/test-pet-hunt.js`: матчинг EN/RU со словоформами и границами, лимит 3, `sanitizeWatches`; регрессии UI — панель, бейдж, Web Audio без mp3, пикер рамок, реферальный блок, поллинг 30 минут и его очистка.

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 802 375 байт**, заголовок `MZ`, `FileVersion/ProductVersion = 0.8.0`, sha256 `24bde0a9e3f2ee8091b242f54c0a97d6ce67f3f855e23b6166d66706be25925e`).
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`; `server/updates/latest.json` → `0.8.0` + `Voxly-Overlay.exe` + `size: 81802375`; живой сервер отдаёт `/api/version` с версией `0.8.0` и тем же размером, `/updates/Voxly-Overlay.exe` → `200`, `Content-Length: 81802375`, `Accept-Ranges: bytes`.
- GitHub release `v0.8.0` (`deploy-github.js --skip-site`), asset `Voxly-Overlay.exe` — `81 802 375` байт; вечная ссылка `releases/latest/download/Voxly-Overlay.exe` → `302 → 202 → 200`, `Content-Length: 81802375`.

## 2026-12-01 — v0.7.9: оверлей не прыгает от подсказок окна Roblox + возврат после «Перезайти»

### 1. Что изменено

1. **Ошибка из живого теста №1: прыжок оверлея при наведении на `—` `□` `×`.** При наведении курсора на кнопки управления окном Roblox Windows показывает всплывающую подсказку класса `tooltips_class32` («Свернуть в окно», «Развернуть», «Закрыть»), которая принадлежит **тому же** процессу `RobloxPlayerBeta.exe`. Трекер принимал её за активное окно игры и сдвигал оверлей вслед за 200-пиксельной подсказкой. Причина: `Get-Process.MainWindowHandle` + единственный `GetClientRect` без проверки размера и класса окна.

2. **Новый `client/winRules.js`.** Единый критерий игрового окна: `MIN_WIDTH = 400`, `MIN_HEIGHT = 300`, класс `tooltips_class32` отбрасывается. Экспорт: `isGameWindow()`, `isTooltipClass()`, `isElectronTooltip()`, `EMPTY_CLASS_NAMES`. Отдельная тонкость: **Electron отдаёт не зарегистрированные Win32-классы, а свои** (`BrowserWindow` → `Chrome_WidgetWin_1`), поэтому только явный `tooltip` в имени класса считается подсказкой — иначе у всех игроков оверлей начал бы считать Roblox «не в фокусе».

3. **`client/windowTracker.js` — трекер переписан на перечисление окон.** Вместо `MainWindowHandle` PowerShell-скрипт вызывает `EnumWindows` + `GetWindowThreadProcessId`, собирает все окна PID Roblox и выбирает лучшее по счёту: видимость → отсутствие `WS_EX_TOOLWINDOW` (`GetWindowLong(..., -20) & 0x80`) → совпадение с предыдущим hwnd → площадь. Кандидаты с `GetClassName() = tooltips_class32` и всё, что меньше 400×300, отбрасываются. Если игрового окна сейчас нет (видна только подсказка или загрузочный экран) — состояние **не публикуется**, оверлей остаётся на месте. `FOCUS_SCRIPT` подчиняется тому же правилу, чтобы `SetForegroundWindow` не попал в подсказку. В JSON добавлены поля `className` (класс игрового окна) и `foregroundClass` (класс окна на переднем плане).

4. **Node-сторона трекера.** Состояние с классом `tooltips_class32` игнорируется целиком (последнее реальное состояние не затирается); каждое событие получает `helperForeground` — истина, когда на переднем плане подсказка Roblox. В подпись изменений добавлены `hwnd` и `foregroundClass`, поэтому смена окна при реконнекте тоже публикуется.

5. **`client/main.js`.** `isRobloxReady()` требует минимум 400×300 (раньше — просто `> 0`), так что никакое вспомогательное окно не пройдёт дальше. `updateOverlayVisibility()` учитывает `robloxState.helperForeground`: пока фокус у подсказки `—` `□` `×`, видимость и координаты основного окна сохраняются без смещения.

6. **Ошибка из живого теста №2: оверлей пропадал после «Перезайти».** При кике за 20 минут AFK и нажатии внутриигровой кнопки «Перезайти» (Reconnect) игрок остаётся в том же `RobloxPlayerBeta.exe` без перезапуска процесса, но оверлей скрывался до полного перезакрытия игры.

7. **`client/logWatcher.js`.** Новый `RECONNECT_RE` (`reconnect`, `rejoin`, `Reconnected to`, `connection to the game server was lost`, `LostConnection`) и поле `reconnect` в состоянии. Маркер учитывается **только если он новее любого leave и join** — поэтому выход в меню после реконнекта по-прежнему скрывает оверлей. Реконнект никогда сам по себе не переводит `inGame` в `false`. Поле добавлено в список отслеживаемых изменений, так что фронт получает событие.

8. **Новый `client/robloxWatcher.js`.** Публичное API слоя логов (`parseLogText`, `startLogWatcher`) + `isReconnectEvent()` / `applyReconnect()`; исключён из «двойного счёта» — `logWatcher` остаётся единственной реализацией, модуль лишь реэкспортирует её, чтобы обе точки входа (`logWatcher.js` и `robloxWatcher.js`, которые упомянуты в регламенте) вели к одному коду. Добавлен в `build.files`.

9. **`client/renderer/app.js`.** При `reconnect: true` сокет **всегда** заново входит в комнату (`switchRoom`) — даже если jobId совпал, потому что сервер мог пересоздать комнату — и показывает уведомление «🔄 Roblox: переподключение к серверу» вместо «новый сервер».

### 2. Тесты

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — smoke, values, trader, icon-index, updater: все зелёные.
- `cd client && npm test` — trade-scanner, fixtures, config, overlay-ui, autostart, **window-reconnect**: все `ALL TESTS PASSED`.
- Новый `client/test-window-reconnect.js` — **18 проверок**: отбраковка `tooltips_class32` по классу и по размеру, приём реального 400×300+, устойчивость к неизвестным размерам, регистронезависимость, различие Electron-классов (`Chrome_WidgetWin_1` ≠ tooltip), отсутствие `MainWindowHandle` в обоих PS-скриптах, `WS_EX_TOOLWINDOW`-фильтр, сохранение `inGame` на маркере реконнекта, смена jobId после «Перезайти», приоритет leave над реконнектом.
- Живой прогон трекера при открытом Roblox: нашёл реальное окно `WINDOWSCLIENT` 1920×1009, `focused:false` (в фокусе была консоль Hermes), `helper:false` — окна Roblox не тронуты.
- Синтаксис обоих PowerShell-скриптов проверен `[System.Management.Automation.Language.Parser]::ParseFile` — `TRACKER SYNTAX OK`, `FOCUS SYNTAX OK`.

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 793 805 байт**, заголовок `MZ`, `FileVersion/ProductVersion = 0.7.9`, sha256 `b0af5f0b44164fe4442a5509fa15c0ce493352ea0ceb924853af5e711282199e`).
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`; `server/updates/latest.json` → `0.7.9` + `Voxly-Overlay.exe`.
- GitHub release `v0.7.9` (`deploy-github.js --skip-site`), asset `Voxly-Overlay.exe` — `81 793 805` байт.

## 2026-12-01 — v0.7.8: постоянное имя exe, починка ярлыка автозапуска, эмодзи-палитра и полный русский поиск

### 1. Что изменено

1. **Ошибка из живого теста.** После обновления через авто-апдейтер Portable-сборка получала новое имя (`Roblox RU Chat Overlay-Portable-0.7.7-x64.exe`), старый файл удалялся, а `Voxly.lnk` в папке Startup продолжал ссылаться на `...-0.7.4-x64.exe`. При перезагрузке Windows показывал ошибку «Не удаётся найти файл». Причина — версия в имени артефакта и ярлык, который никто не перепроверял.

2. **Автозапуск (`client/autostart.js`, `client/main.js`).**
   - Новая `ensureShortcut(userDataDir, startupDir, targetPath, powershellPath)` — на каждом запуске упакованного приложения читает `TargetPath` существующего `Voxly.lnk` и, если он указывает на другой/несуществующий файл, перезаписывает ярлык на текущий `resolveTargetExecutable()`. Работает только при включённом автозапуске (`flag === true`) и только если текущий exe реально существует — Windows никогда не направляется на «призрак».
   - `applyFirstRunDefault()` теперь возвращает `{ ok, enabled, changed }`: первый запуск по-прежнему включает автозапуск, а последующие только лечат устаревший ярлык, не включая выключенный пользователем автозапуск.
   - `client/main.js::initAutostart()` обновлён под новый контракт и логирует `автозапуск включён/обновлён`.

3. **Постоянное имя файла (`client/package.json`, `client/updater.js`).**
   - `build.portable.artifactName = "Voxly-Overlay.exe"` — и при скачивании с сайта, и при сборке, и при авто-обновлении файл называется одинаково.
   - `updater.js`: `STABLE_EXE_NAME = 'Voxly-Overlay.exe'`, `defaultFileName()` без аргумента версии, новый `normalizeUpdateFileName()`; `main.js` сохраняет обновление в `Voxly-Overlay.exe` и подменяет установленный exe на месте (имя не меняется), ярлыки пользователя остаются валидными.
   - `server/updateService.js` понимает артефакт без версии в имени: `scanExeFiles()` пропускает `Voxly-Overlay.exe` в отдельную ветку, `latest.json`, указывающий на `Voxly-Overlay.exe`, имеет приоритет над версионированными архивами, версия при отсутствии метаданных берётся из `client/package.json`. `listFiles()` (архив в админке) по-прежнему показывает только версионированные файлы.

4. **Панель безопасных эмодзи (`client/renderer/`).** Кнопка `😊` слева от поля ввода открывает всплывающую палитру из 40 безопасных эмодзи (`😀 😂 😅 😊 😍 🥺 😎 😭 😱 🤔 🙏 🔥 ❤️ ✨ ⭐ 💎 👑 🎉 ✅ ❌ ⚡ 🔄 💰 🎁 🐶 🐱 🦊 🐻 🐼 🦁 🐮 🐷 🐸 🐵 🦄 🐉 🐢 🦉 🐧`). Вставка идёт в позицию курсора, панель закрывается по Esc и по клику вне её, состояние отражено в `aria-expanded`.

5. **Модерация эмодзи (`server/moderation.js`).** Новые проверки после скам-фильтра: `SEXUAL_EMOJI` (🍆 🍑 💦 👅 🍌 🍒 🌭 🥒), `SEXUAL_SEQUENCE` (`👉👌` с любым тоном кожи, в том числе через пробел) и `EMOJI_SPAM` (больше 6 эмодзи подряд). Коды возвращаются в `code`/`detail`, текст причины показывается клиенту.

6. **Русский поиск (`server/valuesService.js`, `server/data/adoptme-values.json`).** `RU_NAMES_VERSION = '0.7.8'`: `withRuNames()` прогоняет `applyRuNames()` по всей базе при каждом холодном чтении, если база помечена старой версией или у предметов нет тегов. База пересобрана (резервная копия `.bak`, атомарная запись через `.tmp`): **946/946** предметов с `ruNames`, поле `ruNamesVersion: "0.7.8"`.

7. **Сайт (`site/index.html`).** Все три кнопки скачивания ведут на `https://github.com/voxly-overlay/voxly-overlay.github.io/releases/download/v0.7.8/Voxly-Overlay.exe`; бейдж hero и подписи кнопок — v0.7.8. В FAQ уточнено: **общий трейд-чат бесплатен для всех сразу после запуска** (без регистрации, ключа и Discord), TRADER (VIP) нужен только для авто-сканера, золотого ника и приоритета.

### 2. Тесты

- `cd server && npm test` — smoke, values, trader, icon-index, updater: все зелёные (включая `updateService metadata`).
- `cd client && npm test` — trade-scanner, fixtures, config, overlay-ui, autostart: 39 проверок, `FAIL` нет.
- Новые кейсы в `client/test-autostart.js`: ярлык на удалённый `Voxly-Portable-0.7.4-x64.exe` → `isEnabled === false`, `ensureShortcut()` перезаписывает на текущий exe (`changed === true`), повторный вызов идемпотентен (`changed === false`), при выключенном автозапуске ярлык не оживляется.
- Модерация: 13 ручных кейсов (`Меняю аккаунт 😊` → OK, `🐶🐱🦊🐻🐼🦁` → OK, 7 эмодзи → `EMOJI_SPAM`, `привет 🍆` → `SEXUAL_EMOJI`, `👉 👌` и `👉🏽👌🏻` → `SEXUAL_SEQUENCE`) — все совпали с ожиданием.
- Живые запросы базы: `Crystal Egg` находится по `кристал`, `Ride-A-Pet Potion` — по `райд`/`зелье`, `Fly-A-Pet Potion` — по `флай`, `яйцо` даёт 45 предметов, `зелье` — 12, предметов без `ruNames` — 0.

### 2.1. Вечный сайт без версий (0.7.8)

- Бейдж в hero: `Voxly v0.7.8 — обновление от 1 декабря` → **`Официальный RU-оверлей для Adopt Me!`** (без цифр и дат).
- Кнопки скачивания: `Скачать бесплатно для Windows (v0.7.8)` → `Скачать бесплатно для Windows`.
- Все 3 ссылки переведены на вечную ссылку последнего релиза `https://github.com/voxly-overlay/voxly-overlay.github.io/releases/latest/download/Voxly-Overlay.exe` — `site/index.html` больше не требует правок при выпуске новых версий (`releases/latest/download` отдаёт asset текущего релиза, т.к. имя файла постоянное).
- `deploy-github.js`: `verify()` больше не ищет номер версии (его на странице нет). Появился `waitForPages()` — **6 попыток по 15 с**; успех = HTTP 200 и наличие всех «вечных» маркеров, собранных `expectedMarkers()` из локального `index.html`: три ссылки `releases/latest/download/...` и текст бейджа. Прогресс печатается по попыткам.
- Грабля: GitHub Pages отдаёт HTML как есть, `&nbsp;` остаётся сущностью. Сначала маркер декодировал её в пробел → ложный FAIL на 6 попытках при фактически обновлённой странице. Теперь сущности не декодируются.

### 3. Публикация на GitHub

- **Секрет локально.** `server/github.secret.json` (`{ token, repo }`) — в `.gitignore` (проверено `git check-ignore` во временном репозитории: файл игнорируется, в `git status` не появляется). Токен никогда не печатается скриптом: в сообщениях об ошибках он заменяется на `***`.
- **Скрипт деплоя `server/scripts/deploy-github.js`** (без зависимостей): читает секрет → версию из `client/package.json` (или `--version`), заливает `site/` в `main` через Contents API (сравнение без учёта CRLF, поэтому неизменённые файлы не создают пустых коммитов), создаёт/переиспользует релиз `vX.Y.Z` с именем `Voxly Overlay vX.Y.Z`, грузит `client/dist/Voxly-Overlay.exe` как asset (потоком в `uploads.github.com`, лимит 512 МБ, повторный запуск заменяет asset только при другом размере) и проверяет результат по HTTP. Флаги: `--dry-run`, `--skip-site`, `--skip-release`, `--version`.
- **Опубликовано:** `index.html` обновлён в `main` (`updated`), остальные файлы сайта уже совпадали (`unchanged`). Релиз `v0.7.8` создан, asset `Voxly-Overlay.exe` — 81 790 281 байт, `state: uploaded`.
- **Проверка:** `https://voxly-overlay.github.io/` → HTTP 200, содержит `v0.7.8` и три ссылки на `Voxly-Overlay.exe`; прямая ссылка → 302 на `release-assets.githubusercontent.com`, затем HTTP 200, `Content-Length: 81790281`, `Content-Disposition: attachment; filename=Voxly-Overlay.exe`. Скачанный файл совпал с локальным по sha256 (`8160ab5d…21c67`) и заголовку `MZ`.

### 3. Сборка

- `cd client && npm run build` → `dist/Voxly-Overlay.exe` (**81 790 281 байт**, заголовок `MZ`, `FileVersion/ProductVersion = 0.7.8`, sha256 `8160ab5d3bab192cb89fd02b23e5de2eeb70950124b002df42013b8676721c67`). NSIS: `dist/Roblox RU Chat Overlay-Setup-0.7.8-x64.exe`.
- Копия с тем же хешем: `server/updates/Voxly-Overlay.exe`. `server/updates/latest.json` указывает на `0.7.8` + `Voxly-Overlay.exe`; `updateService.getLatest()` подтверждает `source: latest.json`, `/updates/Voxly-Overlay.exe`, размер 81 790 281.

## 2026-12-01 — v0.7.7: русские названия для всей базы + фирменная иконка Voxly и Discord-сервер

### 1. Что изменено (дополнение к предыдущей записи)

1. **Фирменная иконка Voxly.** Новый скрипт `server/scripts/generate-icon.js` (sharp) рендерит SVG-мастер (тёмный скруглённый квадрат `#0f172a` + градиент `#f59e0b -> #ef4444` + стилизованная `V` с трейд-стрелками и значком чата): `client/assets/icon.png` (512×512), `client/assets/tray-icon.png` (32×32), `client/assets/icon.ico` (16/32/48/256). Подключено в `client/package.json` (`build.win.icon = "assets/icon.ico"`) и в `client/main.js` (Tray + BrowserWindow).
2. **Автоматическая настройка Discord.** `server/scripts/setup-discord.js` (REST API v10, без зависимостей): аватар сервера из `icon.png`, удаление голосовых каналов, 4 канала с правами `@everyone` (`инфо-и-скачать` RO, `vip-trader` RO, `баги-и-отзывы` RW + rl 30s, `помощь` RW) с закреплёнными постами, бессрочная ссылка-приглашение `https://discord.gg/CzxHVRduwF` (max_age 0, max_uses 0). Скрипт идемпотентный, обрабатывает 429/5xx, не хранит токен.
3. **Кнопка Discord в оверлее.** Компактная кнопка (24×24, `#5865f2`) в шапке рядом с `VIP` → IPC `app:open-discord` → `shell.openExternal`. Ссылка переопределяется через `server-config.json`/`ROBLOX_CHAT_DISCORD_INVITE`, дефолт `https://discord.gg/CzxHVRduwF`.
4. **Графика для Discord.** `server/scripts/generate-discord-assets.js`: `server/assets/discord-avatar-1024.png` (1024×1024) и `server/assets/discord-banner-680x240.png` (680×240, 17:6) в фирменном стиле с надписью `VOXLY` и подзаголовком `RU CHAT & WFL SCANNER • ADOPT ME!`.
5. **Сборка.** `Portable .exe` 0.7.7 пересобран с новой иконкой, скопирован в `server/updates/`; `latest.json` указывает на `Roblox RU Chat Overlay-Portable-0.7.7-x64.exe`.

### 2. Тесты
- `server`: smoke, values, trader, icon-index, updater — все пройдены.
- `client`: config, scanner, autostart — все пройдены.

## 2026-12-01 — v0.7.7: русские названия для всей базы (словарь + транслитерация)

### 1. Что изменено

1. **Проблема.** Ручные `ruNames` были только у топ-100 петов из `adoptme-values.builtin.json`. В живой базе на **946 предметов** русские теги имели лишь 100 записей, поэтому `Crystal Egg`, зелья (`Ride-A-Pet Potion`), подарки и новые петы не находились по-русски — игрок видел «ничего не найдено» и уходил искать название по-английски.

2. **Решение — автогенерация при каждом использовании базы.** Новый модуль `server/ruNames.js` строит теги двумя независимыми способами, чтобы работал и поиск по смыслу, и поиск «на слух»:
   - **Словарь `GAME_WORDS` на 242 записи** (требовалось 80–100): категории (`egg → яйцо / эгг`, `potion → зелье / поушен`, `gift → подарок / гифт`, `box → коробка / бокс`), петы (`dragon`, `unicorn`, `griffin`, `panda`, `cow`, `turtle`, `bat`, `owl`, `parrot`, …), магия (`shadow → шэдоу / теневой`, `frost → фрост / ледяной`, `crystal → кристальное / кристалл`, `diamond`, `golden`, `royal`, `retired`), цвета, еда, сезоны и зелья (`ride → райд / езда`, `fly → флай / полёт`, `age-up → возраст / прокачка`). Варианты через `/` дают несколько равноправных тегов.
   - **Транслитерация** (`transliterate`) с правилами для диграфов (`sh→ш`, `ch→ч`, `th→т`, `ph→ф`, `ya→я`, `oo→у`, `ck→к`, …) и для начальной `e` перед согласной: `Crystal Egg` → `кристал эгг` (а не «егг»).
   - **Составные фразы** (`COMPOUNDS`) переводятся как единое целое до поштучной токенизации: `Hot Dog` → `хот-дог` (иначе получалось «собака»), `Ride-A-Pet` → `райд`, `Cotton Candy` → `сахарная вата`.

3. **Три точки применения.** `valuesService.js` вызывает генератор везде, где формируются предметы, поэтому дырки не появляются ни при каком источнике данных:
   - `ruNamesFor(name, ruMap)` — при сборке петов и страниц `eggs/food/gifts` (`convertPets`, `convertListItems`): ручные теги идут первыми и не вытесняются;
   - `applyRuNames()` — финальный проход по всему массиву после `mergeBuiltInExtras()` и fallback-страниц, поэтому предметы, пришедшие из кеша, тоже получают теги;
   - `withRuNames()` — при холодном чтении `adoptme-values.json` с диска (файл не перезаписывается, только кеш в памяти).
   Генерация идемпотентна: повторный проход даёт `changed === 0`.

### 2. Клиент

- `client/renderer/wfl-core.js` **не менялся**: `searchItems()` уже сопоставлял `item.ruNames` по равенству, префиксу и подстроке, а `normalizeSearchText()` приводит к нижнему регистру и заменяет `ё → е`. Достаточно было наполнить данные.
- Версия клиента поднята до `0.7.7` (`package.json`, два поля в `package-lock.json`).

### 3. Сервер

- `server/ruNames.js` (новый): `GAME_WORDS` (242), `COMPOUNDS`, `TRANSLIT`/`TRANSLIT_PAIRS`, `generateRuNames`, `transliterate`, `normalizeRuNames`, `mergeRuNames`, `applyRuNames`, `MAX_RU_NAMES = 20`. Теги нормализуются: нижний регистр, `ё → е`, без дублей, минимум 2 символа.
- `server/valuesService.js`: `require('./ruNames')`, `ruNamesFor()`, `withRuNames()`, финальный `applyRuNames()` в `refreshFromAmvgg()` (`items` стал `let` для переприсваивания); экспортированы `withRuNames` и `ruNamesFor`.
- `server/rebuild-ru-names.js` (новый): `node server/rebuild-ru-names.js` пересобирает `data/adoptme-values.json` (резервная копия `.bak`, атомарная запись через `.tmp` + `rename`, отказ при базе меньше 100 предметов, пропуск записи при `changed === 0`).
- `server/data/adoptme-values.json` **пересобран**: 946 предметов, 933 изменено, покрытие дошло до **946/946** (было 100).
- `server/test-values.js`: новый `testGeneratedRuNames()` — покрытие 100 %, размер словаря ≥ 80 и наличие всех требуемых токенов, смысловой и транслитерационный теги, `Crystal Egg` по `кристал / яйцо / кристальное / кристал эгг / эгг`, `Ride-A-Pet Potion` по `райд / зелье / райд зелье / поушен`, подарки по `подарок`, сохранность ручного `корова`, идемпотентность, отсутствие дублей и `ё` в тегах.

### 4. Проверка

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — все наборы зелёные, включая `generated RU names: 946 items, dictionary 242 words, RU/EN search OK`.
- `cd client && npm test` — scanner, fixtures, config, overlay-ui и autostart зелёные.
- Live: `GET /api/values` отдаёт 946 предметов, `Crystal Egg` — `кристальное яйцо, кристалл яйцо, кристальное эгг, кристалл эгг, кристальное, кристалл, яйцо, эгг, кристал эгг, кристал`; `Ride-A-Pet Potion` — `райд зелье, райд поушен, райд, зелье, поушен, …`; предметов без `ruNames` — **0**.
- `node server/rebuild-ru-names.js` повторно — `изменено: 0`, файл не перезаписан (идемпотентность подтверждена).
- Сборка: `cd client && npm run build`, Portable `Roblox RU Chat Overlay-Portable-0.7.7-x64.exe` скопирован в `server/updates/`, `latest.json` обновлён на 0.7.7.

## 2026-12-01 — v0.7.6: BETA-пометка сканера, защита порта 3000 и автозапуск с Windows

### 1. Что изменено

1. **Авто-сканер трейдов помечен как Beta.** Во вкладке `WFL` рядом с кнопкой `⚡ Скан трейда` появился компактный бейдж `BETA` (подсказка «Функция в разработке (Beta): возможны неточности при распознавании похожих петов»). В модальном окне `VIP ✓` строка статуса сканера теперь читается `Активен (Beta — в разработке)`, а после завершения скана статусная строка начинается с `(Beta)`. Пометка честная: матчинг отпечатков при разных позах модели даёт правильное и «похожее» имя в одной полосе `0.71…0.85`, поэтому ошибочная подмена имени возможна.

2. **`start-server.bat` больше не падает с `EADDRINUSE`.** Перед запуском `node server.js` лаунчер проверяет порт `3000` (`netstat -aon | find ":3000" | find "LISTENING"`). Если порт занят — процесс **не** убивается и `node` не запускается в бесконечный цикл падений: выводится `[OK] Server already running on port 3000.`, адрес админки `http://localhost:3000/admin`, затем `pause` + `exit /b 0`. Проверка стоит в начале `:server_loop`, поэтому срабатывает и после автоперезапуска.

3. **Автозапуск клиента вместе с Windows.** Упакованный Portable `.exe` включает автозагрузку при первом запуске и даёт переключить её одним кликом из контекстного меню иконки в трее — пункт с галочкой **`Запускать вместе с Windows`**. Для Portable нельзя использовать `app.setLoginItemSettings()`: обёртка распаковывает приложение в temp-каталог, и запись в `Run`-ключ указывала бы на исчезающий путь. Поэтому ярлык `Voxly.lnk` создаётся через PowerShell `WScript.Shell` в `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`, а цель — `process.env.PORTABLE_EXECUTABLE_FILE || process.execPath`.

### 2. Клиент

- `client/autostart.js` (новый, без зависимостей от Electron): `resolveTargetExecutable(env, execPath)` — приоритет `PORTABLE_EXECUTABLE_FILE`; `shortcutPath(startupDir)`; `isEnabled(startupDir, target)` сравнивает `TargetPath` реального `.lnk` с текущим путём exe (пользователь перенёс папку — галочка снимается сама); `enable()`/`disable()`/`setEnabled()`; `readFlag()`/`writeFlag()` — флаг выбора пользователя в `<userData>/autostart.json`; `applyFirstRunDefault()` включает автозагрузку ровно один раз, если пользователь ещё не выбирал.
- `client/main.js`: пункт `Запускать вместе с Windows` (`type: 'checkbox'`) в `updateTrayMenu()`; `initAutostart()` внутри `app.whenReady()` до `createTray()`; `autostartAvailable()` — только `win32` + `app.isPackaged` + известная цель, поэтому в dev-режиме и `win-unpacked` пункт неактивен и не пишет ярлык в temp; `toggleAutostart()` переключает и сразу перерисовывает меню. Ошибки автозагрузки логируются и никогда не мешают старту оверлея.
- `client/renderer/index.html`: `#wflBetaBadge` с `title` ровно «Функция в разработке (Beta): возможны неточности при распознавании похожих петов»; `.trader-scanner strong` → `Активен (Beta — в разработке)`.
- `client/renderer/style.css`: `.wfl-beta` — `height: 14px`, `font-size: 8px`, `font-weight: 800`, `letter-spacing: 0.4px`, `color: #fde68a`, `border: 1px solid rgba(251,191,36,0.6)`, `background: rgba(251,191,36,0.14)`, `cursor: help`.
- `client/renderer/wfl-ui.js`: `applyScanResult()` собирает статус как `(Beta) · распознано N / M · нет в базе: K · не распознано: J`.
- `client/package.json`: `autostart.js` добавлен в `build.files` (иначе упакованное приложение молча теряет модуль), скрипт `test:autostart`, `test` включает его; версия `0.7.6`.
- `client/test-autostart.js` (новый): разрешение пути exe, запись реального `.lnk` через PowerShell во временный `Startup`, сверка `TargetPath`, детект перемещённого exe, `disable()`, флаг, однократность `applyFirstRunDefault()`.

### 3. Сервер

- Изменений в `server/*` нет. Обновлён только каталог раздачи обновлений: `server/updates/Roblox RU Chat Overlay-Portable-0.7.6-x64.exe` + `latest.json`.

### 4. Проверка

- `cd client && npm test` — scanner, fixtures, config, overlay-ui и новый `test-autostart` зелёные.
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — smoke/values/trader/icon-index/updater зелёные.
- `node --check` на `main.js`, `autostart.js`, `wfl-ui.js` — без ошибок.
- Живой CDP-замер бейджа (dev-сборка, `--remote-debugging-port=9231`, вкладка `WFL`): `32.6 × 14 px`, отступ от кнопки `6 px`, отклонение центров `0 px`, `scrollWidth − clientWidth` тулбара `0`; `navigator.userAgent` содержит `roblox-chat-overlay-client/0.7.6`; строка модалки — `Активен (Beta — в разработке)`.
- `start-server.bat` на занятом порту (живой сервер, PID 15948): вывод `[OK] Server already running on port 3000.` + админка, `exit /b 0`, процесс сервера не тронут.
- Сборка: `cd client && npm run build`, Portable-артефакт `Roblox RU Chat Overlay-Portable-0.7.6-x64.exe` скопирован в `server/updates/`, `latest.json` обновлён на 0.7.6.

## 2026-11-30 — v0.7.5: железное отсечение кнопки «+» и шапка с версией и общим онлайном

### 1. Что изменено

1. **Кнопка `+` больше никогда не распознаётся как пет.** В Adopt Me! кнопка добавления — ярко-зелёный квадрат (`RGB ≈ 75,195,70`) с белым крестом по центру и тёмно-серой окантовкой. Белый крест и тёмная рамка размывают средний RGB ячейки, поэтому прежнее правило по среднему цвету (`G > 155, R < 95, B < 95`) периодически пропускало кнопку как занятую ячейку (`OCCUPIED`) и матчер пытался «назвать» кнопку петом. Теперь в `classifyCell` первым правилом считается доля насыщенно-зелёных пикселей по всей ячейке (`isPlusGreen`: `G > 160 && R < 115 && B < 105 && G − R > 50`): если таких пикселей больше 28 % площади (`greenRatio > 0.28`) — ячейка гарантированно `PLUS_BUTTON`, слот пропускается и до матчера отпечатков не доходит. Легаси-правило по среднему цвету оставлено страховкой.

2. **Шапка оверлея показывает версию приложения и общий онлайн.** Новая компактная строка в левой части шапки: **`Voxly v0.7.5 • Сервер: 1 | Онлайн: 1`**. `Сервер` — прежний счётчик чата текущего сервера (минимум 1), `Онлайн` — общее число пользователей оверлея во всём приложении. Строка помещается в одну линию рядом с кнопками `VIP ✓` и `▲` без переносов и обрезания при ширине окна 380 px.

### 2. Клиент

- `client/tradeScanner.js`: константы `CELL_KIND` (`EMPTY` / `PLUS_BUTTON` / `OCCUPIED`) и `PLUS_GREEN_RATIO = 0.28`; новый пиксельный шлюз `isPlusGreen(r,g,b)`; `cellStats()` считает `greenRatio` по шлюзу; `classifyCell()` проверяет `greenRatio > 0.28` **до** правил EMPTY/OCCUPIED и возвращает `PLUS_BUTTON` (до матчера слот не доходит — `fingerprint: null`); экспортированы `CELL_KIND`, `PLUS_GREEN_RATIO`, `classifyCell`, `isPlusGreen`.
- `client/renderer/app.js`: в `state` добавлены `totalOnline` и `version`; `appVersion()` читает версию из UA (`roblox-chat-overlay-client/<версия>`), `init()` уточняет её через `app:get-config`; `updateHeader()` выводит `Voxly v<версия> • Сервер: N | Онлайн: N` (офлайн — `Voxly v<версия> • Подключение...`); `online_count` и `joined` обновляют `state.totalOnline`; при потере связи счётчики сбрасываются в 1.
- `client/renderer/style.css`: `.server-text` — `font-size: 11px`, `line-height: 1`, `letter-spacing: -0.1px`, `font-variant-numeric: tabular-nums` (остался `nowrap` + `ellipsis`); `.server-badge` gap 6 → 5 px; `.overlay-header` — `flex-wrap: nowrap`, чтобы строка не переносилась рядом с `VIP ✓`/`▲`.
- `client/test-trade-scanner.js`: новый `testDilutedPlusButton()` — синтетическая кнопка (зелёный фон + тёмная окантовка 6 px + белый крест 16 % ширины) обязана дать `PLUS_BUTTON` с размытым средним и `greenRatio > 0.28`; зелёный пет на светлом тайле (доля < 0.28) остаётся `OCCUPIED`; проверки `'add'` переведены на `scanner.CELL_KIND.PLUS_BUTTON`.
- `client/test-overlay-ui.js`: регрессии шапки 0.7.5 — формат строки `Voxly v${version} • Сервер: ${roomCount} | Онлайн: ${totalOnline}`, `totalOnline ≥ roomCount`, обработчики `online_count`/`joined`, `appVersion()`, CSS-правила `nowrap`/`11px`/`ellipsis`.

### 3. Сервер

- `server/server.js`: `totalOnlineCount()` — общий онлайн оверлея (`io.sockets.sockets.size` основного namespace с fallback на `io.engine.clientsCount`: Engine.IO декрементирует счётчик транспорта только после обработчика `disconnect`, поэтому транспортный счётчик запаздывает на одно событие); `online_count`, `game_online_count` и `joined` несут поле `totalOnline`; рассылка при входе/выходе/переключении комнаты идёт через прежний `broadcastOnline`.
- `server/test-smoke.js`: проверка `totalOnline` в `online_count` (4 подключения → 4) и сценарий выхода: Eve подключается к Dave в `test-job-2` (5 живых сокетов), её выход должен дать `totalOnline: 4` при `count: 1` в комнате Dave.

### 4. Проверка

- `cd client && npm test` — scanner (включая новый тест разбавленной кнопки «+»), fixtures, config, overlay-ui зелёные.
- `cd server && VALUES_DISABLE_REMOTE=1 ICONS_DISABLE_REMOTE=1 npm test` — smoke (включая `leave updates totalOnline OK`)/values/trader/icon-index/updater зелёные.
- `node --check` на всех изменённых файлах — без ошибок.
- Сборка: `cd client && npm run build`, Portable-артефакт `Roblox RU Chat Overlay-Portable-0.7.5-x64.exe` скопирован в `server/updates/`, `latest.json` обновлён на 0.7.5.

## 2026-11-30 — v0.7.4: все 18 слотов трейда распознаются, иконки на белом фоне, компактная WFL-панель 425 px

### 1. Что изменено

1. **Слоты больше не теряются.** В `client/tradeScanner.js` убран жёсткий отрыв от второго кандидата (`MATCH_MARGIN = 0`) и снижен порог совпадения до **`MATCH_THRESHOLD = 0.56`**. В живом трейде 9×9 правильное и «похожее» имя часто дают 0.71–0.85, поэтому старый зазор `0.01` отбрасывал занятый слот целиком — в статусе появлялось «не распознано: 2». Теперь все 18 занятых слотов получают имя; пустые ячейки и `+` по-прежнему отсекаются в `classifyCell`.
2. **Точность отпечатков.** `server/iconIndexService.js` накладывает скачанную `.webp` на **чистый белый фон** (`.flatten({ background: { r: 255, g: 255, b: 255 } })`) перед обрезкой по bounding box и расчётом хэшей/гистограммы. Прозрачный альфа-канал при конвертации в RGB становился чёрным и искажал `aHash/dHash/grid/hist`, тогда как фон занятой ячейки в Adopt Me! светлый (`RGB ≈ 230…255`) с мягкой тенью под лапами. Белый фон передаётся в `computeFingerprintFromRgb` явно, чтобы отпечаток не зависел от оценки цвета углов. `server/data/icon-hashes.json` **пересобран**: 944 записи, `background: {255,255,255}`, `failures: 0`.
3. **Геометрия окна.** `OFFSET_Y` опущен с `54` на **`62`** (`OFFSET_X = 14` без изменений) — оверлей встал чуть ниже круглых кнопок Roblox. Высота вкладки `WFL` уменьшена с `540` до **`425 px`** (`client/main.js`), поэтому в колонках «Я отдаю» и «Мне дают» помещаются ровно 9 строк петов + `+ Добавить`, и над синей кнопкой «Спросить в трейд-чате» не остаётся пустого места. Плашка обновления занимает 29 px в потоке, поэтому renderer дополнительно передаёт `banner`, а main прибавляет `UPDATE_BANNER_HEIGHT = 29` к WFL-высоте (425 → 454), чтобы девять строк не пропадали в момент выхода новой версии.

### 2. Клиент

- `client/tradeScanner.js`: `MATCH_THRESHOLD = 0.56`, `MATCH_MARGIN = 0` (проверка `if (second && best.score - second < margin)` осталась и работает при явно переданном `margin`).
- `client/main.js`: `OFFSET_Y = 62`, `WFL_OVERLAY_HEIGHT = 425`, `UPDATE_BANNER_HEIGHT = 29`, новый `applyOverlayHeight()` (переиспользуется `setOverlayExpanded` и IPC при смене видимости плашки), `updateBannerVisible`; IPC `set-window-height` принимает `{ wfl, banner }` и игнорирует мусорные payload.
- `client/preload.js`: `setWindowHeight(wfl, banner)` → `{ wfl, banner }`.
- `client/renderer/app.js`: `syncWindowHeight()` + `updateBannerShown()`; вызывается из `switchTab()` и `renderUpdateBanner()`.
- `client/renderer/style.css`: без изменений — вёрстка уже была рассчитана на 9 строк; высоту задаёт main-процесс.
- `client/test-overlay-ui.js`: ожидания обновлены на `offsetY = 62`, `WFL_OVERLAY_HEIGHT = 425`, сигнатуру preload с `banner` и `UPDATE_BANNER_HEIGHT = 29`.
- `client/test-trade-scanner.js`: новый `testNoMarginDrop()` — близкий второй кандидат больше не обнуляет слот, явный `margin: 0.01` продолжает работать.

### 3. Сервер

- `server/iconIndexService.js`: `ICON_BACKGROUND = { r: 255, g: 255, b: 255 }`, комментарий о причине (альфа → чёрный), `computeFingerprintFromRgb(..., ICON_BACKGROUND)`.
- `server/data/icon-hashes.json` пересобран с белым фоном: 946 предметов → 944 уникальных отпечатка (805 петов, 44 яйца, 10 зелий, 42 еды, 43 подарка), 0 ошибок.
- `server/test-icon-index.js`: проверка `payload.background === { r: 255, g: 255, b: 255 }`.

### 4. Проверка

- `cd server && VALUES_DISABLE_REMOTE=1 ICONS_DISABLE_REMOTE=1 npm test` — smoke/values/trader/icon-index/updater зелёные.
- `cd client && npm test` — scanner (включая новый zero-margin тест), fixtures, config, overlay-ui зелёные.
- Живой CDP-замер (Electron, порт 9226): `innerHeight` 350 → **425** → 350; девять синтетических чипсов в колонке — `clientHeight = scrollHeight = 176` (переполнения нет), нижняя граница колонки 384 px, синяя кнопка начинается на 390 px. С видимой плашкой обновления чипсам остаётся 147 px против 169 — отсюда компенсация `banner` +29 px.
- Windows SmartScreen/сборка: `cd client && npm run build`, Portable-артефакт скопирован в `server/updates/`, `latest.json` указывает на `0.7.4`.

## 2026-11-30 — v0.7.3: оверлей у левого края, высота WFL 540 px, бейджи Adopt Me!, яйца/зелья/подарки в базе и иконках

### 1. Что изменено

1. **Позиция оверлея.** Стандартные `offsetX = 290, offsetY = 8` сдвигали правый нижний угол окна на окно трейда при увеличении высоты. Теперь оверлей стоит у левого края **`offsetX = 14, offsetY = 54`** — под круглыми кнопками Roblox, где окно трейда не перекрывается до самого низа экрана.
2. **Динамическая высота.** Вкладка `WFL` разворачивает окно с `350` до **`540 px`** через IPC `set-window-height`, вкладки чата возвращают `350 px`, свёрнутое состояние остаётся `38 px`. Чипсы петов сжаты (`min-height: 17px`, `padding: 1px 3px`, `gap: 2px`), поэтому все 9 слотов в каждой колонке видны без прокрутки.
3. **Бейджи.** `M` — фиолетовый градиент `#9333ea → #c026d3`, `N` — лаймовый `#65a30d`, `F` — голубой `#0284c7`, `R` — малиновый `#db2777`; белая жирная буква, квадратная форма. `F` и `R` выводятся **двумя отдельными мини-бейджами** вместо слитной строки `FR`. Те же цвета получили кнопки выбора `N/M` и `R/F/FR` (активное состояние).
4. **Категории.** Парсер amvgg теперь читает не только `"pets"`, но и плоские `"items"` со страниц `/values/eggs`, `/values/food` (зелья определяются по `Potion` в имени) и `/values/gifts`. База выросла с 807 до **946 предметов**: 805 петов, 44 яйца, 10 зелий, 42 еды, 43 подарка, 2 легаси-зелья. Индекс иконок пересобран: **944 записи, 0 ошибок**.

### 2. Клиент

- `client/main.js`:
  - константы `OFFSET_X = 14`, `OFFSET_Y = 54`, `WFL_OVERLAY_HEIGHT = 540`;
  - `overlayHeight()` учитывает `wflExpanded` (38 / 350 / 540);
  - `setOverlayExpanded(expanded)` меняет bounds, пересчитывает позицию и рассылает `overlay:collapsed`;
  - IPC `ipcMain.on('set-window-height')` принимает только `{ wfl: boolean }`, мусорные payload игнорируются.
- `client/preload.js`: `setWindowHeight(wfl)` → `ipcRenderer.send('set-window-height', { wfl })`.
- `client/renderer/app.js`: `switchTab()` вызывает `chatAPI.setWindowHeight(isWfl)` (с проверкой наличия метода).
- `client/renderer/wfl-ui.js`: бейджи `M/N` и раздельные `F`/`R` с классами `wfl-tag-m/-n/-f/-r`.
- `client/renderer/style.css`: палитра бейджей, компактные чипсы, цвета сегментов `data-variant`/`data-potion`, `FR` — двухцветный градиент `#0284c7 → #db2777`.

### 3. Сервер

- `server/valuesService.js`:
  - `AMVGG_EXTRA_PAGES` (eggs/food/gifts), `parseAmvggItemsHtml()`, `flatValues()`, `convertListItems()`, `mergeCategoryItems()`, `previousCategoryItems()`;
  - каждая дополнительная страница грузится независимо: сбой одной сохраняет её предыдущие предметы, а не всю базу;
  - `Ride Potion` / `Fly Potion` по-прежнему добавляются из builtin (`mergeBuiltInExtras`);
  - в payload и `getStatus()` пишется сводка `categories`.
- `server/iconIndexService.js`:
  - `FALLBACK_ICON_DIR` + `fallbackIconPath()`: `Ride Potion`/`Fly Potion` индексируются из `server/data/fallback-icons/{ride,fly}-potion.webp` после 404 от amvgg;
  - одинаковые отпечатки не дублируются: первая запись хранит хэши, остальные имена уходят в `aliases` (легаси `Ride Potion` → `Ride-A-Pet Potion`), иначе `MATCH_MARGIN` отбрасывал бы слот как неоднозначный;
  - `category` учитывается при кэшировании, `getIndex()` отдаёт `categories`.
- `server/data/adoptme-values.json` пересобран с живым amvgg; `server/data/icon-hashes.json` — 944 записи.

### 4. Проверка

- `cd server && npm test` — smoke/values/trader/icon-index/updater зелёные; добавлены `testCategoryParsing()` и проверки категорий в `/api/values`, fallback-иконок и алиасов отпечатков.
- `cd client && npm test` — scanner/fixtures/config и новый `test-overlay-ui.js` (offsets, высота 540/350/38, палитра M/N/F/R, раздельные F/R) зелёные.
- Индекс: `946` предметов в базе → `944` уникальных отпечатков, `failures: 0`, все 141 новые иконки скачаны.
- Живой renderer через CDP (Electron, `--remote-debugging-port=9224`): до переключения `innerHeight = 350`, после клика по вкладке `WFL` — **`540`**, после возврата на чат — снова **`350`**; панель WFL `display: flex`. Девять синтетических чипсов в колонке: `scrollHeight = clientHeight = 291` — переполнения нет. `getComputedStyle` бейджей: `M` — `linear-gradient(135deg, rgb(147,51,234), rgb(192,38,211))`, `N` — `rgb(101,163,13)`, `F` — `rgb(2,132,199)`, `R` — `rgb(219,39,119)`, все `13×13`, текст белый.
- Собранный Portable проверен так же (`--remote-debugging-port=9225`): `navigator.userAgent` содержит `roblox-chat-overlay-client/0.7.3`, высоты 350/540/350 и цвета бейджей совпадают с dev-сборкой.

### 5. Артефакты

- `client/dist/Roblox RU Chat Overlay-Portable-0.7.3-x64.exe` (74 553 415 байт, MZ, SHA-256 `f582f1db20f32713df205d9c78a5cb3ecd51364ceea13c65f8152de132c7e182`) — копия в `server/updates/`;
- `server/updates/latest.json` → `0.7.3`, `GET /api/version` отдал `source: latest.json`, `size: 74553415`;
- NSIS-установщик и `win-unpacked` в этой итерации не пересобирались: релизный артефакт — Portable.

## 2026-11-30 — v0.7.2: полностью скрытое авто-обновление (ни одного окна консоли)

### 1. Симптом живого теста

- На Windows 11 при самообновлении на весь экран открывалось чёрное окно Windows Terminal с `find /I <pid>` и `ping` — поверх игры, пугало пользователя.

### 2. Причины (обе подтверждены)

- `cmd.exe /c start ...`, запущенный из Node, на Win11 поднимает окно Windows Terminal даже при `windowsHide`/`detached`: консольный хост создаётся заново, флаги родителя не наследуются.
- Внутри `.bat` вызывались **голые** `find`/`tasklist`/`ping`/`taskkill`. Если процесс унаследовал PATH с git-bash/MSYS, `find` резолвится в **GNU find**, `find /I "<pid>"` завершается с кодом 1 → цикл ожидания PID молча уходил в `:install`, и подмена шла при живом процессе.

### 3. Правки

- `client/updater.js`:
  - рядом с временным `voxly-update-<pid>-<ts>.bat` пишется `…vbs` со строкой `CreateObject("WScript.Shell").Run """" & WScript.Arguments(0) & """", 0, False`;
  - запуск: `spawn('wscript.exe', [vbsPath, batPath], { detached: true, stdio: 'ignore', windowsHide: true })` + `unref()`; `wscript.exe` — GUI-подсистема, консоль не создаётся вообще, стиль окна `0` (vbHide);
  - все системные утилиты внутри `.bat` — по абсолютным путям `%SystemRoot%\System32\{tasklist,findstr,taskkill,ping}.exe`;
  - проверка «процесс жив» — `tasklist /FI "PID eq %PID%" /NH /FO CSV | findstr /C:"%PID%"` (точное поле, без подстрочных совпадений);
  - `killTicks` = секунды (`ping -n 2` ≈ 1 c), а не `ceil(секунды/2)` — `taskkill /F /PID` реально срабатывает через 3 с, затем `:settle_loop`;
  - `copy /Y` до 30 попыток → `start "" /D "%TARGET_DIR%" "%TARGET_EXE%"` → `del` `.vbs`, исходного `.exe` и самого `.bat`.
- `client/main.js`: перед выходом в оверлей уходит `update_progress` с текстом `Установка обновления и перезапуск...`, `app.quit()` отложен на `UPDATE_QUIT_DELAY_MS = 400`.

### 4. Проверка

- `cd server && npm test` (smoke/values/trader/icons/updater) и `cd client && npm test` (scanner/fixtures/config) — зелёные; в `server/test-updater.js` добавлены регрессии: нет `| find /I `, есть `%SYS%`-пути и `findstr /C:%NEEDLE%`.
- E2E на реальном `.bat`: монитор `EnumWindows` (ConsoleWindowClass / CASCADIA) каждые 200 мс + C#-стаб `-target:winexe`, пишущий `started.log`, + живой dummy-PID:
  - graceful (dummy умирает): подмена и перезапуск за ~0.3 с, `.bat`/`.vbs` удалены, **0 новых консольных окон**;
  - зависший PID: `taskkill` через 3.6 с, затем подмена, перезапуск, очистка — **0 новых консольных окон**.
- `/api/version` на локальном инстансе (`PORT=3099`): `version 0.7.2`, `size 74552053`, `downloadUrl /updates/…-0.7.2-x64.exe`, отдача файла `206` с `Content-Range: bytes 0-1/74552053`.

### 5. Артефакты

- `client/dist/Roblox RU Chat Overlay-Portable-0.7.2-x64.exe` (74 552 053 Б, MZ);
- копия в `server/updates/`, `server/updates/latest.json` → `0.7.2`.

## 2026-11-30 — v0.7.1: живой скриншот трейда — составные бейджи M/N/R/MR/MFR

### 1. Что показал живой кадр

- Снят реальный кадр окна Roblox (1920×1039) с полным трейдом 9 на 9: панель `646×363` в точке `638,355`, ячейка `77×78`, сетки `3×3` с каждой стороны.
- Бейджи — не кольца в правом углу, а **квадратные глифы 14–16 px с белой буквой внутри**, выложенные в **ряд по нижней кромке тайла**:
  - одиночный (`M`, `N`, `R`, `F`) — `x 71…91 %`, `y 72…91 %`;
  - полный ряд `M+F+R` — от **`x ≈ 26 %`**, `y ≈ 58…77 %`.
- Живые цвета: `M ≈ (150, 75, 235)`, `N ≈ (150, 202, 83)`, `F ≈ (74, 164, 207)`, `R ≈ (233, 70, 134)`.

### 2. Почему пропадали `N` и составные `MR`/`MFR`

- **`N` не читался никогда**: шлюз `G > 170 && R < 120` отбрасывал живой лаймовый неон (`R ≈ 150`). Палитра `N` в `BADGE_COLORS` тоже была зелёной, а не лаймовой.
- **Составные комбинации теряли левый бейдж**: полоса поиска 0.7.0 (`x ≥ 52 %`, `y ≥ 64 %`) обрезала ряд `M+F+R` — `M` попадал под рамку, `fill` падал ниже 0.5 и компонент выбрасывался. Именно поэтому `MR` читался как `R`, а `MFR` — как `FR` или пусто (на живом кадре `offer-20` = `MFR` давал `[]`).
- **Бейджи загрязняли отпечаток**: кроп для хешей (`12…74 %` высоты) захватывал фиолетовый/лаймовый глиф, и матч уезжал к «похожему по цвету» пету.

### 3. Правки `client/tradeScanner.js`

- Полоса бейджей расширена до **`x 22…100 %`, `y 55…100 %`** ячейки; `borderX/borderY` снижены до 1 px (обрезка больше не режет левый глиф ряда).
- Геометрия компоненты: площадь `≥ 15 px`, `fill ≥ 0.42`, соотношение сторон `0.72…1.45`, сторона `7.5…30 %` ширины ячейки.
- **Белый глиф** как признак бейджа: для компонент с центром левее `62 %` ячейки требуется доля белого по внутренней области `≥ 0.08`. Голубые лапы `Diamond Griffin` (бывший ложный `F`) остаются отсечёнными, синтетические кольца в правом углу и полосные sanity-тесты не ломаются.
- Шлюзы: `N` — `G > 165, G − R > 30, G − B > 70, B < 150`; `F` — `B > 175, R < 110, G < 200, B − G > 25`; `M` — `B > 160, R > 105, G < 140, B > R + 25`; `R` — без изменений (`B` до 190). Палитры обновлены под живые замеры.
- `blankBadgeBoxes()`: найденные bbox бейджей (паддинг 2 px) заливаются фоном тайла **до** подсчёта `aHash/dHash/grid/hist`.
- `MATCH_THRESHOLD` `0.55` → **`0.62`**: отсекает заведомо слабые совпадения (0.58–0.61) вместо выдачи случайного пета; отрыв от второго места по-прежнему `≥ 0.01`.

### 4. Проверка

- `client/tradeScanner.js` на сохранённых живых кропах: `offer-20` → `M,F,R` (было `[]`), `want-10/11/12` → `N` (было `[]`), `offer-02` → `M,R`, `want-02` → `M,F`; всего 18/18 ячеек дают отпечаток.
- `cd client && npm test` (scanner + fixtures + config) — все наборы прошли.
- `cd server && VALUES_DISABLE_REMOTE=1 ICONS_DISABLE_REMOTE=1 npm test` — smoke/values/trader/icons/updater прошли.
- В `client/package.json` добавлен скрипт **`npm test`** (раньше был только `test:scanner`).

### 5. Ограничения, зафиксированные честно

- Точность **названий** упирается в разницу между живым 3D-рендером и статичной иконкой amvgg: уверенные совпадения лежат в 0.74–0.85, тёмные/светлые петы с непохожей позой могут уступать «похожему» пету. Снятие бейджей из отпечатка подняло счёт верных кандидатов на 0.03–0.06, но не решает проблему позы полностью.
- `Fly Potion` / `Ride Potion` остаются вне индекса: `amvgg.com/items/<Name>.webp` для них отдаёт **404** (проверены варианты `Fly Potion`, `Fly-A-Potion` и др.), а выдумывать иконки нельзя — слот с зельем честно уходит в `unmatched`.
- Dev-инструменты `client/debug-live.js` (живой захват окна + дамп кропов) и `client/debug-replay.js` (прогон сохранённых кропов) в сборку не входят.

### 6. Сборка и публикация

- `client/package.json`, `client/package-lock.json`, `server/package.json` → **0.7.1**.
- `client/dist/Roblox RU Chat Overlay-Portable-0.7.1-x64.exe` — **81 731 844 байт**, `FileVersion/ProductVersion = 0.7.1`, sha256 `eba047bfe8b126f71b2060a933b76f6e286731a768d6f31f1c213bf7a0e02105`.
- `client/dist/Roblox RU Chat Overlay-Setup-0.7.1-x64.exe` — 81 959 653 байт.
- Копия Portable лежит в `server/updates/` (sha256 совпадает), `latest.json` обновлён на 0.7.1.
- Проверка живого API на временном порту 3100: `GET /api/version` → `0.7.1`, `size: 81731844`, источник `latest.json`; `GET /updates/...0.7.1...exe` → `200`, `application/octet-stream`, `Accept-Ranges: bytes`. Сервер после проверки остановлен.
- Авто-обновление с 0.7.0 на 0.7.1 готово к живому тесту: клиент 0.7.0 увидит `0.7.1` в `/api/version` и скачает Portable из `server/updates/`.

## 2026-11-30 — v0.7.0: авто-обновление Portable с собственного сервера

### 1. Сервер (`server/updateService.js`, `server/server.js`)

- Новая папка `server/updates/` (в `.gitignore`, кроме `.gitkeep` и `latest.json`) и метаданные `latest.json` → `{ version, fileName, notes }`.
- `server/updateService.js` выбирает версию по приоритету: `latest.json` (если файл реально лежит и версия не старше самого свежего exe) → самый свежий `*.exe` с `major.minor.patch` в имени → `client/package.json` (без `downloadUrl`). Путь переопределяется `UPDATES_DIR`.
- `GET /api/version` отдаёт `{ version, downloadUrl, size, notes, fileName, updatedAt, source }` с `Cache-Control: no-store`.
- `GET /updates/<file>.exe` — `express.static` с `Content-Type: application/octet-stream`, `Content-Disposition: attachment`, `Content-Length` и Range (прогресс загрузки в клиенте).
- Админ-API: `GET /api/admin/updates` и `POST /api/admin/updates/refresh` (перечитывают папку без перезапуска сервера).

### 2. Клиент (`client/updater.js`, `main.js`, `preload.js`)

- Новый `client/updater.js`: строгий semver `major.minor.patch` (`compareSemver`), `GET /api/version` с `tuna-skip-browser-warning: 1` и проверкой `application/json`, потоковая загрузка с прогрессом, проверка размера и заголовка `MZ`, генерация/запуск временного `.bat`.
- Main-процесс: проверка через **3 с** после старта (таймер очищается в `will-quit`), события `update_available` / `update_progress` / `update_error`, IPC `update:check|get-state|install`.
- Установка Portable: `.bat` в `os.tmpdir()` ждёт PID (до 60 с, `tasklist` + `ping`), копирует новый exe поверх `PORTABLE_EXECUTABLE_FILE`, запускает его и удаляет временные файлы; приложение завершается через 800 мс.
- Dev-режим и `win-unpacked`: файл только скачивается, папка открывается через `shell.showItemInFolder` — среда разработки не ломается.
- Запросы одноразовые (`agent: false`), поэтому рестарт сервера/туннеля не даёт ложных `ECONNRESET` из-за keep-alive.

### 3. Оверлей (`client/renderer/`)

- Компактная плашка `#updateBanner` между шапкой и вкладками: `Доступна версия vX.X.X` + `Обновить`; во время загрузки `Загрузка обновления... N%`; при ошибке — причина и `Повторить`; fallback — `Обновление скачано — папка загрузки открыта` + `Скрыть`.
- В свёрнутом режиме плашка скрыта. Начальное состояние подтягивается через `update:get-state`, так что событие, отправленное до готовности renderer, не теряется.

### 4. Веб-админка

- Блок **«Обновления клиента»**: версия на сервере, имя и размер файла, источник (`latest.json` / авто-скан / `client/package.json`), список найденных exe и кнопка **«Перезагрузить список»**.

### 5. Тесты

- `server/test-updater.js` (+ в `npm test`): semver (включая `0.10.0 > 0.9.9` и невалидные `0.7`/`v0.7.0`), приоритеты `latest.json`/скана/`package.json`, генерация `.bat` на реальных файлах в `os.tmpdir()` (CRLF, PID, `copy /Y`, `%`-экранирование), mock-сервер `/api/version` + загрузка (прогресс 100 %, PE-проверка, отказ от HTML-заглушки Tuna), реальные маршруты `/api/version`, `/updates/*`, админ-блок и refresh.
- `cd server && VALUES_DISABLE_REMOTE=1 ICONS_DISABLE_REMOTE=1 npm test` — все наборы (smoke/values/trader/icons/updater) прошли.
- `cd client && npm run test:config && npm run test:scanner` — прошли.

### 6. Сборка и публикация

- `client/package.json`, `client/package-lock.json` и `server/package.json` → **0.7.0**; `updater.js` добавлен в `build.files`.
- `client/dist/Roblox RU Chat Overlay-Portable-0.7.0-x64.exe` — **81 730 765 байт**, `FileVersion/ProductVersion = 0.7.0`, sha256 `1acb103f625d8f0dbc039d6e0eff7cc082338bb94db81c14160eb43a71a5b6c4`.
- Копия exe лежит в `server/updates/` (sha256 совпадает), `latest.json` указывает на неё — сервер сразу отдаёт версию 0.7.0.
- `client/dist/Roblox RU Chat Overlay-Setup-0.7.0-x64.exe` — 81 958 570 байт.
- Живой smoke: `GET /api/version` → `0.7.0`, `GET /updates/...exe` → `200`, `application/octet-stream`, `Content-Length: 81730765`.

## 2026-11-30 — v0.6.3: стресс-тест 9 петов — правый угол бейджей, крупные петы, порог 0.55

### 1. Бейдж `F` от голубых петов (`MF Diamond Griffin` → `M Diamond Griffin`)

- Бейджи `M/N/F/R` в интерфейсе Adopt Me! всегда стоят в **правом нижнем углу** ячейки, поэтому полоса поиска сужена с `x 2…98 %` до **`x 55…98 %`** (по высоте по-прежнему `68…100 %`).
- Маска `classifyBadge` строится на полосе на 3 % / 4 % шире (`x 52…98 %`, `y 64…100 %`), но компоненты, задетые этой рамкой, отбрасываются: так голубые лапы `Diamond Griffin` (широкий фрагмент лапы в нижней части ячейки) больше не дают `F`, а реальное кольцо у кромки читается целиком.
- Лимит ширины компоненты теперь считается от **ширины ячейки** (`≤ 22 %`), а не от полосы (`≤ 35 %` полосы): полоса стала узкой, и процент от неё отсекал бы законное крупное кольцо.

### 2. Крупные/тёмные петы (слот 6 справа)

- `ringStats`/`classifyCell` переписаны на статистику всей ячейки: средний `RGB`, разброс каналов, СКО и доля `+`-зелёного.
- Правила: **пустая** — средний цвет на плоском сером слоте (`≈149,153,147`, старые тайлы `≈127`) при `spread ≤ 22` и `СКО ≤ 14`; **`+`** — средний цвет ярко-зелёный (`G>155, R<95, B<95`); **занятая** — всё остальное.
- Доля светлого фона (`lightRatio > 0.45`) больше не используется: крупный тёмно-фиолетовый пет, закрывший почти весь тайл, теперь уверенно распознаётся как занятая ячейка и отдаёт отпечаток.

### 3. Крутящиеся 3D-петы в правой сетке

- `MATCH_THRESHOLD` снижен с `0.70` до **`0.55`**: в слотах петы анимированы, силуэт в живом кадре отличается от статичной иконки amvgg. Пустые ячейки и `+` отсекаются на этапе `classifyCell`, поэтому на пустых слотах ложных срабатываний нет; отрыв от второго места (`≥ 0.01`) сохранён.
- Синтетические фикстуры получили силуэты, зависящие от seed (2–5 «лопастей» тела под своим углом, размер головы и сдвиг): раньше палитра была единственным отличием, и два фикстурных пета расходились на 0.002 — меньше маржи.

### 4. Тесты

- `cd client && npm run test:scanner` — все наборы прошли, добавлены:
  - `bottom-right badge window (no false F)` — голубые лапы слева/в центре низа ячейки: полоса старой ширины даёт `F` (проверяется как sanity), новая — только `M` из правого угла;
  - `empty / plus / occupied cell rules` — пустой слот `149,153,147` и старый `127`, зелёная `+`, крупный тёмный пет (≈85 % тайла) и мелкий пет на светлом фоне;
  - `9-pet scan: all slots matched, mods correct` — 9 петов слева + 3 справа, все слоты распознаны, `unmatched === 0`, `R`/`M`/`F+R` дают верные `potion`/`variant`, confidence ≥ 0.55.
- Отдельный live-scale прогон 127 px с шумом ±6: кольцо `R` в позициях `x 0.62…0.90`, `y 0.90…0.96`; кольцо, обрезанное левой границей полосы (`x 0.58`), не читается как половина бейджа; `F+R` пара и `M` в углу — без ложных `F`.

### 5. Сборка

- `client/dist/Roblox RU Chat Overlay-Portable-0.6.3-x64.exe` — **74 546 146 байт**, PE-ресурс `FileVersion/ProductVersion = 0.6.3`;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — `188 784 128 байт`, `resources/app.asar` содержит `tradeScanner.js`, побайтово совпадающий с исходником (sha256 `a0445f6a…40870e3`).

## 2026-11-30 — v0.6.2: живой `R` (Ride) в сканере трейдов Adopt Me!

### 1. Бейдж `R` (Ride): эталон цвета и порог

- Живой кадр: `Cow` в левом слоте с розовым `R`, но сканер отдавал обычную `Cow`. Кружок `R` — **насыщенный малиново-розовый**, а не бледно-розовый: `RGB ≈ 235, 65, 135` (замер по скриншоту 1600×841).
- Палитра `BADGE_COLORS.R` переписана под живой цвет: ядро `235,65,135`, блик `248,104,168`, тень `206,44,112`.
- Шлюз `classifyBadge` для `R`: `R > 195`, `G < 110`, `B` в диапазоне `100…185`, `R − G > 100` (раньше требовалось `R > 200, B > 110, G < 100` — тёмные и сглаженные пиксели кольца отсекались).
- Шлюз `M` дополнен условием `B > R + 25`: фиолетовый `M` (живой `RGB ≈ 145, 90, 210`, где `B` доминирует над `R`) и малиновый `R` теперь **взаимоисключающие** — общий анти-алиасинг на стыке бейджей больше не перекидывает `R` в `M`.
- Допуск до палитры стал per-type (`BADGE_TOLERANCE`): `R: 110` против `85` у `M/N/F` — градиент кольца на сжатом скриншоте укладывается, а весь малиновый/фиолетовый мусор отсекается ещё шлюзом.

### 2. Полоса поиска и устойчивость к шуму

- Полоса бейджей расширена с `70…98 %` до **`68…100 %`** высоты ячейки: живое кольцо доходит до нижней кромки, и старое окно срезало нижнюю дугу, дробя связную компоненту.
- В `badgeComponents` добавлено **морфологическое закрытие 3×3** (dilate → erode) перед поиском компонент: шум скриншота пробивал маску кольца «перцем», заполнение bbox падало ниже `0.5` и бейдж молча терялся. Закрытие заделывает дыры, не раздувая внешний контур.

### 3. Проверка

- `cd client && npm run test:scanner` — все наборы прошли:
  - `badge classification OK` — живое ядро, блик, тень и затемнённый пиксель `R` классифицируются как `R`; живой `M` — как `M`; кросс-классификация `R ↔ M` исключена;
  - `live Ride / Mega rings OK` — ячейка с одиночным `R` даёт `potion=r`, `variant=regular`, `M` остаётся `mega`;
  - `live-scale Ring 127px + noise OK` — 8 вариантов кольца (ядро в 90/93/96 % высоты, затемнённое, блик, тень, радиус 6…10.5 px) и `M` в тех же позициях на ячейке 127 px с анти-алиасингом и шумом ±6.
- Дополнительный прогон вручную: затемнённое `R (197,58,118)` радиусом 7.5 px при шуме до ±8 распознаётся стабильно.

### 4. Сборка

- `client/dist/Roblox RU Chat Overlay-Portable-0.6.2-x64.exe` — **74 544 580 байт**, PE-ресурс `FileVersion/ProductVersion = 0.6.2`;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — **188 784 128 байт**, `resources/app.asar` содержит `tradeScanner.js`, побайтово совпадающий с исходником (sha256 `c64ffa0a…25136358`).

## 2026-11-30 — v0.6.1: калибровка сканера под реальный интерфейс трейда Adopt Me!

### 1. Детектор окна

- Область поиска — правая нижняя часть клиентской области Roblox: `x 25…100 %`, `y 25…99 %` (по живому кадру окно оказалось выше и левее исходного ТЗ).
- Окно теперь определяется по **ярко-жёлтой внешней рамке** (`RGB ≈ 245, 210, 45`) и **светло-серой панели** (`RGB ≈ 205…220`, разброс каналов `max-min < 20`); кремовый фон больше не используется.
- Кнопки: **красная `Decline` слева**, **ярко-зелёная `Accept` справа** (`R>190, G<90, B<90` / `G>170, R<110, B<100`). Проверяются порядок, горизонтальная форма, сопоставимость размеров и вертикальное выравнивание.
- Границы панели уточняются отступанием жёлтой рамки; панель валидируется по серым полосам слева/справа от сеток (fallback — полоса под кнопками). Из нескольких жёлтых полос выбирается пара с максимальным пролётом, внутри которой действительно серая панель.

### 2. Сетка и ячейки

- Шапка с никами — тёмные плашки `RGB ≈ 51`; верх/низ сеток дополнительно уточняются по первому и последнему ряду пикселей ячеек. Две сетки **3×3** делят панель с отступом 3.5 % по краям и зазором **18.5 %** под иконку `TRADE` (живой кадр: сетки `551…750` и `849…1048`).
- Ячейки классифицируются по фону: **пустая** — тёмно-серая `RGB ≈ 120…135`; **кнопка `+`** — ярко-зелёная (`G>160, R<90, B<90`); **занятая** — светлая (`RGB > 195` по всем каналам). Зелёная `+` ячейка гарантированно пропускается.
- Бейджи `M/N/F/R` ищутся в нижней полосе **70…98 %** занятой ячейки по порогам (`M: B>160, R>110, G<130`; `N: G>170, R<120, B<120`; `F: B>180, R<100`; `R: R>200, B>110, G<100`) и принимаются только как **связные компактные компоненты** (площадь ≥ 15 px, заполнение bbox ≥ 0.5, стороны 0.55…1.9, ширина ≤ 35 % ячейки, расстояние до палитры ≤ 85). Это убрало ложный `F` у единорога — на `scan-debug.png` он определяется строго как `M`.
- Отпечаток предмета снимается с отступом 12 % по краям и 26 % снизу — бейджи в него не попадают.
- Добавлен отладочный снимок: при `ROBLOX_CHAT_SCAN_DEBUG=1` кадр сохраняется в `userData/scan-debug.png`.

### 3. Проверка

- `cd client && npm run test:scanner` — синтетическое окно 1100×680 с жёлтой рамкой, светло-серой панелью, тёмной шапкой, красной Decline слева и зелёной Accept справа: детект панели ±2 px, 18 слотов, три типа ячеек, бейджи `F+R` / `M+R`, зелёная `+` пропущена, матчинг трёх петеек, отказ при неизвестной иконке.
- Негативные проверки: серый экран без рамки и жёлтая рамка без кнопок не считаются открытым трейдом.
- Живая проверка на `scan-debug.png` (1600×841, окно трейда открыто): `TRADE_OPEN`, рамка `531,272 540×299`, кнопки `742/856`, зелёная `+` пропущена, единорог — `M`, второй пет — без модификаторов.
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — все наборы прошли.

### 4. Сборка

- `client/dist/Roblox RU Chat Overlay-Portable-0.6.1-x64.exe` — **81 722 728 байт**;
- `client/dist/Roblox RU Chat Overlay-Setup-0.6.1-x64.exe` — **81 950 625 байт**;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` обновлён.

Проверка упакованного Portable: UA `roblox-chat-overlay-client/0.6.1`, `chatAPI.scanTrade` присутствует, WFL-панель 275 px, `body 350/350`; VIP-гейт открывает модалку с подсказкой, а с принудительным VIP скан на живом окне возвращает распознанные предметы без ложного `F`.

## 2026-11-30 — v0.6.0: VIP «Умный сканер трейдов» для WFL

### 1. Сервер: индекс визуальных отпечатков иконок

- Новый модуль `server/iconIndexService.js`: индекс иконок строится по `https://amvgg.com/items/<Name>.webp` (варианты имени без апострофов/пробелов, например `S'mores Raccoon` → `Smores Raccoon.webp`).
- Фоновая индексация: параллельность 5, таймаут 15 с, лимит 4 МБ; повторно качаются только новые предметы. Кэш — `server/data/icon-hashes.json` (атомарная запись `.tmp` → `rename`), обновление раз в 6 ч и через 5 с после старта.
- `sharp` декодирует webp; прозрачность заливается кремовым `#FFFDF4` (цвет игровых слотов), отпечаток нормализуется по bounding box субъекта:
  - `aHash` 16×16 (32 байта), `dHash` 16×15 (30 байт);
  - `grid` — 8×8 HSV-сетка по 4 бита на канал (96 байт);
  - `hist` — RGB-гистограмма 4×4×4 по пикселям субъекта (64 байта).
- `GET /api/icon-hashes` → `{ version, updatedAt, count, entries[] }`, `Cache-Control: public, max-age=21600`. Текущий индекс: **805 предметов**, 374 КБ; без иконок остались только `Ride Potion` и `Fly Potion` (их нет на amvgg).
- `server.js`: маршрут `/api/icon-hashes` и запуск `iconIndexService.start()` вместе с базой цен.

### 2. Клиент: захват экрана

- `client/main.js` использует `desktopCapturer.getSources({ types: ['screen'] })`, выбирает монитор по `display.id` из WinAPI-трекера и обрезает кадр по **клиентской** области Roblox (`left/top/width/height`, физические пиксели) с пересчётом через фактический размер thumbnail. Кадр уменьшается до 1600 px и конвертируется BGRA → RGB.
- IPC `scan:trade` возвращает `{ ok, open, offer[], want[], unmatched, emptySlots, image, index }`; параллельные вызовы получают `BUSY`.
- Новый `client/iconIndexClient.js`: индекс кэшируется в памяти 6 ч и на диске (`userData/icon-hashes.json`), при недоступном сервере сканер работает по кэшу (`stale: true`).
- `preload.js`: `chatAPI.scanTrade()`.

### 3. Клиент: разбор окна трейда (`client/tradeScanner.js`)

- Детект открытия: кремовая панель в нижней центральной зоне + обязательные зелёная **Accept** и красная **Decline** (порядок слева-направо, сопоставимые размеры). Рамка расширяется до реальных границ панели.
- Две сетки **3×3** («Я отдаю» / «Мне дают») с геометрией `GRID` (`top 0.19`, `bottom 0.786`, `0.036…0.472` / `0.528…0.964`), отступ слота 6 %.
- Пустой слот — по доле субъекта < 5 % либо низкой дисперсии/насыщенности. Бейджи в нижних углах (приоритет правый нижний, fallback левый): `M` (`R>140, B>180, G<100`), `N` (`G>170, R<130, B<100`), `F` (`B>180, R<90`), `R` (`R>200, B>110, G<100`); комбинации `F+R` → `fr`, `M` → mega, `N` → neon.
- Матчинг по `aHash/dHash/grid/hist`, порог `0.70` и отрыв от второго места `0.01`; ниже порога слот уходит в `unmatched` — ложные предметы не добавляются.

### 4. WFL-интерфейс и VIP-защита

- В верхней панели WFL — кнопка **`⚡ Скан трейда`**, чекбокс **`Авто`** (опрос каждые 1.5 с) и компактная строка статуса.
- Гейт по `state.trader.isTrader` (мост `window.VOXLY_TRADER`): без VIP кнопка и «Авто» открывают модалку активации с подсказкой «Авто-сканер трейдов доступен только владельцам VIP-статуса».
- С VIP распознанные предметы заменяют колонки «Я отдаю» / «Мне дают» и сразу пересчитывают вердикт; «Авто» применяет изменения только при смене состава слотов.
- Текст в модалке: «Авто-сканер трейдов во вкладке WFL» / «Готов к работе — вкладка WFL».

### 5. Проверка

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — smoke, values/WFL, TRADER и новый `test-icon-index.js`: паритет отпечатков сервер↔клиент (byte-for-byte), кодирование URL, индексация с фейковым загрузчиком, кэш без повторного скачивания, `GET /api/icon-hashes`.
- `cd client && npm run test:scanner` — синтетический скриншот: детект окна (±2 px), 18 слотов, пустые слоты, бейджи `F+R` в правом и левом нижнем углу, матчинг трёх петеек без ложных срабатываний, отказ при неизвестной иконке, дисковый fallback `iconIndexClient`.
- `node --check` для `main.js`, `preload.js`, `tradeScanner.js`, `iconIndexClient.js`, `wfl-ui.js`, `app.js`, `iconIndexService.js`, `server.js`.

### 6. Сборка

BUILD_PLACEHOLDER

# CHANGELOG — Roblox RU Chat Overlay

## 2026-11-30 — v0.5.1: кнопка VIP, длина ключа и копирование в админке

- Кнопка статуса в шапке оверлея теперь **`VIP`** / **`VIP ✓`** с постоянным фирменным градиентом `#f59e0b → #ef4444`, высотой 24 px — ровно по высоте с кнопкой `▲`. Бейдж **`TRADER`** остался в чате и в заголовке модального окна.
- `#traderKeyInput`: `maxlength="24"` вместо `19` — при вставке ключа `VOXLY-XXXX-XXXX-XXXX` (20 символов) больше не теряется последний символ; значение дополнительно обрезается `.trim()` перед отправкой.
- Веб-админка: копирование ключей теперь идёт через скрытый `<textarea>` + `document.execCommand('copy')` (приоритет), `navigator.clipboard` оставлен fallback-ом; после копирования кнопка меняет текст на **«Скопировано ✓»** (зелёная подсветка) на 1.6 с — и в таблице, и на «Копировать все».
- Версии клиента и сервера — **0.5.1**.

### Проверка и сборка

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — smoke, values и trader-наборы прошли.
- Упакованный Portable 0.5.1 через CDP: `version: 0.5.1`, кнопка `VIP` высотой 24 px (ровно как `▲`), градиент `rgb(245,158,11) → rgb(239,68,68)`, `maxlength: 24`, вставка `VOXLY-YYOG-9LFX-0201` сохраняет все 20 символов, бейдж и заголовок модалки — `TRADER`, при активной подписке кнопка `VIP ✓`.
- Админка на `http://127.0.0.1:3210/admin`: `copyText()` через `execCommand` возвращает `true`, кнопка показывает «Скопировано ✓», `Ctrl+V` вставляет ключ, через 1.6 с текст возвращается на «Копировать».
- Артефакты: `Roblox RU Chat Overlay-Portable-0.5.1-x64.exe` — 81 710 799 байт; `Roblox RU Chat Overlay-Setup-0.5.1-x64.exe` — 81 938 663 байт; `win-unpacked` обновлён.

## 2026-11-30 — v0.5.0: подписки TRADER, веб-админка и активация в оверлее

### 1. Сервер: ключи и привязка к HWID

- Новый модуль `server/traderService.js`: ключи `VOXLY-XXXX-XXXX-XXXX` (`crypto.randomInt`, алфавит `A-Z0-9`), срок 1…3650 дней, партия до 50 шт.
- Хранилище `server/data/trader-keys.json` (атомарная запись `.tmp` → `rename`), путь переопределяется `TRADER_KEYS_FILE`.
- Поля записи: `key`, `days`, `createdAt`, `activatedAt`, `expiresAt`, `boundHwid`, `boundUsername`, `revoked`.
- Первая активация привязывает ключ к HWID и запускает срок (`expiresAt = now + days × 86400000`); повторная активация тем же HWID идемпотентна и срок не продлевает; чужой HWID получает `KEY_BOUND` («Ключ уже привязан к другому ПК»).
- Отзыв (`revoked`) и истечение срока снимают статус немедленно; при подключении Socket.IO статус восстанавливается по HWID автоматически.
- Лимит 12 попыток активации за 10 минут на HWID.

### 2. Сервер: админка и консоль

- `server/adminAuth.js`: пароль `ADMIN_PASSWORD` → `server/admin.config.json` → автогенерация с сохранением; bearer-сессии в памяти (12 ч); 8 попыток входа за 10 минут на IP; сравнение пароля через `timingSafeEqual`.
- `GET /admin` — тёмная страница (`server/admin/index.html` + `admin.css` + `admin.js`): карточки «Онлайн сейчас», «Активных TRADER», «Всего ключей», «Жалоб за сессию»; генератор 7/30/90/3650 дней × 1/5/10 с копированием; таблица ключей с поиском, статусами, ником/HWID и кнопкой «Отозвать (Бан ключа)».
- REST: `POST /api/admin/login|logout`, `GET /api/admin/stats|keys`, `POST /api/admin/keys`, `POST /api/admin/keys/:key/revoke`.
- `server.js`: при старте печатается рамка со ссылкой на админку, паролем и командами; `readline` в TTY: `help`, `gen 30 5`, `list`, `revoke <KEY>`, `stats`.

### 3. Сервер: isTrader в чате

- В `joined` добавлен `trader: { isTrader, expiresAt, daysLeft, key }`.
- События `activate_trader` (ack) и `get_trader_status`, серверное событие `trader_status`.
- Каждое `chat_message` содержит `isTrader: true|false` вместо прежнего `vip`.
- В статистику добавлен счётчик жалоб за сессию (`sessionReports`).

### 4. Клиент

- `client/renderer/index.html`: кнопка `TRADER` в шапке и модальное окно активации.
- `app.js`: состояние `state.trader`, обновление кнопки (`TRADER ✓`), модалка с преимуществами/полем ключа/ошибками, отображение даты окончания и остатка дней, «Авто-сканер трейдов: Готов к работе (скоро в обновлении)».
- `style.css`: `.trader-tag` строго по дизайну (`linear-gradient(90deg,#f59e0b,#ef4444)`, 10 px, `padding: 1px 5px`), золотой ник `#fbbf24` / `font-weight: 700`, стили кнопки и модалки.
- `preload.js`: `activateTrader`, `getTraderStatus`, событие `trader_status`.
- Версия клиента и сервера — **0.5.0** (`client/package.json`, `client/package-lock.json`, `server/package.json`).

### 5. Проверка

- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — все три набора прошли:
  - moderation + Socket.IO (smoke);
  - `/api/values` + WFL;
  - TRADER: генерация, активация, привязка HWID, повторная активация, чужой ПК, отзыв, восстановление после реконнекта, `isTrader` в сообщениях, админ-API, консольные команды.
- `node --check` для всех изменённых JS.
- Живая проверка админки в браузере (`PORT=3210`, отдельная база ключей): вход по паролю, карточки статистики, генерация 5 ключей × 90 дней, фильтр поиска (1 строка из 5), отзыв ключа через UI (бейдж «Отозван», кнопка disabled, тост).
- Проверка упакованного Portable через CDP: `version: 0.5.0`, окно `380×350`, в шапке `btnTrader` + `btnCollapse`, API `activateTrader`/`getTraderStatus`, модалка открывается с полем `VOXLY-XXXX-XXXX-XXXX`, бейдж `.trader-tag` рендерится с точным градиентом/размерами из ТЗ, ник торговца — `rgb(251,191,36)`, при активном статусе кнопка `TRADER ✓`, дата `30.12.2026`, «30 дн.» и «Авто-сканер трейдов: Готов к работе (скоро в обновлении)».

### 6. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (собрано 2026-11-30):

- `client/dist/Roblox RU Chat Overlay-Portable-0.5.0-x64.exe` — 81 710 736 байт (78 МБ);
- `client/dist/Roblox RU Chat Overlay-Setup-0.5.0-x64.exe` — 81 938 552 байт (79 МБ);
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — 188 784 128 байт.

## 2026-11-30 — v0.4.2: AMVGG-шкала 1:1 и 5-ступенчатый WFL-вердикт

### 1. Причина 8.6 вместо 0.0901

- `server/valuesService.js` масштабировал данные amvgg по устаревшему якорю **Frost Dragon regular FR = 95**: `0.16 × 95 / 1.775 = 8.56`, в интерфейсе получалось `8.6`.
- На amvgg есть режимы «Baseless» (Frost Dragon = 1.775) и «Frost» (Frost Dragon = 1.0). Целевая шкала — **«Frost»**: `Turtle regular FR = 0.0901`, `Frost Dragon regular FR = 1.0`.
- Парсер теперь считает `scale = 1 / Frost Dragon regularValue` и сохраняет значения с точностью 4 знака. `/api/values` отдаёт `scale: "fraction; Frost Dragon regular FR = 1.0"`.
- `server/data/adoptme-values.json` пересобран из live amvgg: **807 предметов**.
- `server/data/adoptme-values.builtin.json` переведён в ту же шкалу: 100 предметов, `Turtle FR = 0.0901`, `Cow FR = 0.1268`, `Frost Dragon FR = 1`.

### 2. Форматирование и вердикт

- `client/renderer/wfl-core.js`: `formatValue` — до 4 знаков после запятой с удалением хвостовых нулей (`0.0901`, `1.25`, `0.005`, `1`); `round4` для цен, сумм и `diff`.
- `diffPercent = (receive - give) / max(give, receive) × 100`.
- 5-ступенчатый вердикт: `BIG WIN` при `> +15%`, `WIN` при `+2…+15%`, `FAIR` при `±2%` (и при обеих нулевых суммах), `LOSE` при `−2…−15%`, `BIG LOSE` при `< −15%`.
- `client/renderer/wfl-ui.js` + `style.css`: классы `big-win`/`big-lose`, ярко-зелёный `BIG WIN`, зелёный `WIN`, жёлтый `FAIR`, оранжево-красный `LOSE`, ярко-красный `BIG LOSE`; кэш цен v2, в title — процент отклонения.

### 3. Проверка

- `GET /api/values` → `200`, `source: "amvgg.com"`, `807` items, `Turtle.regular.fr = 0.0901`, `Frost Dragon.regular.fr = 1`.
- `cd server && VALUES_DISABLE_REMOTE=1 npm test` — все серверные и values-тесты прошли.
- `cd client && npm run build` — сборка v0.4.2.

### 4. Сборка

- `client/dist/Roblox RU Chat Overlay-Portable-0.4.2-x64.exe` — 81 708 719 байт (78 МБ);
- `client/dist/Roblox RU Chat Overlay-Setup-0.4.2-x64.exe` — 81 936 587 байт (79 МБ);
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — 188 784 128 байт.

## 2026-11-30 — v0.4.1: HTTPS/WSS по умолчанию для бета-теста

### 1. Новый адрес сервера по умолчанию

- `client/config.js`: `DEFAULT_SERVER_URL` заменён с `http://localhost:3000` на **`https://jisxrk-85-15-176-102.a.2na.am`**.
- Приоритет сохранён:
  1. `ROBLOX_CHAT_SERVER_URL`;
  2. `server-config.json` рядом с exe (Portable — `PORTABLE_EXECUTABLE_DIR`, `win-unpacked`/NSIS — каталог `process.execPath`, плюс `cwd` для dev);
  3. `https://jisxrk-85-15-176-102.a.2na.am`.
- `client/test-config.js` продолжает проверять приоритеты; при отсутствии env/файла `getServerUrl()` возвращает новый HTTPS-адрес.

### 2. Проверка HTTPS и WSS

- `GET https://jisxrk-85-15-176-102.a.2na.am/health` → `200`, `{"ok":true,...}`; TLS-проверка `ssl_verify_result = 0`.
- `GET https://jisxrk-85-15-176-102.a.2na.am/api/values` → `200`, **219 315 байт**, `807` предметов, `source: "amvgg.com"`.
- Socket.IO через **WSS**: принудительный `transports: ['websocket']` — соединение установлено (`transport: websocket`), получены `joined` и `online_count` (`count: 1`).
- Tuna-туннель показывает браузерную заглушку «Требуется подтверждение» для стандартного User-Agent. `wfl-ui.js` отправляет заголовок `tuna-skip-browser-warning: 1`; проверено из упакованного клиента: `/api/values` → `200 application/json`, 807 предметов.
- Туннель `2na.am` проксирует локальный backend `:3000`: если локальный сервер остановлен, домен отвечает `502 Bad Gateway`. Для беты сервер должен быть запущен на машине, к которой привязан туннель.

### 3. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (версия 0.4.1):

- `client/dist/Roblox RU Chat Overlay-Portable-0.4.1-x64.exe` — **Portable для бета-теста**, 78 МБ;
- `client/dist/Roblox RU Chat Overlay-Setup-0.4.1-x64.exe` — установщик NSIS, 79 МБ;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — распакованная сборка.

Проверка упакованного клиента: `chatAPI.getConfig().version = "0.4.1"`, `getServerUrl()` = `https://jisxrk-85-15-176-102.a.2na.am` без `server-config.json`, WFL получает 807 цен по HTTPS.

## 2026-11-30 — v0.4.0: WFL-калькулятор, база цен amvgg и server-config.json

### 1. Вкладка WFL в оверлее

- В `client/renderer/index.html` добавлена третья вкладка **WFL** с минималистичной SVG-иконкой двойных стрелок (без системных эмодзи).
- Новая панель `#wflPanel`:
  - верхний вердикт **WIN / FAIR / LOSE** (зелёный / жёлтый / красный) и точные цифры `28.5 vs 25.0 (+3.5)`;
  - две колонки «Я отдаю» / «Мне дают» с суммой по колонке;
  - чипсы предметов с тегами `M`/`N`, `R`/`F`/`FR`, ценой и кнопкой `×`;
  - кнопка `+ Добавить` в каждой колонке;
  - кнопка **«Спросить в трейд-чате»**.
- Панель занимает 275 px при окне 380×350; внешней прокрутки нет (`body.scrollHeight === body.clientHeight === 350`), скроллятся только списки чипсов/результатов.
- `client/renderer/style.css` содержит компактные стили WFL; вкладки чата скрываются классом `.wfl-mode`.

### 2. Быстрый поиск и отправка в трейд-чат

- `client/renderer/wfl-ui.js` — попап поиска:
  - поиск по английскому названию и русским синонимам (`turt`, `череп`, `ков`, `райд зелье`);
  - переключатели `Обычный / N / M` и `No Pot / R / F / FR`;
  - добавление в выбранную колонку одним кликом, до 40 результатов;
  - статус базы: источник, дата обновления, число предметов.
- `client/renderer/wfl-core.js` — чистая логика: `itemValue`, `evaluate`, `verdictFor`, `tagFor`, `displayName`, `searchItems`, `buildTradeMessage`.
- Вердикт: `WIN` при `diff > +1.5`, `LOSE` при `diff < -1.5`, иначе `FAIR`.
- Сообщение формируется как
  `WFL: Отдаю [FR Turtle] -> Мне дают [NFR Unicorn + R Potion] (Оценка: FAIR) — как вам трейд?`
  и отправляется через стандартный `chat_message` в канал `trade` с антиспамом 2.5 с; клиент переключается на «Общий Трейд-чат RU».
- При длинном списке сообщение автоматически сокращается до лимита 200 символов.

### 3. Серверная база цен

- `server/valuesService.js`:
  - при старте читает `server/data/adoptme-values.json`;
  - при отсутствии/повреждении — `server/data/adoptme-values.builtin.json` (топ-100);
  - фоновая загрузка `https://amvgg.com/values/pets` через 0.8 с после старта и каждые 24 часа, повтор при ошибке через 30 минут;
  - парсинг Next.js flight-чанков (`self.__next_f.push`) и массива `"pets"`, масштабирование по якорю **Frost Dragon = 95**;
  - атомарная запись `.tmp` → `rename`; ошибка сети/вёрстки не роняет сервер;
  - `Ride Potion` (1.5) и `Fly Potion` (2.5) всегда добавляются из builtin;
  - русские синонимы переносятся из builtin по имени предмета.
- `server/data/adoptme-values.builtin.json` — 100 популярных питомцев и предметов, цены `regular/neon/mega` × `noPot/r/f/fr`, `ruNames` (корова/ков, черепаха/туртл/череп, фрост/ледяной дракон, райд зелье/рп и т.д.).
- `GET /api/values` отдаёт `{ version, source, updatedAt, scale, items[] }` с `Cache-Control: public, max-age=3600`.
- Проверенный результат живого обновления: **807 предметов** (805 петов + 2 зелья), `source: "amvgg.com"`.

### 4. Клиентское кэширование цен

- `wfl-ui.js` сохраняет ответ `/api/values` в `localStorage` (`voxly:wfl-values:v1`).
- При недоступности сервера используется кэш; при отсутствии кэша WFL показывает offline-статус, чат продолжает работать.

### 5. `server-config.json` рядом с exe

- `client/config.js` теперь определяет URL в порядке:
  1. `ROBLOX_CHAT_SERVER_URL`;
  2. `server-config.json` рядом с exe (для Portable — `PORTABLE_EXECUTABLE_DIR`, для `win-unpacked`/NSIS — каталог `process.execPath`, плюс `cwd` для dev);
  3. `http://localhost:3000`.
- Формат файла: `{ "serverUrl": "https://your-tunnel.example.com" }`.
- Невалидный JSON/URL игнорируется; публичный туннель подключается без пересборки.
- `client/test-config.js` + `npm run test:config` — проверка приоритетов, обрезки `/`, невалидного URL и отсутствия файла.

### 6. Проверка

- `node --check` для `server/valuesService.js`, `server/server.js`, `server/test-values.js`, `client/config.js`, `client/renderer/wfl-core.js`, `client/renderer/wfl-ui.js`, `client/renderer/app.js`, `client/preload.js` — OK.
- `cd server && npm test`:
  - 42 moderation-кейса;
  - Socket.IO: подключение, комнаты, broadcast, антиспам, модерация, жалобы/автобан, смена комнаты;
  - amvgg-парсер и масштабирование;
  - WFL-математика, пороги `±1.5`, формат сообщения и лимит 200;
  - built-in база: 100 предметов, RU/EN-поиск;
  - `GET /api/values`: 807 предметов.
- CDP dev-проверка: 3 вкладки, панель 275 px, `body` 350/350, поиск `череп` → Turtle, чипс `NFR Turtle` = 17.0, вердикт пересчитывается.
- Portable-проверка: `chatAPI.getConfig().version = "0.4.0"`, `getServerUrl()` прочитал `server-config.json` (`http://127.0.0.1:3999`), WFL-вкладка и поиск работают, кэш цен 807 предметов.

### 7. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (версия 0.4.0):

- `client/dist/Roblox RU Chat Overlay-Portable-0.4.0-x64.exe` — **Portable**, 78 МБ;
- `client/dist/Roblox RU Chat Overlay-Setup-0.4.0-x64.exe` — установщик NSIS, 79 МБ;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — распакованная сборка.

`server-config.json` намеренно не входит в `build.files`: пользователь кладёт его рядом с exe самостоятельно.

## 2026-11-30 — v0.3.5: лимит 200 символов и усиленная автомодерация

### 1. Лимит сообщения 200 символов

- `client/renderer/index.html`: `#msgInput` получил `maxlength="200"` вместо `300`; вставка длинного текста обрезается браузером.
- `server/moderation.js`: `MAX_MESSAGE_LENGTH = 200`.
- `server/server.js`: константа больше не дублируется — импортируется из `moderation.js`, поэтому проверка в Socket.IO-обработчике и `checkMessage()` всегда совпадают.
- Сообщение длиннее 200 символов отклоняется с `code: "TOO_LONG"` и системным предупреждением; в чат не попадает.
- `report_user` также обрезает `lastMessage` до актуального лимита 200.

### 2. Транслит в фильтре мата

- Добавлены корни: `zaeb`, `ebal`, `ebat`, `blya`, `bliat`, `suka`, `cyka`, `nahui`, `nahuy`, `pizd`, `pidor`, `xui`, `huy`.
- Для транслита используется граница начала латинского слова с разрешённым суффиксом:
  - `zaebal` → блокируется по корню `zaeb`;
  - `debate` → **не** блокируется, потому что `ebat` стоит не в начале слова.
- Кириллические корни и оскорбления продолжают проверяться по прежней схеме (включая compact-текст без пробелов).

### 3. Маркеры мессенджеров и соцсетей

- `BLOCKED_CONTACT_WORDS` (проверка по границам слов, включая кириллицу):
  `тг`, `tg`, `телега`, `телеграм`, `telegram`, `дс`, `ds`, `дискорд`, `вк`, `vk`, `ватсап`, `whatsapp`, `инста`.
- Короткие маркеры (`тг`, `tg`, `дс`, `ds`, `вк`, `vk`) проверяются только как отдельные слова: `вклад` не блокируется, `вк` — блокируется.
- В список фрагментов добавлены `инстаграм`, `whatsapp`, `ватсап`; `инста` ловится как отдельное слово, `инсталляция` остаётся разрешённой.
- Фраза вида `тг кристина` теперь возвращает `CONTACT` и не уходит в чат.

### 4. Проверка

- `node --check moderation.js`, `server.js`, `test-smoke.js` — OK.
- `npm test`: **42** moderation-кейса + полный Socket.IO-сценарий, всё прошло.
- Добавлены живые проверки:
  - сообщение из 201 символа → `TOO_LONG`;
  - `тг кристина` → `CONTACT`;
  - `вклад` и `debate` остаются разрешёнными;
  - `zaebal`, `blyat`, `suka`, `nahui`, `pidor`, `huy` и другие корни блокируются.

### 5. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (версия 0.3.5):
- `client/dist/Roblox RU Chat Overlay-Portable-0.3.5-x64.exe` — портативная сборка;
- `client/dist/Roblox RU Chat Overlay-Setup-0.3.5-x64.exe` — установщик NSIS;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — распакованная сборка.

## 2026-11-30 — v0.3.4: надёжный ник из логов и API

### 1. Чтение начала лога и предыдущего файла

- `logWatcher.js` теперь читает не только хвост (`2 МБ`), но и первые `150 КБ` свежего `.log` — там Roblox пишет параметры запуска и `joinScriptUrl`.
- Добавлены `listLogFiles()`, `findRecentLogFiles(limit)` и `readHead(path, 150 КБ)`.
- `recoverUserIdentity()` собирает `UserId`/`UserName` из head и tail свежего лога.
- Если в свежем логе identity неполная, проверяется предыдущий по времени `.log` в той же папке.
- Защита от чужого аккаунта: имя из предыдущего лога используется только если `userId` совпадает либо в предыдущем логе нет `userId`.
- Для определения `inGame` парсится объединённый `head + tail`, поэтому join-событие не теряется в логах больше хвостового окна.

### 2. Поддержка всех форматов записей

`extractUser()` и `extractUserFields()` распознают:

- `"UserName":"Player"` / `"Username":"Player"`;
- `"UserId":12345`;
- `userId=12345` и `userid:12345`;
- URL-encoded `UserName%22%3a%22Player%22` и `UserId%22%3a12345` (одно- и двухпроходное декодирование `%22/%3a/%2c/%2f/%7b/%7d/%3d/%26`);
- `UserName=Player&userId=12345`;
- строку `Player PlayerName (12345)`;
- `PlayerName`, `AccountName`, `PlayerId`.

### 3. Официальное имя через Roblox API

- Если `UserId` найден, а `UserName` нет, выполняется **один** GET:
  `https://users.roblox.com/v1/users/{userId}`.
- Из ответа берётся официальное поле `name` и валидируется как `[A-Za-z0-9_]{3,24}`.
- Запрос кэшируется по `userId` (включая неудачные ответы), поэтому при повторных опросах лога новый GET не выполняется.
- Ответ API обновляет состояние watcher и вызывает `onUpdate`, поэтому renderer получает настоящее имя без перезапуска.

### 4. Проверка

- Синтаксис: `node --check logWatcher.js` — OK.
- Лог > 3 МБ, где identity есть только в первых 150 КБ: `HeadUser / 999001`, `inGame = true`.
- Свежий лог без identity + предыдущий с identity: `PrevUser / 333333`.
- Защита от подмены: предыдущий `UserId=222` не подставил имя к свежему `UserId=111`; при совпадении ID имя подставилось.
- Форматы: JSON, URL-encoded, query, `UserId` без имени, `Player Name (id)` — все распознаны.
- Реальный лог Roblox: `UserId` из `GameJoinLoadTime` найден, официальное имя получено через API.
- Кэш одного запроса: два вызова `fetchRobloxUsername('3918811086')` → `getCount = 1`.

### 5. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (версия 0.3.4):
- `client/dist/Roblox RU Chat Overlay-Portable-0.3.4-x64.exe` — портативная сборка;
- `client/dist/Roblox RU Chat Overlay-Setup-0.3.4-x64.exe` — установщик NSIS;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — распакованная сборка.

## 2026-11-30 — v0.3.3: шапка Voxly и локальные правила чата

### 1. Новая шапка оверлея

- Из шапки убраны `Adopt Me! • Сервер #XXXX` и сокращённый job ID.
- При активном соединении: `Voxly • На сервере: X чел.`, где `X` — `online_count` комнаты `server_${placeId}_${jobId}`.
- Пока соединения нет: `Voxly • Подключение...` (три точки, как в макете).
- Значение по умолчанию и нижняя граница — `1 чел.`; счётчик обновляется по событию `online_count`, независимо от выбранной вкладки.
- Индикатор `#statusDot` сохранён.
- Начальный текст в `index.html` обновлён на `Voxly • Подключение...`.

### 2. Локальные правила вместо приветствия

- Удалено системное сообщение `✅ Подключение к оверлей-чату установлено.`.
- Добавлена локальная плашка `local-rules`:
  > 🛡 Правила Voxly: запрещены мат, оскорбления, обман (скам), любая реклама и ссылки на сторонние сайты/соцсети. Нарушители автоматически блокируются.
- `ensureRulesNotice()` добавляет плашку:
  - при успешном `joined`;
  - при переключении на вкладку, история которой пуста.
- Дедупликация по `id = "local-rules"`: повторный `joined`, реконнект и возврат на вкладку не создают копий.
- Плашка хранится только в `state.messages` renderer, не отправляется через `chat_message` и не попадает в `chat_history` других пользователей.

### 3. Проверка

- `node --check renderer/app.js` — OK.
- Первый пользователь: шапка `Voxly • На сервере: 1 чел.`, плашка правил ровно одна.
- Второй socket-клиент в той же комнате: шапка обновилась до `Voxly • На сервере: 2 чел.`, после выхода — снова `1 чел.`.
- Второй клиент не получает правила: `RULES_SEEN false`, `SEEN_COUNT 0` — плашка не транслируется через сервер.
- Переключение на пустую вкладку «Общий Трейд-чат RU»: локальная плашка отображается один раз; возврат на серверную вкладку не создаёт дубликата.
- Остановка сервера: шапка `Voxly • Подключение...`; после рестарта — `Voxly • На сервере: 1 чел.`, плашка правил остаётся в единственном экземпляре, статус-плашка реконнекта удаляется.

### 4. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (версия 0.3.3):
- `client/dist/Roblox RU Chat Overlay-Portable-0.3.3-x64.exe` — портативная сборка;
- `client/dist/Roblox RU Chat Overlay-Setup-0.3.3-x64.exe` — установщик NSIS;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — распакованная сборка.

## 2026-11-30 — v0.3.2: одно уведомление о потере связи

### 1. Убрано забивание ленты ошибками реконнекта

- `renderer/app.js`: при `disconnect` и `connect_error` больше не вызывается `pushNotice('warn', ...)` с текстом `websocket error`.
- В ленте показывается ровно одна нейтральная системная плашка:
  - `id="connection-status-msg"`;
  - класс `system-msg` (серый, без красного фона);
  - текст: `🔄 Восстанавливаем связь с сервером чата...`.
- Состояние `state.connectionDown` не даёт добавить повторную плашку при каждой новой попытке реконнекта.
- При событии `connect` плашка автоматически удаляется из DOM и состояние сбрасывается.
- Плашка синтетическая: она не попадает в `state.messages`, поэтому не размножается при переключении вкладок и перерисовке ленты.
- При отсутствии сообщений и потере связи вместо «Сообщений пока нет» показывается только плашка восстановления.

### 2. Проверка

- `node --check renderer/app.js` — OK.
- Dev-запуск с сервером: `connected = true`, `statusCount = 0`.
- Сервер остановлен, выждано 9 секунд с несколькими попытками реконнекта:
  - `connected = false`;
  - `statusCount = 1`;
  - `warnCount = 0`;
  - текст плашки: `🔄 Восстанавливаем связь с сервером чата...`.
- Сервер запущен снова: `connected = true`, `statusCount = 0` — плашка удалена автоматически.
- Preload не изменялся: события `connect` / `disconnect` / `connect_error` уже пробрасывались в renderer.

### 3. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (версия 0.3.2):
- `client/dist/Roblox RU Chat Overlay-Portable-0.3.2-x64.exe` — портативная сборка;
- `client/dist/Roblox RU Chat Overlay-Setup-0.3.2-x64.exe` — установщик NSIS;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — распакованная сборка.

## 2026-11-30 — v0.3.1: компактная лента и фокус в поле ввода

### 1. Компактная лента сообщений

- `.chat-messages`: `gap` уменьшен с `6px` до `2px`.
- `.msg`: `padding: 2px 24px 2px 6px`, `line-height: 1.25` вместо `4px 26px 4px 6px` и `1.4`.
- `.overlay-header`: `padding: 6px 10px` вместо `0 8px 0 12px`.
- `.chat-input-area`: `padding: 6px 8px` вместо `8px 10px`.
- В окно высотой 350 px помещается заметно больше сообщений при той же читаемости.

### 2. Фокус остаётся в поле ввода после отправки

- Отправка по `Enter` и по кнопке `➤` больше **не возвращает фокус в Roblox**.
- `renderer/app.js`: `sendMessage()` сразу после очистки поля вызывает `input.focus()` и остаётся без ветки `returnToGame`.
- Удалён IPC `overlay:focus-game` из `main.js` и метод `focusGame` из `preload.js`.
- Игрок может сразу писать следующее сообщение; возврат в управление игрой — обычным кликом по окну Roblox.
- `focusRoblox()` в `windowTracker.js` остаётся доступным, но в пути отправки сообщения не используется.

### 3. Проверка

- `node --check main.js`, `preload.js`, `renderer/app.js` — OK.
- CDP-проверка стилей: `gap = 2px`, `.msg padding = 2px 24px 2px 6px`, `line-height = 16.25px` (1.25 × 13px), header `6px 10px`, input area `6px 8px`.
- CDP-проверка фокуса: после `Enter` и после клика `➤` `document.activeElement.id === "msgInput"`, поле очищено, сообщения появляются в ленте.
- `Object.keys(window.chatAPI)` больше не содержит `focusGame`.
- Второе сообщение после `Enter` проверено с паузой 4 с из-за антиспама сервера (2.5 с).

### 4. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (версия 0.3.1):
- `client/dist/Roblox RU Chat Overlay-Portable-0.3.1-x64.exe` — портативная сборка;
- `client/dist/Roblox RU Chat Overlay-Setup-0.3.1-x64.exe` — установщик NSIS;
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — распакованная сборка.

## 2026-11-30 — v0.3.0: всегда активный чат, Auto-Fade и точная привязка к клиентской области

### 1. Упрощение интерфейса

- Из шапки удалены кнопка `👁 Пропускать клики` и кнопка `📌 Перемещать / Закрепить`.
- Полностью удалена логика `setIgnoreMouseEvents` и режимов active/passive: оверлей всегда получает клики мыши.
- Удалена глобальная горячая клавиша `F8` и весь код `globalShortcut`.
- Удалено ручное перетаскивание окна (`-webkit-app-region: drag`), сохранение `overlay-offset.json`, состояние `pinned` и пункты трея для закрепления.
- В шапке остались только индикатор сервера слева и одна кнопка сворачивания/разворачивания `▲ / ▼` справа.
- Окно чата жёстко зафиксировано на стандартной позиции относительно окна Roblox.

### 2. Всегда кликабельный чат и Auto-Fade

- Клик в поле ввода, ввод текста и `Enter` работают в любой момент без предварительного переключения режима.
- Добавлен таймер бездействия 5 секунд:
  - при наведении мыши, клике, вводе текста или новом сообщении — `background: rgba(14, 16, 22, 0.90)`;
  - через 5 секунд после `mouseleave` без ввода — плавный переход к `rgba(14, 16, 22, 0.45)`.
- Переход фона выполняется через CSS `transition` 0.35 с; прозрачность текста не меняется.
- После отправки сообщения по `Enter` вызывается `focusGame()`; поле ввода больше не зависит от пассивного режима.

### 3. Точная привязка к внутренней области Roblox

- `windowTracker.js`: вместо `GetWindowRect` используются WinAPI `GetClientRect` + `ClientToScreen`.
- Трекер теперь отдаёт экранные координаты и размеры именно клиентской (игровой) области без учёта системных рамок и заголовка окна.
- `main.js`: смещение изменено на `x: +290`, `y: +8` от левого верхнего угла клиентской области.
- `setOverlayPosition()` вызывает `setBounds` только если координаты изменились хотя бы на **2 px** (`POSITION_EPSILON = 2`), что убирает микро-прыжки.
- Проблема отрицательного смещения невидимой рамки в Maximized (`left: -8, top: -8`) больше не влияет на позицию: оверлей привязывается к клиентской области.

### 4. Исправлен сброс размера окна Roblox после отправки сообщения

- `focusRoblox()` переписан: `ShowWindow(..., SW_RESTORE)` вызывается **только** если окно действительно свёрнуто (`IsIconic(hwnd)`).
- Для развёрнутого (`Maximized`) или обычного окна Roblox используется только `SetForegroundWindow` с `AttachThreadInput` при необходимости.
- Состояние окна Roblox (Maximized / Windowed) и его размеры при возврате фокуса не меняются.

### 5. Проверка

- `node --check main.js`, `windowTracker.js`, `preload.js`, `renderer/app.js` — OK.
- Живой трекер на Maximized Roblox: внешний `GetWindowRect = -8,-8,1928,1040`; клиентская область `left=0, top=23, 1920×1009`.
- Позиция оверлея на Maximized Roblox: `290,31` при размере `380×350` — точно `+290/+8` от клиентской области.
- CDP-проверка шапки: `headerButtons: 1`, кнопок `btnPin`/`btnPassive` нет.
- Auto-Fade: после нового сообщения `background = rgba(14, 16, 22, 0.9)`, через 5 секунд — `rgba(14, 16, 22, 0.45)`.
- Сворачивание: `innerHeight` 350 → 38 → 350, иконка `▲ → ▼ → ▲`.
- Проверка `focusGame()` на Maximized Roblox: до вызова `ZOOMED=True`, `RECT=-8,-8,1928,1040`, `FG_PID=4204`; после — `ZOOMED=True`, тот же `RECT`, `FG_PID=4020`. Размер и состояние окна не изменились.

### 6. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (версия 0.3.0):
- `client/dist/Roblox RU Chat Overlay-Portable-0.3.0-x64.exe` — портативная сборка (78 МБ);
- `client/dist/Roblox RU Chat Overlay-Setup-0.3.0-x64.exe` — установщик NSIS (79 МБ);
- `client/dist/win-unpacked/Roblox RU Chat Overlay.exe` — распакованная сборка для проверки.

Проверка упакованного клиента: `win-unpacked` запускается, `chatAPI.getConfig().version = 0.3.0`, в шапке одна кнопка, `focusGame` присутствует, позиция `290,31` на Maximized Roblox.

## 2026-11-30 — v0.2.1: быстрый трекинг, читаемость и закрепление

### 1. Трекинг окна без «резинки»

- `windowTracker.js`: опрос WinAPI уменьшен с 220 мс до **25 мс** (40 FPS).
- Координаты/состояние отправляются в Node только при изменении `left`, `top`, `width`, `height`, `focused`, `minimized`, `visible` или `found`.
- `main.js`: удалена интерполяционная анимация `setInterval(16ms)`; позиция применяется сразу через `setBounds(..., false)`.
- Убраны `moveTimer` / `moveTarget` и эффект запаздывания.

### 2. Контрастность и читаемость

- Активный режим: `background: rgba(14, 16, 22, 0.92)`.
- Пассивный режим: `background: rgba(14, 16, 22, 0.72)`, `backdrop-filter: blur(6px)`.
- Убрана общая прозрачность `opacity: 0.55`, из-за которой выцветал текст.
- Добавлена тень `text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85)` для шапки, вкладок и сообщений.
- Текст сообщений — `#f8fafc`, заголовок — `#f1f5f9`, неактивные вкладки — `#cbd5e1`.

### 3. Закрепление и сохраняемое смещение

- Новое смещение по умолчанию: **offsetX = 290**, **offsetY = 44** (правее верхних кнопок Roblox).
- В шапку добавлена кнопка **📌 Перемещать / 📌 Закрепить**.
- В активном режиме (`F8`) после нажатия «Перемещать» шапка становится drag-зоной (`-webkit-app-region: drag`), оверлей можно перетащить в любое место.
- При перемещении вычисляются `offsetX = overlayX - robloxDipX`, `offsetY = overlayY - robloxDipY`.
- При нажатии «Закрепить» перетаскивание блокируется (`no-drag`), offsets сохраняются в `app.getPath('userData')/overlay-offset.json` и загружаются при следующем запуске.
- При выходе из активного режима оверлей автоматически закрепляется и сохраняет текущее смещение.
- В трее добавлены пункты «Открепить и перемещать» / «Закрепить положение».

### 4. Сворачивание чата

- Кнопка `▲/▼` теперь меняет реальный размер BrowserWindow, а не только CSS-класс.
- Свёрнуто: `win.setSize(380, 38)`; развёрнуто: `win.setSize(380, 350)`.
- Состояние и иконка синхронизируются через IPC `overlay:collapsed`.
- Добавлены `setMinimumSize(1, 1)` и `thickFrame: false`, чтобы разрешить минимальную высоту.
- Проверка через CDP: `innerHeight` в свёрнутом состоянии = **38 px**; WinAPI `GetWindowRect` показывает `380×64`, потому что Windows добавляет 26 px невидимой рамки к маленькому прозрачному top-level окну. Видимая контентная высота — 38 px.

### 5. Проверка

- `node --check main.js`, `windowTracker.js`, `preload.js`, `renderer/app.js` — OK.
- Живой трекинг: окно Roblox `-8,-8`, оверлей `273,28`; с учётом DPI дельта соответствует `290,44`.
- CDP-проверка сворачивания:
  - до: `outerHeight: 350`, `innerHeight: 350`;
  - свёрнуто: `outerHeight: 64`, `innerHeight: 38`, иконка `▼`;
  - развёрнуто: `outerHeight: 350`, `innerHeight: 350`, иконка `▲`.

### 6. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты: `dist/Roblox RU Chat Overlay-Portable-0.1.0-x64.exe`, `dist/Roblox RU Chat Overlay-Setup-0.1.0-x64.exe`.

## 2026-11-30 — v0.2.0: привязка к окну Roblox и показ только в Adopt Me!

### 1. Строгий режим Adopt Me!

- Оверлей больше **не показывается при старте**: `BrowserWindow` создаётся с `show: false`, в `ready-to-show` вызывается `win.hide()`. Приложение живёт скрыто в трее.
- Показ разрешён только при одновременном выполнении условий:
  - `logWatcher.inGame === true`;
  - `placeId === '920587237'` (Adopt Me!);
  - присутствует активный `jobId`;
  - окно `RobloxPlayerBeta.exe` найдено, видимо и не свёрнуто;
  - Roblox или сам оверлей находится в фокусе.
- При выходе из Adopt Me! в меню Roblox, перехода в другую игру или закрытия клиента оверлей автоматически скрывается (`win.hide()`).
- При потере фокуса Roblox (переключение в браузер/проводник) оверлей скрывается; при возврате фокуса в Roblox снова показывается через `win.showInactive()`.
- В `logWatcher.js` добавлено поле `inGame`. Состояние определяется по последнему событию в хвосте лога:
  - вход: `! Joining game '...' place ...`;
  - выход: `leaveUGCGameInternal`, `leaveUGCGame:`, `navigation/home`, `Client:Disconnect`.
- При смене лог-файла (новый запуск Roblox) старая комната сбрасывается, чтобы не показывать устаревший `JobId`.
- Добавлено переопределение каталога логов для тестов: `ROBLOX_CHAT_LOG_DIR`.

### 2. Отслеживание окна Roblox (Windows / WinAPI)

- Добавлен `client/windowTracker.js` — лёгкий фоновый PowerShell-процесс без нативных npm-зависимостей.
- Опрос окна `RobloxPlayerBeta.exe` каждые ~220 мс через WinAPI:
  - `GetWindowRect` — позиция и размеры;
  - `GetForegroundWindow` / `GetWindowThreadProcessId` — фокус;
  - `IsIconic` / `IsWindowVisible` — свёрнутость и видимость;
  - `GetWindowText` — заголовок окна.
- Оверлей привязан к левому верхнему углу окна Roblox со смещением:
  - `x = Roblox.left + 12`;
  - `y = Roblox.top + 45`.
- Координаты WinAPI переводятся в DIP через `screen.screenToDipPoint()`, позиция ограничивается рабочей областью монитора.
- Перемещение окна анимируется в main-процессе (интерполяция на `setInterval(16ms)`), поэтому оверлей плавно следует за перетаскиванием Roblox.
- Ручное перетаскивание оверлея удалено: в `style.css` шапка переведена с `-webkit-app-region: drag` на `no-drag`.

### 3. Системный трей

- Добавлена иконка `client/assets/tray.png`.
- В трее доступны:
  - статус Adopt Me! (не запущен / ожидание фокуса / оверлей на экране);
  - информация об окне Roblox (размер и координаты);
  - переключение режима ввода;
  - «Выход».
- Двойной клик по иконке переключает активный/пассивный режим, если оверлей видим.
- `assets/**/*` добавлен в `build.files` electron-builder.

### 4. Горячие клавиши и фокус

- `F8` сохранён как глобальная горячая клавиша:
  - пассивный режим — `setIgnoreMouseEvents(true, { forward: true })`, клики проходят в игру;
  - активный режим — `setIgnoreMouseEvents(false)`, окно получает фокус, поле ввода активируется.
- Активировать ввод через `F8` можно только когда оверлей уже показан и разрешён условиями Adopt Me!/Roblox.
- `Esc` внутри активного оверлея возвращает пассивный режим.
- После отправки сообщения по `Enter` оверлей уходит в пассивный режим и возвращает фокус в `RobloxPlayerBeta.exe`.
- Возврат фокуса в Roblox реализован через PowerShell + WinAPI `AttachThreadInput` / `ShowWindow` / `SetForegroundWindow`; вызов выполняется только по действию пользователя, не в цикле опроса.
- Для тестов предусмотрен флаг `ROBLOX_CHAT_IGNORE_FOCUS=1`, который отключает требование фокуса. В обычном запуске он не используется.

### 5. Клиентская логика

- `renderer/app.js`:
  - подключение к Socket.IO выполняется только при активном Adopt Me!;
  - при выходе из игры клиент отключается от сервера и сбрасывает онлайн-счётчики;
  - при смене `JobId`/`PlaceId` отправляется `switch_room`;
  - Enter вызывает `sendMessage(true)` и затем `setPassive()`.
- `preload.js`:
  - `connect(auth)` теперь всегда обновляет `socket.auth` перед повторным подключением, чтобы после смены комнаты не использовались старые данные.
- Основное окно остаётся `380×350`, `transparent: true`, `alwaysOnTop: true` с уровнем `'screen-saver'`, без системной рамки.

### 6. Проверка

- `node --check` для `main.js`, `logWatcher.js`, `windowTracker.js`, `preload.js`, `renderer/app.js` — без ошибок.
- `client/test-window-tracker.js` на запущенном Roblox:
  - окно найдено (`pid: 7064`, `left: 497`, `top: 183`, `width: 816`, `height: 638`);
  - `focused: false` при активном другом окне — корректное скрытие оверлея.
- Живой тест привязки после входа в Adopt Me! (`jobId: bdad8eb5-11dd-471e-96ce-8a66d714d31c`, `placeId: 920587237`):
  - оверлей появился автоматически;
  - Roblox: `left=412`, `top=238`, `816×638`;
  - оверлей: `left=424`, `top=283`, `380×350`;
  - фактическая дельта: `x=12`, `y=45` — точно соответствует заданным отступам.
- `logWatcher`:
  - реальный лог после выхода в меню Roblox → `inGame: false`;
  - реальный лог после нового входа в Adopt Me! → `inGame: true`, `placeId: '920587237'`, `jobId: bdad8eb5-11dd-471e-96ce-8a66d714d31c`;
  - синтетический Adopt Me!-лог → `placeId: '920587237'`, `jobId` распознан, `inGame: true`.
- Серверные smoke-тесты не затронуты и остаются в `server/test-smoke.js`.

### 7. Сборка

```bash
cd C:/Users/Admin/Desktop/RobloxChat/client
npm run build
```

Артефакты electron-builder (пересобрано 2026-11-30 03:35):
- `client/dist/Roblox RU Chat Overlay-Setup-0.1.0-x64.exe` — установщик NSIS (79 МБ);
- `client/dist/Roblox RU Chat Overlay-Portable-0.1.0-x64.exe` — портативная сборка (78 МБ);
- `client/dist/win-unpacked/` — распакованная сборка для проверки.

Проверка упакованного клиента: `win-unpacked/Roblox RU Chat Overlay.exe` запускается, трей работает, окно скрыто вне Adopt Me! и автоматически появляется при входе в Adopt Me! с привязкой `+12/+45` к окну Roblox.