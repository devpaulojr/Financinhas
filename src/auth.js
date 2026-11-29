/**
 * Autenticação e sessões.
 *
 *  - Senha nunca trafega nem é guardada: o navegador envia uma chave derivada
 *    (PBKDF2-SHA256, 600 mil iterações); o banco guarda SHA-256(sal || chave).
 *  - Sessão: token aleatório de 256 bits em cookie HttpOnly + Secure +
 *    SameSite=Strict (prefixo __Host-); no banco fica só o SHA-256 do token.
 *  - Expiração por inatividade e absoluta; "manter conectado" estende ambas.
 *  - Limite de tentativas por e-mail e por IP (bloqueio temporário).
 *  - Mensagens genéricas: não revelam se o e-mail existe.
 */

import { HttpError, unauthorized, invalid } from './lib/http.js';
import { randomHex, sha256Hex, timingSafeEqual, hashPasswordKey, normalizeCode } from './lib/crypto.js';
import { first, all, run, statement, nowIso, addMinutes, audit } from './lib/db.js';
import { cleanEmail, clientKey } from './lib/validate.js';

const SESSION = Object.freeze({
  normal: { idleMinutes: 60, absoluteMinutes: 12 * 60 },
  remember: { idleMinutes: 7 * 24 * 60, absoluteMinutes: 30 * 24 * 60 },
});
const SLIDE_EVERY_MINUTES = 5;
const LIMITS = Object.freeze({
  windowMinutes: 15,
  lockMinutes: 15,
  perAccount: 5,
  perIp: 30,
});
const GENERIC_LOGIN_ERROR = 'E-mail ou senha incorretos.';
const GENERIC_CODE_ERROR = 'Código inválido ou expirado. Peça um novo ao administrador.';

/* ------------------------------------------------------------------------ */
/* Cookies                                                                   */
/* ------------------------------------------------------------------------ */

export function cookieName(url) {
  // Em produção (HTTPS) o prefixo __Host- impede Domain/Path diferentes e exige Secure.
  return url.protocol === 'https:' ? '__Host-fx_sess' : 'fx_sess';
}

function buildCookie(url, value, maxAgeSeconds) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${cookieName(url)}=${value}; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookie(url) {
  return buildCookie(url, '', 0);
}

function readSessionToken(request, url) {
  const header = request.headers.get('Cookie') ?? '';
  const name = cookieName(url);
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      const value = rest.join('=');
      return /^[0-9a-f]{64}$/.test(value) ? value : null;
    }
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Sessões                                                                   */
/* ------------------------------------------------------------------------ */

