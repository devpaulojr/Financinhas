/**
 * Investimentos em "caixinhas": quanto está guardado, metas e movimentos.
 */

import { el, icon } from '../dom.js';
import { api } from '../api.js';
import { formatDate } from '../format.js';
import { ratioBps, formatBps } from '../finance-math.js';
import {
  money, emptyState, toast, confirmDialog, monthNameShort, moneyField, formError, setBusy,
} from './ui.js';
import {
  openInvestmentForm, openMoveForm, openUpdateBalanceForm, kindInfo, INVESTMENT_KINDS,
} from './forms.js';
import { replicateButton } from './replicate.js';

const MOVE_LABELS = {
  inicial: { label: 'Saldo inicial', sign: '+', className: 'amount--income', emoji: '🏁' },
  aporte: { label: 'Aporte', sign: '+', className: 'amount--income', emoji: '⬆️' },
  resgate: { label: 'Resgate', sign: '−', className: 'amount--expense', emoji: '⬇️' },
  rendimento: { label: 'Rendimento', sign: '+', className: 'amount--income', emoji: '📈' },
  perda: { label: 'Perda', sign: '−', className: 'amount--expense', emoji: '📉' },
};

const SUGGESTIONS = [
  { kind: 'reserva', name: 'Reserva de emergência' },
  { kind: 'objetivo', name: 'Viagem' },
  { kind: 'renda_fixa', name: 'Renda fixa' },
  { kind: 'tesouro', name: 'Tesouro Direto' },
];

function hero(ctx, totals, count) {
  return el('section', { class: 'hero hero--invest', 'aria-label': 'Resumo dos investimentos' },
    el('div', {},
      el('p', { class: 'hero__label', text: ctx.state.scope === 'couple' ? 'Guardado por nós dois' : 'Total guardado' }),
      el('p', { class: 'hero__value', text: money(totals.balance_cents) })),
    el('div', { class: 'hero__stats' },
      el('div', { class: 'hero__stat' }, el('span', { text: `Guardado em ${monthNameShort(ctx.state.month)}` }), el('strong', { text: money(totals.month_contributed_cents) })),
      el('div', { class: 'hero__stat' }, el('span', { text: 'Rendimentos' }), el('strong', { text: money(totals.yield_cents) })),
      el('div', { class: 'hero__stat' }, el('span', { text: 'Caixinhas' }), el('strong', { text: String(count) }))));
}

function goalProgress(investment) {
  if (!investment.goal_cents) return null;
  const reached = investment.balance_cents >= investment.goal_cents;
  const bps = Math.max(0, Math.min(10_000, ratioBps(Math.max(0, investment.balance_cents), investment.goal_cents)));
  const fill = el('div', { class: 'progress__fill' });
  fill.style.width = `${bps / 100}%`;
  return el('div', { class: 'box__progress' },
    el('div', {
      class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(bps / 100)),
      'aria-label': `Meta de ${investment.name}`,
    }, fill),
    el('div', { class: 'box__goal' },
      el('span', { text: reached ? 'Meta alcançada 🎉' : `${formatBps(bps, { fractionDigits: 0 })} da meta` }),
      el('span', { text: reached ? money(investment.goal_cents) : `faltam ${money(investment.goal_cents - investment.balance_cents)}` })));
}

function box(ctx, investment) {
  const info = kindInfo(investment.kind);
  const couple = ctx.state.scope === 'couple';
  const details = el('button', { class: 'box__head', type: 'button', 'aria-label': `${investment.name}: ${money(investment.balance_cents)}. Ver movimentos` },
    el('span', { class: 'item__icon', 'aria-hidden': 'true', text: info.emoji }),
    el('span', { class: 'box__title' },
      el('span', { class: 'box__name', text: investment.name }),
      el('span', { class: 'box__kind', text: couple ? `${info.label} · criada por ${investment.mine ? 'você' : investment.owner.name}` : info.label })),
    el('span', { class: 'box__balance', text: money(investment.balance_cents) }));
  details.addEventListener('click', () => openBoxDetails(ctx, investment));

  const action = (label, iconName, onClick, disabled = false) => {
    const button = el('button', { class: 'btn btn--soft btn--sm', type: 'button', disabled }, icon(iconName), label);
    button.addEventListener('click', onClick);
    return button;
  };
  return el('li', { class: 'box' },
    details,
    goalProgress(investment),
    el('div', { class: 'box__actions' },
      action('Aportar', 'arrow-up-right', () => openMoveForm(ctx, investment, 'aporte')),
      action('Resgatar', 'arrow-down-left', () => openMoveForm(ctx, investment, 'resgate'), investment.balance_cents <= 0),
      action('Atualizar', 'refresh-cw', () => openUpdateBalanceForm(ctx, investment))));
}

