/**
 * Replicar do "Meu" para o "Nós dois".
 *
 * A pessoa organiza o mês dela no "Meu" e, se quiser, copia para o casal o que
 * escolher: entradas, saídas, parcelamentos e movimentos de caixinha (aportes,
 * resgates, rendimentos). Nada é copiado sem ela marcar.
 *
 *  - O original continua no "Meu"; a cópia é do mesmo dono e fica no casal.
 *  - Escolhe-se o mês de destino: o deslocamento (ex.: dez → dez, ou dez → jan)
 *    vale para todos os itens.
 *  - Parcela de um parcelamento: copia o parcelamento inteiro (todas as
 *    parcelas, já no estado atual), para o "Nós dois" também mostrar 1/4, 2/4…
 *  - Movimento de caixinha: vai para a caixinha "espelho" do casal (mesmo nome
 *    e tipo), criada automaticamente na primeira vez.
 *  - Nunca duplica: o que já tem cópia é ignorado (índices únicos garantem).
 *
 * Tudo em poucas consultas (INSERT … SELECT), mesmo com muitos itens.
 */

import { conflict, invalid } from '../lib/http.js';
import { all, statement, nowIso, audit, SQL_UUID } from '../lib/db.js';
import { uuid } from '../lib/validate.js';
import { cleanPeriod } from '../lib/period.js';
import { activePartnership } from './partnership.js';
import { scopeFilter } from './access.js';

const MAX_ITEMS = 500;

async function requirePartnership(env, session) {
  const partnership = await activePartnership(env, session.user.id);
  if (!partnership) throw conflict('Para replicar, ative o compartilhamento do casal em Ajustes.');
  return partnership;
}

function idList(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) throw invalid('Lista de itens inválida.', { [field]: `Até ${MAX_ITEMS} itens` });
  return [...new Set(value.map((id) => uuid(id, field)))];
}

function monthsBetween(from, to) {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty * 12 + tm) - (fy * 12 + fm);
}

/** O que dá para replicar no mês: lançamentos do "Meu" e movimentos das caixinhas do "Meu". */
export async function replicationCandidates(env, session, query) {
  const partnership = await requirePartnership(env, session);
  const period = cleanPeriod(query.get('month'));
  if (!period) throw invalid('Informe o mês.', { month: 'Obrigatório' });
  const mineEntries = scopeFilter('me', session, partnership, 'e');
  const entries = await all(env.DB,
    `SELECT e.id, e.kind, e.amount_cents, e.occurred_on, e.period, e.description, e.plan_id, e.installment_no,
            p.installments AS plan_installments, c.name AS category_name, c.icon AS category_icon,
            EXISTS (SELECT 1 FROM entries x WHERE x.copied_from = e.id AND x.partnership_id = ? AND x.deleted_at IS NULL) AS replicated
       FROM entries e
       JOIN categories c ON c.id = e.category_id
       LEFT JOIN installment_plans p ON p.id = e.plan_id
      WHERE ${mineEntries.where} AND e.deleted_at IS NULL AND e.period = ?
      ORDER BY e.kind = 'expense', e.occurred_on, e.created_at`,
    partnership.id, ...mineEntries.params, period);
  const mineBoxes = scopeFilter('me', session, partnership, 'i');
  const moves = await all(env.DB,
    `SELECT m.id, m.type, m.amount_cents, m.occurred_on, m.period, m.note,
            i.id AS investment_id, i.name AS investment_name, i.kind AS investment_kind,
            EXISTS (SELECT 1 FROM investment_moves x WHERE x.copied_from = m.id AND x.deleted_at IS NULL) AS replicated
       FROM investment_moves m
       JOIN investments i ON i.id = m.investment_id
      WHERE ${mineBoxes.where} AND i.deleted_at IS NULL AND m.deleted_at IS NULL AND m.period = ?
      ORDER BY m.occurred_on, m.created_at`,
    ...mineBoxes.params, period);
  return {
    period,
    partner: partnership.user_a === session.user.id ? partnership.user_b : partnership.user_a,
    entries: entries.map((row) => ({
      id: row.id,
      kind: row.kind,
      amount_cents: row.amount_cents,
      occurred_on: row.occurred_on,
      description: row.description,
      category: { name: row.category_name, icon: row.category_icon },
      plan: row.plan_id ? { id: row.plan_id, number: row.installment_no, of: row.plan_installments } : null,
      replicated: Boolean(row.replicated),
    })),
    moves: moves.map((row) => ({
      id: row.id,
      type: row.type,
      amount_cents: row.amount_cents,
      occurred_on: row.occurred_on,
      note: row.note,
      investment: { id: row.investment_id, name: row.investment_name, kind: row.investment_kind },
      replicated: Boolean(row.replicated),
    })),
  };
}

