/**
 * Relatórios: para onde foi o dinheiro no mês e a evolução de 12 meses.
 */

import { el } from '../dom.js';
import { api } from '../api.js';
import { renderColumnChart, COLORS } from '../charts.js';
import { MONTHS_SHORT } from '../format.js';
import { ratioBps, formatBps } from '../finance-math.js';
import { money, monthName, monthNameShort, card, emptyState } from './ui.js';

const axisMoney = (value) => money(Math.round(value), { compact: true });
const shortLabel = (month) => MONTHS_SHORT[Number(month.slice(5, 7)) - 1];

function categoryBars(summary) {
  if (summary.categories.length === 0) {
    return emptyState({ emoji: '🧾', title: 'Nenhuma saída neste mês', text: 'Quando houver saídas, você vê aqui quanto foi para cada categoria.' });
  }
  const max = summary.categories[0].total_cents;
  const list = el('ul', { class: 'bars' });
  for (const category of summary.categories) {
    const share = ratioBps(category.total_cents, summary.expense_cents) ?? 0;
    const fill = el('div', { class: 'bar-row__fill' });
    fill.style.width = `${Math.max(2, (category.total_cents / max) * 100)}%`;
    list.append(el('li', { class: 'bar-row' },
      el('div', { class: 'bar-row__head' },
        el('span', { text: `${category.icon} ${category.name}` }),
        el('span', {},
          el('span', { class: 'bar-row__value', text: money(category.total_cents) }),
          el('span', { class: 'bar-row__share', text: ` · ${formatBps(share, { fractionDigits: 0 })}` }))),
      el('div', { class: 'bar-row__track', 'aria-hidden': 'true' }, fill)));
  }
  return list;
}

function legend(items) {
  return el('div', { class: 'legend', 'aria-hidden': 'true' },
    ...items.map(({ label, color, line }) => {
      const key = el('span', { class: ['legend__key', line ? 'legend__key--line' : null] });
      key.style.background = color;
      return el('span', { class: 'legend__item' }, key, label);
    }));
}

function tooltipFor(series, index) {
  const point = series[index];
  return {
    title: monthName(point.month),
    rows: [
      { value: money(point.income_cents), label: 'Entradas', color: COLORS.positive },
      { value: money(point.expense_cents), label: 'Saídas', color: COLORS.negative },
      { value: money(point.invested_cents), label: 'Investido', color: COLORS.series1 },
      { value: money(point.leftover_cents), label: point.leftover_cents < 0 ? 'Faltou' : 'Sobrou', kind: 'bar', color: point.leftover_cents < 0 ? COLORS.negative : COLORS.positive },
    ],
  };
}

function leftoverChart(summary) {
  const container = el('div', { class: 'chart' });
  const series = summary.series;
  const hasData = series.some((p) => p.income_cents || p.expense_cents || p.invested_cents);
  if (!hasData) return el('div', { class: 'chart-empty', text: 'Os meses aparecem aqui conforme você lança.' });
  renderColumnChart(container, {
    labels: series.map((p) => shortLabel(p.month)),
    bars: { values: series.map((p) => p.leftover_cents), colorFor: (value) => (value < 0 ? COLORS.negative : COLORS.positive) },
    axisFormat: axisMoney,
    tooltip: (index) => tooltipFor(series, index),
    ariaLabel: `Sobra de cada mês, de ${monthName(series[0].month)} a ${monthName(series.at(-1).month)}. ${monthName(summary.month)}: ${money(summary.leftover_cents)}.`,
    selectedIndex: series.length - 1,
    valueLabel: axisMoney,
  });
  return container;
}

function flowChart(summary) {
  const container = el('div', { class: 'chart' });
  const series = summary.series;
  const hasData = series.some((p) => p.income_cents || p.expense_cents);
  if (!hasData) return el('div', { class: 'chart-empty', text: 'Sem entradas e saídas no período.' });
  renderColumnChart(container, {
    labels: series.map((p) => shortLabel(p.month)),
    lines: [
      { values: series.map((p) => p.income_cents), color: COLORS.positive },
      { values: series.map((p) => p.expense_cents), color: COLORS.negative },
    ],
    axisFormat: axisMoney,
    tooltip: (index) => tooltipFor(series, index),
    ariaLabel: `Entradas e saídas de cada mês nos últimos 12 meses. ${monthName(summary.month)}: entradas ${money(summary.income_cents)}, saídas ${money(summary.expense_cents)}.`,
    selectedIndex: series.length - 1,
  });
  return container;
}

function dataTable(summary) {
  const rows = summary.series.filter((p) => p.income_cents || p.expense_cents || p.invested_cents);
  if (rows.length === 0) return null;
  return el('details', { class: 'data-details' },
    el('summary', { text: 'Ver tabela' }),
    el('div', { class: 'table-scroll' },
      el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col', text: 'Mês' }), el('th', { scope: 'col', text: 'Entradas' }), el('th', { scope: 'col', text: 'Saídas' }),
          el('th', { scope: 'col', text: 'Investido' }), el('th', { scope: 'col', text: 'Sobra' }))),
        el('tbody', {}, ...rows.map((p) => el('tr', {},
          el('th', { scope: 'row', text: `${shortLabel(p.month)}/${p.month.slice(2, 4)}` }),
          el('td', { text: money(p.income_cents) }), el('td', { text: money(p.expense_cents) }),
          el('td', { text: money(p.invested_cents) }), el('td', { class: p.leftover_cents < 0 ? 'amount--expense' : null, text: money(p.leftover_cents) })))))));
}

export async function reportsScreen(ctx) {
  const summary = await api.summary(ctx.state.scope, ctx.state.month);
  const savingsRate = summary.income_cents > 0 ? ratioBps(Math.max(0, summary.leftover_cents + summary.invested_cents), summary.income_cents) : null;

  return [
    card(`Para onde foi o dinheiro em ${monthNameShort(summary.month)}`, summary.expense_cents ? `Total de saídas: ${money(summary.expense_cents)}` : null,
      categoryBars(summary)),
    card('Sobra por mês', savingsRate === null ? 'Entradas − saídas − investimentos' : `Em ${monthNameShort(summary.month)} ${ctx.state.scope === 'couple' ? 'vocês guardaram' : 'você guardou'} ${formatBps(savingsRate, { fractionDigits: 0 })} do que entrou`,
      leftoverChart(summary)),
    card('Entradas e saídas', 'Últimos 12 meses',
      legend([{ label: 'Entradas', color: COLORS.positive, line: true }, { label: 'Saídas', color: COLORS.negative, line: true }]),
      flowChart(summary),
      dataTable(summary)),
  ];
}
