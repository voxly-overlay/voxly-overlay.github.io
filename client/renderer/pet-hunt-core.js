/**
 * Voxly «Охота за петом» — поиск отслеживаемых предметов в сообщениях чата.
 * UMD: в renderer подключается как window.VoxlyPetHunt, в Node — require().
 *
 * Матчинг идёт по:
 *  - английскому названию (`Cow`), включая формы без «s»/«es»;
 *  - русским тегам `ruNames` из базы цен (`корова`, `ков` для Cow).
 * Границы — по Unicode-не-буквам: «cow» не должен находиться в «cowboy»,
 * а «ков» — в «кровать». Для кириллицы слова короче 3 символов не матчатся
 * подстрокой (только как отдельное слово), чтобы «ков» не ловил «ковёр»
 * на «ковер», но при этом «корова» находилась.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VoxlyPetHunt = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 0.9.50: слотов охоты 3 по умолчанию, 5 с купленным улучшением
  // «+2 слота Охоты за петом» (hunt_slots_2). Лимит задаёт вызывающий код.
  var MAX_WATCHES = 3;
  var MAX_WATCHES_WITH_UPGRADE = 5;
  var NOT_LETTER = '[^\\p{L}\\p{N}]';

  function slotLimit(watches) {
    var limit = Number(watches && watches.maxSlots);
    if (!isFinite(limit) || limit < 1) return MAX_WATCHES;
    return Math.min(Math.max(Math.floor(limit), 1), MAX_WATCHES_WITH_UPGRADE);
  }

  function normalize(value) {
    return String(value == null ? '' : value)
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeRegex(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /** Формы английского названия: Cow → cow, cows. Box → box, boxes. */
  function englishForms(name) {
    var base = normalize(name);
    if (!base) return [];
    var forms = [base];
    if (/[^s]$/.test(base)) forms.push(base + 's');
    if (/(x|ch|sh|ss)$/.test(base)) forms.push(base + 'es');
    return forms;
  }

  /**
   * Русские окончания для матчинга словоформ: «корову», «коровы», «корове».
   * Все теги в базе — в начальной форме, поэтому суффикс добавляется к
   * основе тега, а не подставляется как класс символов.
   */
  var RU_SUFFIXES = ['ами', 'ями', 'ого', 'его', 'ому', 'ему', 'у', 'ю', 'ы', 'и', 'а', 'я', 'е', 'ой', 'ей', 'ов', 'ев'];

  /**
   * База для склонения. Все русские теги базы — начальная форма, поэтому
   * основа = тег без конечной гласной: «корова» → «коров», «яйцо» → «яйц».
   * Это единственный способ поймать и «яйцо», и «яйца»: у них одна основа,
   * а окончания разные. Тег без конечной гласной («ков») берётся целиком.
   */
  function russianBase(tag) {
    if (!/^[а-яе-]+$/.test(tag)) return null;
    if (tag.length >= 4 && /[аеиоуыэюя]$/.test(tag)) return tag.slice(0, -1);
    return tag;
  }

  /**
   * Окончание после основы: пусто (сам тег), «о/а/у/ы/и/е/ю/я/ом/ем/ами/ями…».
   * «коров» + «а» = «корова» (исходный тег), «яйц» + «а» = «яйца».
   */
  var END_OK = '(?:' + ['о', 'ом', 'ем', 'ами', 'ями', 'ого', 'его', 'ому', 'ему'].concat(RU_SUFFIXES).join('|') + ')?';
  function tagRegex(tag) {
    var escaped = escapeRegex(tag);
    return new RegExp('(^|' + NOT_LETTER + ')' + escaped + END_OK + '(?!\\p{L})', 'u');
  }

  /**
   * Собирает набор матчеров для одного предмета цен.
   * item: { name, ruNames[] }
   */
  function compileItem(item) {
    if (!item || !item.name) return null;
    var name = String(item.name);
    var tags = [];
    var english = englishForms(name);
    for (var i = 0; i < english.length; i += 1) tags.push(english[i]);
    var ru = Array.isArray(item.ruNames) ? item.ruNames : [];
    for (var j = 0; j < ru.length && tags.length < 24; j += 1) {
      var tag = normalize(ru[j]);
      if (!tag) continue;
      // Английские названия тоже могут встретиться в ruNames — они идут как есть.
      var base = /^[а-яе-]+$/.test(tag) ? russianBase(tag) : tag;
      if (base && tags.indexOf(base) === -1) tags.push(base);
    }
    var matchers = tags.map(function (tag) {
      return { tag: tag, regex: tagRegex(tag) };
    });
    return { id: item.id || name, name: name, tags: tags, matchers: matchers };
  }

  /**
   * Находит все отслеживаемые предметы в тексте.
   * watches: [{ id, name, ruNames? }] — до 3 штук.
   * Возвращает { found: [{id,name,tag}], names: [string] }.
   */
  function matchMessage(text, watches) {
    var result = { found: [], names: [] };
    var haystack = normalize(text);
    if (!haystack || !Array.isArray(watches)) return result;

    var limit = slotLimit(watches);
    for (var i = 0; i < watches.length && i < limit; i += 1) {
      var compiled = compileItem(watches[i]);
      if (!compiled) continue;
      for (var j = 0; j < compiled.matchers.length; j += 1) {
        var m = compiled.matchers[j];
        if (m.regex.test(haystack)) {
          result.found.push({ id: compiled.id, name: compiled.name, tag: m.tag });
          result.names.push(compiled.name);
          break;
        }
      }
    }
    return result;
  }

  /**
   * Валидация списка отслеживания из localStorage/UI.
   * Оставляет только валидные объекты, чистит дубли и режет до 3.
   */
  function sanitizeWatches(list) {
    var out = [];
    var seen = {};
    if (!Array.isArray(list)) return out;
    var limit = slotLimit(list);
    for (var i = 0; i < list.length && out.length < limit; i += 1) {
      var raw = list[i];
      if (raw === null || raw === undefined) continue;
      if (typeof raw !== 'object') continue;
      var name = String(raw.name || '').trim().slice(0, 40);
      if (!name) continue;
      var key = normalize(name);
      if (seen[key]) continue;
      seen[key] = true;
      out.push({
        id: String(raw.id || name).slice(0, 64),
        name: name,
        ruNames: Array.isArray(raw.ruNames) ? raw.ruNames.slice(0, 20).map(String) : []
      });
    }
    return out;
  }

  return {
    MAX_WATCHES: MAX_WATCHES,
    MAX_WATCHES_WITH_UPGRADE: MAX_WATCHES_WITH_UPGRADE,
    normalize: normalize,
    englishForms: englishForms,
    compileItem: compileItem,
    matchMessage: matchMessage,
    sanitizeWatches: sanitizeWatches
  };
});
