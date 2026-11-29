/**
 * Parcelamentos (como no cartão de crédito).
 *
 *  Criar: informa o total OU o valor de cada parcela, o número de parcelas
 *  (2 a 120) e a data da 1ª. O servidor cria de uma vez um lançamento por mês
 *  ("Moto 3/48"), no mesmo dia do mês (ou no último dia, se o mês for curto).
 *  O total é dividido em centavos exatos: o resto vai para as primeiras parcelas.
 *
 *  Antecipar: troca as ÚLTIMAS parcelas futuras por um único lançamento na data
 *  escolhida, com o valor pago (pode ter desconto, nunca mais do que a soma).
 *
 *  Cancelar: remove as parcelas futuras (ou o parcelamento inteiro).
 *
 *  Permissões e abas seguem as mesmas regras dos lançamentos: quem lançou
 *  gerencia; o administrador também gerencia os parcelamentos do casal.
 */

import { notFound, forbidden, conflict, invalid } from '../lib/http.js';
import { first, all, statement, nowIso, newId, audit } from '../lib/db.js';
import { uuid, cents, date, cleanText, oneOf, isIsoDate, MAX_CENTS } from '../lib/validate.js';
import { activePartnership } from './partnership.js';
import { canSee, isAdmin, scopeFilter } from './access.js';
import { validCategory } from './entries.js';
import { resolvePeriod, shiftPeriod } from '../lib/period.js';

const MIN_INSTALLMENTS = 2;
const MAX_INSTALLMENTS = 120;