export async function createSession(env, url, userId, remember) {
  const policy = remember ? SESSION.remember : SESSION.normal;
  const token = randomHex(32);
  const now = nowIso();
  await run(
    env.DB,
    `INSERT INTO sessions (id, user_id, remember, created_at, last_seen_at, idle_expires_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    await sha256Hex(token), userId, remember ? 1 : 0, now, now,
    addMinutes(now, policy.idleMinutes), addMinutes(now, policy.absoluteMinutes),
  );
  return buildCookie(url, token, policy.absoluteMinutes * 60);
}

/** Usuário da sessão atual (ou null). Renova a janela de inatividade. */
export async function loadSession(env, request, url) {
  const token = readSessionToken(request, url);
  if (!token) return null;
  const sessionId = await sha256Hex(token);
  const now = nowIso();
  const row = await first(
    env.DB,
    `SELECT s.id AS session_id, s.remember, s.last_seen_at, s.expires_at,
            u.id, u.email, u.name, u.role, u.status
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > ? AND s.idle_expires_at > ?`,
    sessionId, now, now,
  );
  if (!row || row.status !== 'active') return null;

  if (addMinutes(row.last_seen_at, SLIDE_EVERY_MINUTES) < now) {
    const policy = row.remember ? SESSION.remember : SESSION.normal;
    const idle = addMinutes(now, policy.idleMinutes);
    await run(env.DB, 'UPDATE sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?',
      now, idle < row.expires_at ? idle : row.expires_at, sessionId);
  }
  return {
    sessionId,
    user: { id: row.id, email: row.email, name: row.name, role: row.role },
  };
}

export async function requireSession(env, request, url) {
  const session = await loadSession(env, request, url);
  if (!session) throw unauthorized();
  return session;
}

/* ------------------------------------------------------------------------ */
/* Limite de tentativas                                                      */
/* ------------------------------------------------------------------------ */

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') ?? 'local';
}

async function assertNotLocked(env, buckets) {
  const now = nowIso();
  for (const bucket of buckets) {
    const row = await first(env.DB, 'SELECT locked_until FROM auth_attempts WHERE bucket = ?', bucket);
    if (row?.locked_until && row.locked_until > now) {
      const seconds = Math.max(1, Math.ceil((new Date(row.locked_until).getTime() - Date.now()) / 1000));
      throw new HttpError(429, 'TOO_MANY_ATTEMPTS', `Muitas tentativas. Aguarde ${Math.ceil(seconds / 60)} minuto(s) e tente de novo.`, { retryAfter: seconds });
    }
  }
}

async function registerFailure(env, bucket, limit) {
  const now = nowIso();
  const row = await first(env.DB, 'SELECT failures, window_started_at FROM auth_attempts WHERE bucket = ?', bucket);
  const windowExpired = !row || addMinutes(row.window_started_at, LIMITS.windowMinutes) < now;
  const failures = windowExpired ? 1 : row.failures + 1;
  const lockedUntil = failures >= limit ? addMinutes(now, LIMITS.lockMinutes) : null;
  await run(
    env.DB,
    `INSERT INTO auth_attempts (bucket, failures, window_started_at, locked_until) VALUES (?, ?, ?, ?)
     ON CONFLICT(bucket) DO UPDATE SET failures = excluded.failures, window_started_at = excluded.window_started_at, locked_until = excluded.locked_until`,
    bucket, failures, windowExpired ? now : row.window_started_at, lockedUntil,
  );
}

async function clearFailures(env, bucket) {
  await run(env.DB, 'DELETE FROM auth_attempts WHERE bucket = ?', bucket);
}

/* ------------------------------------------------------------------------ */
/* Rotas de autenticação                                                     */
/* ------------------------------------------------------------------------ */

export async function login(env, request, url, body) {
  const email = cleanEmail(body.email);
  const key = clientKey(body.key);
  const accountBucket = `login:${await sha256Hex(email)}`;
  const ipBucket = `ip:${clientIp(request)}`;
  await assertNotLocked(env, [accountBucket, ipBucket]);

  const user = await first(env.DB, 'SELECT id, server_salt, password_hash, status FROM users WHERE email = ?', email);
  const salt = user?.server_salt ?? '0'.repeat(32);
  const computed = await hashPasswordKey(key, salt); // calcula mesmo sem usuário (tempo uniforme)
  const ok = Boolean(user && user.status === 'active' && user.password_hash && timingSafeEqual(computed, user.password_hash));

  if (!ok) {
    await registerFailure(env, accountBucket, LIMITS.perAccount);
    await registerFailure(env, ipBucket, LIMITS.perIp);
    await audit(env.DB, { actorId: user?.id ?? null, action: 'login_failed', scope: 'security' });
    throw unauthorized(GENERIC_LOGIN_ERROR);
  }

  await clearFailures(env, accountBucket);
  const now = nowIso();
  await run(env.DB, 'DELETE FROM sessions WHERE user_id = ? AND (expires_at <= ? OR idle_expires_at <= ?)', user.id, now, now);
  await run(env.DB, 'UPDATE users SET last_login_at = ? WHERE id = ?', now, user.id);
  await audit(env.DB, { actorId: user.id, action: 'login', scope: 'security' });
  return createSession(env, url, user.id, body.remember === true);
}

/** Usa um código de convite (primeira senha) ou de redefinição de senha. */
export async function redeemCode(env, request, url, body) {
  const email = cleanEmail(body.email);
  const key = clientKey(body.key);
  const code = normalizeCode(body.code);
  if (code.length !== 10) throw invalid(GENERIC_CODE_ERROR, { code: 'Código inválido' });

  const accountBucket = `code:${await sha256Hex(email)}`;
  const ipBucket = `ip:${clientIp(request)}`;
  await assertNotLocked(env, [accountBucket, ipBucket]);

  const now = nowIso();
  const user = await first(env.DB, "SELECT id, status FROM users WHERE email = ? AND status IN ('invited', 'active')", email);
  const codeHash = await sha256Hex(code);
  const candidates = user
    ? await all(env.DB, 'SELECT id, code_hash FROM access_codes WHERE user_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 5', user.id, now)
    : [];
  const match = candidates.find((candidate) => timingSafeEqual(candidate.code_hash, codeHash));

  if (!user || !match) {
    await registerFailure(env, accountBucket, LIMITS.perAccount);
    await registerFailure(env, ipBucket, LIMITS.perIp);
    await audit(env.DB, { actorId: user?.id ?? null, action: 'code_failed', scope: 'security' });
    throw new HttpError(400, 'INVALID_CODE', GENERIC_CODE_ERROR);
  }

  const salt = randomHex(16);
  const hash = await hashPasswordKey(key, salt);
  await env.DB.batch([
    statement(env.DB, "UPDATE users SET server_salt = ?, password_hash = ?, status = 'active', updated_at = ?, last_login_at = ? WHERE id = ?", salt, hash, now, now, user.id),
    statement(env.DB, 'UPDATE access_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', now, user.id),
    statement(env.DB, 'DELETE FROM sessions WHERE user_id = ?', user.id),
  ]);
  await clearFailures(env, accountBucket);
  await audit(env.DB, { actorId: user.id, action: user.status === 'invited' ? 'invite_accepted' : 'password_reset', scope: 'security' });
  return createSession(env, url, user.id, false);
}

export async function logout(env, request, url) {
  const session = await loadSession(env, request, url);
  if (session) await run(env.DB, 'DELETE FROM sessions WHERE id = ?', session.sessionId);
}

export async function logoutEverywhere(env, session) {
  await run(env.DB, 'DELETE FROM sessions WHERE user_id = ?', session.user.id);
  await audit(env.DB, { actorId: session.user.id, action: 'logout_all', scope: 'security' });
}

export async function changePassword(env, session, body) {
  const currentKey = clientKey(body.currentKey, 'currentKey');
  const newKey = clientKey(body.newKey, 'newKey');
  const user = await first(env.DB, 'SELECT server_salt, password_hash FROM users WHERE id = ?', session.user.id);
  const computed = await hashPasswordKey(currentKey, user.server_salt);
  if (!timingSafeEqual(computed, user.password_hash)) {
    throw invalid('Senha atual incorreta.', { currentKey: 'Senha atual incorreta' });
  }
  const salt = randomHex(16);
  const hash = await hashPasswordKey(newKey, salt);
  await env.DB.batch([
    statement(env.DB, 'UPDATE users SET server_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?', salt, hash, nowIso(), session.user.id),
    // Mantém só a sessão atual: outros aparelhos precisam entrar de novo.
    statement(env.DB, 'DELETE FROM sessions WHERE user_id = ? AND id <> ?', session.user.id, session.sessionId),
  ]);
  await audit(env.DB, { actorId: session.user.id, action: 'password_changed', scope: 'security' });
}
