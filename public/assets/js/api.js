/**
 * Financinhas — api.js
 * Cliente da API (/api/v1). A sessão vive em cookie HttpOnly (o JavaScript
 * não tem acesso a ele); este módulo só faz as chamadas, com tempo limite,
 * nova tentativa para leituras e erros padronizados.
 */

import { config } from './config.js';

export class ApiError extends Error {
  constructor({ status = 0, code = 'NETWORK', message = 'Sem conexão. Verifique a internet e tente de novo.', fields } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

let onUnauthorized = () => {
  if (typeof location !== 'undefined' && location.pathname !== config.LOGIN_PATH) {
    location.assign(`${config.LOGIN_PATH}?sessao=expirada`);
  }
};

/** Permite à página de login tratar o 401 sem redirecionar. */
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

function buildUrl(path, query) {
  const url = new URL(`${config.API_BASE_URL}${path}`, location.origin);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
  }
  return url;
}

async function once(method, path, { body, query }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.TIMEOUT_MS);
  try {
    const response = await fetch(buildUrl(path, query), {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const isJson = (response.headers.get('Content-Type') ?? '').includes('application/json');
    const payload = isJson ? await response.json().catch(() => null) : await response.text();
    if (!response.ok) {
      const error = payload?.error ?? {};
      throw new ApiError({ status: response.status, code: error.code ?? `HTTP_${response.status}`, message: error.message ?? 'Não foi possível concluir. Tente de novo.', fields: error.fields });
    }
    return payload;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error?.name === 'AbortError') throw new ApiError({ code: 'TIMEOUT', message: 'O servidor demorou para responder. Tente de novo.' });
    throw new ApiError();
  } finally {
    clearTimeout(timer);
  }
}

export async function request(method, path, options = {}) {
  const attempts = method === 'GET' ? 3 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await once(method, path, options);
    } catch (error) {
      if (error.status === 401) {
        onUnauthorized(error);
        throw error;
      }
      const retryable = error.status === 0 || error.status >= 500;
      if (attempt >= attempts || !retryable) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
}

export const api = Object.freeze({
  login: (body) => request('POST', '/auth/login', { body }),
  redeemCode: (body) => request('POST', '/auth/code', { body }),
  logout: () => request('POST', '/auth/logout', { body: {} }),
  logoutEverywhere: () => request('POST', '/auth/logout-all', { body: {} }),
  session: () => request('GET', '/auth/session'),

  me: () => request('GET', '/me'),
  changePassword: (body) => request('POST', '/me/password', { body }),
  myActivity: () => request('GET', '/me/activity'),
  setMyCycle: (day) => request('PATCH', '/me/cycle', { body: { cycle_day: day } }),
  setCoupleCycle: (day) => request('POST', '/partnership/cycle', { body: { cycle_day: day } }),

  partnership: () => request('GET', '/partnership'),
  requestPartnership: (partnerId) => request('POST', '/partnership/request', { body: { partnerId } }),
  acceptPartnership: () => request('POST', '/partnership/accept', { body: {} }),
  endPartnership: () => request('POST', '/partnership/end', { body: {} }),

  summary: (scope, month) => request('GET', '/summary', { query: { scope, month } }),
  entries: (scope, month) => request('GET', '/entries', { query: { scope, month } }),
  createEntry: (body) => request('POST', '/entries', { body }),
  updateEntry: (id, body) => request('PATCH', `/entries/${encodeURIComponent(id)}`, { body }),
  deleteEntry: (id) => request('DELETE', `/entries/${encodeURIComponent(id)}`),
  restoreEntry: (id) => request('POST', `/entries/${encodeURIComponent(id)}/restore`, { body: {} }),

  plans: (scope, month) => request('GET', '/plans', { query: { scope, month } }),
  plan: (id, month) => request('GET', `/plans/${encodeURIComponent(id)}`, { query: { month } }),
  createPlan: (body) => request('POST', '/plans', { body }),
  anticipatePlan: (id, body) => request('POST', `/plans/${encodeURIComponent(id)}/anticipate`, { body }),
  cancelPlan: (id, mode, after) => request('DELETE', `/plans/${encodeURIComponent(id)}`, { query: { mode, after } }),

  replicationCandidates: (month) => request('GET', '/replicate', { query: { month } }),
  replicate: (body) => request('POST', '/replicate', { body }),

  investments: (scope, month) => request('GET', '/investments', { query: { scope, month } }),
  createInvestment: (body) => request('POST', '/investments', { body }),
  updateInvestment: (id, body) => request('PATCH', `/investments/${encodeURIComponent(id)}`, { body }),
  deleteInvestment: (id) => request('DELETE', `/investments/${encodeURIComponent(id)}`),
  moves: (id) => request('GET', `/investments/${encodeURIComponent(id)}/moves`),
  addMove: (id, body) => request('POST', `/investments/${encodeURIComponent(id)}/moves`, { body }),
  deleteMove: (id) => request('DELETE', `/moves/${encodeURIComponent(id)}`),

  adminUsers: () => request('GET', '/admin/users'),
  invite: (body) => request('POST', '/admin/invites', { body }),
  issueCode: (userId) => request('POST', `/admin/users/${encodeURIComponent(userId)}/code`, { body: {} }),
  setUserStatus: (userId, status) => request('POST', `/admin/users/${encodeURIComponent(userId)}/status`, { body: { status } }),
  adminCategories: () => request('GET', '/admin/categories'),
  createCategory: (body) => request('POST', '/admin/categories', { body }),
  updateCategory: (id, body) => request('PATCH', `/admin/categories/${encodeURIComponent(id)}`, { body }),
  audit: () => request('GET', '/admin/audit'),
  exportUrl: (scope) => buildUrl('/admin/export', { scope }).pathname + buildUrl('/admin/export', { scope }).search,
});
