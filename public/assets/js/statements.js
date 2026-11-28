/**
 * Financinhas — statements.js
 * ---------------------------------------------------------------------------
 * Motor do demonstrativo (DRE pessoal/casal). Funções puras, sem DOM, sem rede:
 * recebem lançamentos e metas já autorizados pela API e devolvem o modelo que a
 * interface desenha. Todo cálculo é feito em centavos inteiros/basis points.
 *
 * Convenção de sinais (igual à da planilha de referência):
 *   receitas  +   despesas  −   resultado = soma com sinal
 * Assim "maior é melhor" em todas as linhas e o desvio
 *   (realizado − meta) / |meta|
 * é sempre de FAVORABILIDADE: positivo = favorável, negativo = desfavorável.
 */

import { addCents, negateCents, ratioBps, variationBps, sumCents, formatBRL, formatBps } from './finance-math.js';
import { parseISODate, monthLabel } from './format.js';

export const STATUS = Object.freeze({ GOOD: 'good', WARN: 'warn', BAD: 'bad', NEUTRAL: 'neutral' });

export const GROUP_DEFINITIONS = Object.freeze({
  income: Object.freeze({ id: 'g:income', label: '(+) RECEITAS', polarity: 'income' }),
  fixed: Object.freeze({ id: 'g:fixed', label: '(−) DESPESAS FIXAS', polarity: 'expense' }),
  variable: Object.freeze({ id: 'g:variable', label: '(−) DESPESAS VARIÁVEIS', polarity: 'expense' }),
});

const MAX_BRIDGE_STEPS_PER_GROUP = 6;

const zeros = () => new Array(12).fill(0);

function addSeries(a, b) {
  return a.map((value, index) => addCents(value, b[index]));
}

function prefixSum(series, untilIndex) {
  let total = 0;
  for (let i = 0; i <= untilIndex; i += 1) total = addCents(total, series[i]);
  return total;
}

/** Status de uma variação de favorabilidade, com tolerância (bps) para "atenção". */
export function statusFromVariation(bps, toleranceBps) {
  if (bps === null || bps === undefined) return STATUS.NEUTRAL;
  // Desvios menores que 0,05% aparecem como "0,0%": tratados como dentro da meta.
  if (bps > -5) return STATUS.GOOD;
  if (bps >= -toleranceBps) return STATUS.WARN;
  return STATUS.BAD;
}

/* ------------------------------------------------------------------------ */
/* Privacidade (defesa em profundidade)                                      */
/* ------------------------------------------------------------------------ */

/**
 * Garante o isolamento de escopo mesmo que a API devolva algo indevido:
 *  - casal: somente visibility === 'shared';
 *  - individual: privados do próprio usuário + compartilhados em que ele tem parte.
 * @returns {{kept: object[], dropped: number}}
 */
export function enforceScopePrivacy(transactions, { scope, viewerId }) {
  const kept = [];
  let dropped = 0;
  for (const tx of transactions) {
    let allowed;
    if (scope === 'couple') allowed = tx.visibility === 'shared';
    else if (tx.visibility === 'private') allowed = tx.owner?.id === viewerId;
    else allowed = tx.visibility === 'shared' && Number.isSafeInteger(tx.viewer_share_cents) && tx.viewer_share_cents !== 0;
    if (allowed) kept.push(tx);
    else dropped += 1;
  }
  return { kept, dropped };
}

/** Valor do lançamento no escopo: casal = 100%; individual = parte do usuário. */
export function scopedAmount(tx, scope) {
  return scope === 'couple' ? tx.amount_cents : tx.viewer_share_cents;
}

function signedValue(tx, category, scope) {
  const amount = scopedAmount(tx, scope);
  return category.group === 'fixed' || category.group === 'variable' ? negateCents(amount) : amount;
}

