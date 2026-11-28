/**
 * Financinhas — views/horizontal.js
 * Análise horizontal: evolução mês a mês de receitas, despesas e resultado,
 * com tabela de valores ou de variação sobre o mês anterior (AH%).
 */

import { el, clear } from '../dom.js';
import { formatBRL, formatBps, formatDecimal, sumCents } from '../finance-math.js';
import { MONTHS_SHORT, MONTHS_LONG } from '../format.js';
import { horizontalVariation } from '../statements.js';
import { renderColumnChart, COLORS } from '../charts.js';
import { card, legend, dataTable, SCOPE_LABELS } from './ui.js';

const compactBRL = (cents) => formatBRL(cents, { compact: true });

function flattenRows(model) {
  const flat = [];
  for (const row of model.rows) {
    flat.push({ row, kind: row.type === 'total' ? 'total' : row.type === 'subtotal' ? 'subtotal' : 'group' });
    if (row.type === 'group') for (const child of row.children) flat.push({ row: child, kind: 'child' });
  }
  return flat;
}

export function renderHorizontal(root, ctx) {
  const { model, state } = ctx;
  const { monthly, year } = model;
  const hasData = monthly.hasData;
  clear(root);

  /* --------------------------- Gráfico de linhas --------------------------- */
  const legendNode = el('div', { class: 'chart-legend' });
  const chartNode = el('div', { class: 'chart' });
  const tableHolder = el('div');
  const chartCard = card({
    title: 'Evolução mensal',
    subtitle: `Receitas, despesas e resultado de ${year} — ${SCOPE_LABELS[ctx.filters.scope]}`,
  }, legendNode, chartNode, el('details', { class: 'chart-data' }, el('summary', { text: 'Ver dados do gráfico' }), tableHolder));
  root.append(chartCard);

  const series = [
    { label: 'Receitas', color: COLORS.series1, values: monthly.revenue },
    { label: 'Despesas', color: COLORS.series2, values: monthly.expenses },
    { label: 'Resultado', color: COLORS.series3, values: monthly.result },
  ];
  legend(legendNode, series.map((s) => ({ label: s.label, color: s.color, kind: 'line' })));
  renderColumnChart(chartNode, {
    labels: MONTHS_SHORT,
    lines: series.map((s) => ({ values: s.values, color: s.color })),
    axisFormat: compactBRL,
    selectedIndex: ctx.filters.month - 1,
    height: 220,
    ariaLabel: `Receitas, despesas e resultado mês a mês em ${year}.`,
    tooltip: (i) => ({
      title: `${MONTHS_LONG[i]} de ${year}`,
      rows: series
        .filter((s) => s.values[i] !== null)
        .map((s) => ({ value: formatBRL(s.values[i]), label: s.label, color: s.color, kind: 'line' })),
      note: hasData[i] ? undefined : 'Mês ainda sem lançamentos.',
    }),
  });
  tableHolder.append(dataTable({
    caption: 'Receitas, despesas e resultado por mês',
    columns: ['Mês', 'Receitas', 'Despesas', 'Resultado'],
    rows: MONTHS_SHORT.map((label, i) => [label, ...series.map((s) => (s.values[i] === null ? '—' : formatBRL(s.values[i])))]),
  }));

  /* ------------------------- Tabela (valores / AH%) ------------------------ */
  const modeSwitch = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Modo da tabela' },
    el('button', { class: 'segmented__item', type: 'button', 'aria-pressed': String(state.ahMode === 'values'), dataset: { mode: 'values' }, text: 'Valores (R$)' }),
    el('button', { class: 'segmented__item', type: 'button', 'aria-pressed': String(state.ahMode === 'variation'), dataset: { mode: 'variation' }, text: 'Variação % (AH)' }));
  const tableContainer = el('div', { class: 'table-scroll' });
  const tableCard = card({
    title: 'Análise horizontal',
    subtitle: state.ahMode === 'values'
      ? 'Valores mensais com sinal (receitas +, despesas −). A coluna destacada é o mês selecionado.'
      : 'Variação sobre o mês anterior. Para despesas, alta no gasto aparece em vermelho.',
    actions: modeSwitch,
  }, tableContainer);
  root.append(tableCard);

  modeSwitch.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button[data-mode]') : null;
    if (!button || button.dataset.mode === state.ahMode) return;
    state.ahMode = button.dataset.mode;
    renderHorizontal(root, ctx);
  });

  const selected = ctx.filters.month - 1;
  const header = el('tr', {},
    el('th', { scope: 'col', text: 'Conta' }),
    ...MONTHS_SHORT.map((label, i) => el('th', { scope: 'col', class: i === selected ? 'is-selected-month' : null, text: label })),
    el('th', { scope: 'col', text: state.ahMode === 'values' ? 'Acumulado' : 'Média AH' }));

  const body = el('tbody');
  for (const { row, kind } of flattenRows(model)) {
    const cells = [];
    if (state.ahMode === 'values') {
      row.actualSeries.forEach((value, i) => {
        cells.push(el('td', {
          class: ['num', i === selected ? 'is-selected-month' : null, hasData[i] ? null : 'is-future'],
          text: hasData[i] ? formatDecimal(value) : '—',
        }));
      });
      const total = sumCents(row.actualSeries.filter((_, i) => hasData[i]));
      cells.push(el('td', { class: 'num', text: formatDecimal(total) }));
    } else {
      const variations = horizontalVariation(row.actualSeries, row.polarity, hasData);
      variations.forEach((entry, i) => {
        const tone = entry.favorable === null ? 'dev--neutral' : entry.favorable ? 'dev--good' : 'dev--bad';
        cells.push(el('td', {
          class: ['num', i === selected ? 'is-selected-month' : null],
          title: entry.bps === null ? 'Sem base no mês anterior' : `${entry.favorable ? 'Favorável' : 'Desfavorável'} vs. ${MONTHS_LONG[Math.max(0, i - 1)]}`,
        }, el('span', { class: ['dev', tone], text: formatBps(entry.bps, { signDisplay: 'exceptZero' }) })));
      });
      const valid = variations.filter((entry) => entry.bps !== null).map((entry) => entry.bps);
      const average = valid.length ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length) : null;
      cells.push(el('td', { class: 'num', text: formatBps(average, { signDisplay: 'exceptZero' }) }));
    }
    body.append(el('tr', { class: kind === 'child' ? 'is-child' : kind === 'total' ? 'is-total' : 'is-group' },
      el('th', { scope: 'row', text: row.label }),
      ...cells));
  }

  tableContainer.append(el('table', { class: 'ah-table' },
    el('caption', { class: 'visually-hidden', text: `Análise horizontal de ${year}` }),
    el('thead', {}, header),
    body));
}