async function openBoxDetails(ctx, investment) {
  let data;
  try {
    data = await api.moves(investment.id);
  } catch (error) {
    toast(error.message, { type: 'error' });
    return;
  }
  const current = data.investment;
  const info = kindInfo(current.kind);
  const summary = el('dl', { class: 'details-list' },
    el('dt', { text: 'Saldo' }), el('dd', { class: 'amount--invest', text: money(current.balance_cents) }),
    el('dt', { text: current.shared ? 'Guardado por vocês' : 'Guardado por você' }), el('dd', { text: money(current.contributed_cents) }),
    el('dt', { text: 'Rendimentos' }), el('dd', { text: money(current.yield_cents) }),
    current.goal_cents ? el('dt', { text: 'Meta' }) : null, current.goal_cents ? el('dd', { text: money(current.goal_cents) }) : null,
    el('dt', { text: 'Tipo' }), el('dd', { text: `${info.emoji} ${info.label}` }),
    el('dt', { text: 'Quem vê' }), el('dd', { text: current.shared ? 'Nós dois' : 'Só você (privado)' }));

  const moves = el('ul', { class: 'list', 'aria-label': 'Movimentos' });
  for (const move of data.moves) {
    const kind = MOVE_LABELS[move.type];
    let remove = el('span', { 'aria-hidden': 'true' });
    if (move.can_delete) {
      remove = el('button', { class: 'icon-btn icon-btn--subtle', type: 'button', 'aria-label': `Remover ${kind.label.toLowerCase()} de ${money(move.amount_cents)}` }, icon('trash-2'));
      remove.addEventListener('click', async () => {
        const ok = await confirmDialog({ title: `Remover ${kind.label.toLowerCase()}?`, text: `${money(move.amount_cents)} em ${formatDate(move.occurred_on)}. O saldo da caixinha será recalculado.`, okLabel: 'Remover' });
        if (!ok) return;
        try {
          await api.deleteMove(move.id);
          toast('Movimento removido.');
          ctx.refresh();
          openBoxDetails(ctx, investment);
        } catch (error) {
          toast(error.message, { type: 'error' });
        }
      });
    }
    moves.append(el('li', { class: 'item' },
      el('span', { class: 'item__icon', 'aria-hidden': 'true', text: kind.emoji }),
      el('span', { class: 'item__main' },
        el('span', { class: 'item__title', text: move.note || kind.label }),
        el('span', { class: 'item__meta', text: `${kind.label} · ${formatDate(move.occurred_on)}${current.shared ? ` · ${move.author.name}` : ''}` })),
      el('span', { class: ['item__amount', kind.className], text: `${kind.sign} ${money(move.amount_cents)}` }),
      remove));
  }

  const actions = el('div', { class: 'actions-row' });
  if (current.can_edit) {
    const edit = el('button', { class: 'btn btn--ghost', type: 'button' }, icon('pencil'), 'Renomear / meta');
    edit.addEventListener('click', () => openEditBox(ctx, current));
    actions.append(edit);
  }
  if (current.can_delete) {
    const remove = el('button', { class: 'btn btn--danger', type: 'button' }, icon('trash-2'), 'Excluir caixinha');
    remove.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Excluir caixinha?', text: `"${current.name}" e todos os movimentos dela deixam de aparecer. Saldo atual: ${money(current.balance_cents)}.`, okLabel: 'Excluir' });
      if (!ok) return;
      try {
        await api.deleteInvestment(current.id);
        toast('Caixinha excluída.');
        ctx.sheet.close();
        ctx.refresh();
      } catch (error) {
        toast(error.message, { type: 'error' });
      }
    });
    actions.append(remove);
  }

  ctx.sheet.open(`${info.emoji} ${current.name}`,
    summary,
    el('h3', { class: 'sheet__subtitle', text: 'Movimentos' }),
    data.moves.length ? moves : el('p', { class: 'form-hint', text: 'Nenhum movimento ainda. Use "Aportar" para guardar o primeiro valor.' }),
    actions.childElementCount ? actions : null);
}