/** Map<categoryId, number[12]> com valores com sinal do ano informado. */
export function aggregateByCategoryMonth(transactions, { scope, year, categoriesById }) {
  const matrix = new Map();
  for (const tx of transactions) {
    const date = parseISODate(tx.occurred_on);
    if (date.year !== year) continue;
    const category = categoriesById.get(tx.category_id);
    if (!category) continue;
    let row = matrix.get(category.id);
    if (!row) {
      row = zeros();
      matrix.set(category.id, row);
    }
    row[date.month - 1] = addCents(row[date.month - 1], signedValue(tx, category, scope));
  }
  return matrix;
}

/** Map<categoryId, number[12]> das metas (orçamento) com sinal. */
export function aggregateBudgets(budgets, { year, categoriesById }) {
  const matrix = new Map();
  for (const budget of budgets) {
    if (budget.year !== year) continue;
    const category = categoriesById.get(budget.category_id);
    if (!category) continue;
    let row = matrix.get(category.id);
    if (!row) {
      row = zeros();
      matrix.set(category.id, row);
    }
    const value = category.group === 'fixed' || category.group === 'variable' ? negateCents(budget.amount_cents) : budget.amount_cents;
    row[budget.month - 1] = addCents(row[budget.month - 1], value);
  }
  return matrix;
}

/* ------------------------------------------------------------------------ */
/* Modelo do demonstrativo                                                   */
/* ------------------------------------------------------------------------ */

function makeRow({ id, type, label, actualSeries, targetSeries, monthIndex, toleranceBps, revenueMonth, revenueYtd, polarity = 'income', categoryId = null, group = null }) {
  const actual = actualSeries[monthIndex];
  const target = targetSeries ? targetSeries[monthIndex] : null;
  const ytdActual = prefixSum(actualSeries, monthIndex);
  const ytdTarget = targetSeries ? prefixSum(targetSeries, monthIndex) : null;
  const monthVariation = target === null ? null : variationBps(actual, target);
  const ytdVariation = ytdTarget === null ? null : variationBps(ytdActual, ytdTarget);
  return {
    id,
    type,
    label,
    group,
    categoryId,
    polarity,
    actualSeries,
    targetSeries,
    actual,
    target,
    variationBps: monthVariation,
    status: statusFromVariation(monthVariation, toleranceBps),
    ytdActual,
    ytdTarget,
    ytdVariationBps: ytdVariation,
    ytdStatus: statusFromVariation(ytdVariation, toleranceBps),
    avBps: revenueMonth === 0 ? null : ratioBps(polarity === 'expense' ? Math.abs(actual) : actual, revenueMonth),
    ytdAvBps: revenueYtd === 0 ? null : ratioBps(polarity === 'expense' ? Math.abs(ytdActual) : ytdActual, revenueYtd),
    children: [],
  };
}

function hasAnyValue(series) {
  return Boolean(series) && series.some((value) => value !== 0);
}

/**
 * Constrói o modelo completo do painel "Real vs. Meta".
 * @param {object} input
 * @param {object[]} input.categories            categorias do workspace
 * @param {object[]} input.transactions          lançamentos do ano (já no escopo)
 * @param {null | {kind: 'budget', budgets: object[]} | {kind: 'previous_year', transactions: object[]}} input.comparison
 * @param {number} input.year
 * @param {number} input.month                   1..12 (mês selecionado)
 * @param {'couple'|'individual'} input.scope
 * @param {number} input.lastDataMonth           último mês com dados (0..12)
 * @param {number|null} input.inProgressMonth    mês corrente ainda aberto (ou null)
 * @param {number} input.toleranceBps
 * @param {string} input.comparisonLabel         ex.: 'orçado' | 'ano anterior'
 */
