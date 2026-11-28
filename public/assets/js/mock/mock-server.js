/**
 * Financinhas — mock/mock-server.js
 * ---------------------------------------------------------------------------
 * Implementação em memória do CONTRATO da API (/api/v1). O api.js roteia para
 * cá quando config.API.USE_MOCK = true, usando os mesmos caminhos, cabeçalhos
 * e formatos de erro que o Worker real vai usar. Ou seja: trocar o mock pela
 * API real não exige mudar nenhuma tela.
 *
 * Regras de servidor reproduzidas aqui (e que o Worker deve implementar):
 *  - autorização por associação ao workspace e por papel (owner/editor/viewer);
 *  - privacidade: lançamento 'private' só é visto pelo dono; no escopo casal
 *    apenas 'shared' é devolvido; contas privadas do parceiro são mascaradas;
 *  - recurso de outro usuário responde 404 (não revela existência — anti-IDOR);
 *  - comprovantes só via URL pré-assinada de curta duração, após checar permissão;
 *  - criação de lançamento exige CSRF + Idempotency-Key.
 */

import { createMockDatabase, USERS, COUPLE_MEMBER_IDS, WORKSPACE_ID } from './mock-db.js';
import { splitByRule, MoneyError, BPS_SCALE } from '../finance-math.js';
import { isValidISODate } from '../format.js';
import { config } from '../config.js';

const PERSONA_STORAGE_KEY = 'financinhas.demo.persona';
const PRESIGNED_TTL_SECONDS = 300;
const UPLOAD_TTL_SECONDS = 600;
const DESCRIPTION_MAX = 120;
const AMOUNT_MAX_CENTS = 10_000_000_000; // R$ 100 milhões por lançamento

export class MockHttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'MockHttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let database = null;
const idempotencyStore = new Map();
const objectUrls = new Set();
let csrfToken = randomHex(16);

function db() {
  if (!database) database = createMockDatabase();
  return database;
}

/** Recria o banco (útil em testes) com data fixa. */
export function resetMockDatabase(options) {
  database = createMockDatabase(options);
  idempotencyStore.clear();
}

/* ------------------------------------------------------------------------ */
/* Persona de demonstração (simula o cookie de sessão)                       */
/* ------------------------------------------------------------------------ */

export const DEMO_PERSONAS = Object.freeze([
  { user_id: 'usr_lucas', label: 'Lucas — proprietário do espaço' },
  { user_id: 'usr_marina', label: 'Marina — membro (editor)' },
  { user_id: 'usr_ana', label: 'Ana — planejadora (somente leitura)' },
]);

let personaInMemory = 'usr_lucas';

export function getDemoPersona() {
  try {
    const stored = globalThis.sessionStorage?.getItem(PERSONA_STORAGE_KEY);
    if (stored && USERS[stored]) return stored;
  } catch {
    /* armazenamento indisponível: usa a memória */
  }
  return personaInMemory;
}

export function setDemoPersona(userId) {
  if (!USERS[userId]) throw new MockHttpError(400, 'INVALID_PERSONA', 'Persona de demonstração inválida.');
  personaInMemory = userId;
  csrfToken = randomHex(16);
  try {
    globalThis.sessionStorage?.setItem(PERSONA_STORAGE_KEY, userId);
  } catch {
    /* sem persistência: segue em memória */
  }
}

/* ------------------------------------------------------------------------ */
/* Utilidades                                                                */
/* ------------------------------------------------------------------------ */

function randomHex(bytes) {
  const buffer = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, '0')).join('');
}

function userRef(userId) {
  const user = USERS[userId];
  if (!user) return null;
  return { id: user.id, name: user.name, short_name: user.short_name, avatar_key: user.avatar_key };
}

function membershipOf(userId) {
  return db().memberships.find((m) => m.user_id === userId && m.workspace_id === WORKSPACE_ID) ?? null;
}

