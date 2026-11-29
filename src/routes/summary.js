/**
 * Resumo do mês: entradas, saídas, investido (aportes e saldos iniciais −
 * resgates, sempre da mesma aba) e sobra = entradas − saídas − investido,
 * gastos por categoria e evolução dos últimos 12 meses. Somas no SQLite,
 * sempre em centavos inteiros.
 */

import { all } from '../lib/db.js';
import { monthRange, previousMonths } from '../lib/validate.js';
import { resolveScope, scopeFilter } from './access.js';

export async function getSummary(env, session, query) {
  const month = query.get('month');
  const scope = query.get('scope') ?? 'me';
  monthRange(month); // valida
  const { where, params, partnership } = await resolveScope(env, session, scope);
  const months = previousMonths(month, 12);
  // Tudo é somado pelo período (mês em que conta), não pela data do pagamento.
  const seriesFrom = months[0];
  const from = month;
  const to = month;

  const totals = await all(env.DB,
    `SELECT e.kind, COALESCE(SUM(e.amount_cents), 0) AS total, COUNT(*) AS count
       FROM entries e WHERE ${where} AND e.deleted_at IS NULL AND e.period BETWEEN ? AND ?
      GROUP BY e.kind`, ...params, from, to);

  const byCategory = await all(env.DB,
    `SELECT c.id, c.name, c.icon, SUM(e.amount_cents) AS total
       FROM entries e JOIN categories c ON c.id = e.category_id
      WHERE ${where} AND e.deleted_at IS NULL AND e.kind = 'expense' AND e.period BETWEEN ? AND ?
      GROUP BY c.id ORDER BY total DESC`, ...params, from, to);

  const series = await all(env.DB,
    `SELECT e.period AS month, e.kind, SUM(e.amount_cents) AS total
       FROM entries e WHERE ${where} AND e.deleted_at IS NULL AND e.period BETWEEN ? AND ?
      GROUP BY month, e.kind`, ...params, seriesFrom, to);

  // Investido: movimentos nas caixinhas da mesma aba (as abas nunca se somam).
  const invested = scopeFilter(scope, session, partnership, 'i');
  const investedRows = await all(env.DB,
    `SELECT m.period AS month,
            SUM(CASE m.type WHEN 'aporte' THEN m.amount_cents WHEN 'inicial' THEN m.amount_cents WHEN 'resgate' THEN -m.amount_cents ELSE 0 END) AS total
       FROM investment_moves m JOIN investments i ON i.id = m.investment_id
      WHERE ${invested.where} AND m.deleted_at IS NULL AND i.deleted_at IS NULL AND m.period BETWEEN ? AND ?
      GROUP BY month`, ...invested.params, seriesFrom, to);

  const income = totals.find((row) => row.kind === 'income')?.total ?? 0;
  const expense = totals.find((row) => row.kind === 'expense')?.total ?? 0;
  const investedMonth = investedRows.find((row) => row.month === month)?.total ?? 0;

  return {
    month,
    scope,
    income_cents: income,
    expense_cents: expense,
    invested_cents: investedMonth,
    leftover_cents: income - expense - investedMonth,
    entries_count: totals.reduce((acc, row) => acc + row.count, 0),
    categories: byCategory.map((row) => ({ id: row.id, name: row.name, icon: row.icon, total_cents: row.total })),
    series: months.map((m) => {
      const inc = series.find((row) => row.month === m && row.kind === 'income')?.total ?? 0;
      const exp = series.find((row) => row.month === m && row.kind === 'expense')?.total ?? 0;
      const inv = investedRows.find((row) => row.month === m)?.total ?? 0;
      return { month: m, income_cents: inc, expense_cents: exp, invested_cents: inv, leftover_cents: inc - exp - inv };
    }),
  };
}
