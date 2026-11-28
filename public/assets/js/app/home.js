/**
 * Início: quanto sobrou no mês, atalhos e a lista de lançamentos por dia.
 */

import { el, icon } from '../dom.js';
import { api } from '../api.js';
import { money, monthNameShort, dayLabel, emptyState } from './ui.js';
import { openEntryForm, openEntryDetails, removeEntry } from './forms.js';

function hero(ctx, summary) {
  const negative = summary.leftover_cents < 0;
  const label = `${negative ? 'Faltou' : 'Sobrou'} em ${monthNameShort(summary.month)}${ctx.state.scope === 'couple' ? ' · nós dois' : ''}`;
  return el('section', { class: 'hero', 'aria-label': 'Resumo do mês' },
    el('div', {},
      el('p', { class: 'hero__label', text: label }),
      el('p', { class: ['hero__value', negative ? 'hero__value--negative' : null], text: money(Math.abs(summary.leftover_cents)) })),
    el('div', { class: 'hero__stats' },
      el('div', { class: 'hero__stat' }, el('span', { text: 'Entradas' }), el('strong', { text: money(summary.income_cents) })),
      el('div', { class: 'hero__stat' }, el('span', { text: 'Saídas' }), el('strong', { text: money(summary.expense_cents) })),
      el('div', { class: 'hero__stat' }, el('span', { text: 'Investido' }), el('strong', { text: money(summary.invested_cents) }))));
}

function quickActions(ctx) {
  const button = (className, iconName, label, onClick) => {
    const node = el('button', { class: ['quick__btn', className], type: 'button' }, icon(iconName), label);
    node.addEventListener('click', onClick);
    return node;
  };
  return el('div', { class: 'quick', role: 'group', 'aria-label': 'Adicionar' },
    button('quick__btn--income', 'circle-plus', 'Entrada', () => openEntryForm(ctx, { kind: 'income' })),
    button('quick__btn--expense', 'circle-minus', 'Saída', () => openEntryForm(ctx, { kind: 'expense' })),
    button('quick__btn--invest', 'piggy-bank', 'Investir', () => ctx.go('investimentos')));
}

/** Convite de compartilhamento esperando resposta: aparece logo no início. */
function pendingInvite(ctx) {
  const partnership = ctx.state.me.partnership;
  if (partnership?.status !== 'pending' || partnership.direction !== 'incoming') return null;
  const open = el('button', { class: 'btn btn--primary btn--sm', type: 'button', text: 'Ver convite' });
  open.addEventListener('click', () => ctx.go('ajustes'));
  return el('section', { class: 'card card--notice' },
    el('div', { class: 'card__head' },
      el('div', {},
        el('h2', { class: 'card__title', text: `${partnership.partner.name} quer compartilhar com você` }),
        el('p', { class: 'card__subtitle', text: 'Vocês só verão o que cada um marcar como "Nós dois".' })),
      open));
}

function entryRow(ctx, entry) {
  const couple = ctx.state.scope === 'couple';
  const sign = entry.kind === 'income' ? '+' : '−';
  const meta = el('span', { class: 'item__meta' },
    el('span', { text: entry.category.name }),
    couple ? el('span', { text: `· ${entry.mine ? 'você' : entry.author.name}` }) : null,
    !couple && entry.shared ? el('span', { class: 'badge' }, icon('heart-handshake'), 'Nós dois') : null);
  const main = el('button', { class: 'item__main', type: 'button', 'aria-label': `${entry.description || entry.category.name}, ${sign} ${money(entry.amount_cents)}. Ver detalhes` },
    el('span', { class: 'item__title', text: entry.description || entry.category.name }),
    meta);
  main.addEventListener('click', () => openEntryDetails(ctx, entry));

  let remove = null;
  if (entry.can_delete) {
    remove = el('button', { class: 'icon-btn icon-btn--subtle', type: 'button', 'aria-label': `Remover ${entry.description || entry.category.name}` }, icon('trash-2'));
    remove.addEventListener('click', () => removeEntry(ctx, entry));
  }
  return el('li', { class: 'item' },
    el('span', { class: 'item__icon', 'aria-hidden': 'true', text: entry.category.icon }),
    main,
    el('span', { class: ['item__amount', entry.kind === 'income' ? 'amount--income' : 'amount--expense'], text: `${sign} ${money(entry.amount_cents)}` }),
    remove ?? el('span', { 'aria-hidden': 'true' }));
}

function entryList(ctx, entries) {
  const list = el('ul', { class: 'list', 'aria-label': 'Lançamentos do mês' });
  let currentDay = null;
  for (const entry of entries) {
    if (entry.occurred_on !== currentDay) {
      currentDay = entry.occurred_on;
      list.append(el('li', { class: 'list__day', 'aria-hidden': 'true', text: dayLabel(currentDay) }));
    }
    list.append(entryRow(ctx, entry));
  }
  return list;
}

function firstSteps(ctx) {
  const add = el('button', { class: 'btn btn--primary', type: 'button' }, icon('plus'), 'Adicionar o primeiro');
  add.addEventListener('click', () => openEntryForm(ctx, { kind: 'income' }));
  const couple = ctx.state.scope === 'couple';
  return emptyState({
    emoji: couple ? '💞' : '🌱',
    title: couple ? 'Nada do casal neste mês' : 'Seu espaço está vazio',
    text: couple
      ? 'Ao adicionar um lançamento, escolha "Nós dois" para ele aparecer aqui para vocês dois.'
      : 'Comece pelo que entra (salário, extras) e depois registre as saídas do dia a dia. Só você vê o que lançar aqui.',
    action: add,
  });
}

export async function homeScreen(ctx) {
  const { scope, month } = ctx.state;
  const [summary, { entries }] = await Promise.all([api.summary(scope, month), api.entries(scope, month)]);

  const content = entries.length
    ? el('section', { class: 'card card--flush' },
      el('div', { class: 'card__head' },
        el('h2', { class: 'card__title', text: 'Lançamentos' }),
        el('span', { class: 'card__subtitle', text: entries.length === 1 ? '1 lançamento' : `${entries.length} lançamentos` })),
      entryList(ctx, entries))
    : firstSteps(ctx);

  return [pendingInvite(ctx), hero(ctx, summary), quickActions(ctx), content];
}