function requireMembership(viewerId, workspaceId) {
  const membership = membershipOf(viewerId);
  if (!membership || workspaceId !== WORKSPACE_ID) {
    throw new MockHttpError(404, 'NOT_FOUND', 'Espaço não encontrado.');
  }
  return membership;
}

function hasPersonalData(role) {
  return role === 'owner' || role === 'editor';
}

function sharesOf(tx) {
  if (tx.visibility === 'shared') return splitByRule(tx.amount_cents, tx.split_rule, COUPLE_MEMBER_IDS);
  return [{ user_id: tx.owner_id, cents: tx.amount_cents, bps: BPS_SCALE }];
}

/** Regra central de privacidade: quem pode ver este lançamento? */
function canView(tx, viewerId) {
  if (tx.deleted_at) return false;
  if (!membershipOf(viewerId)) return false;
  if (tx.visibility === 'shared') return true;
  return tx.owner_id === viewerId;
}

function inScope(tx, scope, viewerId) {
  if (scope === 'couple') return tx.visibility === 'shared';
  if (tx.visibility === 'private') return tx.owner_id === viewerId;
  return sharesOf(tx).some((share) => share.user_id === viewerId && share.cents !== 0);
}

function visibleAccounts(scope, viewerId) {
  return db().accounts.filter((account) => (
    account.visibility === 'shared' || (scope === 'individual' && account.owner_id === viewerId)
  ));
}

function publicAccount(accountId, viewerId) {
  const account = db().accounts.find((a) => a.id === accountId);
  if (!account) return null;
  if (account.visibility === 'shared' || account.owner_id === viewerId) {
    return { id: account.id, name: account.name, kind: account.kind, visibility: account.visibility, masked: false };
  }
  // Conta privada do parceiro: nunca expor nome/identificador reais.
  return { id: null, name: `Conta pessoal de ${USERS[account.owner_id].short_name}`, kind: 'private', visibility: 'private', masked: true };
}

function publicAttachment(attachmentId) {
  if (!attachmentId) return null;
  const attachment = db().attachments.get(attachmentId);
  if (!attachment) return null;
  return {
    id: attachment.id,
    mime_type: attachment.mime_type,
    size_bytes: attachment.size_bytes,
    storage_key: attachment.storage_key,
    uploaded_by: userRef(attachment.uploaded_by),
    created_at: attachment.created_at,
  };
}

function toPublicTransaction(tx, viewerId, { withHistory = false } = {}) {
  const shares = sharesOf(tx);
  const result = {
    id: tx.id,
    kind: tx.kind,
    category_id: tx.category_id,
    description: tx.description,
    occurred_on: tx.occurred_on,
    settled_on: tx.settled_on,
    amount_cents: tx.amount_cents,
    viewer_share_cents: shares.find((share) => share.user_id === viewerId)?.cents ?? 0,
    currency: tx.currency,
    visibility: tx.visibility,
    owner: userRef(tx.owner_id),
    split_rule: tx.split_rule,
    shares,
    paid_by: tx.paid_by ? userRef(tx.paid_by) : null,
    account: publicAccount(tx.account_id, viewerId),
    attachment: publicAttachment(tx.attachment_id),
    created_by: userRef(tx.created_by),
    created_at: tx.created_at,
    updated_by: userRef(tx.updated_by),
    updated_at: tx.updated_at,
    version: tx.version,
    history_count: tx.history.length,
  };
  if (withHistory) {
    result.history = tx.history.map((entry) => ({
      action: entry.action,
      actor: userRef(entry.actor_id),
      at: entry.at,
      changes: entry.changes.map((change) => ({ ...change })),
    }));
  }
  return result;
}

function requireCsrf(headers) {
  if (headers['X-CSRF-Token'] !== csrfToken) {
    throw new MockHttpError(403, 'CSRF_INVALID', 'Token anti-CSRF ausente ou inválido. Recarregue a página.');
  }
}

/** JSON canônico (chaves ordenadas em todos os níveis) para comparar corpos de requisição. */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