export async function replicate(env, session, body) {
  const partnership = await requirePartnership(env, session);
  const fromPeriod = cleanPeriod(body.from_period, 'from_period');
  const toPeriod = cleanPeriod(body.period, 'period');
  if (!fromPeriod || !toPeriod) throw invalid('Informe o mês de origem e o de destino.', { period: 'Obrigatório' });
  const entryIds = idList(body.entries, 'entries');
  const planIds = idList(body.plans, 'plans');
  const moveIds = idList(body.moves, 'moves');
  if (entryIds.length + planIds.length + moveIds.length === 0) throw invalid('Escolha pelo menos um item.', { entries: 'Vazio' });

  const offset = monthsBetween(fromPeriod, toPeriod);
  const shift = `${offset >= 0 ? '+' : ''}${offset} months`;
  const me = session.user.id;
  const pid = partnership.id;
  const now = nowIso();
  const entriesJson = JSON.stringify(entryIds);
  const plansJson = JSON.stringify(planIds);

  // Caixinhas: confere o saldo da caixinha do casal para não deixar resgate/perda maior que o saldo.
  let acceptedMoves = [];
  const skipped = [];
  if (moveIds.length) {
    const selected = await all(env.DB,
      `SELECT s.id, s.investment_id, s.type, s.amount_cents
         FROM investment_moves s JOIN investments i ON i.id = s.investment_id
        WHERE s.id IN (SELECT value FROM json_each(?)) AND s.deleted_at IS NULL
          AND i.owner_id = ? AND i.deleted_at IS NULL AND (i.partnership_id IS NULL OR i.partnership_id <> ?)
          AND NOT EXISTS (SELECT 1 FROM investment_moves y WHERE y.copied_from = s.id AND y.deleted_at IS NULL)
        ORDER BY s.occurred_on, s.created_at`,
      JSON.stringify(moveIds), me, pid);
    const balances = new Map((await all(env.DB,
      `SELECT x.copied_from AS source,
              COALESCE(SUM(CASE WHEN m.deleted_at IS NOT NULL THEN 0
                                WHEN m.type IN ('inicial', 'aporte', 'rendimento') THEN m.amount_cents
                                WHEN m.type IN ('resgate', 'perda') THEN -m.amount_cents ELSE 0 END), 0) AS balance
         FROM investments x LEFT JOIN investment_moves m ON m.investment_id = x.id
        WHERE x.partnership_id = ? AND x.deleted_at IS NULL AND x.copied_from IN (SELECT value FROM json_each(?))
        GROUP BY x.id`,
      pid, JSON.stringify([...new Set(selected.map((m) => m.investment_id))]))).map((row) => [row.source, row.balance]));
    for (const move of selected) {
      const balance = balances.get(move.investment_id) ?? 0;
      const delta = ['resgate', 'perda'].includes(move.type) ? -move.amount_cents : move.amount_cents;
      if (balance + delta < 0) {
        skipped.push({ id: move.id, reason: 'O saldo da caixinha do casal não cobre esse resgate. Replique antes o aporte.' });
        continue;
      }
      balances.set(move.investment_id, balance + delta);
      acceptedMoves.push(move.id);
    }
  }
  const movesJson = JSON.stringify(acceptedMoves);

  const fromPlans = `(p.id IN (SELECT value FROM json_each(?))
        OR p.id IN (SELECT e.plan_id FROM entries e WHERE e.id IN (SELECT value FROM json_each(?)) AND e.plan_id IS NOT NULL))`;
  const results = await env.DB.batch([
    // 1. Parcelamentos: o "espelho" no casal.
    statement(env.DB,
      `INSERT OR IGNORE INTO installment_plans (id, owner_id, partnership_id, kind, category_id, description, total_cents, installments, first_on, created_at, updated_at, copied_from)
       SELECT ${SQL_UUID}, p.owner_id, ?, p.kind, p.category_id, p.description, p.total_cents, p.installments, p.first_on, ?, ?, p.id
         FROM installment_plans p
        WHERE p.owner_id = ? AND p.deleted_at IS NULL AND (p.partnership_id IS NULL OR p.partnership_id <> ?) AND ${fromPlans}
          AND NOT EXISTS (SELECT 1 FROM installment_plans x WHERE x.copied_from = p.id AND x.partnership_id = ? AND x.deleted_at IS NULL)`,
      pid, now, now, me, pid, plansJson, entriesJson, pid),
    // 2. Todas as parcelas (no estado atual) dentro do espelho, no mês deslocado.
    statement(env.DB,
      `INSERT OR IGNORE INTO entries (id, owner_id, partnership_id, kind, category_id, amount_cents, occurred_on, period, description,
                                      created_at, updated_at, updated_by, plan_id, installment_no, copied_from)
       SELECT ${SQL_UUID}, s.owner_id, ?, s.kind, s.category_id, s.amount_cents, s.occurred_on,
              strftime('%Y-%m', date(s.period || '-01', ?)), s.description, ?, ?, ?, x.id, s.installment_no, s.id
         FROM entries s
         JOIN installment_plans p ON p.id = s.plan_id
         JOIN installment_plans x ON x.copied_from = p.id AND x.partnership_id = ? AND x.deleted_at IS NULL
        WHERE s.owner_id = ? AND s.deleted_at IS NULL AND (s.partnership_id IS NULL OR s.partnership_id <> ?) AND ${fromPlans}
          AND NOT EXISTS (SELECT 1 FROM entries y WHERE y.copied_from = s.id AND y.partnership_id = ? AND y.deleted_at IS NULL)`,
      pid, shift, now, now, me, pid, me, pid, plansJson, entriesJson, pid),
    // 3. Lançamentos avulsos.
    statement(env.DB,
      `INSERT OR IGNORE INTO entries (id, owner_id, partnership_id, kind, category_id, amount_cents, occurred_on, period, description,
                                      created_at, updated_at, updated_by, copied_from)
       SELECT ${SQL_UUID}, s.owner_id, ?, s.kind, s.category_id, s.amount_cents, s.occurred_on,
              strftime('%Y-%m', date(s.period || '-01', ?)), s.description, ?, ?, ?, s.id
         FROM entries s
        WHERE s.id IN (SELECT value FROM json_each(?)) AND s.plan_id IS NULL
          AND s.owner_id = ? AND s.deleted_at IS NULL AND (s.partnership_id IS NULL OR s.partnership_id <> ?)
          AND NOT EXISTS (SELECT 1 FROM entries y WHERE y.copied_from = s.id AND y.partnership_id = ? AND y.deleted_at IS NULL)`,
      pid, shift, now, now, me, entriesJson, me, pid, pid),
    // 4. Caixinhas "espelho" do casal (mesmo nome, tipo e meta), criadas na primeira vez.
    statement(env.DB,
      `INSERT OR IGNORE INTO investments (id, owner_id, partnership_id, name, kind, goal_cents, created_at, updated_at, copied_from)
       SELECT ${SQL_UUID}, i.owner_id, ?, i.name, i.kind, i.goal_cents, ?, ?, i.id
         FROM investments i
        WHERE i.id IN (SELECT m.investment_id FROM investment_moves m WHERE m.id IN (SELECT value FROM json_each(?)))
          AND i.owner_id = ? AND i.deleted_at IS NULL AND (i.partnership_id IS NULL OR i.partnership_id <> ?)
          AND NOT EXISTS (SELECT 1 FROM investments x WHERE x.copied_from = i.id AND x.partnership_id = ? AND x.deleted_at IS NULL)`,
      pid, now, now, movesJson, me, pid, pid),
    // 5. Movimentos (aportes, resgates, rendimentos) na caixinha espelho.
    statement(env.DB,
      `INSERT OR IGNORE INTO investment_moves (id, investment_id, created_by, type, amount_cents, occurred_on, period, note, created_at, copied_from)
       SELECT ${SQL_UUID}, x.id, ?, s.type, s.amount_cents, s.occurred_on, strftime('%Y-%m', date(s.period || '-01', ?)), s.note, ?, s.id
         FROM investment_moves s
         JOIN investments i ON i.id = s.investment_id
         JOIN investments x ON x.copied_from = i.id AND x.partnership_id = ? AND x.deleted_at IS NULL
        WHERE s.id IN (SELECT value FROM json_each(?)) AND s.deleted_at IS NULL
          AND i.owner_id = ? AND i.deleted_at IS NULL AND (i.partnership_id IS NULL OR i.partnership_id <> ?)
          AND NOT EXISTS (SELECT 1 FROM investment_moves y WHERE y.copied_from = s.id AND y.deleted_at IS NULL)
        ORDER BY s.occurred_on, s.created_at`,
      me, shift, now, pid, movesJson, me, pid),
  ]);
  const changes = results.map((result) => result?.meta?.changes ?? 0);
  const created = { plans: changes[0], installments: changes[1], entries: changes[2], boxes: changes[3], moves: changes[4] };
  if (changes.some((count) => count > 0)) {
    await audit(env.DB, { actorId: me, action: 'items_replicated', targetType: 'partnership', targetId: pid, scope: 'couple', partnershipId: pid });
  }
  return { ok: true, period: toPeriod, created, skipped };
}
