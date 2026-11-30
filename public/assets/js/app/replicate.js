/**
 * Replicar para "Nós dois": a pessoa marca o que quer copiar do "Meu" e
 * escolhe o mês de destino. Nada vai sem marcar (privacidade primeiro).
 */

import { el, icon } from '../dom.js';
import { api } from '../api.js';
import { MONTHS_SHORT, formatDayMonth } from '../format.js';
import { money, toast, monthName, monthNameShort, shiftMonth, setBusy, emptyState } from './ui.js';

const MOVE_LABELS = { inicial: 'Saldo inicial', aporte: 'Aporte', resgate: 'Resgate', rendimento: 'Rendimento', perda: 'Perda' };
const shortPeriod = (month) => `${MONTHS_SHORT[Number(month.slice(5, 7)) - 1]}/${month.slice(2, 4)}`;

/** Botão "Replicar" — só no "Meu" e com o compartilhamento ativo. */
export function replicateButton(ctx, label = 'Replicar') {
  if (ctx.state.scope !== 'me' || ctx.state.me.partnership?.status !== 'active') return null;
  const button = el('button', { class: 'btn btn--soft btn--sm', type: 'button', title: 'Copiar itens deste mês para "Nós dois"' }, icon('share-2'), label);
  button.addEventListener('click', () => openReplicate(ctx));
  return button;
}

/** Atalho: oferecer "Replicar" logo depois de lançar algo no "Meu". */
export function offerReplicate(ctx, message, preselect, fromPeriod) {
  const canReplicate = ctx.state.scope === 'me' && ctx.state.me.partnership?.status === 'active';
  if (!canReplicate) {
    toast(message);
    return;
  }
  toast(message, {
    actionLabel: 'Replicar em "Nós dois"',
    onAction: () => openReplicate(ctx, { fromPeriod, preselect }),
    timeout: 8000,
  });
}

/**
 * @param {object} ctx
 * @param {{fromPeriod?: string, preselect?: {entries?: string[], plans?: string[], moves?: string[]}}} options
 */
