/**
 * Componentes compartilhados do app (DOM seguro: só textContent).
 */

import { el, icon, clear, qs } from '../dom.js';
import { formatBRL, formatDecimal } from '../finance-math.js';
import { MONTHS_LONG, parseISODate, todayISO } from '../format.js';

export const money = (cents, options) => formatBRL(cents, options);

export function currentMonth() {
  return todayISO().slice(0, 7);
}

export function shiftMonth(month, delta) {
  const [year, m] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, m - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthName(month) {
  const [year, m] = month.split('-').map(Number);
  return `${MONTHS_LONG[m - 1]} ${year}`;
}

export function monthNameShort(month) {
  return MONTHS_LONG[Number(month.slice(5, 7)) - 1].toLowerCase();
}

/** 'Hoje', 'Ontem' ou '26 de novembro' */
export function dayLabel(isoDate) {
  const today = todayISO();
  const yesterday = new Date(`${today}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (isoDate === today) return 'Hoje';
  if (isoDate === yesterday.toISOString().slice(0, 10)) return 'Ontem';
  const { day, month } = parseISODate(isoDate);
  return `${day} de ${MONTHS_LONG[month - 1].toLowerCase()}`;
}

export function yesterdayISO() {
  const date = new Date(`${todayISO()}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function newId() {
  return crypto.randomUUID();
}

/* ------------------------------------------------------------------------ */
/* Campo de valor estilo app de banco: digita só números, centavos inteiros  */
/* ------------------------------------------------------------------------ */

export function moneyField({ label, initialCents = 0, big = false, name = 'amount', hint } = {}) {
  const input = el('input', {
    class: ['input', big ? 'input--money' : null],
    type: 'text',
    inputmode: 'numeric',
    autocomplete: 'off',
    name,
    'aria-label': label,
  });
  let cents = initialCents;
  const render = () => {
    input.value = `R$ ${formatDecimal(cents)}`;
  };
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 11);
    cents = digits === '' ? 0 : Number(digits);
    render();
  });
  input.addEventListener('focus', () => {
    // Cursor sempre no fim: os números entram da direita para a esquerda.
    requestAnimationFrame(() => input.setSelectionRange(input.value.length, input.value.length));
  });
  render();
  const wrapper = el('label', { class: 'field' },
    el('span', { class: 'field__label', text: label }),
    input,
    hint ? el('span', { class: 'field__hint', text: hint }) : null);
  return {
    wrapper,
    input,
    get cents() { return cents; },
    set cents(value) { cents = value; render(); },
  };
}

/* ------------------------------------------------------------------------ */
/* Avisos e confirmação                                                      */
/* ------------------------------------------------------------------------ */

const MAX_TOASTS = 2;

export function toast(message, { type = 'info', actionLabel, onAction, timeout = actionLabel ? 6000 : 4000 } = {}) {
  const region = qs('[data-toasts]');
  while (region.childElementCount >= MAX_TOASTS) region.firstElementChild.remove();
  const node = el('div', { class: ['toast', type === 'error' ? 'toast--error' : null], role: type === 'error' ? 'alert' : 'status' },
    el('span', { text: message }));
  if (actionLabel && onAction) {
    const action = el('button', { class: 'link', type: 'button', text: actionLabel });
    action.addEventListener('click', () => {
      node.remove();
      onAction();
    }, { once: true });
    node.append(action);
  }
  region.append(node);
  setTimeout(() => node.remove(), timeout);
}

export function confirmDialog({ title, text, okLabel = 'Confirmar', danger = true }) {
  const dialog = qs('[data-confirm]');
  qs('[data-confirm-title]', dialog).textContent = title;
  qs('[data-confirm-text]', dialog).textContent = text;
  const ok = qs('[data-confirm-ok]', dialog);
  const cancel = qs('[data-confirm-cancel]', dialog);
  ok.textContent = okLabel;
  ok.className = `btn ${danger ? 'btn--danger' : 'btn--primary'}`;
  return new Promise((resolve) => {
    const finish = (value) => {
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      dialog.removeEventListener('close', onClose);
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onClose = () => finish(false);
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    dialog.addEventListener('close', onClose);
    dialog.showModal();
    cancel.focus();
  });
}

export function emptyState({ emoji, title, text, action }) {
  return el('div', { class: 'empty' },
    el('span', { class: 'empty__emoji', 'aria-hidden': 'true', text: emoji }),
    el('p', { class: 'empty__title', text: title }),
    text ? el('p', { text }) : null,
    action ?? null);
}

export function errorState(error, onRetry) {
  const retry = el('button', { class: 'btn btn--ghost', type: 'button' }, icon('refresh-cw'), 'Tentar de novo');
  retry.addEventListener('click', onRetry);
  return emptyState({ emoji: '⚠️', title: 'Não foi possível carregar', text: error?.message ?? 'Tente de novo em instantes.', action: retry });
}

export function card(title, subtitle, ...children) {
  return el('section', { class: 'card' },
    el('div', { class: 'card__head' },
      el('div', {}, el('h2', { class: 'card__title', text: title }), subtitle ? el('p', { class: 'card__subtitle', text: subtitle }) : null)),
    ...children);
}

/** Mostra erros de validação devolvidos pela API no formulário. */
export function formError(form, message) {
  let box = form.querySelector('[data-form-error]');
  if (!box) {
    box = el('p', { class: 'form-error', role: 'alert', dataset: { formError: '' } });
    const submit = form.querySelector('button[type="submit"]');
    form.insertBefore(box, submit);
  }
  box.textContent = message ?? '';
  box.hidden = !message;
}

const busyContent = new WeakMap();

/** Desabilita o botão mostrando "Salvando…" e depois devolve o conteúdo original (ícone + texto). */
export function setBusy(button, busy, busyLabel = 'Salvando…') {
  if (busy) {
    if (!busyContent.has(button)) busyContent.set(button, [...button.childNodes]);
    button.textContent = busyLabel;
  } else if (busyContent.has(button)) {
    button.replaceChildren(...busyContent.get(button));
    busyContent.delete(button);
  }
  button.disabled = busy;
  button.setAttribute('aria-busy', String(busy));
}

export function segmented(options, selected, { label, onChange } = {}) {
  const group = el('div', { class: 'segmented segmented--full', role: 'group', 'aria-label': label });
  for (const option of options) {
    const button = el('button', {
      class: ['segmented__item', option.className],
      type: 'button',
      'aria-pressed': String(option.value === selected),
      dataset: { value: option.value },
      text: option.label,
    });
    group.append(button);
  }
  group.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-value]') : null;
    if (!button) return;
    for (const item of group.querySelectorAll('[data-value]')) item.setAttribute('aria-pressed', String(item === button));
    onChange?.(button.dataset.value);
  });
  return group;
}

export function clearNode(node) {
  return clear(node);
}
