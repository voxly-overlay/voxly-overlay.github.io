(function () {
  // ==========================================================================
  // VoxlyTradeFilter (0.9.19): фильтр ленты «Общего Трейд-чата».
  //
  // Зачем отдельный модуль: разбор трейд-объявления («Отдаю X → Мне дают Y»),
  // поиск по пету с русскими синонимами (ruNames из server/data/adoptme-values.json)
  // и переключатель стороны сделки — чистые функции без DOM. Их проверяет
  // test-trade-chat-filter.js, а app.js только рисует результат.
  //
  // Контракт фильтра:
  //   { query: string, side: 'all' | 'want' | 'offer', hunt: boolean }
  //     side 'want'  — «Ищут»: предмет в первой части («Отдаю …»), т.е. автор
  //                    отдаёт/ищет его;
  //     side 'offer' — «Предлагают»: предмет во второй части («→ Мне дают …»);
  //     hunt         — оставить только сообщения, совпавшие с «Охотой за петом».
  // ==========================================================================
  'use strict';

  const SIDES = Object.freeze(['all', 'want', 'offer']);
  const SIDE_LABELS = Object.freeze({ all: 'Все', want: 'Ищут', offer: 'Предлагают' });
  const PASS = 'pass';
  const FAIL = 'fail';
  const UNKNOWN = 'unknown';

  const ARROW_RE = /(→|->|=>|➡|⟶|—>|⇒)/;

  function normalize(value) {
    return String(value == null ? '' : value)
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Текст сообщения без служебных префиксов модератора. */
  function messageText(message) {
    if (!message) return '';
    if (message.type && message.type !== 'user') return '';
    return String(message.text == null ? '' : message.text);
  }

  /**
   * Разбивает трейд-объявление на две стороны.
   * Возвращает { offer, want } нормализованными строками ('' если части нет).
   */
  function splitSides(text) {
    const raw = String(text == null ? '' : text);
    const match = ARROW_RE.exec(raw);
    if (!match) return { offer: normalize(raw), want: '' };
    const left = raw.slice(0, match.index);
    const right = raw.slice(match.index + match[0].length);
    return { offer: normalize(left), want: normalize(right) };
  }

  /**
   * Индекс предметов по русским тегам и английскому названию.
   * items: [{ id?, name, ruNames?: string[] }] (формат /api/values).
   * Возвращает Map<tag, item> и список тегов, отсортированный по убыванию
   * длины — длинный тег («бат дракон») должен проверяться раньше короткого
   * («бат»), иначе «dragon» найден раньше более точного совпадения.
   */
  function buildIndex(items) {
    const byTag = new Map();
    if (!Array.isArray(items)) return { byTag, tags: [] };
    for (const item of items) {
      if (!item || !item.name) continue;
      const tags = [item.name].concat(Array.isArray(item.ruNames) ? item.ruNames : []);
      for (const tag of tags) {
        const key = normalize(tag);
        if (!key || key.length < 3) continue; // «up», «n» — слишком общие
        if (!byTag.has(key)) byTag.set(key, item);
      }
    }
    const tags = Array.from(byTag.keys()).sort((a, b) => b.length - a.length);
    return { byTag, tags };
  }

  const regexCache = new Map();
  const LATIN_RE = /[a-z]/;

  function escapeRegex(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Формы запроса. Русский ввод может быть синонимом из ruNames («черепаха» ->
   * Turtle), английский — частью названия. Поэтому ищем все формы сразу.
   */
  function queryForms(query, index) {
    return expandQuery(query, index);
  }

  /**
   * RegExp для набора форм. Формы склеиваются через |, длинные — первыми
   * (карта regexCache ограничена 64 записями, чтобы не течь памятью).
   */
  function queryRegex(query, index) {
    const q = normalize(query);
    if (!q) return null;
    const forms = queryForms(q, index).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!forms.length) return null;
    const key = forms.join('|');
    if (regexCache.has(key)) return regexCache.get(key);
    if (regexCache.size > 64) regexCache.clear();
    // КАЖДАЯ форма получает свои границы слов: без них короткий тег «ows»
    // матчился бы внутри «cows» и подтягивал лишние объявления. Кириллица и
    // латиница в JS-`\b` считаются word-символами, поэтому границы работают для
    // обоих алфавитов. Между словами формы — до 3 любых символов («бат-дракон»).
    const body = forms
      .map((form) => {
        const inner = form.split(' ').filter(Boolean).map(escapeRegex).join('.{0,3}');
        // \p{L}/\p{N} — буквы и цифры любого алфавита: «черепаху» начинается
        // с начала слова, а «ows» внутри «cows» по-прежнему не совпадает.
        return `(?<![\\p{L}\\p{N}])(?:${inner})(?![\\p{L}\\p{N}])`;
      })
      .join('|');
    const regex = new RegExp(body, 'i');
    regexCache.set(key, regex);
    return regex;
  }

  /** Расширяет запрос синонимами из базы: «черепаха» -> ещё и «Turtle». */
  function expandQuery(query, index) {
    const q = normalize(query);
    if (!q) return [];
    const forms = [q];
    if (!index || !index.byTag) return forms;
    const hit = index.byTag.get(q);
    if (hit) {
      // Точный тег из базы: добавляем английское название и все его ruNames.
      if (!LATIN_RE.test(q)) {
        forms.push(normalize(hit.name));
        for (const tag of hit.ruNames || []) forms.push(normalize(tag));
      } else {
        // Английское название -> его русские теги, чтобы «turtle» и «черепаха»
        // находили одни и те же объявления.
        for (const tag of hit.ruNames || []) {
          const clean = normalize(tag);
          if (clean && !LATIN_RE.test(clean)) forms.push(clean);
        }
      }
    }
    // Свободный текст («ищу черепаху», «куплю неон оула»): слова запроса по
    // отдельности ищутся в тегах базы — тег должен совпасть со словом или
    // начинаться с него. Тогда «черепаху» подтягивает Turtle и его ruNames.
    if (!hit) {
      const words = q.split(' ').filter((word) => word.length >= 3);
      for (const tag of index.tags || []) {
        const startsWord = words.some((word) => word.indexOf(tag) === 0 || tag.indexOf(word) === 0);
        if (!startsWord) continue;
        const owner = index.byTag.get(tag);
        forms.push(tag);
        if (owner) {
          forms.push(normalize(owner.name));
          for (const name of owner.ruNames || []) forms.push(normalize(name));
        }
        if (forms.length >= 12) break;
      }
    }
    return Array.from(new Set(forms.filter(Boolean))).slice(0, 12);
  }

  function textMatchesQuery(text, query, index) {
    const q = normalize(query);
    if (!q) return true;
    const haystack = normalize(text);
    if (!haystack) return false;
    const regex = queryRegex(query, index);
    if (!regex) return false;
    return regex.test(haystack);
  }

  /**
   * Совпадает ли сторона с запросом. Возвращает 'pass' | 'fail' | 'unknown'
   * (unknown — сторона не найдена/пустая, решает вызывающая сторона).
   */
  function sideState(sideText, query, index) {
    if (!sideText) return UNKNOWN;
    return textMatchesQuery(sideText, query, index) ? PASS : FAIL;
  }

  /**
   * Главный предикат ленты.
   * @param {object} message  сообщение чата
   * @param {object} filter   { query, side, hunt }
   * @param {object} ctx      { index, huntHit:boolean, author }
   */
  function matches(message, filter, ctx) {
    const f = filter || {};
    const text = messageText(message);
    if (!text) return false;
    const context = ctx || {};
    const query = normalize(f.query);
    const side = SIDES.indexOf(f.side) === -1 ? 'all' : f.side;

    if (f.hunt && context.huntHit !== true) return false;

    if (!query) return true;

    // Ник автора тоже ищем — «поиск по пету или нику».
    const author = normalize(context.author || (message && message.author) || '');
    if (author && author.indexOf(query) !== -1) return true;

    const parts = splitSides(text);
    if (side === 'all') {
      return textMatchesQuery(text, query, context.index);
    }
    if (side === 'want') {
      const state = sideState(parts.offer, query, context.index);
      if (state === PASS) return true;
      if (state === FAIL) return false;
      // Нет стрелки (обычный текст) — ищем любое упоминание.
      return textMatchesQuery(text, query, context.index);
    }
    // side === 'offer'
    const state = sideState(parts.want, query, context.index);
    if (state === PASS) return true;
    // Пункт ТЗ: «или любое упоминание искомого пета» — сообщение без второй
    // части, где пет упомянут, остаётся в ленте.
    if (state === UNKNOWN) return textMatchesQuery(text, query, context.index);
    return false;
  }

  /** Счётчик новых сообщений для плашки «↓ Новых: N». */
  function countNew(messages, filter, ctx) {
    if (!Array.isArray(messages)) return 0;
    return messages.reduce((acc, message) => (matches(message, filter, ctx) ? acc + 1 : acc), 0);
  }

  const api = {
    VERSION: '0.9.19',
    SIDES,
    SIDE_LABELS,
    normalize,
    splitSides,
    buildIndex,
    expandQuery,
    textMatchesQuery,
    matches,
    countNew
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.VoxlyTradeFilter = api;
  if (typeof globalThis !== 'undefined' && typeof window === 'undefined') globalThis.VoxlyTradeFilter = api;
})();
