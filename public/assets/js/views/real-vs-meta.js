/**
 * Financinhas — views/real-vs-meta.js
 * Aba principal: 4 KPIs, demonstrativo hierárquico (Tabela/Bridge) e o painel
 * de evolução anual com três gráficos de narrativa automática.
 */

import { el, icon, clear, qs } from '../dom.js';
import { formatBRL, formatBps } from '../finance-math.js';
import { MONTHS_SHORT, MONTHS_LONG, monthLabel } from '../format.js';
import { categoryComposition } from '../statements.js';
import { renderColumnChart, renderWaterfall, COLORS } from '../charts.js';
import { money, statusIcon, deltaBadge, compositionBadge, legend, dataTable, SCOPE_LABELS } from './ui.js';

const KPI_DEFINITIONS = [
  { key: 'revenue', label: 'Receita total', icon: 'banknote' },
  { key: 'margin', label: 'Margem · capacidade de poupança', icon: 'piggy-bank' },
  { key: 'expenses', label: 'Despesas totais', icon: 'receipt-text' },
  { key: 'result', label: 'Resultado líquido', icon: 'scale' },
];

const compactBRL = (cents) => formatBRL(cents, { compact: true });

/* ------------------------------------------------------------------------ */
/* KPIs                                                                      */
/* ------------------------------------------------------------------------ */

function kpiCard(definition, row, ctx) {
  const isExpense = definition.key === 'expenses';
  const value = isExpense ? row.displayActual : row.actual;
  const target = isExpense ? row.displayTarget : row.target;

  let meta;
  if (definition.key === 'revenue') {
    meta = row.bestMonth
      ? el('p', { class: 'kpi__meta' }, 'Melhor mês do ano: ', el('strong', { text: `${MONTHS_SHORT[row.bestMonth.month - 1]} (${compactBRL(row.bestMonth.value)})` }))
      : el('p', { class: 'kpi__meta', text: 'Sem meses com receita no ano.' });
  } else {
    meta = el('p', { class: 'kpi__meta' }, isExpense ? 'Impacto na renda: ' : 'Análise vertical: ', el('strong', { text: formatBps(row.avBps) }));
  }

  return el('article', { class: ['kpi', `kpi--${row.status}`], 'aria-label': definition.label },
    el('header', { class: 'kpi__header' },
      el('h3', { class: 'kpi__label', text: definition.label }),
      icon(definition.icon, { className: 'kpi__icon' })),
    el('p', { class: 'kpi__value num', text: formatBRL(value) }),
    meta,
    el('p', { class: 'kpi__compare' },
      deltaBadge(row.variationBps, row.status),
      el('span', { text: `vs. ${ctx.comparisonShort}` }),
      target === null ? el('span', { class: 'muted', text: '(sem base)' }) : el('span', { class: 'num', text: formatBRL(target) })));
}

export function renderKpis(container, ctx) {
  clear(container);
  for (const definition of KPI_DEFINITIONS) {
    container.append(kpiCard(definition, ctx.model.kpis[definition.key], ctx));
  }
}

/* ------------------------------------------------------------------------ */
/* Demonstrativo hierárquico (tabela)                                        */
/* ------------------------------------------------------------------------ */

function deviationCell(bps, status) {
  return el('td', { class: 'num' }, deltaBadge(bps, status, { variant: 'cell' }));
}

