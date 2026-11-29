/**
 * Componentes compartilhados do app (DOM seguro: só textContent).
 */

import { el, icon, clear, qs } from '../dom.js';
import { formatBRL, formatDecimal, tryParseBRLToCents } from '../finance-math.js';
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
  let shown = '';
  const caretToEnd = () => {
    if (document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
  };
  const render = () => {
    shown = `R$ ${formatDecimal(cents)}`;
    input.value = shown;
    caretToEnd();
  };
  // Como no app do banco: cada dígito entra pela direita e apagar tira o último,
  // não importa onde o cursor esteja (no celular o toque costuma deixá-lo no
  // meio do texto). Compara o texto anterior com o novo para achar o que mudou.
  input.addEventListener('input', () => {
    const next = input.value;
    let start = 0;
    while (start < shown.length && start < next.length && shown[start] === next[start]) start += 1;
    let endShown = shown.length;
    let endNext = next.length;
    while (endShown > start && endNext > start && shown[endShown - 1] === next[endNext - 1]) {
      endShown -= 1;
      endNext -= 1;
    }
    const removed = shown.slice(start, endShown);
    const inserted = next.slice(start, endNext);
    // Colou um valor formatado ("R$ 1.234,56", "45,9"): ele substitui o anterior.
    if (inserted.length > 1 && /[,.]/.test(inserted)) {
      const pasted = tryParseBRLToCents(inserted);
      if (pasted.ok && pasted.cents >= 0 && pasted.cents < 1e11) {
        cents = pasted.cents;
        render();
        return;
      }
    }
    const typed = inserted.replace(/\D/g, '');
    let digits = cents === 0 ? '' : String(cents);
    if (removed.length > 0) {
      // Apagou (ou substituiu uma seleção): tira dígitos do fim, pelo menos um.
      const count = Math.max(1, removed.replace(/\D/g, '').length);
      digits = digits.slice(0, Math.max(0, digits.length - count));
    }
    digits = `${digits}${typed}`.replace(/^0+/, '').slice(0, 11);
    cents = digits === '' ? 0 : Number(digits);
    render();
  });
  input.addEventListener('focus', () => requestAnimationFrame(caretToEnd));
  input.addEventListener('click', caretToEnd);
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

/* ------------------------------------------------------------------------ */
/* Período (mês em que conta) e dia de virada                                */
/* ------------------------------------------------------------------------ */

/** '2026-11-28' com virada no dia 25 → '2026-12'. Dia 1 = mês do calendário. */
export function periodOf(isoDate, cycleDay = 1) {
  const month = isoDate.slice(0, 7);
  return cycleDay > 1 && Number(isoDate.slice(8, 10)) >= cycleDay ? shiftMonth(month, 1) : month;
}

/** Dia de virada da aba: "Meu" usa o da pessoa; "Nós dois", o do casal. */
export function cycleDayOf(ctx, scope = ctx.state.scope) {
  if (scope === 'couple') return ctx.state.me.partnership?.cycle_day ?? 1;
  return ctx.state.me.user.cycle_day ?? 1;
}

/** Período em andamento hoje na aba. */
export function currentPeriod(ctx, scope = ctx.state.scope) {
  return periodOf(todayISO(), cycleDayOf(ctx, scope));
}

/** Datas que o período cobre: dezembro com virada 25 → 25/11 a 24/12. */
export function periodRangeLabel(month, cycleDay) {
  if (!cycleDay || cycleDay === 1) return null;
  const previous = shiftMonth(month, -1);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(cycleDay)}/${previous.slice(5, 7)} a ${pad(cycleDay - 1)}/${month.slice(5, 7)}`;
}
