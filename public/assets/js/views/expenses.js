/**
 * Financinhas — views/expenses.js
 * Análise de despesas: acerto de contas do casal, ranking de categorias e
 * extrato granular (autor, regra de divisão, comprovante), com busca.
 */

import { el, icon, clear } from '../dom.js';
import { formatBRL, formatBps, ratioBps, negateCents, addCents, sumCents } from '../finance-math.js';
import { formatDate, monthLabel } from '../format.js';
import { computeSettlement } from '../statements.js';
import { card, person, visibilityBadge, emptyState, normalizeText, SCOPE_LABELS } from './ui.js';

const widthPercent = (bps) => `${Math.max(0, Math.min(10_000, bps ?? 0)) / 100}%`;

function settlementCard(ctx) {
  const settlement = computeSettlement(ctx.txMonth, ctx.coupleMemberIds);
  const name = (id) => ctx.membersById.get(id)?.short_name ?? id;
  const items = settlement.members.map((member) => el('div', { class: 'settle__item' },
    el('span', { class: 'settle__label', text: `${name(member.userId)} pagou do próprio bolso` }),
    el('span', { class: 'settle__value num', text: formatBRL(member.paid) }),
    el('span', { class: 'muted', text: `Parte devida: ${formatBRL(member.owed)}` })));
  const transfer = settlement.transfer
    ? el('p', { class: 'settle__transfer' }, icon('arrow-left-right'),
      el('span', {}, el('strong', { text: name(settlement.transfer.from) }), ' deve transferir ',
        el('strong', { class: 'num', text: formatBRL(settlement.transfer.cents) }), ' para ', el('strong', { text: name(settlement.transfer.to) }), '.'))
    : el('p', { class: 'settle__transfer' }, icon('circle-check'), 'Contas equilibradas neste mês.');
  const details = el('button', { class: 'btn btn--subtle', type: 'button' }, icon('info'), 'Como é calculado');
  details.addEventListener('click', () => ctx.actions.openSettlement());
  return card({
    title: 'Acerto de contas do mês',
    subtitle: 'Compara quanto cada um pagou com conta pessoal com a parte que lhe cabe pela regra de divisão.',
    actions: details,
  }, el('div', { class: 'settle' }, ...items), transfer);
}

function topCategoriesCard(ctx, expenses) {
  const totals = new Map();
  for (const tx of expenses) {
    const amount = ctx.filters.scope === 'couple' ? tx.amount_cents : tx.viewer_share_cents;
    totals.set(tx.category_id, addCents(totals.get(tx.category_id) ?? 0, amount));
  }
  const total = sumCents(totals.values());
  const ranking = Array.from(totals.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = ranking.length ? ranking[0][1] : 0;

  const list = el('ul', { class: 'av-list' },
    ...ranking.map(([categoryId, cents]) => {
      const category = ctx.categoriesById.get(categoryId);
      const share = total === 0 ? null : ratioBps(cents, total);
      return el('li', { class: 'av-row' },
        el('span', { class: 'av-row__name' }, el('button', { class: 'row-link', type: 'button', text: category?.name ?? categoryId, dataset: { openCategory: categoryId } })),
        el('span', { class: 'hbar', 'aria-hidden': 'true' }, el('span', { class: 'hbar__fill', style: { width: widthPercent(max === 0 ? 0 : ratioBps(cents, max)) } })),
        el('span', { class: 'num', text: formatBps(share) }),
        el('span', { class: 'num muted', text: '' }),
        el('span', { class: 'num', text: formatBRL(cents) }));
    }));
  list.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-open-category]') : null;
    if (button) ctx.actions.openCategory(button.dataset.openCategory);
  });
  return card({
    title: 'Onde o dinheiro foi',
    subtitle: `Maiores categorias de despesa em ${monthLabel(ctx.filters.year, ctx.filters.month)} (participação no total gasto).`,
  }, ranking.length ? list : emptyState('Sem despesas no mês selecionado.'));
}

function ledgerRows(ctx, expenses) {
  const { query, visibility, onlyAttachments } = ctx.state.expenseFilter;
  const needle = normalizeText(query.trim());
  return expenses.filter((tx) => {
    if (visibility !== 'all' && tx.visibility !== visibility) return false;
    if (onlyAttachments && !tx.attachment) return false;
    if (!needle) return true;
    const haystack = normalizeText([
      tx.description,
      ctx.categoriesById.get(tx.category_id)?.name,
      tx.account?.name,
      tx.created_by?.name,
    ].join(' '));
    return haystack.includes(needle);
  });
}

