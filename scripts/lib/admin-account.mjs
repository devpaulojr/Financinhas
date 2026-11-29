/**
 * Gera o SQL que cria (ou recupera) a conta de administrador.
 * Usa exatamente a mesma derivação do navegador (password-key.js) e o mesmo
 * hash do servidor (src/lib/crypto.js). A senha nunca é gravada.
 */

import { derivePasswordKey, normalizeEmail, passwordProblem } from '../../public/assets/js/password-key.js';
import { hashPasswordKey, randomHex } from '../../src/lib/crypto.js';

const EMAIL = /^[^\s@<>"'`;,]+@[^\s@<>"'`;,]+\.[^\s@<>"'`;,]{2,}$/;

function sqlString(value) {
  if (/[\u0000-\u001f]/.test(value)) throw new Error('Texto com caracteres inválidos.');
  return `'${value.replace(/'/g, "''")}'`;
}

export function validateAdminInput({ email, name, password }) {
  const normalized = normalizeEmail(email);
  if (!EMAIL.test(normalized) || normalized.length > 254) return 'E-mail inválido.';
  const cleanName = String(name ?? '').trim();
  if (cleanName.length < 1 || cleanName.length > 60) return 'Informe um nome com até 60 caracteres.';
  return passwordProblem(password);
}

export async function buildAdminSql({ email, name, password, now = new Date().toISOString(), id = crypto.randomUUID() }) {
  const problem = validateAdminInput({ email, name, password });
  if (problem) throw new Error(problem);
  const normalized = normalizeEmail(email);
  const key = await derivePasswordKey(normalized, password);
  const salt = randomHex(16);
  const hash = await hashPasswordKey(key, salt);
  const values = [id, normalized, String(name).trim(), salt, hash, now].map(sqlString);
  return [
    `INSERT INTO users (id, email, name, role, status, server_salt, password_hash, created_at, updated_at)
     VALUES (${values[0]}, ${values[1]}, ${values[2]}, 'admin', 'active', ${values[3]}, ${values[4]}, ${values[5]}, ${values[5]})
     ON CONFLICT(email) DO UPDATE SET role = 'admin', status = 'active', name = excluded.name,
       server_salt = excluded.server_salt, password_hash = excluded.password_hash, updated_at = excluded.updated_at;`,
    `DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ${values[1]});`,
    `INSERT INTO audit_log (actor_id, action, scope, created_at) VALUES ((SELECT id FROM users WHERE email = ${values[1]}), 'admin_setup', 'security', ${values[5]});`,
  ].join('\n');
}

/** Mesmo SQL em uma linha só: é o que o setup envia com `wrangler d1 execute --command`. */
export async function buildAdminCommand(input) {
  return (await buildAdminSql(input)).replace(/\s*\n\s*/g, ' ');
}