/* ------------------------------------------------------------------------ */
/* Rotas                                                                     */
/* ------------------------------------------------------------------------ */

const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, key) => { keys.push(key); return '([^/]+)'; })}$`);
  routes.push({ method, regex, keys, handler });
}

route('GET', '/session', ({ viewerId }) => {
  const user = USERS[viewerId];
  const membership = membershipOf(viewerId);
  const ws = db().workspace;
  return {
    user: { ...userRef(viewerId), email: user.email },
    workspace: {
      id: ws.id,
      name: ws.name,
      kind: ws.kind,
      currency: ws.currency,
      split_defaults: ws.split_defaults,
      members: db().memberships.map((m) => ({ ...userRef(m.user_id), role: m.role, title: m.title })),
      couple_member_ids: [...COUPLE_MEMBER_IDS],
    },
    role: membership.role,
    csrf_token: csrfToken,
    expires_at: new Date(Date.now() + config.SESSION.IDLE_TIMEOUT_MS).toISOString(),
    idle_timeout_seconds: Math.floor(config.SESSION.IDLE_TIMEOUT_MS / 1000),
    today: db().today,
    data_years: [...db().years],
    mode: 'demo',
  };
});

route('POST', '/session/refresh', ({ headers }) => {
  requireCsrf(headers);
  return { expires_at: new Date(Date.now() + config.SESSION.IDLE_TIMEOUT_MS).toISOString() };
});

route('POST', '/session/logout', () => {
  csrfToken = randomHex(16);
  return { ok: true };
});

route('GET', '/session/demo-personas', () => DEMO_PERSONAS.map((persona) => ({ ...persona, user: userRef(persona.user_id) })));

route('GET', '/workspaces/:workspaceId/categories', ({ viewerId, params }) => {
  requireMembership(viewerId, params.workspaceId);
  return db().categories.map((category) => ({ ...category }));
});

route('GET', '/workspaces/:workspaceId/accounts', ({ viewerId, params, query }) => {
  const membership = requireMembership(viewerId, params.workspaceId);
  const scope = parseScope(query.scope, membership.role);
  return visibleAccounts(scope, viewerId).map((account) => publicAccount(account.id, viewerId));
});

route('GET', '/workspaces/:workspaceId/transactions', ({ viewerId, params, query }) => {
  const membership = requireMembership(viewerId, params.workspaceId);
  const scope = parseScope(query.scope, membership.role);
  const from = query.from ?? '0000-01-01';
  const to = query.to ?? '9999-12-31';
  if ((query.from && !isValidISODate(from)) || (query.to && !isValidISODate(to)) || from > to) {
    throw new MockHttpError(400, 'INVALID_RANGE', 'Período inválido.');
  }
  let accountId = null;
  if (query.account_id && query.account_id !== 'all') {
    const allowed = visibleAccounts(scope, viewerId).some((account) => account.id === query.account_id);
    if (!allowed) throw new MockHttpError(404, 'NOT_FOUND', 'Conta não encontrada.');
    accountId = query.account_id;
  }

  let ownPrivateExcluded = 0;
  const data = [];
  for (const tx of db().transactions) {
    if (tx.deleted_at || tx.occurred_on < from || tx.occurred_on > to) continue;
    if (accountId && tx.account_id !== accountId) continue;
    if (!canView(tx, viewerId)) continue;
    if (!inScope(tx, scope, viewerId)) {
      // Só contamos os itens privados DO PRÓPRIO usuário: contar os do parceiro vazaria informação.
      if (scope === 'couple' && tx.visibility === 'private' && tx.owner_id === viewerId) ownPrivateExcluded += 1;
      continue;
    }
    data.push(toPublicTransaction(tx, viewerId));
  }
  return { data, meta: { scope, from, to, count: data.length, own_private_excluded: ownPrivateExcluded } };
});

route('GET', '/workspaces/:workspaceId/budgets', ({ viewerId, params, query }) => {
  const membership = requireMembership(viewerId, params.workspaceId);
  const scope = parseScope(query.scope, membership.role);
  const year = Number(query.year);
  if (!Number.isInteger(year)) throw new MockHttpError(400, 'INVALID_YEAR', 'Ano inválido.');
  return db().budgets
    .filter((b) => b.year === year && b.scope === scope && (scope === 'couple' || b.user_id === viewerId))
    .map((b) => ({ id: b.id, category_id: b.category_id, year: b.year, month: b.month, amount_cents: b.amount_cents }));
});

route('GET', '/transactions/:transactionId', ({ viewerId, params }) => {
  const tx = db().transactions.find((t) => t.id === params.transactionId);
  if (!tx || !canView(tx, viewerId)) throw new MockHttpError(404, 'NOT_FOUND', 'Lançamento não encontrado.');
  return toPublicTransaction(tx, viewerId, { withHistory: true });
});

route('GET', '/attachments/:attachmentId/url', ({ viewerId, params }) => {
  const attachment = db().attachments.get(params.attachmentId);
  const tx = attachment ? db().transactions.find((t) => t.attachment_id === attachment.id) : null;
  if (!attachment || !tx || !canView(tx, viewerId)) {
    throw new MockHttpError(404, 'NOT_FOUND', 'Comprovante não encontrado.');
  }
  const expiresAt = new Date(Date.now() + PRESIGNED_TTL_SECONDS * 1000);
  let url;
  if (attachment.blob) {
    url = URL.createObjectURL(attachment.blob);
    objectUrls.add(url);
    setTimeout(() => {
      URL.revokeObjectURL(url);
      objectUrls.delete(url);
    }, PRESIGNED_TTL_SECONDS * 1000);
  } else {
    const amzDate = expiresAt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const signedQuery = new URLSearchParams({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `DEMO/${amzDate.slice(0, 8)}/auto/s3/aws4_request`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(PRESIGNED_TTL_SECONDS),
      'X-Amz-SignedHeaders': 'host',
      'X-Amz-Signature': randomHex(32),
      key: attachment.storage_key,
    });
    url = `${config.STORAGE.PUBLIC_BASE_URL}/receipts/recibo-${attachment.sample}.webp?${signedQuery.toString()}`;
  }
  return {
    url,
    method: 'GET',
    expires_at: expiresAt.toISOString(),
    expires_in: PRESIGNED_TTL_SECONDS,
    mime_type: attachment.mime_type,
    size_bytes: attachment.size_bytes,
    storage_key: attachment.storage_key,
  };
});

route('POST', '/workspaces/:workspaceId/attachments', ({ viewerId, params, headers, body }) => {
  const membership = requireMembership(viewerId, params.workspaceId);
  requireCsrf(headers);
  if (!hasPersonalData(membership.role)) throw new MockHttpError(403, 'FORBIDDEN', 'Seu papel permite apenas leitura.');
  const mime = String(body?.mime_type ?? '');
  const size = Number(body?.size_bytes);
  if (!config.STORAGE.ATTACHMENT_MIME_TYPES.includes(mime)) {
    throw new MockHttpError(422, 'UNSUPPORTED_MEDIA_TYPE', 'Tipo de arquivo não permitido. Use JPG, PNG, WebP ou PDF.');
  }
  if (!Number.isSafeInteger(size) || size <= 0 || size > config.STORAGE.ATTACHMENT_MAX_BYTES) {
    throw new MockHttpError(422, 'FILE_TOO_LARGE', 'O arquivo precisa ter até 5 MB.');
  }
  const now = new Date();
  const id = `att_up_${now.getTime().toString(36)}_${randomHex(3)}`;
  const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[mime];
  const storageKey = `workspaces/${WORKSPACE_ID}/receipts/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${id}.${extension}`;
  db().attachments.set(id, {
    id, storage_key: storageKey, mime_type: mime, size_bytes: size, sample: 'generico',
    uploaded_by: viewerId, created_at: now.toISOString(), status: 'pending', blob: null, transaction_id: null,
  });
  return {
    attachment_id: id,
    upload_url: `mock-r2://upload/${id}?X-Amz-Expires=${UPLOAD_TTL_SECONDS}&X-Amz-Signature=${randomHex(32)}`,
    method: 'PUT',
    headers: { 'Content-Type': mime },
    storage_key: storageKey,
    expires_at: new Date(now.getTime() + UPLOAD_TTL_SECONDS * 1000).toISOString(),
    max_bytes: config.STORAGE.ATTACHMENT_MAX_BYTES,
  };
});