/** Hoje no fuso do Brasil (as parcelas "pagas" são as de hoje para trás). */
export function todayBR(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const pad = (n) => String(n).padStart(2, '0');

/** Soma k meses mantendo o dia (31/01 + 1 mês = 28 ou 29/02). */
export function addMonthsClamped(isoDate, k) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const index = month - 1 + k;
  const y = year + Math.floor(index / 12);
  const m = (index % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(Math.min(day, last))}`;
}

/** Divide o total em n parcelas inteiras; o resto vai para as primeiras. */
export function splitCents(total, n) {
  const base = Math.floor(total / n);
  const rest = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rest ? 1 : 0));
}

const SELECT_PLAN = `
  SELECT p.id, p.owner_id, p.partnership_id, p.kind, p.description, p.total_cents, p.installments, p.first_on,
         p.created_at, p.deleted_at,
         u.name AS owner_name, c.id AS category_id, c.name AS category_name, c.icon AS category_icon,
         COUNT(CASE WHEN e.id IS NOT NULL AND e.deleted_at IS NULL AND e.occurred_on > ? THEN 1 END) AS remaining_count,
         COALESCE(SUM(CASE WHEN e.deleted_at IS NULL AND e.occurred_on > ? THEN e.amount_cents END), 0) AS remaining_cents,
         COUNT(CASE WHEN e.id IS NOT NULL AND e.deleted_at IS NULL AND e.occurred_on <= ? AND e.installment_no IS NOT NULL THEN 1 END) AS paid_count,
         COALESCE(SUM(CASE WHEN e.deleted_at IS NULL AND e.occurred_on <= ? THEN e.amount_cents END), 0) AS paid_cents,
         MIN(CASE WHEN e.deleted_at IS NULL AND e.occurred_on > ? THEN e.occurred_on END) AS next_on,
         MAX(CASE WHEN e.deleted_at IS NULL AND e.installment_no IS NOT NULL THEN e.amount_cents END) AS installment_cents
    FROM installment_plans p
    JOIN users u ON u.id = p.owner_id
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN entries e ON e.plan_id = p.id`;

const todayParams = (today) => [today, today, today, today, today];

function canManage(row, session, partnership) {
  const mine = row.owner_id === session.user.id;
  const sharedActive = Boolean(row.partnership_id && partnership && row.partnership_id === partnership.id);
  return { mine, sharedActive, manage: mine || (isAdmin(session) && sharedActive) };
}

function present(row, session, partnership) {
  const { mine, sharedActive, manage } = canManage(row, session, partnership);
  return {
    id: row.id,
    kind: row.kind,
    description: row.description,
    category: { id: row.category_id, name: row.category_name, icon: row.category_icon },
    owner: { id: row.owner_id, name: row.owner_name },
    installments: row.installments,
    total_cents: row.total_cents,
    installment_cents: row.installment_cents,
    first_on: row.first_on,
    paid_count: row.paid_count,
    paid_cents: row.paid_cents,
    remaining_count: row.remaining_count,
    remaining_cents: row.remaining_cents,
    next_on: row.next_on,
    mine,
    shared: sharedActive,
    can_manage: manage,
  };
}

async function loadVisible(env, session, id, today = todayBR()) {
  const row = await first(env.DB, `${SELECT_PLAN} WHERE p.id = ? GROUP BY p.id`, ...todayParams(today), id);
  const partnership = await activePartnership(env, session.user.id);
  if (!row || row.deleted_at || !canSee(row, session, partnership)) throw notFound('Parcelamento não encontrado.');
  return { row, partnership };
}

function installmentsCount(value) {
  if (!Number.isInteger(value) || value < MIN_INSTALLMENTS || value > MAX_INSTALLMENTS) {
    throw invalid(`Escolha de ${MIN_INSTALLMENTS} a ${MAX_INSTALLMENTS} parcelas.`, { installments: 'Quantidade inválida' });
  }
  return value;
}

/** Parcelamentos com parcelas futuras na aba pedida. */
export async function listPlans(env, session, query) {
  const today = todayBR();
  const partnership = await activePartnership(env, session.user.id);
  const { where, params } = scopeFilter(query.get('scope') ?? 'me', session, partnership, 'p');
  const rows = await all(env.DB,
    `${SELECT_PLAN} WHERE ${where} AND p.deleted_at IS NULL GROUP BY p.id HAVING remaining_count > 0 ORDER BY next_on, p.created_at`,
    ...todayParams(today), ...params);
  const plans = rows.map((row) => present(row, session, partnership));
  return {
    plans,
    totals: {
      remaining_cents: plans.reduce((sum, plan) => sum + plan.remaining_cents, 0),
      monthly_cents: plans.reduce((sum, plan) => sum + (plan.installment_cents ?? 0), 0),
    },
  };
}

export async function createPlan(env, session, body) {
  const id = uuid(body.id);
  const kind = oneOf(body.kind ?? 'expense', ['income', 'expense'], 'kind');
  const n = installmentsCount(body.installments);
  const firstOn = date(body.first_on, 'first_on');
  const description = cleanText(body.description, { max: 120, field: 'description' });
  const categoryId = await validCategory(env, body.category_id, kind);

  let amounts;
  if (body.installment_cents !== undefined && body.installment_cents !== null) {
    const each = cents(body.installment_cents, 'installment_cents');
    if (each * n > MAX_CENTS) throw invalid('Valor total grande demais.', { installment_cents: 'Total acima do limite' });
    amounts = Array(n).fill(each);
  } else {
    const total = cents(body.total_cents, 'total_cents');
    if (total < n) throw invalid('O total precisa ter pelo menos 1 centavo por parcela.', { total_cents: 'Total pequeno demais' });
    amounts = splitCents(total, n);
  }
  const total = amounts.reduce((sum, value) => sum + value, 0);
  const dates = amounts.map((_, i) => addMonthsClamped(firstOn, i));
  if (!isIsoDate(dates.at(-1))) throw invalid('A última parcela ficaria depois de 2100.', { installments: 'Datas fora do limite' });

  let partnershipId = null;
  if (body.shared === true) {
    const partnership = await activePartnership(env, session.user.id);
    if (!partnership) throw conflict('Para lançar em "Nós dois", ative o compartilhamento em Ajustes.');
    partnershipId = partnership.id;
  }

  const existing = await first(env.DB, 'SELECT id, owner_id FROM installment_plans WHERE id = ?', id);
  if (existing) {
    if (existing.owner_id !== session.user.id) throw conflict('Identificador já utilizado.');
    const { row, partnership } = await loadVisible(env, session, id);
    return { status: 200, body: { plan: present(row, session, partnership), replayed: true } };
  }

  // 1ª parcela conta no período escolhido (ou no da data); as seguintes, um mês depois cada.
  const firstPeriod = await resolvePeriod(env, { explicit: body.first_period, date: firstOn, ownerId: session.user.id, partnershipId });
  const now = nowIso();
  const statements = [
    statement(env.DB,
      `INSERT INTO installment_plans (id, owner_id, partnership_id, kind, category_id, description, total_cents, installments, first_on, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, session.user.id, partnershipId, kind, categoryId, description, total, n, firstOn, now, now),
    ...amounts.map((amount, i) => statement(env.DB,
      `INSERT INTO entries (id, owner_id, partnership_id, kind, category_id, amount_cents, occurred_on, period, description, created_at, updated_at, updated_by, plan_id, installment_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(), session.user.id, partnershipId, kind, categoryId, amount, dates[i], shiftPeriod(firstPeriod, i), description, now, now, session.user.id, id, i + 1)),
  ];
  try {
    await env.DB.batch(statements); // tudo ou nada
  } catch (error) {
    // Duplo toque simultâneo: o segundo envio esbarra no mesmo id e vira repetição.
    const again = await first(env.DB, 'SELECT owner_id FROM installment_plans WHERE id = ?', id);
    if (again?.owner_id !== session.user.id) throw error;
    const { row, partnership } = await loadVisible(env, session, id);
    return { status: 200, body: { plan: present(row, session, partnership), replayed: true } };
  }
  if (partnershipId) {
    await audit(env.DB, { actorId: session.user.id, action: 'plan_added', targetType: 'plan', targetId: id, scope: 'couple', partnershipId });
  }
  const { row, partnership } = await loadVisible(env, session, id);
  return { status: 201, body: { plan: present(row, session, partnership) } };
}

export async function getPlan(env, session, id) {
  const today = todayBR();
  const { row, partnership } = await loadVisible(env, session, uuid(id), today);
  const entries = await all(env.DB,
    `SELECT id, installment_no, occurred_on, period, amount_cents FROM entries
      WHERE plan_id = ? AND deleted_at IS NULL ORDER BY occurred_on, installment_no`, row.id);
  return {
    plan: present(row, session, partnership),
    entries: entries.map((entry) => ({ ...entry, future: entry.occurred_on > today })),
  };
}

export async function anticipatePlan(env, session, id, body) {
  const today = todayBR();
  const { row, partnership } = await loadVisible(env, session, uuid(id), today);
  if (!canManage(row, session, partnership).manage) throw forbidden('Somente quem lançou (ou o administrador, no casal) antecipa parcelas.');
  const entryId = uuid(body.id);
  const repeated = await first(env.DB, 'SELECT owner_id, plan_id FROM entries WHERE id = ?', entryId);
  if (repeated) {
    if (repeated.plan_id !== row.id) throw conflict('Identificador já utilizado.');
    return { ok: true, replayed: true };
  }
  if (!Number.isInteger(body.count) || body.count < 1 || body.count > row.remaining_count) {
    throw invalid(`Escolha de 1 a ${row.remaining_count} parcelas.`, { count: 'Quantidade inválida' });
  }
  // As últimas parcelas saem primeiro (como na antecipação do cartão ou do financiamento).
  const chosen = await all(env.DB,
    `SELECT id, amount_cents FROM entries WHERE plan_id = ? AND deleted_at IS NULL AND occurred_on > ?
      ORDER BY occurred_on DESC, installment_no DESC LIMIT ?`, row.id, today, body.count);
  const sum = chosen.reduce((acc, entry) => acc + entry.amount_cents, 0);
  const paid = body.paid_cents === undefined || body.paid_cents === null ? sum : cents(body.paid_cents, 'paid_cents');
  if (paid > sum) throw invalid('O valor pago não pode ser maior que a soma das parcelas.', { paid_cents: 'Maior que as parcelas' });
  const occurredOn = body.occurred_on ? date(body.occurred_on) : today;
  const label = row.description || row.category_name;
  const description = `${label} · antecipação de ${body.count} parcela${body.count > 1 ? 's' : ''}`.slice(0, 120);
  const period = await resolvePeriod(env, { explicit: body.period, date: occurredOn, ownerId: row.owner_id, partnershipId: row.partnership_id });
  const now = nowIso();

  await env.DB.batch([
    ...chosen.map((entry) => statement(env.DB,
      'UPDATE entries SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL', now, session.user.id, entry.id)),
    statement(env.DB,
      `INSERT INTO entries (id, owner_id, partnership_id, kind, category_id, amount_cents, occurred_on, period, description, created_at, updated_at, updated_by, plan_id, installment_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      entryId, row.owner_id, row.partnership_id, row.kind, row.category_id, paid, occurredOn, period, description, now, now, session.user.id, row.id),
  ]);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'plan_anticipated', targetType: 'plan', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  return { ok: true, anticipated: chosen.length, paid_cents: paid, discount_cents: sum - paid };
}

/** mode=future remove só as parcelas futuras; mode=all remove o parcelamento inteiro. */
export async function cancelPlan(env, session, id, query) {
  const today = todayBR();
  const { row, partnership } = await loadVisible(env, session, uuid(id), today);
  if (!canManage(row, session, partnership).manage) throw forbidden('Somente quem lançou (ou o administrador, no casal) cancela parcelas.');
  const mode = oneOf(query.get('mode') ?? 'future', ['future', 'all'], 'mode');
  const now = nowIso();
  const statements = mode === 'all'
    ? [
      statement(env.DB, 'UPDATE entries SET deleted_at = ?, deleted_by = ? WHERE plan_id = ? AND deleted_at IS NULL', now, session.user.id, row.id),
      statement(env.DB, 'UPDATE installment_plans SET deleted_at = ?, deleted_by = ? WHERE id = ?', now, session.user.id, row.id),
    ]
    : [statement(env.DB, 'UPDATE entries SET deleted_at = ?, deleted_by = ? WHERE plan_id = ? AND deleted_at IS NULL AND occurred_on > ?', now, session.user.id, row.id, today)];
  await env.DB.batch(statements);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'plan_cancelled', targetType: 'plan', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  return { ok: true };
}
