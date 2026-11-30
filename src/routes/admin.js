/**
 * Funções exclusivas do administrador: pessoas, códigos de acesso,
 * categorias, registro de atividades e exportação.
 * O administrador NÃO tem acesso aos itens privados de outras pessoas.
 */

import { notFound, conflict, invalid, forbidden } from '../lib/http.js';
import { first, all, run, statement, nowIso, newId, addMinutes, audit } from '../lib/db.js';
import { cleanEmail, cleanText, oneOf, uuid } from '../lib/validate.js';
import { randomCode, sha256Hex, formatCode } from '../lib/crypto.js';
import { activePartnership } from './partnership.js';
import { assertAdmin, scopeFilter } from './access.js';

const CODE_VALID_DAYS = 7;

async function issueCode(env, session, userId, purpose) {
  const code = randomCode(10);
  const now = nowIso();
  const expiresAt = addMinutes(now, CODE_VALID_DAYS * 24 * 60);
  await env.DB.batch([
    // Só o código mais recente vale.
    statement(env.DB, 'UPDATE access_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', now, userId),
    statement(env.DB,
      'INSERT INTO access_codes (id, user_id, purpose, code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      newId(), userId, purpose, await sha256Hex(code), session.user.id, now, expiresAt),
  ]);
  return { code: formatCode(code), expires_at: expiresAt };
}

export async function listUsers(env, session) {
  assertAdmin(session);
  const users = await all(env.DB,
    `SELECT u.id, u.name, u.email, u.role, u.status, u.created_at, u.last_login_at,
            EXISTS (SELECT 1 FROM access_codes c WHERE c.user_id = u.id AND c.used_at IS NULL AND c.expires_at > ?) AS has_pending_code
       FROM users u ORDER BY u.role = 'admin' DESC, u.name`, nowIso());
  return { users: users.map((u) => ({ ...u, has_pending_code: Boolean(u.has_pending_code) })) };
}

export async function inviteUser(env, session, body) {
  assertAdmin(session);
  const name = cleanText(body.name, { max: 60, required: true, field: 'name' });
  const email = cleanEmail(body.email);
  if (await first(env.DB, 'SELECT id FROM users WHERE email = ?', email)) throw conflict('Já existe uma pessoa com esse e-mail.');
  const id = newId();
  const now = nowIso();
  await run(env.DB,
    "INSERT INTO users (id, email, name, role, status, created_at, updated_at) VALUES (?, ?, ?, 'member', 'invited', ?, ?)",
    id, email, name, now, now);
  const issued = await issueCode(env, session, id, 'invite');
  await audit(env.DB, { actorId: session.user.id, action: 'user_invited', targetType: 'user', targetId: id, scope: 'admin' });
  return { user: { id, name, email, role: 'member', status: 'invited' }, ...issued };
}

/** Novo código: convite (se ainda não entrou) ou redefinição de senha. */
export async function issueUserCode(env, session, userId) {
  assertAdmin(session);
  const user = await first(env.DB, 'SELECT id, status, role FROM users WHERE id = ?', uuid(userId, 'userId'));
  if (!user) throw notFound('Pessoa não encontrada.');
  if (user.id === session.user.id) throw forbidden('Para trocar a sua senha, use Ajustes → Trocar senha.');
  if (user.status === 'disabled') throw conflict('Reative o acesso antes de gerar um código.');
  const purpose = user.status === 'invited' ? 'invite' : 'reset';
  const issued = await issueCode(env, session, user.id, purpose);
  await audit(env.DB, { actorId: session.user.id, action: purpose === 'invite' ? 'invite_reissued' : 'reset_code_issued', targetType: 'user', targetId: user.id, scope: 'admin' });
  return { purpose, ...issued };
}

export async function setUserStatus(env, session, userId, body) {
  assertAdmin(session);
  const status = oneOf(body.status, ['active', 'disabled'], 'status');
  const user = await first(env.DB, 'SELECT id, status, password_hash FROM users WHERE id = ?', uuid(userId, 'userId'));
  if (!user) throw notFound('Pessoa não encontrada.');
  if (user.id === session.user.id) throw forbidden('Você não pode desativar o próprio acesso.');
  if (status === 'active' && !user.password_hash) throw conflict('Essa pessoa ainda não aceitou o convite.');
  const now = nowIso();
  const statements = [statement(env.DB, 'UPDATE users SET status = ?, updated_at = ? WHERE id = ?', status, now, user.id)];
  if (status === 'disabled') {
    statements.push(statement(env.DB, 'DELETE FROM sessions WHERE user_id = ?', user.id));
    statements.push(statement(env.DB, 'UPDATE access_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', now, user.id));
  }
  await env.DB.batch(statements);
  await audit(env.DB, { actorId: session.user.id, action: status === 'disabled' ? 'user_disabled' : 'user_enabled', targetType: 'user', targetId: user.id, scope: 'admin' });
  return { ok: true };
}

export async function listCategories(env, session) {
  assertAdmin(session);
  const categories = await all(env.DB, 'SELECT id, kind, name, icon, sort_order, archived_at FROM categories ORDER BY kind, sort_order, name');
  return { categories };
}

export async function createCategory(env, session, body) {
  assertAdmin(session);
  const kind = oneOf(body.kind, ['income', 'expense'], 'kind');
  const name = cleanText(body.name, { max: 40, required: true, field: 'name' });
  const icon = cleanText(body.icon || '•', { max: 8, required: true, field: 'icon' });
  if (await first(env.DB, 'SELECT id FROM categories WHERE kind = ? AND name = ?', kind, name)) throw conflict('Essa categoria já existe.');
  const id = `cat_${newId().slice(0, 8)}`;
  await run(env.DB, 'INSERT INTO categories (id, kind, name, icon, sort_order) VALUES (?, ?, ?, ?, 500)', id, kind, name, icon);
  await audit(env.DB, { actorId: session.user.id, action: 'category_created', targetType: 'category', targetId: id, scope: 'admin' });
  return { category: { id, kind, name, icon, archived_at: null } };
}

export async function updateCategory(env, session, id, body) {
  assertAdmin(session);
  const category = await first(env.DB, 'SELECT id, kind, name, icon, archived_at FROM categories WHERE id = ?', String(id));
  if (!category) throw notFound('Categoria não encontrada.');
  const name = body.name === undefined ? category.name : cleanText(body.name, { max: 40, required: true, field: 'name' });
  const icon = body.icon === undefined ? category.icon : cleanText(body.icon, { max: 8, required: true, field: 'icon' });
  let archivedAt = category.archived_at;
  if (body.archived === true) archivedAt = archivedAt ?? nowIso();
  if (body.archived === false) archivedAt = null;
  const clash = await first(env.DB, 'SELECT id FROM categories WHERE kind = ? AND name = ? AND id <> ?', category.kind, name, category.id);
  if (clash) throw conflict('Já existe uma categoria com esse nome.');
  await run(env.DB, 'UPDATE categories SET name = ?, icon = ?, archived_at = ? WHERE id = ?', name, icon, archivedAt, category.id);
  await audit(env.DB, { actorId: session.user.id, action: 'category_updated', targetType: 'category', targetId: category.id, scope: 'admin' });
  return { category: { ...category, name, icon, archived_at: archivedAt } };
}

const ACTION_LABELS = {
  login: 'entrou no app',
  login_failed: 'tentativa de login falhou',
  code_failed: 'código de acesso inválido usado',
  invite_accepted: 'aceitou o convite e criou a senha',
  password_reset: 'redefiniu a senha com código',
  password_changed: 'trocou a senha',
  logout_all: 'saiu de todos os aparelhos',
  user_invited: 'convidou uma pessoa',
  invite_reissued: 'gerou um novo convite',
  reset_code_issued: 'gerou um código de nova senha',
  user_disabled: 'desativou um acesso',
  user_enabled: 'reativou um acesso',
  category_created: 'criou uma categoria',
  category_updated: 'alterou uma categoria',
  couple_cycle_changed: 'mudou o dia de virada do mês do casal',
  share_requested: 'pediu para compartilhar',
  share_accepted: 'aceitou compartilhar',
  share_ended: 'encerrou o compartilhamento',
  share_declined: 'recusou ou cancelou o compartilhamento',
  entry_added: 'adicionou um lançamento do casal',
  entry_edited: 'editou um lançamento do casal',
  entry_removed: 'removeu um lançamento do casal',
  items_replicated: 'replicou itens do "Meu" para o casal',
  plan_added: 'criou um parcelamento do casal',
  plan_anticipated: 'antecipou parcelas do casal',
  plan_cancelled: 'cancelou parcelas do casal',
  investment_created: 'criou uma caixinha do casal',
  investment_edited: 'editou uma caixinha do casal',
  investment_removed: 'removeu uma caixinha do casal',
  move_inicial: 'informou o saldo inicial de uma caixinha do casal',
  move_aporte: 'fez um aporte em caixinha do casal',
  move_resgate: 'fez um resgate em caixinha do casal',
  move_rendimento: 'registrou rendimento em caixinha do casal',
  move_perda: 'registrou perda em caixinha do casal',
  move_removed: 'removeu um movimento de caixinha do casal',
  export: 'exportou lançamentos em CSV',
  admin_setup: 'configurou a conta de administrador',
};

export async function listAudit(env, session) {
  assertAdmin(session);
  const partnership = await activePartnership(env, session.user.id);
  // Atividades do casal só aparecem se o administrador fizer parte dessa parceria.
  const rows = await all(env.DB,
    `SELECT a.action, a.scope, a.created_at, u.name AS actor_name
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.scope IN ('admin', 'security')
         OR (a.scope = 'couple' AND a.partnership_id IN (
              SELECT id FROM partnerships WHERE user_a = ? OR user_b = ?))
      ORDER BY a.id DESC LIMIT 100`, session.user.id, session.user.id);
  return {
    active_partnership: Boolean(partnership),
    events: rows.map((row) => ({
      who: row.actor_name ?? 'Desconhecido',
      what: ACTION_LABELS[row.action] ?? row.action,
      scope: row.scope,
      at: row.created_at,
    })),
  };
}

function csvCell(value) {
  let text = String(value ?? '');
  // Evita injeção de fórmulas ao abrir no Excel/Sheets.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",;\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function centsToDecimal(cents) {
  const digits = String(Math.abs(cents)).padStart(3, '0');
  return `${cents < 0 ? '-' : ''}${digits.slice(0, -2)},${digits.slice(-2)}`;
}

/** Exporta os lançamentos do próprio administrador ("me") ou do casal ("couple") em CSV. */
export async function exportCsv(env, session, query) {
  assertAdmin(session);
  const scope = query.get('scope') === 'couple' ? 'couple' : 'me';
  const partnership = await activePartnership(env, session.user.id);
  const { where, params } = scopeFilter(scope, session, partnership, 'e');
  const rows = await all(env.DB,
    `SELECT e.occurred_on, e.period, e.kind, c.name AS category, e.description, e.amount_cents, e.partnership_id, u.name AS author
       FROM entries e JOIN categories c ON c.id = e.category_id JOIN users u ON u.id = e.owner_id
      WHERE ${where} AND e.deleted_at IS NULL ORDER BY e.occurred_on, e.created_at`, ...params);
  if (rows.length > 20000) throw invalid('Muitos lançamentos para exportar de uma vez.');
  const lines = [['Data', 'Conta no mês', 'Tipo', 'Categoria', 'Descrição', 'Valor (R$)', 'Quem vê', 'Quem lançou']];
  for (const row of rows) {
    lines.push([
      row.occurred_on,
      row.period,
      row.kind === 'income' ? 'Entrada' : 'Saída',
      row.category,
      row.description,
      centsToDecimal(row.amount_cents),
      scope === 'couple' ? 'Nós dois' : 'Meu',
      row.author,
    ]);
  }
  const csv = `﻿${lines.map((line) => line.map(csvCell).join(';')).join('\r\n')}\r\n`;
  await audit(env.DB, { actorId: session.user.id, action: 'export', scope: 'admin' });
  return csv;
}
