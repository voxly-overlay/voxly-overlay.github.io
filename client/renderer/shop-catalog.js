'use strict';

/**
 * 0.9.46: Каталог окна «Магазин Voxly».
 *
 * Данные полностью статические и структурированные так, чтобы позже их можно
 * было отдать с сервера (GET /api/shop) без изменения рендера: shop.js читает
 * только поля, которые здесь есть (id, title, description, badge, status).
 *
 * Правила:
 *  - никаких системных эмодзи (только inline-SVG, которые рисует shop.js);
 *  - иконка задаётся ключом `icon`, сам SVG живёт в shop.js (ICONS);
 *  - платежи через FunPay ещё не подключены, поэтому у всех позиций
 *    `status: 'funpay-soon'` и `purchasable: false`.
 */

const VIP_PLANS = [
  {
    // 0.9.50: id выровнены с серверным каталогом (/api/shop/catalog).
    id: 'vip-7',
    serverId: 'trader_7d',
    title: 'TRADER · 7 дней',
    periodDays: 7,
    subtitle: 'На неделю / под ивент',
    price: null,
    badge: null,
    featured: false,
    status: 'funpay-soon',
    statusLabel: 'FunPay · Скоро',
    purchasable: false
  },
  {
    id: 'vip-30',
    serverId: 'trader_30d',
    title: 'TRADER · 30 дней',
    periodDays: 30,
    subtitle: 'Месяц без ограничений',
    price: null,
    badge: 'Популярный',
    featured: true,
    status: 'funpay-soon',
    statusLabel: 'FunPay · Скоро',
    purchasable: false
  }
];

const VIP_BENEFITS = [
  {
    id: 'auto-scan',
    icon: 'scan',
    title: 'Автоскан трейдов',
    description: 'Расчёт сделки по AMVGG в один клик'
  },
  {
    id: 'pet-hunt',
    icon: 'paw',
    title: 'Охота за петом + кнопка Go',
    description: 'До 3 петов, сигнал и телепорт на сервер / в Trading Hub'
  },
  {
    id: 'nick-styles',
    icon: 'palette',
    title: '4 премиум-стиля ника',
    description: 'Цветной фон пузыря (золото, неон, мега-перелив, алмаз)'
  },
  {
    id: 'cooldowns',
    icon: 'bolt',
    title: 'Ускоренные кулдауны',
    description: 'Быстрая отправка сообщений в трейд-чате'
  }
];

const ADDONS = [
  {
    id: 'pet-slots',
    serverId: 'hunt_slots_2',
    icon: 'slots',
    title: '+2 слота Охоты за петом',
    description: 'Отслеживай до 5 петов одновременно',
    status: 'funpay-soon',
    statusLabel: 'Скоро на FunPay',
    purchasable: false
  },
  {
    id: 'bubble-styles',
    serverId: 'exclusive_nick_styles',
    icon: 'frame',
    title: 'Эксклюзивные стили ника',
    description: '4 коллекционных живых эффекта ника: Сакура, Голограмма, Золото, Бездна',
    status: 'funpay-soon',
    statusLabel: 'Скоро на FunPay',
    purchasable: false
  },
  {
    id: 'trade-highlight',
    serverId: 'trade_highlight',
    icon: 'megaphone',
    // 0.9.61: лот 990 VC — радужное мерцание рамки сообщений/трейдов + золотой анонс входа.
    // 4 коллекционных стиля ника относятся к соседнему лоту exclusive_nick_styles (790 VC).
    title: 'Эксклюзивный стиль ника',
    description: 'Эксклюзивное радужное мерцание твоих сообщений и трейдов + золотой анонс входа на текущем сервере и в общем трейд-чате навсегда',
    status: 'funpay-soon',
    statusLabel: 'Скоро на FunPay',
    purchasable: false
  }
];

const SHOP_META = {
  title: 'Магазин Voxly',
  paymentNote: 'Оплата через FunPay — в разработке',
  referral: {
    title: 'Пригласи друзей — получи VIP бесплатно',
    friendsPerReward: 3,
    rewardHours: 24,
    codePattern: '^VOX-[A-Z0-9]{6}$'
  },
  activation: {
    title: 'Активировать ключ или код друга',
    placeholder: 'Введи ключ с FunPay или код друга (VOX-...)'
  }
};

/* ===== 0.9.51: локальный дефолтный каталог =================================
   Цены и флаги превью обязаны быть на руках ДО первого кадра: fetch к
   /api/shop/catalog может не прийти вовсе (CSP до 0.9.51 блокировала
   connect-src, офлайн-запуск, гонка с bootstrap). Раньше витрина без ответа
   сервера показывала «Скоро» на всех карточках и без кнопок «Превью».
   Значения повторяют server/clientShopService.js (DEFAULT_ITEMS). */
const DEFAULT_ITEMS = Object.freeze([
  Object.freeze({ id: 'trader_7d', priceVc: 149, permanent: false, enabled: true }),
  Object.freeze({ id: 'trader_30d', priceVc: 349, permanent: false, enabled: true }),
  Object.freeze({ id: 'hunt_slots_2', priceVc: 50, permanent: true, enabled: true }),
  Object.freeze({ id: 'exclusive_nick_styles', priceVc: 790, permanent: true, preview: 'nick-styles', enabled: true }),
  Object.freeze({ id: 'trade_highlight', priceVc: 990, permanent: true, preview: 'trade-highlight', enabled: true })
]);

function getDefaultCatalog() {
  return {
    ok: true,
    fallback: true,
    items: DEFAULT_ITEMS.map((item) => ({ ...item }))
  };
}

const shopCatalog = Object.freeze({
  meta: SHOP_META,
  vipPlans: Object.freeze(VIP_PLANS.map(Object.freeze)),
  vipBenefits: Object.freeze(VIP_BENEFITS.map(Object.freeze)),
  addons: Object.freeze(ADDONS.map(Object.freeze))
});

// Готовая к серверу точка: GET /api/shop вернёт ту же форму.
function getCatalog() {
  return {
    meta: shopCatalog.meta,
    vipPlans: shopCatalog.vipPlans,
    vipBenefits: shopCatalog.vipBenefits,
    addons: shopCatalog.addons
  };
}

// Все иконки, которые рендер обязан уметь рисовать (для теста паритета).
function iconKeys() {
  return [...new Set([
    ...shopCatalog.vipBenefits.map((b) => b.icon),
    ...shopCatalog.addons.map((a) => a.icon)
  ])];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { shopCatalog, getCatalog, iconKeys, getDefaultCatalog };
}
if (typeof window !== 'undefined') {
  window.VoxlyShopCatalog = { shopCatalog, getCatalog, iconKeys, getDefaultCatalog };
}