route('POST', '/workspaces/:workspaceId/transactions', ({ viewerId, params, headers, body }) => {
  const membership = requireMembership(viewerId, params.workspaceId);
  requireCsrf(headers);
  if (!hasPersonalData(membership.role)) throw new MockHttpError(403, 'FORBIDDEN', 'Seu papel permite apenas leitura.');

  const key = headers['Idempotency-Key'];
  if (!key || !/^[A-Za-z0-9-]{16,64}$/.test(key)) {
    throw new MockHttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Cabeçalho Idempotency-Key obrigatório.');
  }
  const storeKey = `${viewerId}:${key}`;
  const requestHash = canonicalJson(body ?? null);
  const previous = idempotencyStore.get(storeKey);
  if (previous) {
    if (previous.requestHash !== requestHash) {
      throw new MockHttpError(422, 'IDEMPOTENCY_KEY_REUSED', 'Esta chave de idempotência já foi usada com outro conteúdo.');
    }
    return { ...structuredClone(previous.response), idempotent_replay: true };
  }

  const tx = validateNewTransaction(body, viewerId);
  db().transactions.push(tx);
  if (tx.attachment_id) {
    const attachment = db().attachments.get(tx.attachment_id);
    attachment.transaction_id = tx.id;
  }
  const response = { transaction: toPublicTransaction(tx, viewerId, { withHistory: true }) };
  idempotencyStore.set(storeKey, { requestHash, response: structuredClone(response) });
  return response;
});

