/**
 * Financinhas — config.js
 * Configuração pública do frontend. Nada aqui é segredo: tudo que é sensível
 * (banco, sessões, senhas) vive no Worker e no D1, nunca no navegador.
 */

const hostname = typeof location !== 'undefined' ? location.hostname : 'localhost';

/** Nome do Worker no painel da Cloudflare (igual ao "name" do wrangler.jsonc). */
const WORKER_NAME = 'financinhas';

/** @returns {'development' | 'preview' | 'production'} */
function detectEnvironment(host) {
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')) return 'development';
  if (host.endsWith('.workers.dev')) return host.split('.')[0].endsWith(`-${WORKER_NAME}`) ? 'preview' : 'production';
  if (/^[^.]+\.[^.]+\.pages\.dev$/.test(host)) return 'preview';
  return 'production';
}

export const config = Object.freeze({
  APP_NAME: 'Financinhas',
  VERSION: '2.0.0',
  ENV: detectEnvironment(hostname),
  API_BASE_URL: '/api/v1',
  TIMEOUT_MS: 15_000,
  LOCALE: 'pt-BR',
  CURRENCY: 'BRL',
  TIME_ZONE: 'America/Sao_Paulo',
  LOGIN_PATH: '/entrar',
  APP_PATH: '/app',
});
