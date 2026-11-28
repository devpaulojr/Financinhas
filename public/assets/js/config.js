/**
 * Financinhas — config.js
 * ---------------------------------------------------------------------------
 * Configuração pública do frontend (nada aqui é segredo: tudo é servido ao
 * navegador). Segredos — chaves do R2, segredo de sessão, IDs de banco —
 * vivem SOMENTE no Worker/Pages Functions (wrangler secrets / painel).
 *
 * Como os arquivos estáticos são publicados sem etapa de build, o ambiente
 * é detectado pelo hostname em tempo de execução:
 *   - localhost / 127.0.0.1 ................................ development
 *   - <prefixo>-financinhas.<subdominio>.workers.dev ........ preview (versão de branch no Workers)
 *   - <hash|branch>.<projeto>.pages.dev ..................... preview (deploy de branch no Pages)
 *   - financinhas.<subdominio>.workers.dev, *.pages.dev ou domínio próprio ... production
 *
 * Para ligar a API real (Workers + D1 + R2), mude USE_MOCK para false no
 * ambiente desejado em ENV_SETTINGS. Veja docs/deploy-cloudflare.md.
 */

const hostname = typeof location !== 'undefined' ? location.hostname : 'localhost';

/** Nome do Worker no painel da Cloudflare (igual ao "name" do wrangler.jsonc). */
const WORKER_NAME = 'financinhas';

/** @returns {'development' | 'preview' | 'production'} */
function detectEnvironment(host) {
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')) {
    return 'development';
  }
  // Workers: versões de preview ganham um prefixo: <prefixo>-financinhas.<subdominio>.workers.dev
  if (host.endsWith('.workers.dev')) {
    return host.split('.')[0].endsWith(`-${WORKER_NAME}`) ? 'preview' : 'production';
  }
  // Pages: deploys de preview têm um rótulo extra: <hash>.<projeto>.pages.dev
  if (/^[^.]+\.[^.]+\.pages\.dev$/.test(host)) return 'preview';
  return 'production';
}

const ENV = detectEnvironment(hostname);

/**
 * Valores por ambiente. API_BASE_URL relativo (mesma origem) evita CORS e
 * permite cookie de sessão HttpOnly + SameSite=Strict emitido pelo
 * próprio Worker em /api/v1/* (mesma origem).
 */
const ENV_SETTINGS = Object.freeze({
  development: { USE_MOCK: true, API_BASE_URL: '/api/v1', STORAGE_BASE_URL: '/assets/img/mock-r2' },
  preview: { USE_MOCK: true, API_BASE_URL: '/api/v1', STORAGE_BASE_URL: '/assets/img/mock-r2' },
  production: { USE_MOCK: true, API_BASE_URL: '/api/v1', STORAGE_BASE_URL: '/assets/img/mock-r2' },
});

const current = ENV_SETTINGS[ENV];

export const config = Object.freeze({
  APP_NAME: 'Financinhas',
  VERSION: '1.0.0',
  ENV,

  API: Object.freeze({
    BASE_URL: current.API_BASE_URL,
    /** Dados de demonstração servidos por assets/js/mock (sem rede). */
    USE_MOCK: current.USE_MOCK,
    TIMEOUT_MS: 12_000,
    /** Retentativas só para GET ou requisições com Idempotency-Key. */
    MAX_RETRIES: 2,
    RETRY_BASE_DELAY_MS: 400,
    /** Latência simulada do mock, para a UI exercitar estados de carregamento. */
    MOCK_LATENCY_MS: Object.freeze({ min: 120, max: 380 }),
  }),

  STORAGE: Object.freeze({
    /**
     * Base pública para objetos NÃO sensíveis (ex.: avatares) — em produção,
     * um domínio próprio ligado ao bucket R2 (ex.: https://media.seudominio.com).
     * Comprovantes NUNCA usam esta base: são lidos por URL pré-assinada de curta
     * duração, gerada pela API após checar permissão.
     */
    PUBLIC_BASE_URL: current.STORAGE_BASE_URL,
    ATTACHMENT_MAX_BYTES: 5 * 1024 * 1024,
    ATTACHMENT_MIME_TYPES: Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  }),

  LOCALE: 'pt-BR',
  CURRENCY: 'BRL',
  TIME_ZONE: 'America/Sao_Paulo',

  SESSION: Object.freeze({
    /** Encerramento por inatividade (padrão de apps financeiros). */
    IDLE_TIMEOUT_MS: 15 * 60 * 1000,
    /** Aviso exibido antes do encerramento. */
    WARNING_BEFORE_MS: 60 * 1000,
    BROADCAST_CHANNEL: 'financinhas-auth',
  }),

  FEATURES: Object.freeze({
    /** Alternar entre personas de demonstração (somente com USE_MOCK). */
    DEMO_PERSONAS: current.USE_MOCK,
  }),

  /** Tolerância de desvio (em basis points: 500 = 5%) para o status "atenção". */
  STATUS_TOLERANCE_BPS: 500,
});