export function buildStatementModel(input) {
  const { categories, transactions, comparison, year, month, scope, lastDataMonth, inProgressMonth, toleranceBps, comparisonLabel } = input;
  const monthIndex = month - 1;
  const categoriesById = new Map(categories.map((category) => [category.id, category]));
  const actual = aggregateByCategoryMonth(transactions, { scope, year, categoriesById });
  let target = null;
  if (comparison?.kind === 'budget') target = aggregateBudgets(comparison.budgets, { year, categoriesById });
  if (comparison?.kind === 'previous_year') {
    target = aggregateByCategoryMonth(comparison.transactions, { scope, year: year - 1, categoriesById });
  }

  const sorted = [...categories].sort((a, b) => a.order - b.order);
  const groupSeries = (groupId, matrix) => sorted
    .filter((category) => category.group === groupId)
    .reduce((acc, category) => addSeries(acc, matrix.get(category.id) ?? zeros()), zeros());

  const incomeActual = groupSeries('income', actual);
  const fixedActual = groupSeries('fixed', actual);
  const variableActual = groupSeries('variable', actual);
  const allocationActual = groupSeries('allocation', actual);
  const marginActual = addSeries(incomeActual, fixedActual);
  const resultActual = addSeries(marginActual, variableActual);
  const freeActual = resultActual.map((value, i) => addCents(value, negateCents(allocationActual[i])));

  const incomeTarget = target ? groupSeries('income', target) : null;
  const fixedTarget = target ? groupSeries('fixed', target) : null;
  const variableTarget = target ? groupSeries('variable', target) : null;
  const allocationTarget = target ? groupSeries('allocation', target) : null;
  const marginTarget = target ? addSeries(incomeTarget, fixedTarget) : null;
  const resultTarget = target ? addSeries(marginTarget, variableTarget) : null;
  const freeTarget = target ? resultTarget.map((value, i) => addCents(value, negateCents(allocationTarget[i]))) : null;

  const revenueMonth = incomeActual[monthIndex];
  const revenueYtd = prefixSum(incomeActual, monthIndex);
  const common = { monthIndex, toleranceBps, revenueMonth, revenueYtd };

  const categoryRows = (groupId, polarity) => sorted
    .filter((category) => category.group === groupId)
    .filter((category) => hasAnyValue(actual.get(category.id)) || hasAnyValue(target?.get(category.id)))
    .map((category) => makeRow({
      ...common,
      id: `c:${category.id}`,
      type: 'category',
      label: category.name,
      categoryId: category.id,
      group: groupId,
      polarity,
      actualSeries: actual.get(category.id) ?? zeros(),
      targetSeries: target ? (target.get(category.id) ?? zeros()) : null,
    }));

  const incomeRow = makeRow({ ...common, id: GROUP_DEFINITIONS.income.id, type: 'group', label: GROUP_DEFINITIONS.income.label, group: 'income', actualSeries: incomeActual, targetSeries: incomeTarget });
  incomeRow.children = categoryRows('income', 'income');

  const fixedRow = makeRow({ ...common, id: GROUP_DEFINITIONS.fixed.id, type: 'group', label: GROUP_DEFINITIONS.fixed.label, group: 'fixed', polarity: 'expense', actualSeries: fixedActual, targetSeries: fixedTarget });
  fixedRow.children = categoryRows('fixed', 'expense');

  const marginRow = makeRow({ ...common, id: 't:margin', type: 'subtotal', label: '(=) MARGEM DE POUPANÇA', actualSeries: marginActual, targetSeries: marginTarget });

  const variableRow = makeRow({ ...common, id: GROUP_DEFINITIONS.variable.id, type: 'group', label: GROUP_DEFINITIONS.variable.label, group: 'variable', polarity: 'expense', actualSeries: variableActual, targetSeries: variableTarget });
  variableRow.children = categoryRows('variable', 'expense');

  const resultRow = makeRow({ ...common, id: 't:result', type: 'total', label: '(=) RESULTADO LÍQUIDO', actualSeries: resultActual, targetSeries: resultTarget });
  resultRow.children = [
    ...categoryRows('allocation', 'income').map((row) => ({ ...row, label: `Destinado a: ${row.label}` })),
    makeRow({ ...common, id: 't:free', type: 'derived', label: 'Saldo livre (não alocado)', actualSeries: freeActual, targetSeries: freeTarget }),
  ];

  const rows = [incomeRow, fixedRow, marginRow, variableRow, resultRow];

  /* ---------------------------- KPIs ---------------------------- */
  const expensesActual = addSeries(fixedActual, variableActual);
  const expensesTarget = target ? addSeries(fixedTarget, variableTarget) : null;
  const monthsWithData = Array.from({ length: 12 }, (_, i) => i + 1 <= lastDataMonth);
  let bestMonth = null;
  incomeActual.forEach((value, i) => {
    if (!monthsWithData[i]) return;
    if (!bestMonth || value > bestMonth.value) bestMonth = { month: i + 1, value };
  });

  const expenseRowView = makeRow({ ...common, id: 'k:expenses', type: 'kpi', label: 'Despesas totais', polarity: 'expense', actualSeries: expensesActual, targetSeries: expensesTarget });
  const kpis = {
    revenue: { ...incomeRow, bestMonth },
    margin: marginRow,
    expenses: { ...expenseRowView, displayActual: Math.abs(expenseRowView.actual), displayTarget: expenseRowView.target === null ? null : Math.abs(expenseRowView.target) },
    result: resultRow,
  };

  /* ------------------------ Séries mensais ----------------------- */
  const resultVariation = resultActual.map((value, i) => (monthsWithData[i] && resultTarget ? variationBps(value, resultTarget[i]) : null));
  const cumulativeActual = [];
  const cumulativeTarget = [];
  resultActual.reduce((acc, value, i) => {
    const next = addCents(acc, value);
    cumulativeActual.push(monthsWithData[i] ? next : null);
    return next;
  }, 0);
  if (resultTarget) {
    resultTarget.reduce((acc, value) => {
      const next = addCents(acc, value);
      cumulativeTarget.push(next);
      return next;
    }, 0);
  }

  const monthly = {
    hasData: monthsWithData,
    inProgressMonth,
    revenue: incomeActual.map((v, i) => (monthsWithData[i] ? v : null)),
    expenses: expensesActual.map((v, i) => (monthsWithData[i] ? Math.abs(v) : null)),
    result: resultActual.map((v, i) => (monthsWithData[i] ? v : null)),
    resultTarget,
    resultVariation,
    cumulativeActual,
    cumulativeTarget: resultTarget ? cumulativeTarget : null,
  };

  return {
    year,
    month,
    scope,
    rows,
    kpis,
    monthly,
    bridge: buildBridge({ rows, revenue: revenueMonth, margin: marginActual[monthIndex], result: resultActual[monthIndex] }),
    narratives: buildNarratives({ year, month, monthly, resultTarget, comparisonLabel, lastDataMonth, inProgressMonth, ytd: resultRow }),
    hasComparison: Boolean(target),
  };
}

