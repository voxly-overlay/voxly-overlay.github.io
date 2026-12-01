# Roblox RU Chat Overlay — MVP

Клиент-серверный оверлей-чат для Roblox: Electron-окно поверх игры + Node.js/Socket.IO сервер с автомодерацией и системой жалоб.

## Структура

```
RobloxChat/
├── server/                 # Express + Socket.IO, состояние в памяти
│   ├── server.js           # точки входа, комнаты, модерация, жалобы, Telegram
│   ├── moderation.js       # фильтры ссылок/контактов/мата/скама
│   ├── telegram.js         # уведомления админу
│   └── test-smoke.js       # smoke-тест сервера
└── client/                 # Electron-оверлей
    ├── main.js             # окно 380×350, фиксированная привязка к Roblox
    ├── preload.js          # безопасный мост (contextIsolation)
    ├── logWatcher.js       # парсер %LOCALAPPDATA%\Roblox\logs (каждые 3 сек)
    ├── config.js           # адрес сервера
    └── renderer/           # index.html + style.css + app.js
```

## Быстрый запуск

### 1. Сервер

Самый простой способ на Windows — двойной клик по `start-server.bat` в корне проекта: файл сам перейдёт в `server`, при необходимости выполнит `npm install` и будет перезапускать сервер при падении.

Вручную:

```bash
cd server
npm install
npm start
```

Сервер поднимется на `http://localhost:3000`. Проверка: `http://localhost:3000/health`.

Для доступа из интернета выставьте его за туннель (Cloudflare Tunnel / ngrok / VPS reverse-proxy) и укажите публичный адрес в `client/config.js`.

### 2. Клиент

```bash
cd client
npm install
npm start
```

Или собрать установщик:

```bash
cd client
npm run build
```

## Управление оверлеем

- Оверлей всегда кликабелен: кликните в поле ввода, напишите сообщение и нажмите **Enter**.
- Через **5 секунд** бездействия фон плавно становится полупрозрачным (`rgba(14,16,22,0.45)`), а при наведении, клике, вводе или новом сообщении — плотным (`rgba(14,16,22,0.90)`).
- **Enter** оставляет фокус в поле ввода — можно сразу писать следующее сообщение; возврат в управление игрой — обычным кликом по окну Roblox.
- Кнопка **▲/▼** сворачивает и разворачивает чат.

## Настройки

- **Адрес сервера:** `client/config.js` → `SERVER_URL` (или env `ROBLOX_CHAT_SERVER_URL`).
- **Telegram:** в самом верху `server/server.js` заполнить `TELEGRAM_BOT_TOKEN` и `TELEGRAM_CHAT_ID`. Если пусто — уведомления пишутся в консоль сервера.
- **Логи Roblox:** клиент ищет самый свежий `.log` в `%LOCALAPPDATA%\Roblox\logs`, читая первые 150 КБ (параметры запуска и `joinScriptUrl`) и хвост файла. Если `UserId`/`UserName` там нет — проверяется предыдущий по времени `.log`. Если найден только `UserId`, выполняется один GET к официальному API Roblox (`users.roblox.com/v1/users/{id}`) за полем `name`. Если Roblox не запущен — тестовые данные `Guest_RU / 920587237 / local-test-server`.

## Что реализовано

Сервер:
- комнаты `server_${placeId}_${jobId}` и `game_${placeId}`;
- онлайн-счётчик по игровому серверу;
- жёсткая автомодерация до рассылки: ссылки, домены, соцсети, `@`, обходы через пробелы (`t . m e`), мат, оскорбления, скам;
- антиспам 1 сообщение / 2.5 сек и запрет повторов подряд;
- жалобы: 3 жалобы от разных пользователей за 15 минут → мут 60 минут;
- Telegram-уведомления о каждой жалобе и автобане;
- память последних 100 сообщений на комнату (для истории новым подключениям).

Клиент:
- окно 380×350 в левом верхнем углу, `frame: false`, `transparent: true`, `alwaysOnTop: 'screen-saver'`;
- click-through по умолчанию, F8/Esc, drag за шапку;
- парсер логов Roblox с автосменой комнаты при смене JobId;
- безопасная связка `contextIsolation: true` + `preload.js`;
- UI из шаблона `skeenmainchat.html`, разнесённый на `index.html` / `style.css` / `app.js`.

## Тесты

```bash
cd server
npm install
npm test
```

Smoke-тест проверяет модерацию, подключение/комнаты, rate limit, дубликаты, жалобы и автобан.
