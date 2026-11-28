/**
 * Financinhas — views/vertical.js
 * Análise vertical: peso de cada categoria sobre a receita do mês (AV%) e do
 * acumulado no ano, mais a referência 50/30/20.
 */

import { el, icon, clear } from '../dom.js';
import { formatBRL, formatBps, ratioBps } from '../finance-math.js';
import { monthLabel } from '../format.js';
import { fiftyThirtyTwenty, GROUP_DEFINITIONS } from '../statements.js';
import { card, emptyState, SCOPE_LABELS } from './ui.js';

/** Largura (%) para exibição — conversão de bps só na camada visual. */
const widthPercent = (bps) => `${Math.max(0, Math.min(10_000, bps ?? 0)) / 100}%`;

function meterStatus(item) {
  if (item.actualBps === null) return 'neutral';
  const distance = item.lowerIsBetter ? item.actualBps - item.guideBps : item.guideBps - item.actualBps;
  if (distance <= 0) return 'good';
  if (distance <= 500) return 'warn';
  return 'bad';
}

const METER_TEXT = {
  good: { icon: 'circle-check', text: 'Dentro da referência' },
  warn: { icon: 'triangle-alert', text: 'Perto do limite da referência' },
  bad: { icon: 'circle-x', text: 'Fora da referência' },
  neutral: { icon: 'minus', text: 'Sem receita no mês para comparar' },
};

function meter(item) {
  const status = meterStatus(item);
  return el('div', { class: 'meter' },
    el('div', { class: 'meter__head' },
      el('span', { class: 'meter__label', text: item.label }),
      el('span', { class: 'num' }, el('strong', { text: formatBps(item.actualBps) }), el('span', { class: 'muted', text: ` · ref. ${formatBps(item.guideBps, { fractionDigits: 0 })}` }))),
    el('div', {
      class: 'meter__track',
      role: 'meter',
      'aria-label': item.label,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': item.actualBps === null ? '0' : String(Math.max(0, Math.min(10_000, item.actualBps)) / 100),
      'aria-valuetext': `${formatBps(item.actualBps)} da receita; referência ${formatBps(item.guideBps, { fractionDigits: 0 })}`,
    },
    el('span', { class: ['meter__fill', `meter__fill--${status === 'neutral' ? 'warn' : status}`], style: { width: widthPercent(item.actualBps) } }),
    el('span', { class: 'meter__guide', style: { left: widthPercent(item.guideBps) } })),
    el('p', { class: 'meter__foot' }, icon(METER_TEXT[status].icon), METER_TEXT[status].text));
}

function avRow(row, revenueMonth, revenueYtd, ctx, maxBps) {
  const monthBps = revenueMonth === 0 ? null : ratioBps(Math.abs(row.actual), revenueMonth);
  const ytdBps = revenueYtd === 0 ? null : ratioBps(Math.abs(row.ytdActual), revenueYtd);
  const scaled = (bps) => (bps === null || maxBps === 0 ? 0 : Math.round((bps * 10_000) / maxBps));
  const link = row.categoryId
    ? el('button', { class: 'row-link', type: 'button', text: row.label, title: `Ver lançamentos de ${row.label}`, dataset: { openCategory: row.categoryId } })
    : el('span', { text: row.label });
  return el('li', { class: 'av-row' },
    el('span', { class: 'av-row__name' }, link),
    el('span', { class: 'hbar', 'aria-hidden': 'true' },
      el('span', { class: ['hbar__fill', row.group === 'income' ? 'hbar__fill--income' : null], style: { width: widthPercent(scaled(monthBps)) } }),
      ytdBps !== null ? el('span', { class: 'hbar__marker', style: { left: widthPercent(scaled(ytdBps)) }, title: 'AV% acumulado no ano' }) : null),
    el('span', { class: 'num', text: formatBps(monthBps) }),
    el('span', { class: 'num muted', text: formatBps(ytdBps) }),
    el('span', { class: 'num', text: formatBRL(row.actual) }));
}

function avList(rows, ctx, revenueMonth, revenueYtd) {
  const values = rows.flatMap((row) => [
    revenueMonth === 0 ? 0 : ratioBps(Math.abs(row.actual), revenueMonth),
    revenueYtd === 0 ? 0 : ratioBps(Math.abs(row.ytdActual), revenueYtd),
  ]);
  const maxBps = Math.max(1, ...values);
  const list = el('ul', { class: 'av-list' },
    el('li', { class: 'av-row av-row--head', 'aria-hidden': 'true' },
      el('span', { text: 'Categoria' }), el('span', { text: 'Peso no mês (marca = ano)' }), el('span', { class: 'num', text: 'AV mês' }), el('span', { class: 'num', text: 'AV ano' }), el('span', { class: 'num', text: 'Valor' })),
    ...rows.map((row) => avRow(row, revenueMonth, revenueYtd, ctx, maxBps)));
  list.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-open-category]') : null;
    if (button) ctx.actions.openCategory(button.dataset.openCategory);
  });
  return list;
}

export function renderVertical(root, ctx) {
  const { model } = ctx;
  clear(root);
  const revenueMonth = model.kpis.revenue.actual;
  const revenueYtd = model.kpis.revenue.ytdActual;
  const period = monthLabel(model.year, model.month);

  const meters = fiftyThirtyTwenty(model);
  const guideCard = card({
    title: 'Referência 50/30/20',
    subtitle: `Distribuição da receita de ${period}: necessidades até 50%, desejos até 30% e ao menos 20% para poupança.`,
  }, el('div', { class: 'meter-list' }, ...meters.map(meter)));

  const fixedRow = model.rows.find((row) => row.id === GROUP_DEFINITIONS.fixed.id);
  const variableRow = model.rows.find((row) => row.id === GROUP_DEFINITIONS.variable.id);
  const incomeRow = model.rows.find((row) => row.id === GROUP_DEFINITIONS.income.id);
  const expenseRows = [...fixedRow.children, ...variableRow.children]
    .filter((row) => row.actual !== 0 || row.ytdActual !== 0)
    .sort((a, b) => Math.abs(b.actual) - Math.abs(a.actual));

  const incomeCard = card({
    title: 'Composição da receita',
    subtitle: `Participação de cada fonte na receita — ${SCOPE_LABELS[ctx.filters.scope]}`,
  }, incomeRow.children.length
    ? avList(incomeRow.children.filter((row) => row.actual !== 0 || row.ytdActual !== 0), ctx, revenueMonth, revenueYtd)
    : emptyState('Sem receitas no período.'));

  const expensesCard = card({
    title: 'Peso de cada despesa na receita',
    subtitle: `Análise vertical (AV%) de ${period}: quanto da receita cada categoria consumiu. A marca branca indica o peso no acumulado do ano.`,
  }, revenueMonth === 0
    ? emptyState('Sem receita no mês: a análise vertical não pode ser calculada.')
    : avList(expenseRows, ctx, revenueMonth, revenueYtd));

  root.append(
    el('div', { class: 'view-grid' }, guideCard, incomeCard),
    expensesCard,
  );
}
