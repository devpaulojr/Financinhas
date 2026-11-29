/**
 * Início: quanto sobrou no mês, atalhos e a lista de lançamentos por dia.
 */

import { el, icon } from '../dom.js';
import { api } from '../api.js';
import { formatDayMonth } from '../format.js';
import { ratioBps } from '../finance-math.js';
import { money, monthNameShort, dayLabel, emptyState, periodRangeLabel, cycleDayOf } from './ui.js';
import { openEntryForm, openEntryDetails, removeEntry, openPlanDetails } from './forms.js';

function hero(ctx, summary) {
  const negative = summary.leftover_cents < 0;
  const range = periodRangeLabel(summary.month, cycleDayOf(ctx));
  const label = `${negative ? 'Faltou' : 'Sobrou'} em ${monthNameShort(summary.month)}${ctx.state.scope === 'couple' ? ' · nós dois' : ''}${range ? ` · ${range}` : ''}`;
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
  const name = entry.description || entry.category.name;
  const installment = entry.plan ? (entry.plan.number ? `${entry.plan.number}/${entry.plan.of}` : 'antecipação') : null;
  const meta = el('span', { class: 'item__meta' },
    el('span', { text: entry.category.name }),
    installment ? el('span', { class: 'badge badge--muted', text: installment }) : null,
    couple ? el('span', { text: `· ${entry.mine ? 'você' : entry.author.name}` }) : null);
  const main = el('button', { class: 'item__main', type: 'button', 'aria-label': `${name}${installment ? `, parcela ${installment}` : ''}, ${sign} ${money(entry.amount_cents)}. Ver detalhes` },
    el('span', { class: 'item__title', text: name }),
    meta);
  main.addEventListener('click', () => openEntryDetails(ctx, entry));

  let remove = null;
  if (entry.plan) {
    // Parcela: remover avulsa abriria um buraco; as ações ficam no parcelamento.
    remove = el('button', { class: 'icon-btn icon-btn--subtle', type: 'button', 'aria-label': `Parcelamento de ${name}` }, icon('list'));
    remove.addEventListener('click', () => openPlanDetails(ctx, entry.plan.id));
  } else if (entry.can_delete) {
    remove = el('button', { class: 'icon-btn icon-btn--subtle', type: 'button', 'aria-label': `Remover ${name}` }, icon('trash-2'));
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

/** Parcelamentos em andamento na aba atual (como a fatura futura do cartão). */
function plansCard(ctx, { plans, totals }) {
  if (plans.length === 0) return null;
  const list = el('ul', { class: 'list', 'aria-label': 'Parcelamentos em andamento' });
  for (const plan of plans) {
    const name = plan.description || plan.category.name;
    const done = plan.installments - plan.remaining_count;
    const fill = el('div', { class: 'progress__fill' });
    fill.style.width = `${(ratioBps(done, plan.installments) ?? 0) / 100}%`;
    const main = el('button', { class: 'item__main', type: 'button', 'aria-label': `${name}: ${done} de ${plan.installments} parcelas. Ver parcelamento` },
      el('span', { class: 'item__title', text: name }),
      el('span', { class: 'item__meta', text: `${done}/${plan.installments} · próxima ${formatDayMonth(plan.next_on)} · faltam ${money(plan.remaining_cents)}` }),
      el('span', { class: 'progress progress--thin', 'aria-hidden': 'true' }, fill));
    main.addEventListener('click', () => openPlanDetails(ctx, plan.id));
    list.append(el('li', { class: 'item' },
      el('span', { class: 'item__icon', 'aria-hidden': 'true', text: plan.category.icon }),
      main,
      el('span', { class: 'item__amount amount--expense', text: `${money(plan.installment_cents ?? 0)}/mês` }),
      el('span', { 'aria-hidden': 'true' })));
  }
  return el('section', { class: 'card card--flush' },
    el('div', { class: 'card__head' },
      el('div', {},
        el('h2', { class: 'card__title', text: 'Parcelados' }),
        el('p', { class: 'card__subtitle', text: `${money(totals.monthly_cents)} por mês · faltam ${money(totals.remaining_cents)} no total` }))),
    list);
}

function firstSteps(ctx) {
  const add = el('button', { class: 'btn btn--primary', type: 'button' }, icon('plus'), 'Adicionar o primeiro');
  add.addEventListener('click', () => openEntryForm(ctx, { kind: 'income' }));
  const couple = ctx.state.scope === 'couple';
  return emptyState({
    emoji: couple ? '💞' : '🌱',
    title: couple ? 'Nada do casal neste mês' : 'Seu espaço está vazio',
    text: couple
      ? 'Tudo o que vocês lançarem nesta aba aparece para os dois. O que está em "Meu" continua separado e privado.'
      : 'Comece pelo que entra (salário, extras) e depois registre as saídas do dia a dia. Só você vê o que lançar aqui.',
    action: add,
  });
}

export async function homeScreen(ctx) {
  const { scope, month } = ctx.state;
  const [summary, { entries }, plans] = await Promise.all([api.summary(scope, month), api.entries(scope, month), api.plans(scope)]);

  const content = entries.length
    ? el('section', { class: 'card card--flush' },
      el('div', { class: 'card__head' },
        el('h2', { class: 'card__title', text: 'Lançamentos' }),
        el('span', { class: 'card__subtitle', text: entries.length === 1 ? '1 lançamento' : `${entries.length} lançamentos` })),
      entryList(ctx, entries))
    : firstSteps(ctx);

  return [pendingInvite(ctx), hero(ctx, summary), quickActions(ctx), plansCard(ctx, plans), content];
}
