/**
 * Financinhas — Worker (Cloudflare)
 * ---------------------------------------------------------------------------
 * /api/v1/*  → API (D1), sempre autenticada, exceto login e uso de código.
 * demais     → arquivos estáticos de public/ (env.ASSETS).
 */

import { json, errorResponse, readJson, assertSameOrigin, notFound, HttpError } from './lib/http.js';
import { all, run, first } from './lib/db.js';
import {
  login, redeemCode, logout, logoutEverywhere, changePassword, requireSession, loadSession, clearSessionCookie,
} from './auth.js';
import {
  partnershipSummary, getPartnership, requestPartnership, acceptPartnership, endPartnership, setCoupleCycle,
} from './routes/partnership.js';
import { cleanCycleDay } from './lib/period.js';
import { listEntries, createEntry, updateEntry, deleteEntry, restoreEntry } from './routes/entries.js';
import {
  listInvestments, createInvestment, updateInvestment, deleteInvestment, listMoves, addMove, deleteMove,
} from './routes/investments.js';
import { getSummary } from './routes/summary.js';
import { myActivity } from './routes/account.js';
import { listPlans, createPlan, getPlan, anticipatePlan, cancelPlan } from './routes/plans.js';
import { replicationCandidates, replicate } from './routes/replicate.js';
import {
  listUsers, inviteUser, issueUserCode, setUserStatus, listCategories, createCategory, updateCategory, listAudit, exportCsv,
} from './routes/admin.js';

const API_PREFIX = '/api/v1';

