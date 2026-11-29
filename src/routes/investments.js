/**
 * Caixinhas de investimento e seus movimentos.
 *   inicial (+) · aporte (+) · resgate (−) · rendimento (+) · perda (−)
 * Saldo = inicial + aportes + rendimentos − resgates − perdas (centavos inteiros).
 * Regra: todo dinheiro colocado numa caixinha (aporte ou saldo inicial) sai da
 * sobra do mês da mesma aba — "Meu" ou "Nós dois". Resgate devolve.
 * Rendimento e perda mudam só o saldo da caixinha (não vêm do salário).
 */

import { notFound, forbidden, conflict, invalid } from '../lib/http.js';
import { first, all, run, nowIso, statement, audit } from '../lib/db.js';
import { uuid, cents, optionalCents, date, cleanText, oneOf, monthRange } from '../lib/validate.js';
import { activePartnership } from './partnership.js';
import { canSee, isAdmin, scopeFilter } from './access.js';
import { resolvePeriod } from '../lib/period.js';

export const INVESTMENT_KINDS = ['reserva', 'renda_fixa', 'tesouro', 'acoes', 'previdencia', 'cripto', 'objetivo', 'outro'];
const MOVE_TYPES = ['inicial', 'aporte', 'resgate', 'rendimento', 'perda'];

const SIGNED = (alias = 'm') => `CASE ${alias}.type WHEN 'inicial' THEN ${alias}.amount_cents WHEN 'aporte' THEN ${alias}.amount_cents WHEN 'rendimento' THEN ${alias}.amount_cents
  WHEN 'resgate' THEN -${alias}.amount_cents WHEN 'perda' THEN -${alias}.amount_cents ELSE 0 END`;

const SELECT_INVESTMENT = `
  SELECT i.id, i.owner_id, i.partnership_id, i.name, i.kind, i.goal_cents, i.created_at, i.deleted_at,
         u.name AS owner_name,
         COALESCE(SUM(CASE WHEN m.deleted_at IS NULL THEN ${SIGNED()} END), 0) AS balance_cents,
         COALESCE(SUM(CASE WHEN m.deleted_at IS NULL AND m.type IN ('inicial', 'aporte') THEN m.amount_cents
                           WHEN m.deleted_at IS NULL AND m.type = 'resgate' THEN -m.amount_cents END), 0) AS contributed_cents,
         COALESCE(SUM(CASE WHEN m.deleted_at IS NULL AND m.type = 'rendimento' THEN m.amount_cents
                           WHEN m.deleted_at IS NULL AND m.type = 'perda' THEN -m.amount_cents END), 0) AS yield_cents,
         COALESCE(SUM(CASE WHEN m.deleted_at IS NULL AND m.period = ? AND m.type IN ('inicial', 'aporte') THEN m.amount_cents
                           WHEN m.deleted_at IS NULL AND m.period = ? AND m.type = 'resgate' THEN -m.amount_cents END), 0) AS month_contributed_cents,
         COUNT(CASE WHEN m.id IS NOT NULL AND m.deleted_at IS NULL THEN 1 END) AS moves_count
    FROM investments i
    JOIN users u ON u.id = i.owner_id
    LEFT JOIN investment_moves m ON m.investment_id = i.id`;

function permissions(row, session, partnership) {
  const mine = row.owner_id === session.user.id;
  const sharedActive = Boolean(row.partnership_id && partnership && row.partnership_id === partnership.id);
  return {
    mine,
    shared: sharedActive,
    can_edit: isAdmin(session) && (mine || sharedActive),
    can_delete: (mine && !sharedActive) || (isAdmin(session) && (mine || sharedActive)),
  };
}

function present(row, session, partnership) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    goal_cents: row.goal_cents,
    balance_cents: row.balance_cents,
    contributed_cents: row.contributed_cents,
    yield_cents: row.yield_cents,
    month_contributed_cents: row.month_contributed_cents,
    moves_count: row.moves_count,
    owner: { id: row.owner_id, name: row.owner_name },
    created_at: row.created_at,
    ...permissions(row, session, partnership),
  };
}