/* ------------------------------------------------------------------------ */
/* Bridge (cascata) — da receita ao resultado                                */
/* ------------------------------------------------------------------------ */

function bridgeStepsForGroup(groupRow, otherLabel) {
  const items = groupRow.children
    .filter((row) => row.actual !== 0)
    .sort((a, b) => Math.abs(b.actual) - Math.abs(a.actual));
  const head = items.slice(0, MAX_BRIDGE_STEPS_PER_GROUP).map((row) => ({ id: row.id, label: row.label, value: row.actual, categoryId: row.categoryId }));
  const tail = items.slice(MAX_BRIDGE_STEPS_PER_GROUP);
  if (tail.length > 0) {
    head.push({ id: `${groupRow.id}:other`, label: `${otherLabel} (${tail.length})`, value: sumCents(tail, (row) => row.actual), categoryId: null });
  }
  return head;
}

export function buildBridge({ rows, revenue, margin, result }) {
  const fixedRow = rows.find((row) => row.id === GROUP_DEFINITIONS.fixed.id);
  const variableRow = rows.find((row) => row.id === GROUP_DEFINITIONS.variable.id);
  const steps = [{ id: 'b:revenue', label: 'Receitas', kind: 'total', start: 0, end: revenue, value: revenue }];
  let running = revenue;
  for (const step of bridgeStepsForGroup(fixedRow, 'Outras fixas')) {
    steps.push({ ...step, kind: 'delta', start: running, end: addCents(running, step.value) });
    running = addCents(running, step.value);
  }
  steps.push({ id: 'b:margin', label: 'Margem de poupança', kind: 'subtotal', start: 0, end: margin, value: margin });
  running = margin;
  for (const step of bridgeStepsForGroup(variableRow, 'Outras variáveis')) {
    steps.push({ ...step, kind: 'delta', start: running, end: addCents(running, step.value) });
    running = addCents(running, step.value);
  }
  steps.push({ id: 'b:result', label: 'Resultado líquido', kind: 'total', start: 0, end: result, value: result });
  return steps;
}

