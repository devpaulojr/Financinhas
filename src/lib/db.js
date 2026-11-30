/**
 * Acesso ao D1 com consultas parametrizadas (nunca concatenação de valores).
 */

export const nowIso = () => new Date().toISOString();

export function addMinutes(iso, minutes) {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

export const newId = () => crypto.randomUUID();

export function statement(db, sql, ...params) {
  return db.prepare(sql).bind(...params.map((p) => (p === undefined ? null : p)));
}

export async function first(db, sql, ...params) {
  return (await statement(db, sql, ...params).first()) ?? null;
}

export async function all(db, sql, ...params) {
  const result = await statement(db, sql, ...params).all();
  return result.results ?? [];
}

export async function run(db, sql, ...params) {
  return statement(db, sql, ...params).run();
}

/**
 * Registro de atividade: guarda apenas quem, o quê e quando —
 * nunca valores, descrições ou senhas.
 */
export async function audit(db, { actorId = null, action, targetType = null, targetId = null, scope, partnershipId = null }) {
  await run(
    db,
    'INSERT INTO audit_log (actor_id, action, target_type, target_id, scope, partnership_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    actorId, action, targetType, targetId, scope, partnershipId, nowIso(),
  );
}

/**
 * UUID v4 gerado pelo próprio SQLite. Permite inserir muitas linhas com UMA
 * consulta (INSERT … SELECT), em vez de uma consulta por linha — importante
 * para respeitar o limite de consultas por requisição do D1.
 */
export const SQL_UUID = `(lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (random() & 3), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))))`;
