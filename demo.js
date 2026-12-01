'use strict';

/**
 * Живое демо оверлея Voxly для сайта.
 *
 * Никаких внешних зависимостей и картинок: чат, трейд-чат и WFL-калькулятор
 * работают полностью на данных из этого файла. Демо интерактивное:
 *   - вкладка «Текущий сервер»: посетитель пишет сообщения (Enter/кнопка);
 *   - вкладка «Общий Трейд-чат RU»: метка 🎯 ОХОТА и кнопка Go с тостом;
 *   - вкладка «⇄ WFL»: переключатель единиц, добавление/удаление петов,
 *     мгновенный вердикт и публикация трейда в трейд-чат.
 * Ссылка `#wfl` в шапке скроллит к виджету и открывает вкладку WFL.
 */
(function () {
  var root = document.getElementById('wfl');
  if (!root) return;

  /* ===================== Данные ===================== */

  // Цены петов в единицах Frost / Ride Pot / Baseless (как на AMVGG).
  var PETS = [
    { id: 'frost',   name: 'Frost Dragon',        price: { frost: 1.00, ridepot: 3.10, baseless: 2.40 } },
    { id: 'cow',     name: 'Cow',                 price: { frost: 0.42, ridepot: 1.30, baseless: 1.00 } },
    { id: 'turtle',  name: 'Turtle',              price: { frost: 0.26, ridepot: 0.80, baseless: 0.62 } },
    { id: 'ridepot', name: 'Ride-A-Pet Potion',   price: { frost: 0.32, ridepot: 1.00, baseless: 0.78 } },
    { id: 'cryptid', name: 'Cryptid',             price: { frost: 0.18, ridepot: 0.56, baseless: 0.44 } },
    { id: 'kit',     name: 'Kitsune',             price: { frost: 0.88, ridepot: 2.72, baseless: 2.10 } },
    { id: 'shark',   name: 'Shark Puppy',         price: { frost: 0.09, ridepot: 0.28, baseless: 0.22 } },
    { id: 'bat',     name: 'Bat Dragon',          price: { frost: 2.35, ridepot: 7.30, baseless: 5.60 } }
  ];

  var UNIT_LABELS = { frost: 'Frost', ridepot: 'Ride Pot', baseless: 'Baseless' };

  var SERVER_NICKS = ['Mila_Adopt', 'Nikita_RU', 'sofa_x', 'MegaNebula', 'Kir4ik', 'sun_ny'];
  var TRADER_NICKS = ['HAWWKE', 'Pixel_Trade', 'Anyuta', 'MrFrost'];

  /* ===================== Утилиты ===================== */

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function petById(id) {
    for (var i = 0; i < PETS.length; i += 1) {
      if (PETS[i].id === id) return PETS[i];
    }
    return null;
  }

  function num(value, digits) {
    var fixed = Number(value).toFixed(digits === undefined ? 2 : digits);
    return fixed.replace(/\.?0+$/, '') || '0';
  }

  var toastTimer = null;
  function toast(message) {
    var node = document.getElementById('vxl-toast');
    if (!node) return;
    node.textContent = message;
    node.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      node.classList.remove('is-visible');
    }, 3400);
  }

  /* ===================== Вкладки ===================== */

  var tabButtons = Array.prototype.slice.call(root.querySelectorAll('[data-tab-btn]'));
  var panes = Array.prototype.slice.call(root.querySelectorAll('[data-pane]'));

  function activateTab(name, focusInput) {
    var known = panes.some(function (pane) { return pane.getAttribute('data-pane') === name; });
    if (!known) name = 'server';
    root.setAttribute('data-tab', name);
    tabButtons.forEach(function (btn) {
      var on = btn.getAttribute('data-tab-btn') === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panes.forEach(function (pane) {
      pane.classList.toggle('is-active', pane.getAttribute('data-pane') === name);
    });
    if (focusInput && name === 'server') {
      var input = document.getElementById('vxl-input-server');
      if (input) input.focus({ preventScroll: true });
    }
  }

  tabButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      activateTab(btn.getAttribute('data-tab-btn'));
    });
  });

  /* ===================== Текущий сервер ===================== */

  var serverChat = document.getElementById('vxl-chat-server');

  function serverMessage(nick, text) {
    var row = el('div', 'vxl__msg');
    var top = el('div', 'vxl__msg-top');
    var nickNode = el('span', 'vxl__nick', nick);
    if (nick === 'Ты') nickNode.classList.add('vxl__nick--me');
    else nickNode.classList.add('vxl__nick--' + 'abcde'.charAt(nick.length % 5));
    top.appendChild(nickNode);
    row.appendChild(top);
    var body = el('div', 'vxl__text');
    body.textContent = text;
    row.appendChild(body);
    serverChat.appendChild(row);
    while (serverChat.children.length > 14) serverChat.removeChild(serverChat.firstChild);
    serverChat.scrollTop = serverChat.scrollHeight;
  }

  serverMessage('Mila_Adopt', 'кто меняет фрост? пишите в трейд-чат 🙂');
  serverMessage('Nikita_RU', 'нашёл мегу за копейки 😂');

  var input = document.getElementById('vxl-input-server');
  var form = document.getElementById('vxl-form-server');

  function sendMessage() {
    if (!input) return;
    var value = input.value.replace(/\s+/g, ' ').trim();
    if (!value) return;
    serverMessage('Ты', value.slice(0, 120));
    input.value = '';
    input.focus({ preventScroll: true });
    var replies = [
      'и тебе привет 👋',
      'го трейд?',
      'норм тема, держи 5',
      'найди меня в общем трейд-чате'
    ];
    var reply = replies[Math.floor(Math.random() * replies.length)];
    var nick = SERVER_NICKS[Math.floor(Math.random() * SERVER_NICKS.length)];
    setTimeout(function () { serverMessage(nick, reply); }, 900 + Math.random() * 900);
  }

  if (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      sendMessage();
    });
  }

  /* ===================== Общий трейд-чат RU ===================== */

  var tradeChat = document.getElementById('vxl-chat-trade');

  function tradeMessage(opts) {
    var row = el('div', 'vxl__msg' + (opts.system ? ' vxl__msg--sys' : ''));
    var top = el('div', 'vxl__msg-top');

    var nick = el('span', 'vxl__nick vxl__nick--trader', opts.nick);
    top.appendChild(nick);
    top.appendChild(el('span', 'vxl__badge-vip', 'TRADER'));

    if (opts.hunt) top.appendChild(el('span', 'vxl__poke', '🎯 ОХОТА'));
    if (opts.me) top.appendChild(el('span', 'vxl__badge-vip', 'ТЫ'));

    row.appendChild(top);

    var body = el('div', 'vxl__text');
    body.textContent = opts.text;
    row.appendChild(body);

    if (opts.go) {
      var btnRow = el('div', 'vxl__go-row');
      var go = el('button', 'vxl__go', 'Go');
      go.type = 'button';
      go.addEventListener('click', function () {
        toast('В игре: мгновенный телепорт на сервер продавца Adopt Me!');
      });
      btnRow.appendChild(go);
      row.appendChild(btnRow);
    }

    tradeChat.appendChild(row);
    while (tradeChat.children.length > 16) tradeChat.removeChild(tradeChat.firstChild);
    tradeChat.scrollTop = tradeChat.scrollHeight;
  }

  tradeMessage({
    nick: 'HAWWKE',
    text: 'Отдаю Frost Dragon 🐉 — ищу 2 Cow + Turtle. Онлайн, сервер 41.',
    hunt: true,
    go: true
  });
  tradeMessage({
    nick: 'Pixel_Trade',
    text: 'Куплю Ride-A-Pet Potion ×3, плачу мега-небулой 🤝',
    hunt: true,
    go: true
  });
  tradeMessage({
    nick: 'VOXLY',
    system: true,
    text: 'Добро пожаловать в Общий Трейд-чат RU. Пиши по делу, без спама.'
  });
  tradeMessage({
    nick: 'Anyuta',
    text: 'Продам Cryptid 🦇 дешево, лс мне'
  });

  /* ===================== WFL-калькулятор ===================== */

  var state = {
    unit: 'frost',
    give: ['cow'],
    get: ['frost']
  };

  var unitsBox = root.querySelector('.vxl__units');
  var shelf = document.getElementById('vxl-shelf');
  var giveBox = document.getElementById('vxl-give');
  var getBox = document.getElementById('vxl-get');
  var verdictBox = document.getElementById('vxl-verdict');
  var askBtn = document.getElementById('vxl-ask');

  function sumSide(ids) {
    var total = 0;
    ids.forEach(function (id) {
      var pet = petById(id);
      if (pet) total += pet.price[state.unit];
    });
    return total;
  }

  function renderSide(box, ids, side) {
    box.innerHTML = '';
    if (!ids.length) {
      box.appendChild(el('span', 'vxl__empty', 'пусто'));
      return;
    }
    var counts = {};
    ids.forEach(function (id) { counts[id] = (counts[id] || 0) + 1; });
    Object.keys(counts).forEach(function (id) {
      var pet = petById(id);
      if (!pet) return;
      var label = pet.name + (counts[id] > 1 ? ' ×' + counts[id] : '');
      var chip = el('span', 'vxl__chip');
      chip.appendChild(document.createTextNode(label));
      var remove = el('button', 'vxl__chip-x', '✕');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Убрать ' + pet.name);
      remove.addEventListener('click', function () {
        var index = state[side].indexOf(id);
        if (index !== -1) state[side].splice(index, 1);
        render();
      });
      chip.appendChild(remove);
      box.appendChild(chip);
    });
  }

  function renderShelf() {
    if (!shelf) return;
    shelf.innerHTML = '';
    PETS.forEach(function (pet) {
      var used = state.give.indexOf(pet.id) !== -1 || state.get.indexOf(pet.id) !== -1;
      var btn = el('button', 'vxl__pet' + (used ? ' is-off' : ''), '+ ' + pet.name);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        // Первый клик кладёт пета в «получаешь», повторный — в «отдаёшь»,
        // третий — убирает из трейда. Так обе стороны собираются без меню.
        var inGet = state.get.indexOf(pet.id);
        var inGive = state.give.indexOf(pet.id);
        if (inGet === -1 && inGive === -1) state.get.push(pet.id);
        else if (inGive === -1) state.give.push(pet.id);
        else state.give.splice(inGive, 1);
        render();
      });
      shelf.appendChild(btn);
    });
  }

  function renderVerdict() {
    if (!verdictBox) return;
    var giveValue = sumSide(state.give);
    var getValue = sumSide(state.get);
    var unit = UNIT_LABELS[state.unit];

    verdictBox.className = 'vxl__verdict';
    verdictBox.innerHTML = '';

    if (!state.give.length || !state.get.length) {
      verdictBox.classList.add('vxl__verdict--idle');
      verdictBox.appendChild(el('span', 'vxl__verdict-label', 'Добавь пета с обеих сторон'));
      verdictBox.appendChild(el('span', 'vxl__verdict-detail', 'единица: ' + unit));
      return;
    }

    var diff = getValue - giveValue;
    var pct = giveValue > 0 ? (diff / giveValue) * 100 : 0;
    var verdict;
    var cls;

    if (pct >= 25) { verdict = 'BIG WIN'; cls = 'bigwin'; }
    else if (pct >= 7) { verdict = 'WIN'; cls = 'win'; }
    else if (pct > -7) { verdict = 'FAIR'; cls = 'fair'; }
    else { verdict = 'LOSE'; cls = 'lose'; }

    verdictBox.classList.add('vxl__verdict--' + cls);
    verdictBox.appendChild(el('span', 'vxl__verdict-label', verdict));
    verdictBox.appendChild(el(
      'span',
      'vxl__verdict-detail',
      (diff >= 0 ? '+' : '') + num(pct, 0) + '% · ' + num(getValue) + ' vs ' + num(giveValue) + ' ' + unit
    ));
  }

  function renderUnit() {
    if (!unitsBox) return;
    var buttons = unitsBox.querySelectorAll('[data-unit]');
    Array.prototype.forEach.call(buttons, function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-unit') === state.unit);
    });
  }

  function render() {
    renderSide(giveBox, state.give, 'give');
    renderSide(getBox, state.get, 'get');
    renderShelf();
    renderUnit();
    renderVerdict();
  }

  if (unitsBox) {
    unitsBox.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-unit]');
      if (!btn) return;
      state.unit = btn.getAttribute('data-unit');
      render();
    });
  }

  function sideText(ids) {
    if (!ids.length) return '—';
    var counts = {};
    ids.forEach(function (id) { counts[id] = (counts[id] || 0) + 1; });
    return Object.keys(counts).map(function (id) {
      var pet = petById(id);
      return pet ? pet.name + (counts[id] > 1 ? ' ×' + counts[id] : '') : '';
    }).filter(Boolean).join(', ');
  }

  if (askBtn) {
    askBtn.addEventListener('click', function () {
      if (!state.give.length || !state.get.length) {
        toast('Собери трейд: нужен хотя бы один пет с каждой стороны.');
        return;
      }
      verdictBox.classList.remove('vxl__verdict--idle');
      var verdictText = verdictBox.querySelector('.vxl__verdict-label');
      var label = verdictText ? verdictText.textContent : '';

      tradeMessage({
        nick: 'Ты',
        me: true,
        text: 'WFL: отдаю ' + sideText(state.give) + ' ⇄ получаю ' + sideText(state.get) +
              ' (единица: ' + UNIT_LABELS[state.unit] + ', вердикт: ' + label + ')'
      });

      activateTab('trade');
      toast('Трейд опубликован в общем трейд-чате RU — ждём мнения игроков.');
    });
  }

  render();

  /* ===================== Якорь #wfl в шапке ===================== */

  function openWfl(shouldScroll) {
    activateTab('wfl');
    if (!shouldScroll) return;
    var target = root;
    var header = document.querySelector('.header');
    var offset = header ? header.offsetHeight + 16 : 0;
    var y = target.getBoundingClientRect().top + window.pageYOffset - offset;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
  }

  Array.prototype.forEach.call(document.querySelectorAll('a[href="#wfl"]'), function (link) {
    link.addEventListener('click', function (event) {
      event.preventDefault();
      openWfl(true);
      if (history.replaceState) history.replaceState(null, '', '#wfl');
      var nav = document.getElementById('nav');
      var burger = document.getElementById('burger');
      if (nav) nav.classList.remove('nav--open');
      if (burger) {
        burger.classList.remove('burger--open');
        burger.setAttribute('aria-expanded', 'false');
      }
    });
  });

  if (window.location.hash === '#wfl') {
    setTimeout(function () { openWfl(false); }, 60);
  }

  /* ===================== Мелкие тосты шапки оверлея ===================== */

  Array.prototype.forEach.call(root.querySelectorAll('[data-demo-toast]'), function (btn) {
    btn.addEventListener('click', function () {
      toast(btn.getAttribute('data-demo-toast'));
    });
  });
})();
