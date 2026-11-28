/**
 * Financinhas — api.js
 * ---------------------------------------------------------------------------
 * Cliente HTTP da API (/api/v1) — único ponto de acesso a dados do frontend.
 *
 *  - Sessão por cookie HttpOnly (credentials: 'same-origin'); nenhum token em
 *    localStorage. Requisições que alteram estado levam o cabeçalho X-CSRF-Token.
 *  - Idempotência: criações enviam Idempotency-Key (UUID v4). A mesma chave é
 *    reutilizada nas retentativas, então duplo clique ou queda de rede não
 *    duplicam lançamentos.
 *  - Timeout por requisição (AbortController) e retentativas com backoff
 *    exponencial + jitter — apenas para GET ou requisições idempotentes.
 *  - Erros normalizados em ApiError { status, code, message, details, requestId }.
 *  - Transporte trocável: com config.API.USE_MOCK, as mesmas rotas são atendidas
 *    em memória por mock/mock-server.js (carregado sob demanda).
 */

import { config } from './config.js';

export class ApiError extends Error {
  constructor({ status = 0, code = 'UNKNOWN', message = 'Erro inesperado.', details, requestId = null, retryable = false, retryAfterMs = null, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }

  get isNetworkError() {
    return this.status === 0 && this.code !== 'ABORTED';
  }
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

const DEFAULT_MESSAGES = {
  400: 'Requisição inválida.',
  401: 'Sua sessão expirou. Entre novamente.',
  403: 'Você não tem permissão para esta ação.',
  404: 'Recurso não encontrado.',
  409: 'Este registro foi alterado por outra pessoa. Recarregue e tente de novo.',
  422: 'Revise os dados informados.',
  429: 'Muitas requisições. Aguarde um instante.',
  500: 'Erro interno no servidor.',
  503: 'Serviço temporariamente indisponível.',
};

let hooks = {
  getCsrfToken: () => null,
  onUnauthorized: () => {},
};

/** Permite que auth.js injete o token CSRF e o tratamento de 401 sem dependência circular. */
export function configureApi(partialHooks) {
  hooks = { ...hooks, ...partialHooks };
}

/** UUID v4 para Idempotency-Key. */
export function createIdempotencyKey() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function toQueryString(query) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError({ code: 'ABORTED', message: 'Requisição cancelada.' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new ApiError({ code: 'ABORTED', message: 'Requisição cancelada.' }));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfter(header) {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function backoffDelay(attempt, retryAfterMs) {
  if (retryAfterMs !== null && retryAfterMs !== undefined) return Math.min(retryAfterMs, 10_000);
  const base = config.API.RETRY_BASE_DELAY_MS * 2 ** attempt;
  return Math.min(base + Math.floor(Math.random() * config.API.RETRY_BASE_DELAY_MS), 4_000);
}

/* ------------------------------------------------------------------------ */
/* Transportes                                                               */
/* ------------------------------------------------------------------------ */

async function httpTransport({ method, path, query, body, headers, signal }) {
  const response = await fetch(`${config.API.BASE_URL}${path}${toQueryString(query)}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  const requestId = response.headers.get('X-Request-Id') ?? response.headers.get('CF-Ray');
  const contentType = response.headers.get('Content-Type') ?? '';
  let payload = null;
  if (response.status !== 204 && contentType.includes('application/json')) {
    payload = await response.json().catch(() => null);
  }
  if (!response.ok) {
    const error = payload?.error ?? {};
    throw new ApiError({
      status: response.status,
      code: error.code ?? `HTTP_${response.status}`,
      message: error.message ?? DEFAULT_MESSAGES[response.status] ?? `Erro HTTP ${response.status}.`,
      details: error.details,
      requestId: error.request_id ?? requestId,
      retryable: RETRYABLE_STATUS.has(response.status),
      retryAfterMs: parseRetryAfter(response.headers.get('Retry-After')),
    });
  }
  return payload;
}

let mockModulePromise = null;
function loadMockServer() {
  mockModulePromise ??= import('./mock/mock-server.js');
  return mockModulePromise;
}

async function mockTransport({ method, path, query, body, headers, signal }) {
  const mock = await loadMockServer();
  const { min, max } = config.API.MOCK_LATENCY_MS;
  await delay(min + Math.floor(Math.random() * (max - min + 1)), signal);
  try {
    // Serializa/desserializa para reproduzir o que trafegaria na rede.
    const wireBody = body === undefined ? undefined : JSON.parse(JSON.stringify(body));
    const result = await mock.handleMockRequest({ method, path, query: query ?? {}, body: wireBody, headers });
    return result.data;
  } catch (error) {
    if (error instanceof mock.MockHttpError) {
      throw new ApiError({
        status: error.status,
        code: error.code,
        message: error.message,
        details: error.details,
        requestId: `mock-${Date.now().toString(36)}`,
        retryable: RETRYABLE_STATUS.has(error.status),
      });
    }
    throw error;
  }
}

function normalizeError(error, { timedOut, externalSignal }) {
  if (error instanceof ApiError) return error;
  if (timedOut) {
    return new ApiError({ code: 'TIMEOUT', message: 'O servidor demorou para responder. Tente novamente.', retryable: true, cause: error });
  }
  if (externalSignal?.aborted || error?.name === 'AbortError') {
    return new ApiError({ code: 'ABORTED', message: 'Requisição cancelada.', cause: error });
  }
  if (error instanceof TypeError) {
    return new ApiError({ code: 'NETWORK_ERROR', message: 'Sem conexão com o servidor. Verifique sua internet.', retryable: true, cause: error });
  }
  return new ApiError({ code: 'UNEXPECTED', message: 'Erro inesperado ao processar a requisição.', cause: error });
}

/**
 * Executa uma requisição à API.
 * @param {'GET'|'POST'|'PUT'|'PATCH'|'DELETE'} method
 * @param {string} path caminho relativo a /api/v1 (ex.: '/session')
 * @param {{query?: object, body?: unknown, idempotencyKey?: string, signal?: AbortSignal, timeoutMs?: number, retries?: number}} [options]
 */
export async function request(method, path, { query, body, idempotencyKey, signal, timeoutMs = config.API.TIMEOUT_MS, retries } = {}) {
  const mutating = method !== 'GET' && method !== 'HEAD';
  const headers = { Accept: 'application/json', 'X-Requested-With': 'fetch' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (mutating) {
    const csrf = hooks.getCsrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  const maxRetries = retries ?? (!mutating || idempotencyKey ? config.API.MAX_RETRIES : 0);
  const transport = config.API.USE_MOCK ? mockTransport : httpTransport;

  for (let attempt = 0; ; attempt += 1) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const forwardAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort', forwardAbort, { once: true });

    try {
      return await transport({ method, path, query, body, headers, signal: controller.signal });
    } catch (rawError) {
      const error = normalizeError(rawError, { timedOut, externalSignal: signal });
      if (error.status === 401) hooks.onUnauthorized(error);
      const canRetry = attempt < maxRetries && error.retryable && !signal?.aborted;
      if (!canRetry) throw error;
      await delay(backoffDelay(attempt, error.retryAfterMs), signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }
}

const seg = (value) => encodeURIComponent(String(value));

/* ------------------------------------------------------------------------ */
/* Operações de domínio (contrato documentado em docs/api-contract.md)       */
/* ------------------------------------------------------------------------ */

export const api = Object.freeze({
  getSession: () => request('GET', '/session'),
  refreshSession: () => request('POST', '/session/refresh', { body: {} }),
  logout: () => request('POST', '/session/logout', { body: {}, retries: 0 }),
  listDemoPersonas: () => request('GET', '/session/demo-personas'),

  listCategories: (workspaceId, { signal } = {}) => request('GET', `/workspaces/${seg(workspaceId)}/categories`, { signal }),

  listAccounts: (workspaceId, { scope }, { signal } = {}) => request('GET', `/workspaces/${seg(workspaceId)}/accounts`, { query: { scope }, signal }),

  /** @returns {Promise<{data: object[], meta: {scope: string, count: number, own_private_excluded: number}}>} */
  listTransactions: (workspaceId, { scope, from, to, accountId }, { signal } = {}) => request('GET', `/workspaces/${seg(workspaceId)}/transactions`, {
    query: { scope, from, to, account_id: accountId && accountId !== 'all' ? accountId : undefined },
    signal,
  }),

  listBudgets: (workspaceId, { scope, year }, { signal } = {}) => request('GET', `/workspaces/${seg(workspaceId)}/budgets`, { query: { scope, year }, signal }),

  /** Detalhe com histórico de auditoria. */
  getTransaction: (transactionId, { signal } = {}) => request('GET', `/transactions/${seg(transactionId)}`, { signal }),

  /** URL pré-assinada de curta duração para ler um comprovante (gerada após checagem de permissão). */
  getAttachmentUrl: (attachmentId, { signal } = {}) => request('GET', `/attachments/${seg(attachmentId)}/url`, { signal, retries: 0 }),

  /** Reserva um upload: devolve URL pré-assinada de PUT direto no R2. */
  createAttachmentUpload: (workspaceId, { mimeType, sizeBytes }, { idempotencyKey }) => request('POST', `/workspaces/${seg(workspaceId)}/attachments`, {
    body: { mime_type: mimeType, size_bytes: sizeBytes },
    idempotencyKey,
  }),

  /** Envia o binário direto ao storage (sem Base64, sem passar pelo JSON da API). */
  async uploadToPresignedUrl(upload, file, { signal } = {}) {
    if (upload.upload_url.startsWith('mock-r2://')) {
      const mock = await loadMockServer();
      try {
        return (await mock.receiveMockUpload(upload.upload_url, file)).data;
      } catch (error) {
        if (error instanceof mock.MockHttpError) throw new ApiError({ status: error.status, code: error.code, message: error.message });
        throw error;
      }
    }
    let response;
    try {
      response = await fetch(upload.upload_url, {
        method: upload.method ?? 'PUT',
        headers: upload.headers ?? { 'Content-Type': file.type },
        body: file,
        credentials: 'omit',
        mode: 'cors',
        signal,
      });
    } catch (error) {
      throw normalizeError(error, { timedOut: false, externalSignal: signal });
    }
    if (!response.ok) {
      throw new ApiError({ status: response.status, code: 'UPLOAD_FAILED', message: 'Falha ao enviar o comprovante ao armazenamento.' });
    }
    return { ok: true, storage_key: upload.storage_key };
  },

  createTransaction: (workspaceId, payload, { idempotencyKey }) => request('POST', `/workspaces/${seg(workspaceId)}/transactions`, {
    body: payload,
    idempotencyKey,
  }),
});
