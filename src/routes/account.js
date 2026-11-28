/**
 * Histórico de segurança da PRÓPRIA conta. Toda pessoa vê aqui quando
 * entrou, tentativas com senha errada e — principalmente — quando o
 * administrador gerou um código de nova senha para ela. Assim, a recuperação
 * de conta feita pelo administrador nunca passa despercebida.
 */

import { all } from '../lib/db.js';

const OWN_LABELS = {
  login: 'Você entrou no app',
  login_failed: 'Tentativa de entrar com senha errada',
  code_failed: 'Tentativa de usar um código inválido',
  invite_accepted: 'Você aceitou o convite e criou a senha',
  password_reset: 'Sua senha foi redefinida com um código',
  password_changed: 'Você trocou a senha',
  logout_all: 'Você saiu de todos os aparelhos',
  admin_setup: 'Conta de administrador configurada pelo setup',
  user_invited: 'criou o seu convite',
  invite_reissued: 'gerou um novo código de convite para você',
  reset_code_issued: 'gerou um código de nova senha para a sua conta',
  user_disabled: 'desativou o seu acesso',
  user_enabled: 'reativou o seu acesso',
};

const ALERTS = new Set(['login_failed', 'code_failed', 'reset_code_issued', 'password_reset']);

export async function myActivity(env, session) {
  const me = session.user.id;
  const rows = await all(env.DB,
    `SELECT a.action, a.actor_id, a.created_at, u.name AS actor_name
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE (a.scope = 'security' AND a.actor_id = ?)
         OR (a.scope = 'admin' AND a.target_type = 'user' AND a.target_id = ?)
      ORDER BY a.id DESC LIMIT 30`, me, me);
  return {
    events: rows
      .filter((row) => Object.hasOwn(OWN_LABELS, row.action))
      .map((row) => ({
        what: row.actor_id === me || !row.actor_name ? OWN_LABELS[row.action] : `${row.actor_name} ${OWN_LABELS[row.action]}`,
        at: row.created_at,
        alert: ALERTS.has(row.action),
      })),
  };
}
