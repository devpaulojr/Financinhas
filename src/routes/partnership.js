/**
 * Parceria do casal com consentimento dos dois.
 *
 *  pending  -> quem convidou espera o aceite da outra pessoa
 *  active   -> os dois veem os itens marcados como "Nós dois"
 *  ended    -> qualquer um encerra quando quiser; os itens do casal deixam de
 *              aparecer para o parceiro (continuam com o dono). Se o MESMO casal
 *              voltar a compartilhar, a parceria é reativada e os itens voltam.
 */

import { forbidden, notFound, conflict } from '../lib/http.js';
import { first, all, run, nowIso, newId, audit } from '../lib/db.js';
import { uuid } from '../lib/validate.js';
import { cleanCycleDay } from '../lib/period.js';

export async function openPartnership(env, userId) {
  return first(
    env.DB,
    `SELECT * FROM partnerships
      WHERE (user_a = ? OR user_b = ?) AND status IN ('pending', 'active')
      ORDER BY created_at DESC LIMIT 1`,
    userId, userId,
  );
}

/** Parceria ATIVA do usuário (ou null) — base de toda checagem de acesso do casal. */
export async function activePartnership(env, userId) {
  const partnership = await openPartnership(env, userId);
  return partnership?.status === 'active' ? partnership : null;
}

export function partnerIdOf(partnership, userId) {
  return partnership.user_a === userId ? partnership.user_b : partnership.user_a;
}

async function describe(env, partnership, userId) {
  if (!partnership) return null;
  const partner = await first(env.DB, 'SELECT id, name FROM users WHERE id = ?', partnerIdOf(partnership, userId));
  return {
    id: partnership.id,
    status: partnership.status,
    direction: partnership.user_a === userId ? 'outgoing' : 'incoming',
    partner,
    since: partnership.accepted_at ?? partnership.created_at,
    cycle_day: partnership.cycle_day ?? 1,
  };
}

export async function partnershipSummary(env, userId) {
  return describe(env, await openPartnership(env, userId), userId);
}

export async function getPartnership(env, session) {
  const userId = session.user.id;
  const current = await partnershipSummary(env, userId);
  // Pessoas disponíveis para convite: ativas, diferentes de mim e sem parceria aberta.
  const candidates = current
    ? []
    : await all(
      env.DB,
      `SELECT u.id, u.name FROM users u
        WHERE u.status = 'active' AND u.id <> ?
          AND NOT EXISTS (
            SELECT 1 FROM partnerships p
             WHERE (p.user_a = u.id OR p.user_b = u.id) AND p.status IN ('pending', 'active'))
        ORDER BY u.name`,
      userId,
    );
  return { partnership: current, candidates };
}

export async function requestPartnership(env, session, body) {
  const userId = session.user.id;
  const partnerId = uuid(body.partnerId, 'partnerId');
  if (partnerId === userId) throw conflict('Escolha outra pessoa.');
  if (await openPartnership(env, userId)) throw conflict('Você já tem um compartilhamento em andamento.');

  const partner = await first(env.DB, "SELECT id FROM users WHERE id = ? AND status = 'active'", partnerId);
  if (!partner) throw notFound('Pessoa não encontrada.');
  if (await openPartnership(env, partnerId)) throw conflict('Essa pessoa já compartilha com outra conta.');

  const now = nowIso();
  const previous = await first(
    env.DB,
    "SELECT id FROM partnerships WHERE status = 'ended' AND ((user_a = ? AND user_b = ?) OR (user_a = ? AND user_b = ?)) ORDER BY created_at DESC LIMIT 1",
    userId, partnerId, partnerId, userId,
  );
  let id;
  if (previous) {
    id = previous.id;
    await run(env.DB,
      "UPDATE partnerships SET user_a = ?, user_b = ?, status = 'pending', created_at = ?, accepted_at = NULL, ended_at = NULL, ended_by = NULL WHERE id = ?",
      userId, partnerId, now, id);
  } else {
    id = newId();
    await run(env.DB,
      "INSERT INTO partnerships (id, user_a, user_b, status, created_at) VALUES (?, ?, ?, 'pending', ?)",
      id, userId, partnerId, now);
  }
  await audit(env.DB, { actorId: userId, action: 'share_requested', targetType: 'partnership', targetId: id, scope: 'couple', partnershipId: id });
  return partnershipSummary(env, userId);
}

export async function acceptPartnership(env, session) {
  const userId = session.user.id;
  const pending = await openPartnership(env, userId);
  if (!pending || pending.status !== 'pending') throw notFound('Não há convite de compartilhamento pendente.');
  if (pending.user_b !== userId) throw forbidden('Somente a pessoa convidada pode aceitar.');
  await run(env.DB, "UPDATE partnerships SET status = 'active', accepted_at = ? WHERE id = ?", nowIso(), pending.id);
  await audit(env.DB, { actorId: userId, action: 'share_accepted', targetType: 'partnership', targetId: pending.id, scope: 'couple', partnershipId: pending.id });
  return partnershipSummary(env, userId);
}

/** Recusar, cancelar o convite ou encerrar o compartilhamento — qualquer um dos dois pode. */
export async function endPartnership(env, session) {
  const userId = session.user.id;
  const open = await openPartnership(env, userId);
  if (!open) throw notFound('Não há compartilhamento ativo.');
  await run(env.DB, "UPDATE partnerships SET status = 'ended', ended_at = ?, ended_by = ? WHERE id = ?", nowIso(), userId, open.id);
  await audit(env.DB, { actorId: userId, action: open.status === 'active' ? 'share_ended' : 'share_declined', targetType: 'partnership', targetId: open.id, scope: 'couple', partnershipId: open.id });
  return null;
}

/** Dia em que vira o mês do "Nós dois" (qualquer um dos dois pode mudar). */
export async function setCoupleCycle(env, session, body) {
  const day = cleanCycleDay(body.cycle_day);
  const partnership = await activePartnership(env, session.user.id);
  if (!partnership) throw conflict('O compartilhamento do casal não está ativo.');
  await run(env.DB, 'UPDATE partnerships SET cycle_day = ? WHERE id = ?', day, partnership.id);
  await audit(env.DB, { actorId: session.user.id, action: 'couple_cycle_changed', targetType: 'partnership', targetId: partnership.id, scope: 'couple', partnershipId: partnership.id });
  return partnershipSummary(env, session.user.id);
}
