(function(){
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
  'use strict';
  var root = typeof self !== 'undefined' ? self : globalThis;
  const AMVGG_ICON_BASE = 'https://amvgg.com/items/';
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

  function serverBase() {
    try {
      if (root.chatAPI && typeof root.chatAPI.getServerUrl === 'function') {
        const url = String(root.chatAPI.getServerUrl() || '');
        if (url) return url.replace(/\/$/, '');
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
   * iconFor(item) -> { url, fallback, primary } | null
   *   url      — основная картинка (amvgg, как в WFL/сканере);
   *   fallback — серверная заглушка (только зелья), иначе null;
   *   primary  — имя предмета, по которому строится url.
   */
  function iconFor(item, options) {
    if (!item || !item.name) return null;
    const name = String(item.name).trim();
    if (!name || name.length > MAX_ICON_NAME) return null;
    const url = `${AMVGG_ICON_BASE}${encodeURIComponent(name)}.webp`;
    const potion = POTION_FALLBACKS.get(name.toLowerCase());
    const explicit = options && typeof options.serverBase === 'string' ? options.serverBase.replace(/\/$/, '') : null;
    const base = potion ? (explicit == null ? serverBase() : explicit) : '';
    const fallback = potion && base ? `${base}${POTION_ICON_BASE}${potion}.webp` : null;
    return { url, fallback, primary: name.toLowerCase() };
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
    const doc = root.document;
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

  function iconImg(icon) {
    if (!icon) return null;
    const doc = root.document;
    const img = doc.createElement('img');
    img.className = 'vx-item-icon';
    img.alt = '';
    img.draggable = false;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = icon.url;
    // 0.9.4: битых иконок не бывает — при ошибке пробуем заглушку, затем прячем.
    img.onerror = function onIconError() {
      if (icon.fallback && img.dataset.vxUsedFallback !== '1') {
        img.dataset.vxUsedFallback = '1';
        img.src = icon.fallback;
        return;
      }
      img.onerror = null;
      img.style.display = 'none';
    };
    return img;
  }

  function setIndex(map) {
    if (map instanceof Map) index = map;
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

  /**
   * appendSegmented(target, text, options)
   *   o.lookup — Map(lower-name -> item) для этой отрисовки (по умолчанию index);
   *   o.icons  — false: не рисовать иконки;
   *   o.badges — false: не рисовать кружки.
   * Известные теги заменяются бейджами, известные предметы — иконка + текст;
   * всё остальное идёт как обычный текст (textContent, XSS невозможен).
   */
  function appendSegmented(target, text, options) {
    const opts = options || {};
    const doc = root.document;
    const source = String(text == null ? '' : text);
    if (!source) return target;

    const lookup = opts.lookup instanceof Map ? opts.lookup : index;
    const raw = source.split(/(\s+)/);
    const words = raw.filter((piece) => piece && !/^\s+$/.test(piece));
    let wordPos = 0;
    let cursor = 0;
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

      if (opts.badges !== false && /^[A-Za-z]{1,3}$/.test(token)) {
        const node = badge(token);
        if (node) {
          target.appendChild(node);
          wordPos += 1;
          cursor += 1;
          continue;
        }
      }

      if (lookup && lookup.size) {
        const hit = matchItem(words, wordPos, lookup);
        if (hit) {
          if (opts.icons !== false) {
            const img = iconImg(iconFor(hit.item));
            if (img) target.appendChild(img);
          }
          const label = doc.createElement('span');
          label.className = `vx-item ${cssClass(hit.name)}`;
          label.textContent = hit.name;
          target.appendChild(label);
          wordPos += hit.words;
          // Пропускаем съеденные токены (слова + разделители между ними).
          cursor += hit.words * 2 - 1;
          continue;
        }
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
    iconImg,
    appendSegmented,
    renderInto,
    setIndex,
    lookupFrom,
    shortName,
    // 0.9.4: тестовый крючок — подменить корень (window) минимальным DOM-стабом.
    __setRoot(nextRoot) {
      if (nextRoot && typeof nextRoot === 'object') {
        if (nextRoot.document) root.document = nextRoot.document;
        if (nextRoot.chatAPI) root.chatAPI = nextRoot.chatAPI;
      }
      return root;
    }
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VoxlyItemVisuals = api;
  }
})();
