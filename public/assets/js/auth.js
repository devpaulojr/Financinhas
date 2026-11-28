/**
 * Financinhas — auth.js
 * ---------------------------------------------------------------------------
 * Gestão de sessão no frontend.
 *
 * Modelo de segurança (Cloudflare-ready):
 *  - A credencial de sessão é um cookie HttpOnly; Secure; SameSite=Strict
 *    emitido pela API (Pages Functions/Worker). O JavaScript nunca lê, grava
 *    ou envia tokens de acesso — não existe token em localStorage/sessionStorage.
 *  - O token anti-CSRF fica apenas em memória e acompanha requisições que
 *    alteram estado (cabeçalho X-CSRF-Token).
 *  - Encerramento por inatividade com aviso prévio; logout propagado para
 *    outras abas via BroadcastChannel.
 *  - Permissões derivadas do papel no workspace (owner / editor / viewer).
 *    A interface apenas esconde ações: a autorização real é sempre da API.
 */

import { api, configureApi } from './api.js';
import { config } from './config.js';

const ROLE_PERMISSIONS = Object.freeze({
  owner: Object.freeze(['transactions:create', 'attachments:upload', 'scope:individual', 'members:manage']),
  editor: Object.freeze(['transactions:create', 'attachments:upload', 'scope:individual']),
  viewer: Object.freeze([]),
});

export const ROLE_LABELS = Object.freeze({ owner: 'Proprietário', editor: 'Membro', viewer: 'Leitor' });

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
const ACTIVITY_THROTTLE_MS = 5_000;

const state = {
  session: null,
  csrfToken: null,
  warningTimer: null,
  expiryTimer: null,
  lastActivity: 0,
  warningOpen: false,
  redirecting: false,
  channel: null,
  handlers: {},
};

configureApi({
  getCsrfToken: () => state.csrfToken,
  onUnauthorized: () => redirectToLanding('expirada'),
});

function applySession(session) {
  state.session = Object.freeze({ ...session });
  state.csrfToken = session.csrf_token ?? null;
}

function redirectToLanding(reason) {
  if (state.redirecting) return;
  state.redirecting = true;
  stopIdleWatch();
  state.session = null;
  state.csrfToken = null;
  if (typeof location !== 'undefined') location.assign(`/?sessao=${encodeURIComponent(reason)}`);
}

/* ------------------------------------------------------------------------ */
/* Inatividade                                                               */
/* ------------------------------------------------------------------------ */

function clearTimers() {
  clearTimeout(state.warningTimer);
  clearTimeout(state.expiryTimer);
}

function scheduleTimers() {
  clearTimers();
  const { IDLE_TIMEOUT_MS, WARNING_BEFORE_MS } = config.SESSION;
  state.warningTimer = setTimeout(() => {
    state.warningOpen = true;
    state.handlers.onExpiring?.({ secondsLeft: Math.round(WARNING_BEFORE_MS / 1000) });
  }, IDLE_TIMEOUT_MS - WARNING_BEFORE_MS);
  state.expiryTimer = setTimeout(() => {
    logout('expirada');
  }, IDLE_TIMEOUT_MS);
}

function onActivity() {
  if (state.warningOpen) return; // com o aviso aberto, só o botão "Continuar" renova
  const now = Date.now();
  if (now - state.lastActivity < ACTIVITY_THROTTLE_MS) return;
  state.lastActivity = now;
  scheduleTimers();
}

function startIdleWatch() {
  for (const eventName of ACTIVITY_EVENTS) {
    window.addEventListener(eventName, onActivity, { passive: true, capture: true });
  }
  state.lastActivity = Date.now();
  scheduleTimers();
}

function stopIdleWatch() {
  clearTimers();
  if (typeof window === 'undefined') return;
  for (const eventName of ACTIVITY_EVENTS) {
    window.removeEventListener(eventName, onActivity, { capture: true });
  }
}

function setupChannel() {
  if (typeof BroadcastChannel === 'undefined') return;
  state.channel = new BroadcastChannel(config.SESSION.BROADCAST_CHANNEL);
  state.channel.addEventListener('message', (event) => {
    if (event.data?.type === 'logout') redirectToLanding(event.data.reason ?? 'encerrada');
  });
}

/* ------------------------------------------------------------------------ */
/* API pública                                                               */
/* ------------------------------------------------------------------------ */

/**
 * Carrega a sessão atual. Em 401 a API redireciona para a página inicial.
 * @param {{onExpiring?: (info: {secondsLeft: number}) => void}} [handlers]
 */
export async function initAuth(handlers = {}) {
  state.handlers = handlers;
  const session = await api.getSession();
  applySession(session);
  startIdleWatch();
  setupChannel();
  return state.session;
}

export function getSession() {
  return state.session;
}

export function getCurrentUser() {
  return state.session?.user ?? null;
}

export function getRole() {
  return state.session?.role ?? null;
}

/** Checa uma permissão do papel atual (apenas para a interface). */
export function can(permission) {
  const role = getRole();
  return Boolean(role && ROLE_PERMISSIONS[role]?.includes(permission));
}

/** Renova a sessão no servidor e reinicia o relógio de inatividade. */
export async function keepAlive() {
  const result = await api.refreshSession();
  state.session = Object.freeze({ ...state.session, expires_at: result.expires_at });
  state.warningOpen = false;
  state.lastActivity = Date.now();
  scheduleTimers();
  return state.session;
}

/** Encerra a sessão (servidor + abas abertas) e volta para a página inicial. */
export async function logout(reason = 'encerrada') {
  stopIdleWatch();
  try {
    await api.logout();
  } catch {
    // Mesmo sem resposta do servidor, a sessão local é descartada.
  }
  state.channel?.postMessage({ type: 'logout', reason });
  redirectToLanding(reason);
}

/* ------------------------------------------------------------------------ */
/* Personas de demonstração (somente com dados simulados)                    */
/* ------------------------------------------------------------------------ */

export async function listDemoPersonas() {
  if (!config.FEATURES.DEMO_PERSONAS) return [];
  return api.listDemoPersonas();
}

export async function switchDemoPersona(userId) {
  if (!config.FEATURES.DEMO_PERSONAS) throw new Error('Personas de demonstração indisponíveis neste ambiente.');
  const mock = await import('./mock/mock-server.js');
  mock.setDemoPersona(userId);
  const session = await api.getSession();
  applySession(session);
  scheduleTimers();
  return state.session;
}