/* ------------------------------------------------------------------------ */
/* Narrativas automáticas dos gráficos                                       */
/* ------------------------------------------------------------------------ */

function buildNarratives({ year, month, monthly, resultTarget, comparisonLabel, lastDataMonth, inProgressMonth, ytd }) {
  const closedMonths = [];
  for (let m = 1; m <= lastDataMonth; m += 1) {
    if (m !== inProgressMonth) closedMonths.push(m);
  }
  const narratives = {};

  if (!resultTarget) {
    narratives.result = `Resultado líquido mês a mês em ${year} (sem base de comparação para este filtro).`;
  } else if (closedMonths.length === 0) {
    narratives.result = `${year} ainda não tem meses fechados para comparar com o ${comparisonLabel}.`;
  } else {
    const hits = closedMonths.filter((m) => monthly.result[m - 1] >= resultTarget[m - 1]).length;
    const misses = closedMonths.length - hits;
    narratives.result = `Em ${year}, a meta foi batida em ${hits} de ${closedMonths.length} meses fechados`
      + (misses > 0 ? ` e ficou abaixo do ${comparisonLabel} em ${misses}.` : ' — todos dentro da meta.');
  }

  const variations = closedMonths
    .map((m) => ({ m, bps: monthly.resultVariation[m - 1] }))
    .filter((entry) => entry.bps !== null);
  if (variations.length === 0) {
    narratives.variation = `Desvio percentual do resultado vs. ${comparisonLabel}: sem meses comparáveis.`;
  } else {
    const worst = variations.reduce((a, b) => (b.bps < a.bps ? b : a));
    const best = variations.reduce((a, b) => (b.bps > a.bps ? b : a));
    narratives.variation = `O pior mês foi ${monthLabel(year, worst.m)} (${formatBps(worst.bps, { signDisplay: 'exceptZero' })} vs. ${comparisonLabel}); `
      + `o melhor, ${monthLabel(year, best.m)} (${formatBps(best.bps, { signDisplay: 'exceptZero' })}).`;
  }

  const ytdValue = formatBRL(ytd.ytdActual, { compact: Math.abs(ytd.ytdActual) >= 1_000_000 });
  if (ytd.ytdVariationBps === null) {
    narratives.ytd = `No acumulado até ${monthLabel(year, month)}, o resultado é ${ytdValue}.`;
  } else {
    const direction = ytd.ytdVariationBps >= 0 ? 'acima' : 'abaixo';
    narratives.ytd = `No acumulado até ${monthLabel(year, month)}, o resultado é ${ytdValue} — `
      + `${formatBps(Math.abs(ytd.ytdVariationBps))} ${direction} do ${comparisonLabel}.`;
  }
  return narratives;
}

/* ------------------------------------------------------------------------ */
/* Análises complementares                                                   */
/* ------------------------------------------------------------------------ */

/**
 * Análise horizontal: variação mês a mês (AH%). Para linhas de despesa mede o
 * crescimento da magnitude (gasto subiu = AH positivo, desfavorável).
 * @returns {{bps: number|null, favorable: boolean|null}[]}
 */
