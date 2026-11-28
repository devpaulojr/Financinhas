/**
 * Respostas HTTP da API com cabeçalhos de segurança próprios
 * (o public/_headers vale só para os arquivos estáticos).
 */

const API_HEADERS = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
});

export const MAX_BODY_BYTES = 16 * 1024;

export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code código estável (ex.: 'UNAUTHENTICATED')
   * @param {string} message mensagem amigável em português
   * @param {object} [extra] { fields, retryAfter }
   */
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = extra.fields;
    this.retryAfter = extra.retryAfter;
  }
}

export const badRequest = (message, fields) => new HttpError(400, 'BAD_REQUEST', message, { fields });
export const unauthorized = (message = 'Faça login para continuar.') => new HttpError(401, 'UNAUTHENTICATED', message);
export const forbidden = (message = 'Você não tem permissão para esta ação.') => new HttpError(403, 'FORBIDDEN', message);
export const notFound = (message = 'Não encontrado.') => new HttpError(404, 'NOT_FOUND', message);
export const conflict = (message) => new HttpError(409, 'CONFLICT', message);
export const invalid = (message, fields) => new HttpError(422, 'VALIDATION_FAILED', message, { fields });

export function json(data, status = 200, extraHeaders) {
  const headers = new Headers(API_HEADERS);
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) {
      if (Array.isArray(value)) value.forEach((v) => headers.append(name, v));
      else headers.set(name, value);
    }
  }
  return new Response(status === 204 ? null : JSON.stringify(data), { status, headers });
}

export function errorResponse(error) {
  if (error instanceof HttpError) {
    const body = { error: { code: error.code, message: error.message } };
    if (error.fields) body.error.fields = error.fields;
    const headers = error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : undefined;
    return json(body, error.status, headers);
  }
  // Nunca devolve detalhes internos ao cliente.
  console.error('Erro inesperado na API:', error?.name, error?.message);
  return json({ error: { code: 'INTERNAL', message: 'Erro interno. Tente novamente em instantes.' } }, 500);
}

/** Lê corpo JSON com limite de tamanho e tipo obrigatório. */
export async function readJson(request) {
  const type = request.headers.get('Content-Type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envie os dados como JSON.');
  }
  const declared = Number(request.headers.get('Content-Length') ?? 0);
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Requisição grande demais.');
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Requisição grande demais.');
  if (text.trim() === '') return {};
  try {
    const value = JSON.parse(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw badRequest('JSON inválido.');
  }
}

/**
 * Proteção contra CSRF para métodos que alteram estado: navegadores sempre
 * enviam Origin/Sec-Fetch-Site em POST/PATCH/DELETE; se vierem de outro site,
 * a requisição é recusada (além do cookie SameSite=Strict).
 */
export function assertSameOrigin(request, url) {
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') throw forbidden('Origem da requisição não permitida.');
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) throw forbidden('Origem da requisição não permitida.');
}