function rowElement(row, ctx, { level, expandable, expanded }) {
  const typeClass = `dre__row--${row.type}`;
  const label = el('span', { class: 'dre__label-inner' });

  if (expandable) {
    const toggle = el('button', {
      class: 'expander',
      type: 'button',
      'aria-expanded': String(expanded),
      'aria-label': `${expanded ? 'Recolher' : 'Expandir'} ${row.label}`,
      dataset: { toggleRow: row.id },
    }, icon(expanded ? 'square-minus' : 'square-plus'));
    label.append(toggle);
  }

  if (row.categoryId) {
    label.append(el('button', {
      class: 'row-link',
      type: 'button',
      title: `Ver lançamentos de ${row.label}`,
      dataset: { openCategory: row.categoryId },
      text: row.label,
    }));
  } else {
    label.append(el('span', { text: row.label }));
  }

  let scopeCell = el('td', { class: 'muted' });
  let attachCell = el('td');
  if (row.categoryId) {
    const transactions = ctx.txMonth.filter((tx) => tx.category_id === row.categoryId);
    const composition = categoryComposition(transactions);
    scopeCell = el('td', {}, compositionBadge(composition, ctx.membersById));
    if (composition.attachments > 0) {
      attachCell = el('td', {}, el('button', {
        class: 'attach-btn',
        type: 'button',
        'aria-label': `${composition.attachments} comprovante(s) em ${row.label}`,
        dataset: { openCategory: row.categoryId },
      }, icon('paperclip'), String(composition.attachments)));
    }
  }

  return el('tr', { class: ['dre__row', typeClass], dataset: { rowId: row.id, level } },
    el('th', { scope: 'row', class: 'dre__label' }, label),
    el('td', { class: 'dre__status' }, statusIcon(row.status)),
    el('td', { class: 'num' }, money(row.actual)),
    el('td', { class: 'num' }, money(row.target)),
    deviationCell(row.variationBps, row.status),
    el('td', { class: 'num' }, money(row.ytdActual)),
    el('td', { class: 'num' }, money(row.ytdTarget)),
    deviationCell(row.ytdVariationBps, row.ytdStatus),
    scopeCell,
    attachCell);
}

export function renderStatementTable(container, ctx) {
  const { model, state } = ctx;
  const period = monthLabel(model.year, model.month);
  const comparison = ctx.comparisonShort;

  const thead = el('thead', {},
    el('tr', { class: 'dre__band' },
      el('th', { colspan: 2, 'aria-hidden': 'true' }),
      el('th', { colspan: 3, class: 'dre__band-cell', text: `Mês · ${period}` }),
      el('th', { colspan: 3, class: 'dre__band-cell', text: 'Acumulado no ano (YTD)' }),
      el('th', { colspan: 2, 'aria-hidden': 'true' })),
    el('tr', {},
      el('th', { scope: 'col', class: 'dre__label', text: 'Conta' }),
      el('th', { scope: 'col', class: 'dre__status', text: 'Status' }),
      el('th', { scope: 'col', text: 'Realizado' }),
      el('th', { scope: 'col', text: comparison }),
      el('th', { scope: 'col', text: '% Desvio' }),
      el('th', { scope: 'col', text: 'Realizado YTD' }),
      el('th', { scope: 'col', text: `${comparison} YTD` }),
      el('th', { scope: 'col', text: '% YTD' }),
      el('th', { scope: 'col', text: 'Escopo', class: 'dre__label' }),
      el('th', { scope: 'col', class: 'dre__label' }, icon('paperclip', { title: 'Comprovantes' }))));

  const tbody = el('tbody');
  for (const row of model.rows) {
    const expandable = row.children.length > 0;
    const expanded = expandable && state.expanded.has(row.id);
    tbody.append(rowElement(row, ctx, { level: 0, expandable, expanded }));
    if (expanded) {
      for (const child of row.children) tbody.append(rowElement(child, ctx, { level: 1, expandable: false, expanded: false }));
    }
  }

  const table = el('table', { class: 'dre' },
    el('caption', { class: 'visually-hidden', text: `Demonstrativo ${SCOPE_LABELS[ctx.filters.scope]} — ${MONTHS_LONG[model.month - 1]} de ${model.year}. Valores com sinal: receitas positivas, despesas negativas. Desvio positivo é favorável.` }),
    thead, tbody);

  table.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button') : null;
    if (!target) return;
    if (target.dataset.toggleRow) {
      const id = target.dataset.toggleRow;
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      renderStatementTable(container, ctx);
      qs(`[data-toggle-row="${CSS.escape(id)}"]`, container)?.focus();
    } else if (target.dataset.openCategory) {
      ctx.actions.openCategory(target.dataset.openCategory);
    }
  });

  clear(container);
  container.append(el('div', { class: 'table-scroll' }, table));
}

/* ------------------------------------------------------------------------ */
/* Bridge (cascata)                                                          */
/* ------------------------------------------------------------------------ */

