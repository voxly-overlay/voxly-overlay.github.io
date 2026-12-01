import json, os, urllib.request, urllib.error

TOKEN = os.environ["DISCORD_BOT_TOKEN"]
API = "https://discord.com/api/v10"
CH_INFO, CH_VIP = "1577295706975244369", "1577295710317973646"
MSG_INFO, MSG_VIP = "1577296516039581747", "1577296520149999647"
SITE = "https://voxly-overlay.github.io/"


def call(method, path, payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(API + path, data=data, method=method,
                                 headers={"Authorization": "Bot " + TOKEN,
                                          "Content-Type": "application/json",
                                          "User-Agent": "VoxlyBot/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            body = r.read().decode()
            return r.status, (json.loads(body) if body else {})
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:600]


INFO = f"""**🎮 Voxly Overlay — чат и торговля в Adopt Me**

**Официальный сайт (только оттуда скачивайте):** {SITE}

**Возможности:**
• **Чат по серверу** — видите и пишете в чат игроков текущего сервера, без спама и посторонних.
• **Общий трейд-чат** — единый канал для обмена и поиска петов между всеми пользователями оверлея.
• **WFL-калькулятор на 946 предметов** — полная база цен Adopt Me, Win / Fair / Lose по составу трейда, русский поиск (`череп`, `кристал эгг`, `райд зелье`).
• **Авто-обновление** — клиент сам проверяет новую версию и предлагает установить её в один клик.

**Как запустить:**
1. Откройте официальный сайт {SITE} и скачайте `Voxly-Portable-x64.exe`.
2. Положите файл в отдельную папку — она переносится целиком, вместе с настройками.
3. Запустите файл. Windows покажет **SmartScreen** («Windows защитила ваш компьютер»): нажмите **«Подробнее» → «Выполнить в любом случае»**. Это стандартное предупреждение для новых программ без платной подписи — наш файл безопасен.
4. Подтвердите запрос **прав администратора** — без них оверлей не рисуется поверх игры.
5. Зайдите в Adopt Me: иконка появится в системном трее, а оверлей всплывёт над игрой.
6. Окно закрывается только через трей (правый клик → **«Выход»**).

**Обновления** ставятся сами: баннер «Доступно обновление» → «Обновить», заново скачивать ничего не нужно.

Проблемы — в #баги-и-отзывы, вопросы по установке — в #помощь."""

VIP = f"""**⭐ Статус TRADER (VIP)**

Официальный сайт: {SITE}

**Что входит:**
• Золотой ник и тег **TRADER** в чате — вас видно, вам доверяют.
• Авто-сканер трейдов (**Beta**): оверлей распознаёт предметы в открытом окне трейда, сам заполняет WFL-калькулятор и считает ценность сделки.
• Полная база из **946 предметов** и приоритет в общем трейд-чате.
• Привязка ключа к вашему ПК — статус сохраняется после перезапуска и переустановки.

**Как получить ключ активации:**
1. Зайдите в наш Discord → раздел с VIP: https://discord.com/invite/CzxHVRduwF
2. Получите ключ формата `VOXLY-XXXX-XXXX-XXXX`.
3. Откройте оверлей → кнопка **VIP** в шапке.
4. Вставьте ключ `VOXLY-XXXX-XXXX-XXXX` → **«Активировать»**.
5. Ключ привязывается к этому ПК при первой активации, срок подписки начинается с неё.

Подробнее о статусе и что в него входит — на официальном сайте {SITE}

**Не пришёл ключ?** Напишите в #помощь — выдадим вручную.

Сканер трейдов пока в Beta: возможны неточности на похожих петах. Баг-репорты — в #баги-и-отзывы."""

for label, ch, mid, text in (("#инфо-и-скачать", CH_INFO, MSG_INFO, INFO),
                              ("#vip-trader", CH_VIP, MSG_VIP, VIP)):
    st, res = call("PATCH", f"/channels/{ch}/messages/{mid}", {"content": text})
    print(f"PATCH {label} -> {st}")

# верификация: перечитать сообщения
for label, ch, mid in (("#инфо-и-скачать", CH_INFO, MSG_INFO), ("#vip-trader", CH_VIP, MSG_VIP)):
    st, m = call("GET", f"/channels/{ch}/messages/{mid}")
    if st != 200:
        print(f"VERIFY {label} FAILED {st} {m}")
        continue
    c = m["content"]
    print(f"VERIFY {label}: http={st} len={len(c)} "
          f"saw_site={SITE in c} saw_946={'946' in c} "
          f"saw_voxly_key={'VOXLY-' in c} edited={m.get('edited_timestamp')}")
