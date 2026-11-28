import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { resetMockDatabase, handleMockRequest, setDemoPersona } from '../public/assets/js/mock/mock-server.js';
import {
  buildStatementModel,
  enforceScopePrivacy,
  computeSettlement,
  horizontalVariation,
  statusFromVariation,
} from '../public/assets/js/statements.js';
import { sumCents } from '../public/assets/js/finance-math.js';

const WS = 'ws_casal_demo';
const call = async (method, path, query, body, headers) => (await handleMockRequest({ method, path, query, body, headers })).data;

let categories;

async function load(scope, year = 2026) {
  const transactions = await call('GET', `/workspaces/${WS}/transactions`, { scope, from: `${year}-01-01`, to: `${year}-12-31` });
  const budgets = await call('GET', `/workspaces/${WS}/budgets`, { scope, year: String(year) });
  return { transactions, budgets };
}

function model(scope, transactions, budgets, month = 11) {
  return buildStatementModel({
    categories,
    transactions,
    comparison: { kind: 'budget', budgets },
    year: 2026,
    month,
    scope,
    lastDataMonth: 11,
    inProgressMonth: 11,
    toleranceBps: 500,
    comparisonLabel: 'orçado',
  });
}

before(async () => {
  resetMockDatabase({ today: '2026-11-28', now: '2026-11-28T15:00:00.000Z' });
  setDemoPersona('usr_lucas');
  categories = await call('GET', `/workspaces/${WS}/categories`);
});

test('modo casal: nenhum lançamento privado entra nos cálculos', async () => {
  const { transactions, budgets } = await load('couple');
  assert.ok(transactions.data.length > 0);
  assert.ok(transactions.data.every((tx) => tx.visibility === 'shared'), 'API devolveu item privado no escopo casal');

  // Mesmo que a API errasse, a guarda local descartaria o item privado.
  const leaked = {
    ...transactions.data[0],
    id: 'tx_vazado',
    kind: 'income',
    category_id: 'cat_extra',
    occurred_on: '2026-11-10',
    visibility: 'private',
    owner: { id: 'usr_marina' },
    amount_cents: 999_999_99,
  };
  const guard = enforceScopePrivacy([...transactions.data, leaked], { scope: 'couple', viewerId: 'usr_lucas' });
  assert.equal(guard.dropped, 1);
  assert.ok(!guard.kept.includes(leaked));

  const withLeak = model('couple', [...transactions.data, leaked], budgets);
  const clean = model('couple', guard.kept, budgets);
  assert.notEqual(withLeak.kpis.revenue.actual, clean.kpis.revenue.actual, 'o vazamento alteraria os KPIs');
});

test('escopo individual: privados do parceiro nunca aparecem', async () => {
  setDemoPersona('usr_marina');
  const { transactions } = await load('individual');
  setDemoPersona('usr_lucas');
  const privates = transactions.data.filter((tx) => tx.visibility === 'private');
  assert.ok(privates.length > 0);
  assert.ok(privates.every((tx) => tx.owner.id === 'usr_marina'));
  assert.ok(transactions.data.every((tx) => tx.viewer_share_cents > 0));
});

test('o demonstrativo fecha: grupos, margem e resultado batem com as categorias', async () => {
  const { transactions, budgets } = await load('couple');
  const m = model('couple', transactions.data, budgets);
  const [income, fixed, margin, variable, result] = m.rows;
  assert.equal(income.actual, sumCents(income.children, (row) => row.actual));
  assert.equal(fixed.actual, sumCents(fixed.children, (row) => row.actual));
  assert.equal(variable.actual, sumCents(variable.children, (row) => row.actual));
  assert.equal(margin.actual, income.actual + fixed.actual);
  assert.equal(result.actual, income.actual + fixed.actual + variable.actual);
  assert.equal(m.kpis.expenses.displayActual, Math.abs(fixed.actual + variable.actual));
  // YTD = soma dos meses até o selecionado
  assert.equal(result.ytdActual, sumCents(result.actualSeries.slice(0, 11)));
  // Saldo livre = resultado − aportes
  const allocations = result.children.filter((row) => row.categoryId);
  const free = result.children.find((row) => row.id === 't:free');
  assert.equal(free.actual, result.actual - sumCents(allocations, (row) => row.actual));
});

test('a cascata (bridge) parte da receita e termina no resultado', async () => {
  const { transactions, budgets } = await load('couple');
  const m = model('couple', transactions.data, budgets);
  const first = m.bridge[0];
  const last = m.bridge.at(-1);
  assert.equal(first.end, m.kpis.revenue.actual);
  assert.equal(last.end, m.kpis.result.actual);
  const deltas = m.bridge.filter((step) => step.kind === 'delta');
  assert.equal(first.end + sumCents(deltas, (step) => step.value), last.end);
});

test('valores do escopo individual somam as partes de cada lançamento', async () => {
  const { transactions } = await load('individual');
  for (const tx of transactions.data.filter((item) => item.visibility === 'shared')) {
    assert.equal(sumCents(tx.shares, (share) => share.cents), tx.amount_cents, tx.id);
  }
});

test('acerto de contas: saldos se anulam e a transferência zera o mês', async () => {
  const { transactions } = await load('couple');
  const november = transactions.data.filter((tx) => tx.occurred_on.startsWith('2026-11'));
  const settlement = computeSettlement(november, ['usr_lucas', 'usr_marina']);
  assert.equal(sumCents(settlement.members, (member) => member.balance), 0);
  if (settlement.transfer) {
    const debtor = settlement.members.find((member) => member.userId === settlement.transfer.from);
    assert.equal(debtor.balance + settlement.transfer.cents, 0);
  }
});

test('status por favorabilidade com tolerância', () => {
  assert.equal(statusFromVariation(120, 500), 'good');
  assert.equal(statusFromVariation(-3, 500), 'good'); // aparece como 0,0%
  assert.equal(statusFromVariation(-300, 500), 'warn');
  assert.equal(statusFromVariation(-900, 500), 'bad');
  assert.equal(statusFromVariation(null, 500), 'neutral');
});

test('análise horizontal: despesa que cresce é desfavorável', () => {
  const hasData = new Array(12).fill(true);
  const expense = [-1000, -1100, -1100, ...new Array(9).fill(-1100)];
  const variation = horizontalVariation(expense, 'expense', hasData);
  assert.equal(variation[0].bps, null);
  assert.equal(variation[1].bps, 1000);
  assert.equal(variation[1].favorable, false);
  const income = horizontalVariation([1000, 1100, ...new Array(10).fill(1100)], 'income', hasData);
  assert.equal(income[1].favorable, true);
});