function parseScope(scope, role) {
  if (scope !== 'couple' && scope !== 'individual') {
    throw new MockHttpError(400, 'INVALID_SCOPE', 'Escopo inválido: use "individual" ou "couple".');
  }
  if (scope === 'individual' && !hasPersonalData(role)) {
    throw new MockHttpError(403, 'FORBIDDEN_SCOPE', 'Seu papel não possui um espaço individual neste workspace.');
  }
  return scope;
}

function validateNewTransaction(body, viewerId) {
  const errors = {};
  const kind = body?.kind;
  const category = db().categories.find((c) => c.id === body?.category_id);
  const expectedGroups = { income: ['income'], expense: ['fixed', 'variable'], allocation: ['allocation'] }[kind];
  if (!expectedGroups) errors.kind = 'Tipo inválido.';
  if (!category || (expectedGroups && !expectedGroups.includes(category.group))) errors.category_id = 'Categoria inválida para o tipo.';

  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  if (description.length < 1 || description.length > DESCRIPTION_MAX) errors.description = `Descrição deve ter de 1 a ${DESCRIPTION_MAX} caracteres.`;

  const amount = body?.amount_cents;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > AMOUNT_MAX_CENTS) errors.amount_cents = 'Valor deve ser um inteiro positivo em centavos.';

  if (!isValidISODate(body?.occurred_on)) errors.occurred_on = 'Data de competência inválida.';
  if (body?.settled_on && !isValidISODate(body.settled_on)) errors.settled_on = 'Data de pagamento inválida.';

  const visibility = body?.visibility;
  if (visibility !== 'private' && visibility !== 'shared') errors.visibility = 'Visibilidade inválida.';

  const account = db().accounts.find((a) => a.id === body?.account_id);
  const accountAllowed = account && (account.visibility === 'shared' || account.owner_id === viewerId);
  if (!accountAllowed) errors.account_id = 'Conta não encontrada.';
  if (accountAllowed && visibility === 'private' && account.visibility !== 'private') {
    errors.account_id = 'Lançamentos privados devem usar uma conta pessoal.';
  }

  let splitRule = null;
  if (visibility === 'shared') {
    try {
      splitByRule(Number.isSafeInteger(amount) ? amount : 100, body?.split_rule, COUPLE_MEMBER_IDS);
      splitRule = body.split_rule;
    } catch (error) {
      if (!(error instanceof MoneyError)) throw error;
      errors.split_rule = error.message;
    }
  }

  let attachmentId = null;
  if (body?.attachment_id) {
    const attachment = db().attachments.get(body.attachment_id);
    if (!attachment || attachment.uploaded_by !== viewerId || attachment.status !== 'ready' || attachment.transaction_id) {
      errors.attachment_id = 'Comprovante inválido ou não enviado.';
    } else {
      attachmentId = attachment.id;
    }
  }

  if (Object.keys(errors).length > 0) {
    throw new MockHttpError(422, 'VALIDATION_FAILED', 'Revise os campos destacados.', { fields: errors });
  }

  const now = new Date().toISOString();
  const id = `tx_new_${Date.now().toString(36)}_${randomHex(3)}`;
  return {
    id,
    workspace_id: WORKSPACE_ID,
    kind,
    category_id: category.id,
    description,
    occurred_on: body.occurred_on,
    settled_on: body.settled_on || null,
    amount_cents: amount,
    currency: 'BRL',
    visibility,
    owner_id: viewerId,
    split_rule: splitRule,
    paid_by: account.visibility === 'private' ? account.owner_id : null,
    account_id: account.id,
    attachment_id: attachmentId,
    created_by: viewerId,
    created_at: now,
    updated_by: viewerId,
    updated_at: now,
    version: 1,
    history: [{ action: 'create', actor_id: viewerId, at: now, changes: [] }],
    deleted_at: null,
  };
}

