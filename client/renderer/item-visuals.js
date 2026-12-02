(function(){
  // 0.9.9: глобальный корень нужен ВЕТКЕ ЭКСПОРТА (не внутри фабрики):
  // в браузере/Electron по file:// модулей нет, отдаём API в window.
  var globalRoot = typeof self !== 'undefined' ? self : globalThis;
// ============================================================================
// VoxlyItemVisuals (0.9.4): общий рендер «как в Adopt Me!» для сообщений чата
// и списков WFL. Никакого innerHTML на пользовательский ввод — только
// createElement/textContent, поэтому XSS невозможен по построению.
//
//   1. Модификаторы перед названием пета (MFR, MR, MF, M, NFR, NR, NF, N,
//      FR, F, R) по границам слов превращаются в компактные цветные кружки:
//      M — фиолетовый, N — зелёный, F — голубой, R — розово-малиновый.
//   2. Если у предмета/пета есть иконка — перед названием выводится мини-иконка.
//
// Источник иконок тот же, что у VIP-сканера трейдов:
//     amvgg.com/items/<Name>.webp  (server/iconIndexService.js::iconUrlForName)
//     + серверные заглушки зелий /api/item-icons/ride-potion.webp|fly-potion.webp
//       (amvgg не публикует картинок для зелий).
// ============================================================================
function buildVisuals(overrides) {
  'use strict';
  const root = (overrides && overrides.root) || (typeof self !== 'undefined' ? self : globalThis);
  const docRoot = (overrides && overrides.document) || root.document;
  const fetchRoot = (overrides && Object.prototype.hasOwnProperty.call(overrides, 'fetch'))
    ? overrides.fetch
    : root.fetch;
  const urlRoot = (overrides && Object.prototype.hasOwnProperty.call(overrides, 'url'))
    ? overrides.url
    : (root.URL || (typeof URL !== 'undefined' ? URL : null));
  const AMVGG_ICON_BASE = 'https://amvgg.com/items/';
  // 0.9.6: единственная точка, где рисуются иконки предметов — серверные
  // копии через /api/amvgg-icons/ (CSP: img-src 'self' data:). Прямой
  // https://amvgg.com/items/<Name>.webp остаётся запасным вариантом.
  const AMVGG_PROXY_BASE = '/api/amvgg-icons/';
  // Старый фолбэк зелий (0.9.4) оставлен как третий шаг цепочки.
  const POTION_ICON_BASE = '/api/item-icons/';
  const MAX_ICON_NAME = 80;
  const MAX_LOOKAHEAD = 5; // «Super Age-Up Potion» = 3 слова, 5 — с запасом

  // Официальные имена -> имя серверной заглушки (без .webp).
  const POTION_FALLBACKS = new Map([
    ['fly-a-pet potion', 'fly-potion'],
    ['ride-a-pet potion', 'ride-potion']
  ]);

  const KINDS_BY_TOKEN = new Map([
    ['M', ['mega']],
    ['N', ['neon']],
    ['F', ['fly']],
    ['R', ['ride']],
    ['MF', ['mega', 'fly']],
    ['MR', ['mega', 'ride']],
    ['MFR', ['mega', 'fly', 'ride']],
    ['NF', ['neon', 'fly']],
    ['NR', ['neon', 'ride']],
    ['NFR', ['neon', 'fly', 'ride']],
    ['FR', ['fly', 'ride']]
  ]);
  const LETTER_BY_KIND = { mega: 'M', neon: 'N', fly: 'F', ride: 'R' };

  let index = new Map(); // lower-name -> item

  // 0.9.7: реnдерер живёт на file:// (main.js делает loadFile), поэтому
  // относительный «/api/...» превращается в file:///C:/api/... и падает с
  // ERR_FILE_NOT_FOUND. Базовый адрес сервера берём здесь и обновляем его
  // через setServerBase() — так URL иконки ВСЕГДА абсолютный http(s).
  let serverBaseCache = null;

  function normalizeBase(url) {
    const text = String(url == null ? '' : url).trim();
    if (!text) return '';
    if (!/^https?:\/\//i.test(text)) return '';
    return text.replace(/\/+$/, '');
  }

  function serverBase() {
    if (serverBaseCache) return serverBaseCache;
    try {
      if (root.chatAPI && typeof root.chatAPI.getServerUrl === 'function') {
        const url = normalizeBase(root.chatAPI.getServerUrl());
        if (url) {
          serverBaseCache = url;
          return url;
        }
      }
    } catch (err) {
      // Без chatAPI (тесты, браузер) — только amvgg.
    }
    return '';
  }

  function shortName(name) {
    if (root.WFL && typeof root.WFL.shortPotionName === 'function') {
      return root.WFL.shortPotionName(name);
    }
    return String(name == null ? '' : name);
  }

  /**
   * getItemIconUrl(item) -> string | null — ЕДИНСТВЕННЫЙ источник URL иконки
   * предмета для всех трёх мест (0.9.6+):
   *   1. пикер поиска WFL, 2. строки «Я отдаю» / «Мне дают», 3. чат.
   * 0.9.7: ВСЕГДА абсолютный http(s)-URL — страница грузится через
   * loadFile(), т.е. origin = file://, и относительный путь ломается.
   */
  function getItemIconUrl(item, options) {
    const icon = iconFor(item, options);
    return icon ? icon.url : null;
  }

  /**
   * setServerBase(url) — обновить базовый адрес сервера (например, после
   * getConfig() или переподключения). Пустое/невалидное значение сбрасывает
   * кэш, и следующий вызов снова спросит chatAPI.getServerUrl().
   */
  function setServerBase(url) {
    serverBaseCache = normalizeBase(url) || null;
    return serverBaseCache;
  }

  /**
   * iconFor(item) -> { url, fallback, fallback2, primary } | null
   *   url       — картинка предмета (серверная копия amvgg через /api/amvgg-icons/);
   *   fallback  — прямой amvgg-URL: работает, даже если сервер старее клиента (0.9.6);
   *   fallback2 — серверная заглушка зелий (только Fly/Ride Potion), иначе null;
   *   primary   — имя предмета, по которому строится url.
   * Порядок 0.9.6 проверен на живом скрине v0.9.5: прямой hotlink картинок
   * amvgg не рисовался в окне оверлея, хотя CSP его разрешает, поэтому
   * основной путь — своя копия, а hotlink лишь вторая попытка.
   */
  function iconFor(item, options) {
    if (!item || !item.name) return null;
    const name = String(item.name).trim();
    if (!name || name.length > MAX_ICON_NAME) return null;
    const path = `${encodeURIComponent(name)}.webp`;
    // 0.9.7: абсолютный URL обязателен — страница на file://, относительный
    // «/api/...» резолвился в file:///C:/api/... (ERR_FILE_NOT_FOUND).
    const base = (options && typeof options.serverBase === 'string')
      ? normalizeBase(options.serverBase)
      : serverBase();
    const url = base ? `${base}${AMVGG_PROXY_BASE}${path}` : `${AMVGG_ICON_BASE}${path}`;
    // 0.9.7: без базы сервера url уже равен прямому amvgg — второй шаг не нужен,
    // иначе onerror тратит попытку на тот же самый URL.
    const direct = url === `${AMVGG_ICON_BASE}${path}` ? null : `${AMVGG_ICON_BASE}${path}`;
    const potion = POTION_FALLBACKS.get(name.toLowerCase());
    const fallback2 = potion && base ? `${base}${POTION_ICON_BASE}${potion}.webp` : null;
    return { url, fallback: direct, fallback2, primary: name.toLowerCase() };
  }

  // 「MFR」 -> [{letter:'M',kind:'mega'},{letter:'F',kind:'fly'},{letter:'R',kind:'ride'}]; иначе null.
  function splitTag(token) {
    const text = String(token || '').toUpperCase();
    const kinds = KINDS_BY_TOKEN.get(text);
    if (!kinds) return null;
    return kinds.map((kind) => ({ letter: LETTER_BY_KIND[kind], kind }));
  }

  // Текст бейджа: MFR -> ['M','F','R'], MR -> ['M','R'] (как в Adopt Me).
  function badgeLetters(token) {
    const parts = splitTag(token);
    return parts ? parts.map((part) => part.letter) : [];
  }

  function cssClass(className) {
    return String(className || '').trim().replace(/\s+/g, '-').toLowerCase();
  }

  const BADGE_TITLES = { mega: 'Mega', neon: 'Neon', fly: 'Fly', ride: 'Ride' };

  function badge(token) {
    const parts = splitTag(token);
    if (!parts) return null;
    const doc = docRoot;
    const wrap = doc.createElement('span');
    wrap.className = 'vx-tag';
    wrap.title = parts.map((part) => BADGE_TITLES[part.kind]).join(' · ');
    for (const part of parts) {
      const node = doc.createElement('span');
      node.className = `vx-badge vx-${part.kind}`;
      node.textContent = part.letter;
      wrap.appendChild(node);
    }
    return wrap;
  }

  // ==========================================================================
  // 0.9.9: загрузка иконок через fetch + blob:, а не прямым src у <img>.
  //
  // Почему: живой клиент ходит на сервер через публичный туннель Tuna.am
  // (https://<id>.a.2na.am). Tuna отвечает на запрос с браузерными заголовками
  // (Accept: image/avif,image/webp,..., User-Agent Chrome) страницей-заглушкой
  // «Требуется подтверждение» с Content-Type: text/html — проверено curl'ом:
  //   без заголовка tuna-skip-browser-warning -> 200 text/html 4112 B (HTML)
  //   с заголовком                             -> 200 image/webp    4276 B
  // <img> не умеет отправлять свои заголовки, поэтому картинка падала в
  // onerror и скрывалась. Теперь иконка скачивается через fetch() с заголовком
  // tuna-skip-browser-warning: 1, проверяется, что это НЕ HTML, и результат
  // отдаётся <img> как blob:-URL (CSP img-src ... blob:). Загрузки кешируются
  // по имени предмета: 944 предмета = 944 запроса на весь сеанс.
  // ==========================================================================
  const TUNA_SKIP_HEADER = 'tuna-skip-browser-warning';
  const ICON_FETCH_TIMEOUT_MS = 12000;
  // key (имя предмета в нижнем регистре) -> { promise, objectUrl }
  const blobCache = new Map();
  let objectUrlApi = null;

  function urlToObjectApi() {
    if (objectUrlApi) return objectUrlApi;
    if (urlRoot && typeof urlRoot.createObjectURL === 'function' &&
        typeof urlRoot.revokeObjectURL === 'function') {
      objectUrlApi = urlRoot;
    }
    return objectUrlApi;
  }

  // HTML-заглушка Tuna / любой ошибочный ответ вместо картинки.
  function looksLikeHtml(buffer) {
    const head = String(buffer || '').slice(0, 300).toLowerCase();
    return /\u0000/.test(head) === false && /^\s*(<!doctype|<html|<head|<body|<meta|<title)/.test(head);
  }

  // Отпечаток содержимого: RIFF....WEBP (WebP) или \x89PNG / GIF8 / \xFF\xD8 (JPEG).
  function looksLikeImage(buffer) {
    const text = String(buffer || '');
    if (text.length < 4) return false;
    if (text.slice(0, 4) === 'RIFF' && text.slice(8, 12) === 'WEBP') return true;
    if (text.slice(1, 4) === 'PNG') return true;
    if (text.slice(0, 3) === 'GIF') return true;
    if (text.charCodeAt(0) === 0xff && text.charCodeAt(1) === 0xd8) return true;
    return false;
  }

  /**
   * readBlobHead(blob) -> Promise<string> — первые байты тела в latin1.
   * Через arrayBuffer(), если он есть (настоящий Blob в Electron), иначе через
   * text()/__raw у blob-подобных объектов в тестах.
   */
  function readBlobHead(blob) {
    const LIMIT = 4096;
    if (blob && typeof blob.arrayBuffer === 'function') {
      return Promise.resolve(blob.arrayBuffer()).then((bytes) => {
        const view = new Uint8Array(bytes).subarray(0, LIMIT);
        let out = '';
        for (let i = 0; i < view.length; i += 1) out += String.fromCharCode(view[i]);
        return out;
      }, () => '');
    }
    if (blob && typeof blob.__raw === 'string') return Promise.resolve(blob.__raw.slice(0, LIMIT));
    if (blob && typeof blob.text === 'function') {
      return Promise.resolve(blob.text()).then((text) => String(text).slice(0, LIMIT), () => '');
    }
    return Promise.resolve('');
  }

  function fetchIconBlob(url) {
    const fetchImpl = fetchRoot;
    if (typeof fetchImpl !== 'function') return Promise.reject(new Error('fetch unavailable'));
    const controller = (typeof root.AbortController === 'function') ? new root.AbortController() : null;
    const timer = controller && typeof root.setTimeout === 'function'
      ? root.setTimeout(() => { try { controller.abort(); } catch (err) { /* ignore */ } }, ICON_FETCH_TIMEOUT_MS)
      : null;
    const options = { cache: 'force-cache', headers: { [TUNA_SKIP_HEADER]: '1' } };
    if (controller) options.signal = controller.signal;
    return Promise.resolve(fetchImpl(url, options))
      .then((response) => {
        if (!response || !response.ok) throw new Error(`HTTP ${response && response.status}`);
        const type = String(response.headers && response.headers.get ? response.headers.get('content-type') : '').toLowerCase();
        if (type.includes('text/html')) throw new Error('tuna interstitial');
        if (typeof response.blob === 'function') return response.blob();
        if (typeof response.arrayBuffer === 'function') {
          return response.arrayBuffer().then((bytes) => new Blob([bytes]));
        }
        throw new Error('no body reader');
      })
      .then((blob) => {
        if (!blob) throw new Error('empty icon');
        // 0.9.9: size есть не у любого blob-подобного объекта (моки, старые
        // провайдеры) — жёстко требуем его только когда он числовой.
        if (typeof blob.size === 'number' && blob.size <= 0) throw new Error('empty icon');
        // ВАЖНО: картинку проверяем ДО создания blob:-URL и читаем настоящие
        // байты (latin1), а не String(blob) — иначе проверка видит "[object Blob]".
        return readBlobHead(blob).then((head) => {
          if (looksLikeHtml(head) || !looksLikeImage(head)) throw new Error('not an image');
          const objectApi = urlToObjectApi();
          if (!objectApi) throw new Error('no createObjectURL');
          return objectApi.createObjectURL(blob);
        });
      })
      .then((objectUrl) => objectUrl)
      .finally(() => {
        if (timer && typeof root.clearTimeout === 'function') root.clearTimeout(timer);
      });
  }

  /**
   * loadIconObjectUrl(url) -> Promise<string> — blob:-URL иконки.
   * Одинаковые URL переиспользуют уже скачанный blob (дедупликация по url).
   */
  function loadIconObjectUrl(url) {
    const key = String(url || '');
    if (!key) return Promise.reject(new Error('no url'));
    const cached = blobCache.get(key);
    if (cached) {
      // 0.9.9: неудачная попытка (обрыв до готовности) не должна «залипнуть»:
      // пока загрузка жива — делимся ею, после провала — сразу новая попытка.
      if (cached.failed) {
        blobCache.delete(key);
      } else {
        return cached.promise;
      }
    }
    const entry = { promise: null, objectUrl: null, failed: false };
    const promise = fetchIconBlob(key);
    entry.promise = promise;
    // Неудачную загрузку помечаем failed: следующий рендер попробует снова,
    // но ПОКА промис жив — все ждущие получают тот же результат.
    promise.then((objectUrl) => {
      entry.objectUrl = objectUrl;
    }, () => {
      entry.failed = true;
      if (blobCache.get(key) === entry) blobCache.delete(key);
    });
    blobCache.set(key, entry);
    return promise;
  }

  function resetIconCache() {
    const objectApi = urlToObjectApi();
    for (const entry of blobCache.values()) {
      if (objectApi && entry.objectUrl) {
        try { objectApi.revokeObjectURL(entry.objectUrl); } catch (err) { /* ignore */ }
      }
    }
    blobCache.clear();
    // 0.9.9: кеш API сбрасываем вместе с кешем картинок — тесты и смена
    // окружения (root переопределён) не должны держать старый URL API.
    objectUrlApi = null;
  }

  // 0.9.9: одна цепочка фолбэков для img в чате, WFL-пикере и строках сторон:
  // fetch(url) -> blob: -> <img>; при неудаче следующий URL цепочки; в конце —
  // скрыть. Прямой src — только если fetch недоступен (unit-стабы без fetch).
  function applyIconToImg(img, icon) {
    if (!img || !icon) return img;
    const chain = [icon.url, icon.fallback, icon.fallback2].filter(Boolean);
    if (!chain.length) return img;
    let step = 0;
    // 0.9.9: до первого присвоения src элемент «пустой», и браузер может
    // выстрелить onerror по старому src — такой сигнал игнорируем, иначе
    // гонка с предыдущим рендером хоронила живую иконку.
    let assigned = false;
    const fetchImpl = fetchRoot;

    function hide() {
      img.onerror = null;
      img.style.display = 'none';
      img.__iconHidden = true;
    }

    function assign(src, originalUrl) {
      assigned = true;
      img.__iconHidden = false;
      img.src = src;
      if (originalUrl && typeof img.setAttribute === 'function') {
        img.setAttribute('data-icon-url', originalUrl);
      }
    }

    function tryStep(index) {
      if (index >= chain.length) {
        hide();
        return;
      }
      step = index;
      if (typeof fetchImpl !== 'function') {
        assign(chain[index], chain[index]);
        return;
      }
      loadIconObjectUrl(chain[index]).then((objectUrl) => {
        assign(objectUrl, chain[index]);
      }, () => {
        tryStep(index + 1);
      });
    }

    img.onerror = function onIconError() {
      // Уже сдались — повторно прятать/шагать нечего.
      if (img.__iconHidden) return;
      if (typeof fetchImpl === 'function') {
        // 0.9.9: элемент ещё без src (гонка с прошлым рендером) — старый
        // onerror игнорируем, идущая загрузка сама всё назначит.
        if (!assigned) return;
        // blob: должен был уже быть картинкой; страхуемся следующим шагом.
        assigned = false;
        tryStep(step + 1);
        return;
      }
      if (step < chain.length - 1) {
        tryStep(step + 1);
        return;
      }
      hide();
    };
    tryStep(0);
    return img;
  }

  function iconImg(icon) {
    if (!icon) return null;
    const doc = docRoot;
    const img = doc.createElement('img');
    img.className = 'vx-item-icon';
    img.alt = '';
    img.draggable = false;
    // 0.9.8: БЕЗ loading="lazy". Окно оверлея скрыто/вне экрана (file://-страница
    // в Electron), и ленивая загрузка для картинок в ленте чата просто не
    // запускается — иконки в WFL (там атрибута нет) видны, а в чате нет.
    // Только loading="eager" + decoding="async", чтобы картинка грузилась сразу.
    img.loading = 'eager';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    applyIconToImg(img, icon);
    return img;
  }

  function setIndex(map) {
    if (map instanceof Map) index = map;
  }

  // 0.9.5: «Crystal Egg ×18» -> «crystal egg»: бейдж количества не должен
  // мешать поиску иконки. Заодно схлопываем лишние пробелы.
  function normalizeKey(text) {
    return String(text == null ? '' : text)
      .toLowerCase()
      .replace(/[×x]\s*\d+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // 0.9.5: иконка по нормализованному имени (без регистра и «×N»). Если точного
  // ключа в карте нет, отбрасываем хвостовые слова по одному — так «Crystal Egg
  // ×18» и «Fly Potion» всё равно находят иконку канона.
  function iconForName(name, lookup) {
    const map = lookup instanceof Map ? lookup : index;
    const key = normalizeKey(name);
    if (!key) return null;
    for (let take = Math.min(MAX_LOOKAHEAD, key.split(' ').length); take >= 1; take -= 1) {
      const candidate = map.get(key.split(' ').slice(0, take).join(' '));
      if (candidate) return iconFor(candidate);
    }
    return null;
  }

  // Пробные склейки 1..5 слов из массива слов, начиная с позиции pos.
  // Возвращает { item, name, words } для самого длинного известного предмета.
  function matchItem(words, pos, lookup) {
    const map = lookup instanceof Map ? lookup : index;
    if (!map.size) return null;
    const limit = Math.min(MAX_LOOKAHEAD, words.length - pos);
    for (let take = limit; take >= 1; take -= 1) {
      const candidate = words.slice(pos, pos + take).join(' ');
      const key = candidate.toLowerCase();
      if (map.has(key)) return { item: map.get(key), name: candidate, words: take };
    }
    return null;
  }

  /** appendSegmented(target, text, options)
   *   o.lookup — Map(lower-name -> item) для этой отрисовки (по умолчанию index);
   *   o.icons  — false: не рисовать иконки;
   *   o.badges — false: не рисовать кружки.
   * Известные теги заменяются бейджами, известные предметы — иконка + текст;
   * всё остальное идёт как обычный текст (textContent, XSS невозможен).
   * 0.9.5: слова берём напрямую по индексу сырых токенов — раньше wordPos и
   * индекс в raw расходились, и предмет после «через один» не находился.
   */
  function appendSegmented(target, text, options) {
    const opts = options || {};
    const doc = docRoot;
    const source = String(text == null ? '' : text);
    if (!source) return target;

    const lookup = opts.lookup instanceof Map ? opts.lookup : index;
    let cursor = 0;

    const raw = source.split(/(\s+)/);
    // Плоский список слов + карта «позиция слова -> индекс в raw».
    const positions = [];
    raw.forEach((piece, i) => {
      if (piece && !/^\s+$/.test(piece)) positions.push(i);
    });
    let wordPos = 0;

    function wordsFrom(wordIndex) {
      const out = [];
      for (let w = wordIndex; w < positions.length && out.length < MAX_LOOKAHEAD; w += 1) {
        out.push(raw[positions[w]]);
      }
      return out;
    }

    // 0.9.9: [MFR] Giraffe → бейджи переносятся ПОСЛЕ названия предмета
    // (иконка → название → [M][F][R]). Возвращает найденные ведущие бейджи.
    function detachLeadingTags(fromWordPos) {
      const tags = [];
      let w = fromWordPos;
      while (w < positions.length) {
        const token = raw[positions[w]];
        if (!/^[A-Za-z]{1,3}$/.test(token)) break;
        const node = badge(token);
        if (!node) break;
        tags.push(node);
        w += 1;
      }
      return { tags, words: w - fromWordPos };
    }

    while (cursor < raw.length) {
      const token = raw[cursor];
      if (!token) {
        cursor += 1;
        continue;
      }
      if (/^\s+$/.test(token)) {
        target.appendChild(doc.createTextNode(' '));
        cursor += 1;
        continue;
      }

      if (/^×\d+$/.test(token)) {
        const count = doc.createElement('span');
        count.className = 'vx-count';
        count.textContent = token;
        target.appendChild(count);
        wordPos += 1;
        cursor += 1;
        continue;
      }

      // 0.9.10: бейдж одиночного тега («F», «R», «NFR») эмитим не сразу, а только
      // если за ним нет известного предмета. Раньше этот блок срабатывал ПЕРВЫМ и
      // рисовал «[F][R]» до имени — именно это и было видно в живом клиенте.
      const standaloneTag = (opts.badges !== false && /^[A-Za-z]{1,3}$/.test(token))
        ? badge(token)
        : null;

      if (lookup && lookup.size) {
        // 0.9.9: «MFR Giraffe» → иконка + имя + бейджи M/F/R после имени.
        let leading = { tags: [], words: 0 };
        if (opts.badges !== false) {
          leading = detachLeadingTags(wordPos);
        }
        // Одиночный тег — это leading словами 1; берём его, если detach не сработал.
        if (!leading.words && standaloneTag) {
          leading = { tags: [standaloneTag], words: 1 };
        }
        const hitWordPos = wordPos + leading.words;
        const hit = matchItem(wordsFrom(hitWordPos), 0, lookup);
        if (!hit && leading.tags.length) {
          // Бейджи есть, а предмета после них нет — рисуем их как обычно.
          for (const node of leading.tags) target.appendChild(node);
          wordPos = hitWordPos;
          cursor = positions[wordPos] == null ? raw.length : positions[wordPos];
          continue;
        }
        if (hit) {
          wordPos = hitWordPos;
          if (opts.icons !== false) {
            const img = iconImg(iconFor(hit.item));
            if (img) target.appendChild(img);
          }
          const label = doc.createElement('span');
          label.className = `vx-item ${cssClass(hit.name)}`;
          label.textContent = hit.name;
          target.appendChild(label);
          for (const node of leading.tags) target.appendChild(node);
          wordPos += hit.words;
          // Следующий значимый токен сразу после разделителя: пробел
          // восстанавливаем явно, чтобы «Crystal Egg ×18» не склеился.
          const next = positions[wordPos];
          if (next == null) {
            cursor = raw.length;
          } else {
            target.appendChild(doc.createTextNode(' '));
            cursor = next;
          }
          continue;
        }
      }

      if (standaloneTag) {
        target.appendChild(standaloneTag);
        wordPos += 1;
        cursor += 1;
        continue;
      }

      target.appendChild(doc.createTextNode(token));
      wordPos += 1;
      cursor += 1;
    }
    return target;
  }

  /**
   * renderInto(target, text, options) — полная отрисовка: очищает target и
   * раскладывает текст на бейджи/иконки/обычный текст.
   */
  function renderInto(target, text, options) {
    const opts = options || {};
    if (opts.lookup instanceof Map) setIndex(opts.lookup);
    if (opts.clear !== false) target.textContent = '';
    return appendSegmented(target, text, opts);
  }

  // Версия API рендера. app.js сверяет её перед отрисовкой: сборка, где в
  // asar уехала старая IIFE (0.9.4 — бейджи ДО имени), сообщает '0.9.4' и
  // чат рисует строку plain-text, а не «[F][R] Owl». Проверяется регрессией.
  const RENDER_API_VERSION = '0.9.10';

  /**
   * lookupFrom(items) — Map(lower-name -> item) по канону и ruNames
   * (короткие алиасы `fly potion` / `ride potion` тоже попадают в карту).
   */
  function lookupFrom(items) {
    const map = new Map();
    for (const item of items || []) {
      if (!item || !item.name) continue;
      map.set(String(item.name).toLowerCase(), item);
      for (const alias of item.ruNames || []) {
        const key = String(alias || '').toLowerCase().trim();
        if (key && /^[a-z0-9 .'’\-]+$/.test(key) && !map.has(key)) map.set(key, item);
      }
    }
    return map;
  }

  const api = {
    AMVGG_ICON_BASE,
    POTION_ICON_BASE,
    splitTag,
    badgeLetters,
    badge,
    iconFor,
    getItemIconUrl,
    setServerBase,
    applyIconToImg,
    loadIconObjectUrl,
    resetIconCache,
    looksLikeImage,
    looksLikeHtml,
    TUNA_SKIP_HEADER,
    iconForName,
    normalizeKey,
    iconImg,
    appendSegmented,
    renderInto,
    RENDER_API_VERSION,
    setIndex,
    lookupFrom,
    shortName,
    // 0.9.9: инстанс рендерера возвращает свой api — у каждого свои кеши.
    root
  };

  return api;
}


  // ---------------------------------------------------------------------------
  // 0.9.9: фабрика. Каждый инстанс держит СВОИ caches (blobCache/objectUrlApi) и
  // СВОЮ привязку к document/fetch/URL — тесты не делят глобальное состояние.
  // ---------------------------------------------------------------------------
  function createVisuals(overrides) {
    return buildVisuals(overrides);
  }

  var prod = createVisuals();

  if (typeof module === 'object' && module.exports) {
    module.exports = prod;
    module.exports.createVisuals = createVisuals;
  } else {
    globalRoot.VoxlyItemVisuals = prod;
    globalRoot.VoxlyItemVisuals.createVisuals = createVisuals;
  }
})();