/** Período pedido (?month=AAAA-MM) ou o mês atual. */
function currentMonth(query) {
  const month = query?.get?.('month');
  if (month) {
    monthRange(month); // valida
    return month;
  }
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function loadVisible(env, session, id, month) {
  const m = month ?? currentMonth();
  const row = await first(env.DB, `${SELECT_INVESTMENT} WHERE i.id = ? GROUP BY i.id`, m, m, id);
  const partnership = await activePartnership(env, session.user.id);
  if (!row || row.deleted_at || !canSee(row, session, partnership)) throw notFound('Caixinha não encontrada.');
  return { row, partnership };
}

export async function listInvestments(env, session, query) {
  const month = currentMonth(query);
  const scope = query.get('scope') ?? 'me';
  const partnership = await activePartnership(env, session.user.id);
  const { where, params } = scopeFilter(scope, session, partnership, 'i');
  const rows = await all(
    env.DB,
    `${SELECT_INVESTMENT} WHERE ${where} AND i.deleted_at IS NULL GROUP BY i.id ORDER BY i.created_at`,
    month, month, ...params,
  );
  const investments = rows.map((row) => present(row, session, partnership));
  const totals = investments.reduce((acc, item) => ({
    balance_cents: acc.balance_cents + item.balance_cents,
    contributed_cents: acc.contributed_cents + item.contributed_cents,
    yield_cents: acc.yield_cents + item.yield_cents,
    month_contributed_cents: acc.month_contributed_cents + item.month_contributed_cents,
  }), { balance_cents: 0, contributed_cents: 0, yield_cents: 0, month_contributed_cents: 0 });
  return { investments, totals };
}

export async function createInvestment(env, session, body) {
  const id = uuid(body.id);
  const name = cleanText(body.name, { max: 40, required: true, field: 'name' });
  const kind = oneOf(body.kind, INVESTMENT_KINDS, 'kind');
  const goal = optionalCents(body.goal_cents, 'goal_cents');
  let partnershipId = null;
  if (body.shared === true) {
    const partnership = await activePartnership(env, session.user.id);
    if (!partnership) throw conflict('Para criar uma caixinha do casal, ative o compartilhamento em Ajustes.');
    partnershipId = partnership.id;
  }
  const now = nowIso();
  const result = await run(env.DB,
    `INSERT INTO investments (id, owner_id, partnership_id, name, kind, goal_cents, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    id, session.user.id, partnershipId, name, kind, goal, now, now);
  const created = (result.meta?.changes ?? 0) === 1;
  const { row, partnership } = await loadVisible(env, session, id);
  if (row.owner_id !== session.user.id) throw conflict('Identificador já utilizado.');
  if (created && partnershipId) {
    await audit(env.DB, { actorId: session.user.id, action: 'investment_created', targetType: 'investment', targetId: id, scope: 'couple', partnershipId });
  }
  return { status: created ? 201 : 200, body: { investment: present(row, session, partnership) } };
}

export async function updateInvestment(env, session, id, body) {
  const { row, partnership } = await loadVisible(env, session, uuid(id));
  if (!permissions(row, session, partnership).can_edit) throw forbidden('Somente o administrador edita caixinhas.');
  const name = body.name === undefined ? row.name : cleanText(body.name, { max: 40, required: true, field: 'name' });
  const goal = body.goal_cents === undefined ? row.goal_cents : optionalCents(body.goal_cents, 'goal_cents');
  await run(env.DB, 'UPDATE investments SET name = ?, goal_cents = ?, updated_at = ? WHERE id = ?', name, goal, nowIso(), row.id);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'investment_edited', targetType: 'investment', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  const updated = await loadVisible(env, session, row.id);
  return { investment: present(updated.row, session, updated.partnership) };
}

export async function deleteInvestment(env, session, id) {
  const { row, partnership } = await loadVisible(env, session, uuid(id));
  if (!permissions(row, session, partnership).can_delete) {
    throw forbidden('Somente o administrador remove caixinhas do casal.');
  }
  const now = nowIso();
  await env.DB.batch([
    statement(env.DB, 'UPDATE investments SET deleted_at = ?, deleted_by = ? WHERE id = ?', now, session.user.id, row.id),
    statement(env.DB, 'UPDATE investment_moves SET deleted_at = ?, deleted_by = ? WHERE investment_id = ? AND deleted_at IS NULL', now, session.user.id, row.id),
  ]);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'investment_removed', targetType: 'investment', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  return { ok: true };
}

export async function listMoves(env, session, id) {
  const { row, partnership } = await loadVisible(env, session, uuid(id));
  const moves = await all(env.DB,
    `SELECT m.id, m.type, m.amount_cents, m.occurred_on, m.period, m.note, m.created_at, m.created_by, u.name AS author_name
       FROM investment_moves m JOIN users u ON u.id = m.created_by
      WHERE m.investment_id = ? AND m.deleted_at IS NULL
      ORDER BY m.occurred_on DESC, m.created_at DESC LIMIT 500`, row.id);
  const sharedActive = Boolean(row.partnership_id && partnership && row.partnership_id === partnership.id);
  return {
    investment: present(row, session, partnership),
    moves: moves.map((move) => ({
      id: move.id,
      type: move.type,
      amount_cents: move.amount_cents,
      occurred_on: move.occurred_on,
      period: move.period,
      note: move.note,
      created_at: move.created_at,
      author: { id: move.created_by, name: move.author_name },
      can_delete: move.created_by === session.user.id || (isAdmin(session) && (row.owner_id === session.user.id || sharedActive)),
    })),
  };
}

export async function addMove(env, session, investmentId, body) {
  const { row, partnership } = await loadVisible(env, session, uuid(investmentId, 'investmentId'));
  const id = uuid(body.id);
  const type = oneOf(body.type, MOVE_TYPES, 'type');
  const amount = cents(body.amount_cents);
  const occurredOn = date(body.occurred_on);
  const note = cleanText(body.note, { max: 80, field: 'note' });

  const existing = await first(env.DB, 'SELECT id, created_by, investment_id FROM investment_moves WHERE id = ?', id);
  if (existing) {
    if (existing.created_by !== session.user.id || existing.investment_id !== row.id) throw conflict('Identificador já utilizado.');
    return { status: 200, body: { ok: true, replayed: true } };
  }
  if (type === 'inicial' && row.moves_count > 0) {
    throw invalid('O saldo inicial só pode ser informado antes do primeiro movimento.', { type: 'Caixinha já tem movimentos' });
  }
  if ((type === 'resgate' || type === 'perda') && amount > row.balance_cents) {
    throw invalid('O valor é maior que o saldo da caixinha.', { amount_cents: 'Maior que o saldo' });
  }
  // De qual mês sai (ou volta) o dinheiro: o escolhido ou o da data pelo dia de virada da aba da caixinha.
  const period = await resolvePeriod(env, { explicit: body.period, date: occurredOn, ownerId: row.owner_id, partnershipId: row.partnership_id });
  await run(env.DB,
    `INSERT INTO investment_moves (id, investment_id, created_by, type, amount_cents, occurred_on, period, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, row.id, session.user.id, type, amount, occurredOn, period, note, nowIso());
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: `move_${type}`, targetType: 'investment', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  const updated = await loadVisible(env, session, row.id);
  return { status: 201, body: { investment: present(updated.row, session, updated.partnership ?? partnership) } };
}

export async function deleteMove(env, session, moveId) {
  const move = await first(env.DB, 'SELECT id, investment_id, created_by, deleted_at FROM investment_moves WHERE id = ?', uuid(moveId));
  if (!move || move.deleted_at) throw notFound('Movimento não encontrado.');
  const { row, partnership } = await loadVisible(env, session, move.investment_id);
  const sharedActive = Boolean(row.partnership_id && partnership && row.partnership_id === partnership.id);
  const allowed = move.created_by === session.user.id || (isAdmin(session) && (row.owner_id === session.user.id || sharedActive));
  if (!allowed) throw forbidden('Você só pode remover movimentos que você mesmo fez.');
  await run(env.DB, 'UPDATE investment_moves SET deleted_at = ?, deleted_by = ? WHERE id = ?', nowIso(), session.user.id, move.id);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'move_removed', targetType: 'investment', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  return { ok: true };
}