export function renderBridge(container, ctx) {
  clear(container);
  const legendNode = el('div', { class: 'chart-legend' });
  legend(legendNode, [
    { label: 'Receitas e resultado', color: COLORS.series1 },
    { label: 'Margem de poupança (subtotal)', color: COLORS.series3 },
    { label: 'Despesa (consome a renda)', color: COLORS.negative },
  ]);
  const chart = el('div', { class: 'chart' });
  const note = el('p', { class: 'card__subtitle', text: 'Como a receita do mês se transforma em resultado: cada barra vermelha é o quanto uma categoria consumiu. Clique em uma categoria para ver os lançamentos.' });
  container.append(note, legendNode, chart);
  renderWaterfall(chart, {
    steps: ctx.model.bridge,
    valueFormat: (cents) => formatBRL(cents),
    axisFormat: compactBRL,
    ariaLabel: `Cascata de ${monthLabel(ctx.model.year, ctx.model.month)}: da receita de ${formatBRL(ctx.model.kpis.revenue.actual)} ao resultado de ${formatBRL(ctx.model.kpis.result.actual)}.`,
    onSelect: (step) => step.categoryId && ctx.actions.openCategory(step.categoryId),
  });
}

/* ------------------------------------------------------------------------ */
/* Evolução anual (3 gráficos)                                               */
/* ------------------------------------------------------------------------ */

function chartTable(container, caption, columns, rows) {
  clear(container);
  container.append(dataTable({ caption, columns, rows }));
}