/* ------------------------------------------------------------------------ */
/* Pontos de entrada usados pelo api.js                                      */
/* ------------------------------------------------------------------------ */

/**
 * Atende uma requisição simulada.
 * @returns {Promise<{status: number, data: unknown}>}
 */
export async function handleMockRequest({ method, path, query = {}, body, headers = {} }) {
  const viewerId = getDemoPersona();
  for (const candidate of routes) {
    if (candidate.method !== method) continue;
    const match = candidate.regex.exec(path);
    if (!match) continue;
    const params = Object.fromEntries(candidate.keys.map((key, index) => [key, decodeURIComponent(match[index + 1])]));
    const data = candidate.handler({ viewerId, params, query, body, headers });
    const creates = method === 'POST' && (path.endsWith('/transactions') || path.endsWith('/attachments'));
    const status = creates && !data?.idempotent_replay ? 201 : 200;
    return { status, data: structuredClone(data) };
  }
  throw new MockHttpError(404, 'ROUTE_NOT_FOUND', `Rota simulada inexistente: ${method} ${path}`);
}

/**
 * Recebe o "PUT" de um upload pré-assinado (simulação do R2).
 * Confere tamanho e tipo declarados antes de aceitar o arquivo.
 */
export async function receiveMockUpload(uploadUrl, file) {
  const match = /^mock-r2:\/\/upload\/([^?]+)/.exec(uploadUrl);
  const attachment = match ? db().attachments.get(match[1]) : null;
  if (!attachment || attachment.status !== 'pending' || attachment.uploaded_by !== getDemoPersona()) {
    throw new MockHttpError(403, 'UPLOAD_DENIED', 'URL de upload inválida ou expirada.');
  }
  if (file.size !== attachment.size_bytes || file.type !== attachment.mime_type) {
    throw new MockHttpError(400, 'UPLOAD_MISMATCH', 'O arquivo enviado não corresponde ao declarado.');
  }
  attachment.blob = file;
  attachment.status = 'ready';
  return { status: 200, data: { ok: true, storage_key: attachment.storage_key } };
}
