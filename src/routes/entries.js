/**
 * Lançamentos (entradas e saídas).
 */

import { notFound, forbidden, conflict, invalid } from '../lib/http.js';
import { first, all, run, nowIso, audit } from '../lib/db.js';
import { uuid, cents, date, cleanText, oneOf, monthRange } from '../lib/validate.js';
import { activePartnership } from './partnership.js';
import { resolveScope, canSee, permissionsFor, isAdmin } from './access.js';
import { resolvePeriod, cleanPeriod, periodOf, cycleDayFor } from '../lib/period.js';

const SELECT_ENTRY = `
  SELECT e.id, e.owner_id, e.partnership_id, e.kind, e.amount_cents, e.occurred_on, e.period, e.description,
         e.created_at, e.updated_at, e.deleted_at, e.deleted_by,
         c.id AS category_id, c.name AS category_name, c.icon AS category_icon,
         u.name AS author_name, e.plan_id, e.installment_no, p.installments AS plan_installments, e.copied_from,
         EXISTS (SELECT 1 FROM entries r WHERE r.copied_from = e.id AND r.deleted_at IS NULL) AS replicated
    FROM entries e
    JOIN categories c ON c.id = e.category_id
    JOIN users u ON u.id = e.owner_id
    LEFT JOIN installment_plans p ON p.id = e.plan_id`;

function present(row, session, partnership) {
  return {
    id: row.id,
    kind: row.kind,
    amount_cents: row.amount_cents,
    occurred_on: row.occurred_on,
    period: row.period,
    description: row.description,
    category: { id: row.category_id, name: row.category_name, icon: row.category_icon },
    author: { id: row.owner_id, name: row.author_name },
    // Parcela de um parcelamento: { id, number: 3, of: 48 } (number null = antecipação)
    plan: row.plan_id ? { id: row.plan_id, number: row.installment_no, of: row.plan_installments } : null,
    replicated: Boolean(row.replicated), // já tem cópia no "Nós dois"
    copy: Boolean(row.copied_from), // é cópia de um lançamento do "Meu"
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...permissionsFor(row, session, partnership),
  };
}

async function loadVisible(env, session, id, { includeDeleted = false } = {}) {
  const row = await first(env.DB, `${SELECT_ENTRY} WHERE e.id = ?`, id);
  const partnership = await activePartnership(env, session.user.id);
  if (!row || (!includeDeleted && row.deleted_at) || !canSee(row, session, partnership)) {
    throw notFound('Lançamento não encontrado.');
  }
  return { row, partnership };
}

export async function validCategory(env, categoryId, kind) {
  const category = typeof categoryId === 'string'
    ? await first(env.DB, 'SELECT id, kind FROM categories WHERE id = ? AND archived_at IS NULL', categoryId)
    : null;
  if (!category || category.kind !== kind) throw invalid('Escolha uma categoria válida.', { category_id: 'Categoria inválida' });
  return category.id;
}

export async function listEntries(env, session, query) {
  const month = query.get('month');
  monthRange(month); // valida
  const { where, params, partnership } = await resolveScope(env, session, query.get('scope') ?? 'me');
  const rows = await all(
    env.DB,
    `${SELECT_ENTRY} WHERE ${where} AND e.deleted_at IS NULL AND e.period = ?
     ORDER BY e.occurred_on DESC, e.created_at DESC LIMIT 1000`,
    ...params, month,
  );
  return { entries: rows.map((row) => present(row, session, partnership)) };
}

export async function createEntry(env, session, body) {
  const id = uuid(body.id);
  const kind = oneOf(body.kind, ['income', 'expense'], 'kind');
  const amount = cents(body.amount_cents);
  const occurredOn = date(body.occurred_on);
  const description = cleanText(body.description, { max: 120, field: 'description' });
  const categoryId = await validCategory(env, body.category_id, kind);

  let partnershipId = null;
  if (body.shared === true) {
    const partnership = await activePartnership(env, session.user.id);
    if (!partnership) throw conflict('Para lançar em "Nós dois", ative o compartilhamento em Ajustes.');
    partnershipId = partnership.id;
  }

  const period = await resolvePeriod(env, { explicit: body.period, date: occurredOn, ownerId: session.user.id, partnershipId });
  const now = nowIso();
  const result = await run(
    env.DB,
    `INSERT INTO entries (id, owner_id, partnership_id, kind, category_id, amount_cents, occurred_on, period, description, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    id, session.user.id, partnershipId, kind, categoryId, amount, occurredOn, period, description, now, now, session.user.id,
  );
  const created = (result.meta?.changes ?? 0) === 1;
  const row = await first(env.DB, `${SELECT_ENTRY} WHERE e.id = ?`, id);
  if (row.owner_id !== session.user.id) throw conflict('Identificador já utilizado.');
  if (created && partnershipId) {
    await audit(env.DB, { actorId: session.user.id, action: 'entry_added', targetType: 'entry', targetId: id, scope: 'couple', partnershipId });
  }
  const partnership = await activePartnership(env, session.user.id);
  return { status: created ? 201 : 200, body: { entry: present(row, session, partnership), replayed: !created } };
}

export async function updateEntry(env, session, id, body) {
  if (!isAdmin(session)) throw forbidden('Somente o administrador edita lançamentos. Você pode remover e lançar de novo.');
  const { row, partnership } = await loadVisible(env, session, uuid(id));
  if (!permissionsFor(row, session, partnership).can_edit) throw forbidden();

  const next = {
    amount: body.amount_cents === undefined ? row.amount_cents : cents(body.amount_cents),
    occurredOn: body.occurred_on === undefined ? row.occurred_on : date(body.occurred_on),
    description: body.description === undefined ? row.description : cleanText(body.description, { max: 120, field: 'description' }),
    categoryId: body.category_id === undefined ? row.category_id : await validCategory(env, body.category_id, row.kind),
  };
  // Período: o escolhido; se só a data mudou, recalcula pelo dia de virada.
  next.period = cleanPeriod(body.period)
    ?? (next.occurredOn !== row.occurred_on ? periodOf(next.occurredOn, await cycleDayFor(env, row.owner_id, row.partnership_id)) : row.period);
  await run(env.DB,
    'UPDATE entries SET amount_cents = ?, occurred_on = ?, period = ?, description = ?, category_id = ?, updated_at = ?, updated_by = ? WHERE id = ?',
    next.amount, next.occurredOn, next.period, next.description, next.categoryId, nowIso(), session.user.id, row.id);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'entry_edited', targetType: 'entry', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  const updated = await first(env.DB, `${SELECT_ENTRY} WHERE e.id = ?`, row.id);
  return { entry: present(updated, session, partnership) };
}

export async function deleteEntry(env, session, id) {
  const { row, partnership } = await loadVisible(env, session, uuid(id));
  if (!permissionsFor(row, session, partnership).can_delete) {
    throw forbidden('Você só pode remover lançamentos que você mesmo fez.');
  }
  await run(env.DB, 'UPDATE entries SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL', nowIso(), session.user.id, row.id);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'entry_removed', targetType: 'entry', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  return { ok: true };
}

/** Desfazer a remoção (somente quem removeu, até 7 dias depois). */
export async function restoreEntry(env, session, id) {
  const { row } = await loadVisible(env, session, uuid(id), { includeDeleted: true });
  const limit = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  if (!row.deleted_at || row.deleted_by !== session.user.id || row.deleted_at < limit) {
    throw notFound('Não há remoção para desfazer.');
  }
  await run(env.DB, 'UPDATE entries SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', row.id);
  return { ok: true };
}