export function horizontalVariation(series, polarity, hasData) {
  return series.map((value, i) => {
    if (i === 0 || !hasData[i] || !hasData[i - 1]) return { bps: null, favorable: null };
    const previous = series[i - 1];
    if (polarity === 'expense') {
      const bps = variationBps(Math.abs(value), Math.abs(previous));
      return { bps, favorable: bps === null ? null : bps <= 0 };
    }
    const bps = variationBps(value, previous);
    return { bps, favorable: bps === null ? null : bps >= 0 };
  });
}

/** Referência 50/30/20: necessidades (fixas), desejos (variáveis), poupança (resultado). */
export function fiftyThirtyTwenty(model) {
  const revenue = model.kpis.revenue.actual;
  const fixed = model.rows.find((row) => row.id === GROUP_DEFINITIONS.fixed.id).actual;
  const variable = model.rows.find((row) => row.id === GROUP_DEFINITIONS.variable.id).actual;
  const result = model.kpis.result.actual;
  const share = (value) => (revenue === 0 ? null : ratioBps(value, revenue));
  return [
    { id: 'needs', label: 'Necessidades (despesas fixas)', guideBps: 5000, actualBps: share(Math.abs(fixed)), lowerIsBetter: true },
    { id: 'wants', label: 'Desejos (despesas variáveis)', guideBps: 3000, actualBps: share(Math.abs(variable)), lowerIsBetter: true },
    { id: 'savings', label: 'Poupança (resultado líquido)', guideBps: 2000, actualBps: share(result), lowerIsBetter: false },
  ];
}

/**
 * Composição de uma categoria no mês: quantos lançamentos privados e
 * compartilhados (por regra de divisão) e quantos têm comprovante.
 */
export function categoryComposition(transactions) {
  const composition = { private: 0, shared: 0, rules: new Map(), attachments: 0, count: transactions.length };
  for (const tx of transactions) {
    if (tx.attachment) composition.attachments += 1;
    if (tx.visibility === 'private') {
      composition.private += 1;
    } else {
      composition.shared += 1;
      const key = JSON.stringify(tx.split_rule);
      composition.rules.set(key, { rule: tx.split_rule, count: (composition.rules.get(key)?.count ?? 0) + 1 });
    }
  }
  return composition;
}

/**
 * Acerto de contas do casal no período: considera despesas compartilhadas pagas
 * por conta pessoal (paid_by). As pagas pela conta conjunta já foram divididas
 * no aporte ao caixa comum e não entram no acerto.
 * @returns {{members: {userId: string, paid: number, owed: number, balance: number}[], transfer: null | {from: string, to: string, cents: number}, considered: number}}
 */
export function computeSettlement(transactions, memberIds) {
  const paid = new Map(memberIds.map((id) => [id, 0]));
  const owed = new Map(memberIds.map((id) => [id, 0]));
  let considered = 0;
  for (const tx of transactions) {
    if (tx.visibility !== 'shared' || tx.kind !== 'expense' || !tx.paid_by) continue;
    if (!paid.has(tx.paid_by.id)) continue;
    considered += 1;
    paid.set(tx.paid_by.id, addCents(paid.get(tx.paid_by.id), tx.amount_cents));
    for (const share of tx.shares) {
      if (owed.has(share.user_id)) owed.set(share.user_id, addCents(owed.get(share.user_id), share.cents));
    }
  }
  const members = memberIds.map((userId) => ({
    userId,
    paid: paid.get(userId),
    owed: owed.get(userId),
    balance: addCents(paid.get(userId), negateCents(owed.get(userId))),
  }));
  const creditor = members.reduce((a, b) => (b.balance > a.balance ? b : a));
  const debtor = members.reduce((a, b) => (b.balance < a.balance ? b : a));
  const transfer = creditor.balance > 0 && creditor.userId !== debtor.userId
    ? { from: debtor.userId, to: creditor.userId, cents: Math.min(creditor.balance, Math.abs(debtor.balance)) }
    : null;
  return { members, transfer, considered };
}