/** Tabela de rotas: [método, padrão, handler, { public?: true }] */
const ROUTES = [
  ['POST', '/auth/login', async ({ env, request, url, body }) => {
    const cookie = await login(env, request, url, body);
    return json({ ok: true }, 200, { 'Set-Cookie': cookie });
  }, { public: true }],
  ['POST', '/auth/code', async ({ env, request, url, body }) => {
    const cookie = await redeemCode(env, request, url, body);
    return json({ ok: true }, 200, { 'Set-Cookie': cookie });
  }, { public: true }],
  ['POST', '/auth/logout', async ({ env, request, url }) => {
    await logout(env, request, url);
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(url) });
  }, { public: true }],
  // Só diz se há sessão válida (a página de login usa para pular direto ao app).
  ['GET', '/auth/session', async ({ env, request, url }) => json({ authenticated: Boolean(await loadSession(env, request, url)) }), { public: true }],
  ['POST', '/auth/logout-all', async ({ env, url, session }) => {
    await logoutEverywhere(env, session);
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(url) });
  }],

  ['GET', '/me', async ({ env, session }) => {
    const categories = await all(env.DB, 'SELECT id, kind, name, icon FROM categories WHERE archived_at IS NULL ORDER BY kind, sort_order, name');
    const own = await first(env.DB, 'SELECT cycle_day FROM users WHERE id = ?', session.user.id);
    return json({
      user: { ...session.user, cycle_day: own?.cycle_day ?? 1 },
      is_admin: session.user.role === 'admin',
      partnership: await partnershipSummary(env, session.user.id),
      categories,
    });
  }],
  // Dia em que vira o "Meu" mês (ex.: 25 para quem recebe o salário adiantado).
  ['PATCH', '/me/cycle', async ({ env, session, body }) => {
    const day = cleanCycleDay(body.cycle_day);
    await run(env.DB, 'UPDATE users SET cycle_day = ?, updated_at = ? WHERE id = ?', day, new Date().toISOString(), session.user.id);
    return json({ cycle_day: day });
  }],
  ['GET', '/me/activity', async ({ env, session }) => json(await myActivity(env, session))],
  ['POST', '/me/password', async ({ env, session, body }) => {
    await changePassword(env, session, body);
    return json({ ok: true });
  }],

  ['GET', '/partnership', async ({ env, session }) => json(await getPartnership(env, session))],
  ['POST', '/partnership/request', async ({ env, session, body }) => json({ partnership: await requestPartnership(env, session, body) })],
  ['POST', '/partnership/accept', async ({ env, session }) => json({ partnership: await acceptPartnership(env, session) })],
  ['POST', '/partnership/cycle', async ({ env, session, body }) => json({ partnership: await setCoupleCycle(env, session, body) })],
  ['POST', '/partnership/end', async ({ env, session }) => json({ partnership: await endPartnership(env, session) })],

  ['GET', '/summary', async ({ env, session, url }) => json(await getSummary(env, session, url.searchParams))],

  ['GET', '/entries', async ({ env, session, url }) => json(await listEntries(env, session, url.searchParams))],
  ['POST', '/entries', async ({ env, session, body }) => {
    const result = await createEntry(env, session, body);
    return json(result.body, result.status);
  }],
  ['PATCH', '/entries/:id', async ({ env, session, params, body }) => json(await updateEntry(env, session, params.id, body))],
  ['DELETE', '/entries/:id', async ({ env, session, params }) => json(await deleteEntry(env, session, params.id))],
  ['POST', '/entries/:id/restore', async ({ env, session, params }) => json(await restoreEntry(env, session, params.id))],

  ['GET', '/plans', async ({ env, session, url }) => json(await listPlans(env, session, url.searchParams))],
  ['POST', '/plans', async ({ env, session, body }) => {
    const result = await createPlan(env, session, body);
    return json(result.body, result.status);
  }],
  ['GET', '/plans/:id', async ({ env, session, params, url }) => json(await getPlan(env, session, params.id, url.searchParams))],
  ['POST', '/plans/:id/anticipate', async ({ env, session, params, body }) => json(await anticipatePlan(env, session, params.id, body))],
  ['DELETE', '/plans/:id', async ({ env, session, params, url }) => json(await cancelPlan(env, session, params.id, url.searchParams))],

  ['GET', '/replicate', async ({ env, session, url }) => json(await replicationCandidates(env, session, url.searchParams))],
  ['POST', '/replicate', async ({ env, session, body }) => json(await replicate(env, session, body))],

  ['GET', '/investments', async ({ env, session, url }) => json(await listInvestments(env, session, url.searchParams))],
  ['POST', '/investments', async ({ env, session, body }) => {
    const result = await createInvestment(env, session, body);
    return json(result.body, result.status);
  }],
  ['PATCH', '/investments/:id', async ({ env, session, params, body }) => json(await updateInvestment(env, session, params.id, body))],
  ['DELETE', '/investments/:id', async ({ env, session, params }) => json(await deleteInvestment(env, session, params.id))],
  ['GET', '/investments/:id/moves', async ({ env, session, params }) => json(await listMoves(env, session, params.id))],
  ['POST', '/investments/:id/moves', async ({ env, session, params, body }) => {
    const result = await addMove(env, session, params.id, body);
    return json(result.body, result.status);
  }],
  ['DELETE', '/moves/:id', async ({ env, session, params }) => json(await deleteMove(env, session, params.id))],

  ['GET', '/admin/users', async ({ env, session }) => json(await listUsers(env, session))],
  ['POST', '/admin/invites', async ({ env, session, body }) => json(await inviteUser(env, session, body), 201)],
  ['POST', '/admin/users/:id/code', async ({ env, session, params }) => json(await issueUserCode(env, session, params.id))],
  ['POST', '/admin/users/:id/status', async ({ env, session, params, body }) => json(await setUserStatus(env, session, params.id, body))],
  ['GET', '/admin/categories', async ({ env, session }) => json(await listCategories(env, session))],
  ['POST', '/admin/categories', async ({ env, session, body }) => json(await createCategory(env, session, body), 201)],
  ['PATCH', '/admin/categories/:id', async ({ env, session, params, body }) => json(await updateCategory(env, session, params.id, body))],
  ['GET', '/admin/audit', async ({ env, session }) => json(await listAudit(env, session))],
  ['GET', '/admin/export', async ({ env, session, url }) => {
    const csv = await exportCsv(env, session, url.searchParams);
    const response = json(null, 200);
    const headers = new Headers(response.headers);
    headers.set('Content-Type', 'text/csv; charset=utf-8');
    headers.set('Content-Disposition', `attachment; filename="financinhas-${new Date().toISOString().slice(0, 10)}.csv"`);
    return new Response(csv, { status: 200, headers });
  }],
].map(([method, pattern, handler, options = {}]) => {
  const keys = [];
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, key) => { keys.push(key); return '([^/]+)'; })}$`);
  return { method, regex, keys, handler, public: Boolean(options.public) };
});

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.slice(API_PREFIX.length) || '/';
  try {
    if (!url.pathname.startsWith(`${API_PREFIX}/`)) throw notFound('Rota inexistente.');
    if (!env.DB) throw new HttpError(503, 'DB_NOT_CONFIGURED', 'Banco de dados não configurado. Rode "npm run setup".');
    const allowed = new Set(['GET', 'POST', 'PATCH', 'DELETE']);
    if (!allowed.has(request.method)) throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.');

    let route = null;
    let params = {};
    for (const candidate of ROUTES) {
      if (candidate.method !== request.method) continue;
      const match = candidate.regex.exec(path);
      if (!match) continue;
      route = candidate;
      params = Object.fromEntries(candidate.keys.map((key, i) => [key, decodeURIComponent(match[i + 1])]));
      break;
    }
    if (!route) throw notFound('Rota inexistente.');

    const mutating = request.method !== 'GET';
    if (mutating) assertSameOrigin(request, url);
    const body = mutating && request.method !== 'DELETE' ? await readJson(request) : {};
    const session = route.public ? null : await requireSession(env, request, url);
    return await route.handler({ env, request, url, params, body, session });
  } catch (error) {
    const response = errorResponse(error);
    if (error?.status === 401 && !path.startsWith('/auth/')) {
      const headers = new Headers(response.headers);
      headers.append('Set-Cookie', clearSessionCookie(url));
      return new Response(response.body, { status: 401, headers });
    }
    return response;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
};

// Exportado para os testes.
export { handleApi };
