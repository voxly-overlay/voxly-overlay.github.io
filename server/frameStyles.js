'use strict';

// ============================================================================
// Ник-рамки и цвета ника (0.8.0); разделение «цвет ника / пузырь» — 0.8.2.
// Единственный источник правды: сервер валидирует frameStyle перед рассылкой,
// клиент рисует ровно эти стили. Стиль определяется только ID — цвета и
// градиенты живут в renderer/style.css, поэтому подделка payload'а с чужим
// CSS невозможна через сокет.
// ============================================================================

const FREE_FRAME_STYLES = ['default', 'sky', 'emerald', 'rose'];
const VIP_FRAME_STYLES = ['vip_gold', 'vip_neon', 'vip_mega', 'vip_diamond'];
const FRAME_STYLES = [...FREE_FRAME_STYLES, ...VIP_FRAME_STYLES];

const DEFAULT_FRAME_STYLE = 'default';

const FRAME_LABELS = {
  default: 'Стандарт',
  sky: 'Небесный',
  emerald: 'Изумрудный',
  rose: 'Розовый',
  vip_gold: 'Королевское золото',
  vip_neon: 'Неоновый лайм',
  vip_mega: 'Мега-перелив',
  vip_diamond: 'Алмазное сияние'
};

// Короткие описания для каталога и окна настроек.
const FRAME_DESCRIPTIONS = {
  default: 'Цвет ника по умолчанию',
  sky: 'Голубой ник',
  emerald: 'Изумрудный ник',
  rose: 'Розовый ник',
  vip_gold: 'Золотой ник + янтарный пузырь сообщения',
  vip_neon: 'Лаймовый ник + лаймовый пузырь сообщения',
  vip_mega: 'Переливающийся ник + фиолетовый пузырь сообщения',
  vip_diamond: 'Ледяной ник + алмазный пузырь сообщения'
};

function normalizeFrameStyle(value) {
  const id = String(value == null ? '' : value).trim().toLowerCase();
  return FRAME_STYLES.includes(id) ? id : '';
}

function isVipFrameStyle(id) {
  return VIP_FRAME_STYLES.includes(id);
}

/**
 * Есть ли у стиля фон пузыря сообщения. Фон и левая полоска — только VIP,
 * бесплатные стили меняют исключительно цвет ника.
 */
function hasBubbleBackground(id) {
  return isVipFrameStyle(normalizeFrameStyle(id));
}

/**
 * Разрешённый стиль для конкретного статуса.
 *  - неизвестный/битый id  → default;
 *  - VIP-стиль без статуса → default (сброс, а не отказ: чат не должен падать).
 * Возвращает { style, downgraded, vip, bubble }.
 */
function resolveFrameStyle(value, isTrader) {
  const id = normalizeFrameStyle(value);
  if (!id) return describe(DEFAULT_FRAME_STYLE, Boolean(value));
  if (isVipFrameStyle(id) && isTrader !== true) return describe(DEFAULT_FRAME_STYLE, true);
  return describe(id, false);
}

function describe(style, downgraded) {
  const vip = isVipFrameStyle(style);
  return {
    style,
    downgraded: Boolean(downgraded),
    vip,
    // Без VIP-статуса фоновых стилей не бывает — это инвариант, а не флаг payload'а.
    bubble: vip
  };
}

function catalog() {
  return {
    free: FREE_FRAME_STYLES.map((id) => ({
      id,
      label: FRAME_LABELS[id],
      description: FRAME_DESCRIPTIONS[id],
      vip: false,
      bubble: false
    })),
    vip: VIP_FRAME_STYLES.map((id) => ({
      id,
      label: FRAME_LABELS[id],
      description: FRAME_DESCRIPTIONS[id],
      vip: true,
      bubble: true
    }))
  };
}

module.exports = {
  FREE_FRAME_STYLES,
  VIP_FRAME_STYLES,
  FRAME_STYLES,
  DEFAULT_FRAME_STYLE,
  FRAME_LABELS,
  FRAME_DESCRIPTIONS,
  normalizeFrameStyle,
  isVipFrameStyle,
  hasBubbleBackground,
  resolveFrameStyle,
  catalog
};