export async function openReplicate(ctx, { fromPeriod = ctx.state.month, preselect = {} } = {}) {
  let data;
  try {
    data = await api.replicationCandidates(fromPeriod);
  } catch (error) {
    toast(error.message, { type: 'error' });
    return;
  }
  const partner = ctx.state.me.partnership?.partner?.name ?? 'seu par';
  const wanted = {
    entries: new Set(preselect.entries ?? []),
    plans: new Set(preselect.plans ?? []),
    moves: new Set(preselect.moves ?? []),
  };
  let target = fromPeriod;
  const boxes = [];

  const submit = el('button', { class: 'btn btn--primary btn--block', type: 'submit' });
  const countSelected = () => boxes.filter((item) => item.input.checked).length;
  const paintSubmit = () => {
    const n = countSelected();
    submit.disabled = n === 0;
    submit.textContent = n === 0 ? 'Marque o que quer replicar' : `Replicar ${n} ${n === 1 ? 'item' : 'itens'} para ${monthNameShort(target)}`;
  };

  // Mês de destino (o mesmo mês, por padrão).
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Mês de destino' });
  const paintChips = () => {
    chips.replaceChildren();
    for (const option of [shiftMonth(fromPeriod, -1), fromPeriod, shiftMonth(fromPeriod, 1)]) {
      const chip = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(option === target), text: shortPeriod(option) });
      chip.addEventListener('click', () => {
        target = option;
        paintChips();
        paintSubmit();
      });
      chips.append(chip);
    }
  };
  paintChips();

  const row = ({ kind, id, emoji, title, meta, amount, sign, className, replicated, checked }) => {
    const input = el('input', { type: 'checkbox', disabled: replicated, checked: Boolean(checked) && !replicated });
    input.addEventListener('change', paintSubmit);
    if (!replicated) boxes.push({ kind, id, input });
    return el('li', {},
      el('label', { class: ['pick', replicated ? 'is-done' : null] },
        input,
        el('span', { class: 'item__icon', 'aria-hidden': 'true', text: emoji }),
        el('span', { class: 'pick__main' },
          el('span', { class: 'item__title', text: title }),
          el('span', { class: 'item__meta', text: replicated ? 'Já está em "Nós dois"' : meta })),
        el('span', { class: ['item__amount', className], text: `${sign} ${money(amount)}` })));
  };

  const group = (title, items) => (items.length
    ? el('div', { class: 'pick-group' }, el('h3', { class: 'sheet__subtitle', text: title }), el('ul', { class: 'pick-list' }, ...items))
    : null);

  const incomes = data.entries.filter((e) => e.kind === 'income');
  const expenses = data.entries.filter((e) => e.kind === 'expense');
  const entryRow = (entry) => row({
    kind: 'entries',
    id: entry.id,
    emoji: entry.category.icon,
    title: entry.description || entry.category.name,
    meta: entry.plan
      ? `${entry.plan.number ? `Parcela ${entry.plan.number}/${entry.plan.of}` : 'Antecipação'} · copia o parcelamento inteiro`
      : `${entry.category.name} · ${formatDayMonth(entry.occurred_on)}`,
    amount: entry.amount_cents,
    sign: entry.kind === 'income' ? '+' : '−',
    className: entry.kind === 'income' ? 'amount--income' : 'amount--expense',
    replicated: entry.replicated,
    checked: wanted.entries.has(entry.id) || (entry.plan && wanted.plans.has(entry.plan.id)),
  });
  const moveRow = (move) => row({
    kind: 'moves',
    id: move.id,
    emoji: '🐷',
    title: `${MOVE_LABELS[move.type]} · ${move.investment.name}`,
    meta: `Caixinha · ${formatDayMonth(move.occurred_on)}`,
    amount: move.amount_cents,
    sign: ['resgate', 'perda'].includes(move.type) ? '−' : '+',
    className: 'amount--invest',
    replicated: move.replicated,
    checked: wanted.moves.has(move.id),
  });

  const lists = [
    group('Entradas', incomes.map(entryRow)),
    group('Saídas', expenses.map(entryRow)),
    group('Caixinhas', data.moves.map(moveRow)),
  ].filter(Boolean);

  const selectAll = el('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, icon('list'), 'Marcar todos');
  selectAll.addEventListener('click', () => {
    const allOn = boxes.every((item) => item.input.checked);
    for (const item of boxes) item.input.checked = !allOn;
    selectAll.lastChild.textContent = allOn ? 'Marcar todos' : 'Desmarcar todos';
    paintSubmit();
  });

  const form = el('form', { class: 'form', novalidate: true },
    el('p', { class: 'form-hint', text: `Copia o que você marcar do seu "Meu" de ${monthName(fromPeriod).toLowerCase()} para o "Nós dois" (você e ${partner} veem). O original continua no seu "Meu"; nada vai sem marcar.` }),
    el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Vai para o mês de' }), chips),
    lists.length ? el('div', { class: 'actions-row actions-row--end' }, selectAll) : null,
    ...(lists.length ? lists : [emptyState({ emoji: '🗂️', title: 'Nada para replicar', text: `Não há lançamentos nem movimentos de caixinha no seu "Meu" em ${monthName(fromPeriod).toLowerCase()}.` })]),
    lists.length ? submit : null);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const picked = { entries: [], moves: [] };
    for (const item of boxes) if (item.input.checked) picked[item.kind].push(item.id);
    setBusy(submit, true, 'Replicando…');
    try {
      const result = await api.replicate({ from_period: fromPeriod, period: target, entries: picked.entries, moves: picked.moves });
      const created = result.created;
      const total = created.entries + created.plans + created.moves;
      const parts = [];
      if (created.entries) parts.push(`${created.entries} lançamento${created.entries > 1 ? 's' : ''}`);
      if (created.plans) parts.push(`${created.plans} parcelamento${created.plans > 1 ? 's' : ''}`);
      if (created.moves) parts.push(`${created.moves} movimento${created.moves > 1 ? 's' : ''} de caixinha`);
      ctx.sheet.close();
      ctx.refresh();
      if (result.skipped?.length) toast(result.skipped[0].reason, { type: 'error', timeout: 8000 });
      toast(total ? `Copiado para "Nós dois" em ${monthNameShort(target)}: ${parts.join(', ')}.` : 'Esses itens já estavam em "Nós dois".', {
        actionLabel: total ? 'Ver' : undefined,
        onAction: total ? () => ctx.showCouple(target) : undefined,
      });
    } catch (error) {
      toast(error.message, { type: 'error' });
      setBusy(submit, false);
    }
  });

  paintSubmit();
  ctx.sheet.open('Replicar para "Nós dois"', form);
}