function openEditBox(ctx, investment) {
  const name = el('input', { class: 'input', type: 'text', maxlength: 40, value: investment.name, required: true });
  const goal = moneyField({ label: 'Meta (deixe R$ 0,00 para sem meta)', initialCents: investment.goal_cents ?? 0 });
  const submit = el('button', { class: 'btn btn--primary btn--block', type: 'submit', text: 'Salvar' });
  const form = el('form', { class: 'form', novalidate: true },
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Nome' }), name),
    goal.wrapper, submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    setBusy(submit, true);
    try {
      await api.updateInvestment(investment.id, { name: name.value, goal_cents: goal.cents > 0 ? goal.cents : null });
      toast('Caixinha atualizada.');
      ctx.sheet.close();
      ctx.refresh();
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });
  ctx.sheet.open('Editar caixinha', form);
}

function emptyBoxes(ctx) {
  const suggestions = el('div', { class: 'chips chips--center', role: 'group', 'aria-label': 'Sugestões de caixinha' });
  for (const suggestion of SUGGESTIONS) {
    const chip = el('button', { class: 'chip', type: 'button' },
      el('span', { class: 'chip__emoji', 'aria-hidden': 'true', text: kindInfo(suggestion.kind).emoji }), suggestion.name);
    chip.addEventListener('click', () => openInvestmentForm(ctx, { preset: suggestion }));
    suggestions.append(chip);
  }
  const create = el('button', { class: 'btn btn--primary', type: 'button' }, icon('plus'), 'Criar caixinha');
  create.addEventListener('click', () => openInvestmentForm(ctx));
  return el('section', { class: 'card' },
    emptyState({
      emoji: '🐷',
      title: ctx.state.scope === 'couple' ? 'Nenhuma caixinha do casal' : 'Nenhuma caixinha ainda',
      text: 'Crie uma caixinha para cada objetivo: reserva de emergência, viagem, aposentadoria… Escolha uma sugestão ou crie a sua.',
      action: create,
    }),
    suggestions);
}

function howItWorks() {
  return el('details', { class: 'card tips' },
    el('summary', { class: 'card__title', text: 'Como funcionam as caixinhas?' }),
    el('ul', { class: 'share-steps' },
      el('li', { text: 'Aportar: você guardou dinheiro. Sai da sobra do mês da mesma aba (caixinha do "Meu" desconta do "Meu"; do "Nós dois", do "Nós dois").' }),
      el('li', { text: 'O valor que já tinha guardado ao criar a caixinha também sai da sobra do mês.' }),
      el('li', { text: 'Resgatar: você tirou dinheiro da caixinha.' }),
      el('li', { text: 'Atualizar: digite o saldo que o banco mostra hoje; a diferença entra como rendimento (ou perda).' }),
      el('li', { text: `Tipos disponíveis: ${INVESTMENT_KINDS.map((k) => k.label.replace(/ \(.+\)$/, '')).join(', ')}.` })));
}

export async function investmentsScreen(ctx) {
  const { investments, totals } = await api.investments(ctx.state.scope, ctx.state.month);
  const nodes = [hero(ctx, totals, investments.length)];
  if (investments.length === 0) {
    nodes.push(emptyBoxes(ctx));
  } else {
    const list = el('ul', { class: 'boxes', 'aria-label': 'Caixinhas' });
    for (const investment of investments) list.append(box(ctx, investment));
    nodes.push(list);
    const replicate = replicateButton(ctx, 'Replicar aportes do mês em "Nós dois"');
    if (replicate) nodes.push(el('div', { class: 'actions-row actions-row--end' }, replicate));
  }
  nodes.push(howItWorks());
  return nodes;
}
