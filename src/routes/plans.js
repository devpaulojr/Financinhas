/**
 * Parcelamentos (como no cartão de crédito).
 *
 *  Criar: informa o total OU o valor de cada parcela, o número de parcelas
 *  (2 a 120), a data da 1ª e o mês em que ela conta. Cada parcela vira um
 *  lançamento no seu mês ("Geladeira 1/4" em dezembro, "2/4" em janeiro…).
 *  O total é dividido em centavos exatos: o resto vai para as primeiras.
 *
 *  O que vale é o MÊS (período), não a data: no mês de dezembro a geladeira
 *  mostra "1/4" em todo lugar, sem precisar "pagar" nada no app. Ao avançar
 *  para janeiro, aparece "2/4" sozinho.
 *
 *  Antecipar: troca as ÚLTIMAS parcelas depois do mês escolhido por um único
 *  lançamento nesse mês, com o valor pago (pode ter desconto).
 *  Cancelar: remove as parcelas depois do mês na tela (ou tudo).
 *
 *  Gravação em poucas consultas (INSERT … SELECT), mesmo com 120 parcelas.
 */

import { notFound, forbidden, conflict, invalid } from '../lib/http.js';
import { first, all, statement, nowIso, audit, SQL_UUID } from '../lib/db.js';
import { uuid, cents, date, cleanText, oneOf, isIsoDate, MAX_CENTS } from '../lib/validate.js';
import { activePartnership } from './partnership.js';
import { canSee, isAdmin, scopeFilter } from './access.js';
import { validCategory } from './entries.js';
import { resolvePeriod, cleanPeriod } from '../lib/period.js';

const MIN_INSTALLMENTS = 2;
const MAX_INSTALLMENTS = 120;

/** Hoje no fuso do Brasil. */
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

/** Mês de referência pedido (?month=AAAA-MM) ou o mês de hoje. */
function referencePeriod(value) {
  return cleanPeriod(value) ?? todayBR().slice(0, 7);
}

// Tudo relativo ao mês de referência (o mês na tela), nunca à data de hoje.
const SELECT_PLAN = `
  SELECT p.id, p.owner_id, p.partnership_id, p.kind, p.description, p.total_cents, p.installments, p.first_on,
         p.created_at, p.deleted_at, p.copied_from,
         u.name AS owner_name, c.id AS category_id, c.name AS category_name, c.icon AS category_icon,
         MIN(CASE WHEN e.deleted_at IS NULL THEN e.period END) AS first_period,
         MAX(CASE WHEN e.deleted_at IS NULL THEN e.period END) AS last_period,
         MAX(CASE WHEN e.deleted_at IS NULL AND e.period = ? THEN e.installment_no END) AS current_no,
         COUNT(CASE WHEN e.id IS NOT NULL AND e.deleted_at IS NULL AND e.installment_no IS NOT NULL AND e.period <= ? THEN 1 END) AS done_count,
         COALESCE(SUM(CASE WHEN e.deleted_at IS NULL AND e.period = ? THEN e.amount_cents END), 0) AS month_cents,
         COUNT(CASE WHEN e.id IS NOT NULL AND e.deleted_at IS NULL AND e.installment_no IS NOT NULL AND e.period > ? THEN 1 END) AS remaining_count,
         COALESCE(SUM(CASE WHEN e.deleted_at IS NULL AND e.period > ? THEN e.amount_cents END), 0) AS remaining_cents,
         MIN(CASE WHEN e.deleted_at IS NULL AND e.period > ? THEN e.period END) AS next_period,
         MAX(CASE WHEN e.deleted_at IS NULL AND e.installment_no IS NOT NULL THEN e.amount_cents END) AS installment_cents
    FROM installment_plans p
    JOIN users u ON u.id = p.owner_id
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN entries e ON e.plan_id = p.id`;

const periodParams = (period) => [period, period, period, period, period, period];

function canManage(row, session, partnership) {
  const mine = row.owner_id === session.user.id;
  const sharedActive = Boolean(row.partnership_id && partnership && row.partnership_id === partnership.id);
  return { mine, sharedActive, manage: mine || (isAdmin(session) && sharedActive) };
}

function present(row, session, partnership, period) {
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
    reference_period: period,
    first_period: row.first_period,
    last_period: row.last_period,
    current_no: row.current_no,
    done_count: row.done_count,
    month_cents: row.month_cents,
    remaining_count: row.remaining_count,
    remaining_cents: row.remaining_cents,
    next_period: row.next_period,
    copy: Boolean(row.copied_from),
    mine,
    shared: sharedActive,
    can_manage: manage,
  };
}