export function renderTrendCharts(ctx) {
  const { model } = ctx;
  const { monthly, narratives, year, month } = model;
  const inProgress = monthly.inProgressMonth;
  const target = monthly.resultTarget;
  const labelCap = ctx.comparisonLabel.charAt(0).toUpperCase() + ctx.comparisonLabel.slice(1);
  const selectedIndex = month - 1;
  const monthTitle = (i) => `${MONTHS_LONG[i]} de ${year}${inProgress === i + 1 ? ' · em andamento' : ''}`;
  const dimmed = MONTHS_SHORT.map((_, i) => inProgress === i + 1);

  /* 1) Resultado líquido mensal: barras (realizado) + linha (meta) */
  qs('[data-narrative="result"]').textContent = narratives.result;
  legend(qs('[data-legend="result"]'), target
    ? [
      { label: 'Meta batida', color: COLORS.positive },
      { label: 'Abaixo da meta', color: COLORS.negative },
      { label: labelCap, color: COLORS.target, kind: 'line' },
    ]
    : [{ label: 'Resultado realizado', color: COLORS.series1 }]);
  renderColumnChart(qs('[data-chart="result"]'), {
    labels: MONTHS_SHORT,
    bars: {
      values: monthly.result,
      colorFor: (value, i) => (target ? (value >= target[i] ? COLORS.positive : COLORS.negative) : COLORS.series1),
      dimmed,
    },
    lines: target ? [{ values: target, color: COLORS.target }] : [],
    axisFormat: compactBRL,
    selectedIndex,
    valueLabel: compactBRL,
    ariaLabel: `Resultado líquido mensal de ${year}. ${narratives.result}`,
    tooltip: (i) => {
      const value = monthly.result[i];
      const rows = [];
      if (value !== null) rows.push({ value: formatBRL(value), label: 'Resultado realizado', color: target ? (value >= target[i] ? COLORS.positive : COLORS.negative) : COLORS.series1, kind: 'bar' });
      if (target) rows.push({ value: formatBRL(target[i]), label: labelCap, color: COLORS.target, kind: 'line' });
      let note;
      if (value === null) note = 'Mês ainda sem lançamentos.';
      else if (target) note = value >= target[i] ? 'Meta batida ✓' : 'Abaixo da meta';
      return { title: monthTitle(i), rows, note };
    },
  });
  chartTable(qs('[data-chart-table="result"]'), 'Resultado líquido mensal', ['Mês', 'Realizado', labelCap], MONTHS_SHORT.map((label, i) => [
    label, monthly.result[i] === null ? '—' : formatBRL(monthly.result[i]), target ? formatBRL(target[i]) : '—',
  ]));

  /* 2) Desvio percentual: barras divergentes */
  qs('[data-narrative="variation"]').textContent = narratives.variation;
  legend(qs('[data-legend="variation"]'), [
    { label: `Acima do ${ctx.comparisonLabel}`, color: COLORS.positive },
    { label: `Abaixo do ${ctx.comparisonLabel}`, color: COLORS.negative },
  ]);
  renderColumnChart(qs('[data-chart="variation"]'), {
    labels: MONTHS_SHORT,
    bars: { values: monthly.resultVariation, colorFor: (value) => (value >= 0 ? COLORS.positive : COLORS.negative), dimmed },
    axisFormat: (bps) => formatBps(bps, { fractionDigits: 0 }),
    selectedIndex,
    valueLabel: (bps) => formatBps(bps, { signDisplay: 'exceptZero' }),
    ariaLabel: `Desvio percentual do resultado em ${year}. ${narratives.variation}`,
    emptyText: 'Sem base de comparação para calcular desvios.',
    tooltip: (i) => {
      const bps = monthly.resultVariation[i];
      return {
        title: monthTitle(i),
        rows: bps === null ? [] : [{ value: formatBps(bps, { signDisplay: 'exceptZero' }), label: `Desvio vs. ${ctx.comparisonLabel}`, color: bps >= 0 ? COLORS.positive : COLORS.negative, kind: 'bar' }],
        note: bps === null ? 'Sem desvio calculável (sem dados ou meta zero).' : bps >= 0 ? 'Resultado acima do esperado' : 'Resultado abaixo do esperado',
      };
    },
  });
  chartTable(qs('[data-chart-table="variation"]'), 'Desvio percentual mensal', ['Mês', 'Desvio'], MONTHS_SHORT.map((label, i) => [
    label, formatBps(monthly.resultVariation[i], { signDisplay: 'exceptZero' }),
  ]));

  /* 3) Acumulado no ano: barras crescentes + meta acumulada */
  qs('[data-narrative="ytd"]').textContent = narratives.ytd;
  legend(qs('[data-legend="ytd"]'), monthly.cumulativeTarget
    ? [{ label: 'Realizado acumulado', color: COLORS.series1 }, { label: `${labelCap} acumulado`, color: COLORS.target, kind: 'line' }]
    : [{ label: 'Realizado acumulado', color: COLORS.series1 }]);
  renderColumnChart(qs('[data-chart="ytd"]'), {
    labels: MONTHS_SHORT,
    bars: { values: monthly.cumulativeActual, colorFor: () => COLORS.series1, dimmed },
    lines: monthly.cumulativeTarget ? [{ values: monthly.cumulativeTarget, color: COLORS.target }] : [],
    axisFormat: compactBRL,
    selectedIndex,
    valueLabel: compactBRL,
    ariaLabel: `Resultado acumulado no ano de ${year}. ${narratives.ytd}`,
    tooltip: (i) => {
      const rows = [];
      if (monthly.cumulativeActual[i] !== null) rows.push({ value: formatBRL(monthly.cumulativeActual[i]), label: 'Realizado acumulado', color: COLORS.series1, kind: 'bar' });
      if (monthly.cumulativeTarget) rows.push({ value: formatBRL(monthly.cumulativeTarget[i]), label: `${labelCap} acumulado`, color: COLORS.target, kind: 'line' });
      return { title: monthTitle(i), rows };
    },
  });
  chartTable(qs('[data-chart-table="ytd"]'), 'Resultado acumulado no ano', ['Mês', 'Realizado', labelCap], MONTHS_SHORT.map((label, i) => [
    label,
    monthly.cumulativeActual[i] === null ? '—' : formatBRL(monthly.cumulativeActual[i]),
    monthly.cumulativeTarget ? formatBRL(monthly.cumulativeTarget[i]) : '—',
  ]));
}

/** Renderiza a aba inteira. */
export function renderRealVsMeta(ctx) {
  renderKpis(qs('[data-kpis]'), ctx);
  const tableContainer = qs('[data-statement-table]');
  const bridgeContainer = qs('[data-statement-bridge]');
  if (ctx.state.statementView === 'bridge') renderBridge(bridgeContainer, ctx);
  else renderStatementTable(tableContainer, ctx);
  renderTrendCharts(ctx);
}