function ledgerCard(ctx, expenses) {
  const filter = ctx.state.expenseFilter;
  const isIndividual = ctx.filters.scope === 'individual';
  const tbody = el('tbody');
  const counter = el('span', { class: 'chip' });

  const search = el('input', {
    class: 'input',
    type: 'search',
    placeholder: 'Buscar por descrição, categoria, conta ou autor',
    'aria-label': 'Buscar lançamentos',
    value: filter.query,
    autocomplete: 'off',
  });
  const visibilitySelect = el('select', { class: 'select', 'aria-label': 'Filtrar por visibilidade' },
    el('option', { value: 'all', text: 'Todos os lançamentos' }),
    el('option', { value: 'shared', text: 'Somente compartilhados' }),
    isIndividual ? el('option', { value: 'private', text: 'Somente privados' }) : null);
  visibilitySelect.value = filter.visibility;
  const attachmentsToggle = el('label', { class: 'chip' },
    el('input', { type: 'checkbox', checked: filter.onlyAttachments }), 'Com comprovante');

  const paint = () => {
    const rows = ledgerRows(ctx, expenses);
    clear(tbody);
    counter.textContent = `${rows.length} de ${expenses.length} lançamento(s)`;
    if (rows.length === 0) {
      tbody.append(el('tr', {}, el('td', { colspan: isIndividual ? 9 : 8 }, emptyState('Nenhum lançamento corresponde aos filtros.', 'search'))));
      return;
    }
    for (const tx of rows) {
      const category = ctx.categoriesById.get(tx.category_id);
      tbody.append(el('tr', { dataset: { tx: tx.id } },
        el('td', { class: 'num', text: formatDate(tx.occurred_on) }),
        el('td', { class: 'ledger__desc' }, el('button', { class: 'row-link', type: 'button', text: tx.description, title: 'Ver detalhes e auditoria', dataset: { tx: tx.id } })),
        el('td', { text: category?.name ?? '—' }),
        el('td', { text: tx.account?.name ?? '—' }),
        el('td', {}, person(tx.created_by)),
        el('td', {}, visibilityBadge(tx, ctx.membersById)),
        el('td', { class: 'num', text: formatBRL(negateCents(tx.amount_cents)) }),
        isIndividual ? el('td', { class: 'num', text: formatBRL(negateCents(tx.viewer_share_cents)) }) : null,
        el('td', {}, tx.attachment ? icon('paperclip', { title: 'Possui comprovante' }) : el('span', { class: 'muted', text: '—' }))));
    }
  };

  let debounce = null;
  search.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      filter.query = search.value;
      paint();
    }, 120);
  });
  visibilitySelect.addEventListener('change', () => {
    filter.visibility = visibilitySelect.value;
    paint();
  });
  attachmentsToggle.querySelector('input').addEventListener('change', (event) => {
    filter.onlyAttachments = event.target.checked;
    paint();
  });
  tbody.addEventListener('click', (event) => {
    const rowNode = event.target instanceof Element ? event.target.closest('[data-tx]') : null;
    if (rowNode) ctx.actions.openTransaction(rowNode.dataset.tx);
  });

  const table = el('table', { class: 'ledger' },
    el('caption', { class: 'visually-hidden', text: `Despesas de ${monthLabel(ctx.filters.year, ctx.filters.month)} — ${SCOPE_LABELS[ctx.filters.scope]}` }),
    el('thead', {}, el('tr', {},
      el('th', { scope: 'col', class: 'num', text: 'Data' }),
      el('th', { scope: 'col', text: 'Descrição' }),
      el('th', { scope: 'col', text: 'Categoria' }),
      el('th', { scope: 'col', text: 'Conta' }),
      el('th', { scope: 'col', text: 'Criado por' }),
      el('th', { scope: 'col', text: 'Escopo / divisão' }),
      el('th', { scope: 'col', class: 'num', text: isIndividual ? 'Valor total' : 'Valor' }),
      isIndividual ? el('th', { scope: 'col', class: 'num', text: 'Sua parte' }) : null,
      el('th', { scope: 'col' }, icon('paperclip', { title: 'Comprovante' })))),
    tbody);

  paint();
  return card({
    title: 'Extrato de despesas',
    subtitle: 'Clique em um lançamento para ver autor, regra de divisão, histórico e comprovante.',
    actions: counter,
  }, el('div', { class: 'toolbar' }, el('div', { class: 'search' }, icon('search'), search), visibilitySelect, attachmentsToggle),
  el('div', { class: 'table-scroll' }, table));
}

export function renderExpenses(root, ctx) {
  clear(root);
  const expenses = ctx.txMonth
    .filter((tx) => tx.kind === 'expense')
    .sort((a, b) => (a.occurred_on === b.occurred_on ? b.id.localeCompare(a.id) : a.occurred_on < b.occurred_on ? 1 : -1));

  const topCard = topCategoriesCard(ctx, expenses);
  if (ctx.filters.scope === 'couple') {
    root.append(el('div', { class: 'view-grid' }, settlementCard(ctx), topCard));
  } else {
    root.append(el('p', { class: 'privacy-banner' }, icon('info'),
      `No ${SCOPE_LABELS.individual}, "Sua parte" é o valor que cabe a você pela regra de divisão de cada lançamento compartilhado.`));
    root.append(topCard);
  }
  root.append(ledgerCard(ctx, expenses));
}