async function loadVisible(env, session, id, period) {
  const row = await first(env.DB, `${SELECT_PLAN} WHERE p.id = ? GROUP BY p.id`, ...periodParams(period), id);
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

/** Parcelamentos que têm parcela no mês de referência ou depois dele. */
export async function listPlans(env, session, query) {
  const period = referencePeriod(query.get('month'));
  const partnership = await activePartnership(env, session.user.id);
  const { where, params } = scopeFilter(query.get('scope') ?? 'me', session, partnership, 'p');
  const rows = await all(env.DB,
    `${SELECT_PLAN} WHERE ${where} AND p.deleted_at IS NULL GROUP BY p.id
      HAVING last_period >= ? ORDER BY first_period > ?, last_period, p.created_at`,
    ...periodParams(period), ...params, period, period);
  const plans = rows.map((row) => present(row, session, partnership, period));
  return {
    period,
    plans,
    totals: {
      month_cents: plans.reduce((sum, plan) => sum + plan.month_cents, 0),
      remaining_cents: plans.reduce((sum, plan) => sum + plan.remaining_cents, 0),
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

  let base;
  let rest = 0;
  if (body.installment_cents !== undefined && body.installment_cents !== null) {
    base = cents(body.installment_cents, 'installment_cents');
    if (base * n > MAX_CENTS) throw invalid('Valor total grande demais.', { installment_cents: 'Total acima do limite' });
  } else {
    const total = cents(body.total_cents, 'total_cents');
    if (total < n) throw invalid('O total precisa ter pelo menos 1 centavo por parcela.', { total_cents: 'Total pequeno demais' });
    base = Math.floor(total / n);
    rest = total - base * n;
  }
  const total = base * n + rest;
  if (!isIsoDate(addMonthsClamped(firstOn, n - 1))) throw invalid('A última parcela ficaria depois de 2100.', { installments: 'Datas fora do limite' });

  let partnershipId = null;
  if (body.shared === true) {
    const partnership = await activePartnership(env, session.user.id);
    if (!partnership) throw conflict('Para lançar em "Nós dois", ative o compartilhamento em Ajustes.');
    partnershipId = partnership.id;
  }

  const existing = await first(env.DB, 'SELECT id, owner_id FROM installment_plans WHERE id = ?', id);
  if (existing) {
    if (existing.owner_id !== session.user.id) throw conflict('Identificador já utilizado.');
    return { status: 200, body: { ok: true, replayed: true, id } };
  }

  // 1ª parcela conta no mês escolhido (ou no da data); as seguintes, um mês depois cada.
  const firstPeriod = await resolvePeriod(env, { explicit: body.first_period, date: firstOn, ownerId: session.user.id, partnershipId });
  const day = Number(firstOn.slice(8, 10));
  const me = session.user.id;
  const now = nowIso();
  try {
    await env.DB.batch([
      statement(env.DB,
        `INSERT INTO installment_plans (id, owner_id, partnership_id, kind, category_id, description, total_cents, installments, first_on, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, me, partnershipId, kind, categoryId, description, total, n, firstOn, now, now),
      // Todas as parcelas com UMA consulta: mesmo dia do mês (ou o último dia, se o mês for curto).
      statement(env.DB,
        `WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i + 1 < ?)
         INSERT INTO entries (id, owner_id, partnership_id, kind, category_id, amount_cents, occurred_on, period, description,
                              created_at, updated_at, updated_by, plan_id, installment_no)
         SELECT ${SQL_UUID}, ?, ?, ?, ?,
                CASE WHEN i < ? THEN ? + 1 ELSE ? END,
                min(date(?, 'start of month', '+' || i || ' months', '+' || (? - 1) || ' days'),
                    date(?, 'start of month', '+' || (i + 1) || ' months', '-1 day')),
                strftime('%Y-%m', date(? || '-01', '+' || i || ' months')),
                ?, ?, ?, ?, ?, i + 1
           FROM seq`,
        n, me, partnershipId, kind, categoryId, rest, base, base, firstOn, day, firstOn, firstPeriod, description, now, now, me, id),
    ]);
  } catch (error) {
    // Duplo toque simultâneo: o segundo envio esbarra no mesmo id e vira repetição.
    const again = await first(env.DB, 'SELECT owner_id FROM installment_plans WHERE id = ?', id);
    if (again?.owner_id !== session.user.id) throw error;
    return { status: 200, body: { ok: true, replayed: true, id } };
  }
  if (partnershipId) {
    await audit(env.DB, { actorId: me, action: 'plan_added', targetType: 'plan', targetId: id, scope: 'couple', partnershipId });
  }
  const { row, partnership } = await loadVisible(env, session, id, firstPeriod);
  return { status: 201, body: { plan: present(row, session, partnership, firstPeriod) } };
}

export async function getPlan(env, session, id, query) {
  const period = referencePeriod(query?.get?.('month'));
  const { row, partnership } = await loadVisible(env, session, uuid(id), period);
  const entries = await all(env.DB,
    `SELECT id, installment_no, occurred_on, period, amount_cents FROM entries
      WHERE plan_id = ? AND deleted_at IS NULL ORDER BY period, installment_no`, row.id);
  return {
    plan: present(row, session, partnership, period),
    entries: entries.map((entry) => ({ ...entry, future: entry.period > period, current: entry.period === period })),
  };
}

export async function anticipatePlan(env, session, id, body) {
  const planId = uuid(id);
  const entryId = uuid(body.id);
  const repeated = await first(env.DB, 'SELECT plan_id FROM entries WHERE id = ?', entryId);
  if (repeated) {
    if (repeated.plan_id !== planId) throw conflict('Identificador já utilizado.');
    return { ok: true, replayed: true };
  }
  const occurredOn = body.occurred_on ? date(body.occurred_on) : todayBR();
  // Mês em que a antecipação conta; saem as parcelas DEPOIS dele.
  const probe = await first(env.DB, 'SELECT owner_id, partnership_id FROM installment_plans WHERE id = ?', planId);
  if (!probe) throw notFound('Parcelamento não encontrado.');
  const period = await resolvePeriod(env, { explicit: body.period, date: occurredOn, ownerId: probe.owner_id, partnershipId: probe.partnership_id });
  const { row, partnership } = await loadVisible(env, session, planId, period);
  if (!canManage(row, session, partnership).manage) throw forbidden('Somente quem lançou (ou o administrador, no casal) antecipa parcelas.');
  if (!Number.isInteger(body.count) || body.count < 1 || body.count > row.remaining_count) {
    throw invalid(row.remaining_count
      ? `Escolha de 1 a ${row.remaining_count} parcelas.`
      : 'Não há parcelas depois deste mês para antecipar.', { count: 'Quantidade inválida' });
  }
  // As últimas parcelas saem primeiro (como na antecipação do cartão ou do financiamento).
  const lastOnes = `SELECT id, amount_cents FROM entries
     WHERE plan_id = ? AND deleted_at IS NULL AND installment_no IS NOT NULL AND period > ?
     ORDER BY period DESC, installment_no DESC LIMIT ?`;
  const { sum } = await first(env.DB, `SELECT COALESCE(SUM(amount_cents), 0) AS sum FROM (${lastOnes})`, row.id, period, body.count);
  const paid = body.paid_cents === undefined || body.paid_cents === null ? sum : cents(body.paid_cents, 'paid_cents');
  if (paid > sum) throw invalid('O valor pago não pode ser maior que a soma das parcelas.', { paid_cents: 'Maior que as parcelas' });
  const label = row.description || row.category_name;
  const description = `${label} · antecipação de ${body.count} parcela${body.count > 1 ? 's' : ''}`.slice(0, 120);
  const now = nowIso();

  await env.DB.batch([
    statement(env.DB,
      `UPDATE entries SET deleted_at = ?, deleted_by = ? WHERE id IN (SELECT id FROM (${lastOnes}))`,
      now, session.user.id, row.id, period, body.count),
    statement(env.DB,
      `INSERT INTO entries (id, owner_id, partnership_id, kind, category_id, amount_cents, occurred_on, period, description, created_at, updated_at, updated_by, plan_id, installment_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      entryId, row.owner_id, row.partnership_id, row.kind, row.category_id, paid, occurredOn, period, description, now, now, session.user.id, row.id),
  ]);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'plan_anticipated', targetType: 'plan', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  return { ok: true, anticipated: body.count, paid_cents: paid, discount_cents: sum - paid, period };
}

/**
 * mode=future remove as parcelas DEPOIS do mês `after` (o mês na tela);
 * mode=all remove o parcelamento inteiro.
 */
export async function cancelPlan(env, session, id, query) {
  const after = referencePeriod(query.get('after'));
  const { row, partnership } = await loadVisible(env, session, uuid(id), after);
  if (!canManage(row, session, partnership).manage) throw forbidden('Somente quem lançou (ou o administrador, no casal) cancela parcelas.');
  const mode = oneOf(query.get('mode') ?? 'future', ['future', 'all'], 'mode');
  const now = nowIso();
  const statements = mode === 'all'
    ? [
      statement(env.DB, 'UPDATE entries SET deleted_at = ?, deleted_by = ? WHERE plan_id = ? AND deleted_at IS NULL', now, session.user.id, row.id),
      statement(env.DB, 'UPDATE installment_plans SET deleted_at = ?, deleted_by = ? WHERE id = ?', now, session.user.id, row.id),
    ]
    : [statement(env.DB, 'UPDATE entries SET deleted_at = ?, deleted_by = ? WHERE plan_id = ? AND deleted_at IS NULL AND period > ?', now, session.user.id, row.id, after)];
  await env.DB.batch(statements);
  if (row.partnership_id) {
    await audit(env.DB, { actorId: session.user.id, action: 'plan_cancelled', targetType: 'plan', targetId: row.id, scope: 'couple', partnershipId: row.partnership_id });
  }
  return { ok: true };
}
