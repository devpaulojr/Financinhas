/**
 * Financinhas — mock/mock-db.js
 * ---------------------------------------------------------------------------
 * Banco de dados de DEMONSTRAÇÃO, gerado de forma determinística (PRNG com
 * semente) para dois anos: o ano anterior completo e o ano corrente até hoje.
 * Reproduz o modelo que a API real (Workers + D1) vai devolver:
 *   - valores em centavos inteiros;
 *   - visibilidade 'private' | 'shared' por lançamento;
 *   - regra de divisão (split_rule) e quem pagou (paid_by);
 *   - competência (occurred_on) separada da liquidação (settled_on);
 *   - metadados de auditoria (created_by, updated_by, version, history);
 *   - anexos referenciados por storage_key no R2 — nunca Base64.
 *
 * Todos os nomes, documentos e valores são fictícios.
 */

import { splitByRule, multiplyByBps, roundToStep } from '../finance-math.js';
import { daysInMonth, toISODate, parseISODate, todayISO } from '../format.js';

export const WORKSPACE_ID = 'ws_casal_demo';
export const COUPLE_MEMBER_IDS = Object.freeze(['usr_lucas', 'usr_marina']);

export const USERS = Object.freeze({
  usr_lucas: Object.freeze({
    id: 'usr_lucas', name: 'Lucas Andrade', short_name: 'Lucas', email: 'lucas@example.com', avatar_key: 'avatars/lucas.webp',
  }),
  usr_marina: Object.freeze({
    id: 'usr_marina', name: 'Marina Souza', short_name: 'Marina', email: 'marina@example.com', avatar_key: 'avatars/marina.webp',
  }),
  usr_ana: Object.freeze({
    id: 'usr_ana', name: 'Ana Ribeiro', short_name: 'Ana', email: 'ana@example.com', avatar_key: 'avatars/ana.webp',
  }),
});

export const MEMBERSHIPS = Object.freeze([
  Object.freeze({ workspace_id: WORKSPACE_ID, user_id: 'usr_lucas', role: 'owner', title: 'Proprietário' }),
  Object.freeze({ workspace_id: WORKSPACE_ID, user_id: 'usr_marina', role: 'editor', title: 'Membro' }),
  Object.freeze({ workspace_id: WORKSPACE_ID, user_id: 'usr_ana', role: 'viewer', title: 'Planejadora financeira (leitura)' }),
]);

const INCOME_RATIO = Object.freeze({ usr_lucas: 6000, usr_marina: 4000 });

export const WORKSPACE = Object.freeze({
  id: WORKSPACE_ID,
  name: 'Finanças do Casal',
  kind: 'couple',
  currency: 'BRL',
  split_defaults: Object.freeze({ income_ratio_bps: INCOME_RATIO }),
});

export const ACCOUNTS = Object.freeze([
  { id: 'acc_conjunta', name: 'Conta conjunta', kind: 'checking', visibility: 'shared', owner_id: null },
  { id: 'acc_cartao', name: 'Cartão de crédito do casal', kind: 'credit_card', visibility: 'shared', owner_id: null },
  { id: 'acc_reserva', name: 'Reserva de emergência', kind: 'savings', visibility: 'shared', owner_id: null },
  { id: 'acc_lucas_cc', name: 'Conta corrente · Lucas', kind: 'checking', visibility: 'private', owner_id: 'usr_lucas' },
  { id: 'acc_lucas_inv', name: 'Corretora · Lucas', kind: 'investment', visibility: 'private', owner_id: 'usr_lucas' },
  { id: 'acc_marina_cc', name: 'Conta corrente · Marina', kind: 'checking', visibility: 'private', owner_id: 'usr_marina' },
  { id: 'acc_marina_vr', name: 'Vale-refeição · Marina', kind: 'meal_voucher', visibility: 'private', owner_id: 'usr_marina' },
].map((account) => Object.freeze({ workspace_id: WORKSPACE_ID, ...account })));

const ACCOUNTS_BY_ID = new Map(ACCOUNTS.map((account) => [account.id, account]));

/**
 * Estrutura do demonstrativo. group:
 *   income (receitas) · fixed (despesas fixas) · variable (despesas variáveis)
 *   allocation (destino do resultado: reserva e investimentos — não é despesa)
 */
export const CATEGORIES = Object.freeze([
  { id: 'cat_salarios', name: 'Salários', group: 'income', order: 1 },
  { id: 'cat_beneficios', name: 'Benefícios (VR/VA)', group: 'income', order: 2 },
  { id: 'cat_decimo', name: '13º e bonificações', group: 'income', order: 3 },
  { id: 'cat_extra', name: 'Renda extra e freelas', group: 'income', order: 4 },
  { id: 'cat_rendimentos', name: 'Rendimentos', group: 'income', order: 5 },
  { id: 'cat_moradia', name: 'Moradia', group: 'fixed', order: 10 },
  { id: 'cat_contas', name: 'Contas da casa', group: 'fixed', order: 11 },
  { id: 'cat_saude', name: 'Saúde e bem-estar', group: 'fixed', order: 12 },
  { id: 'cat_educacao', name: 'Educação', group: 'fixed', order: 13 },
  { id: 'cat_assinaturas', name: 'Assinaturas', group: 'fixed', order: 14 },
  { id: 'cat_veiculo', name: 'Veículo (seguro e IPVA)', group: 'fixed', order: 15 },
  { id: 'cat_mercado', name: 'Mercado e feira', group: 'variable', order: 20 },
  { id: 'cat_restaurantes', name: 'Restaurantes e delivery', group: 'variable', order: 21 },
  { id: 'cat_transporte', name: 'Transporte', group: 'variable', order: 22 },
  { id: 'cat_farmacia', name: 'Farmácia', group: 'variable', order: 23 },
  { id: 'cat_lazer', name: 'Lazer', group: 'variable', order: 24 },
  { id: 'cat_viagens', name: 'Viagens', group: 'variable', order: 25 },
  { id: 'cat_pet', name: 'Pet', group: 'variable', order: 26 },
  { id: 'cat_casa', name: 'Casa e manutenção', group: 'variable', order: 27 },
  { id: 'cat_pessoal', name: 'Compras pessoais', group: 'variable', order: 28 },
  { id: 'cat_presentes', name: 'Presentes', group: 'variable', order: 29 },
  { id: 'cat_reserva', name: 'Reserva de emergência', group: 'allocation', order: 40 },
  { id: 'cat_investimentos', name: 'Investimentos', group: 'allocation', order: 41 },
].map((category) => Object.freeze({ workspace_id: WORKSPACE_ID, ...category })));

const RULE = Object.freeze({
  equal: Object.freeze({ type: 'equal' }),
  income: Object.freeze({ type: 'income_ratio', weights_bps: INCOME_RATIO }),
  lucas: Object.freeze({ type: 'owner', user_id: 'usr_lucas' }),
  marina: Object.freeze({ type: 'owner', user_id: 'usr_marina' }),
});

/* ------------------------------------------------------------------------ */
/* PRNG determinístico                                                       */
/* ------------------------------------------------------------------------ */

function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Cada item/mês tem sua própria sequência: adicionar itens não altera os demais. */
function rngFor(key, year, month) {
  return mulberry32(hashString(`${key}:${year}-${month}`));
}

/** Inteiro uniforme em [min, max]. */
function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function weightedPick(rng, entries) {
  const total = entries.reduce((acc, [, weight]) => acc + weight, 0);
  let roll = randInt(rng, 1, total);
  for (const [value, weight] of entries) {
    roll -= weight;
    if (roll <= 0) return value;
  }
  return entries[entries.length - 1][0];
}

/** Variação inteira de ±bps sobre uma base em centavos (sem float no valor). */
function vary(rng, base, bps) {
  const delta = Math.floor((base * bps) / 10000);
  return base + randInt(rng, -delta, delta);
}

/* ------------------------------------------------------------------------ */
/* Plano financeiro do casal (o que gera lançamentos e orçamentos)          */
/* ------------------------------------------------------------------------ */

/** (y, m) >= (Y, M) em ordem cronológica */
const since = (ctx, rel, month) => ctx.rel > rel || (ctx.rel === rel && ctx.m >= month);
const between = (ctx, from, to) => ctx.m >= from && ctx.m <= to;

function blackFridayDay(year) {
  const firstWeekday = new Date(Date.UTC(year, 10, 1)).getUTCDay(); // 0 = domingo
  const firstThursday = 1 + ((4 - firstWeekday + 7) % 7);
  return firstThursday + 21 + 1;
}

/** Item mensal fixo (com variação opcional em bps). */
function monthly(def) {
  return {
    ...def,
    schedule(ctx) {
      const base = def.amount(ctx);
      if (!base) return [];
      const cents = def.varyBps ? vary(ctx.rng, base, def.varyBps) : base;
      return [{ day: def.day, cents }];
    },
    expected: def.expected ?? ((ctx) => def.amount(ctx)),
  };
}

/** Item recorrente com quantidade e valores aleatórios dentro de faixas. */
function recurring(def) {
  return {
    ...def,
    schedule(ctx) {
      if (def.active && !def.active(ctx)) return [];
      const count = randInt(ctx.rng, def.count[0], def.count[1]);
      const span = daysInMonth(ctx.y, ctx.m);
      const out = [];
      for (let i = 0; i < count; i += 1) {
        const window = Math.max(1, Math.floor(span / count));
        const day = Math.min(span, 1 + Math.floor((span * i) / count) + randInt(ctx.rng, 0, window - 1));
        out.push({ day, cents: randInt(ctx.rng, def.range[0], def.range[1]), description: pick(ctx.rng, def.descriptions) });
      }
      return out;
    },
    expected: (ctx) => (def.active && !def.active(ctx) ? 0 : def.expectedCents),
  };
}

/** Item eventual: ocorre com probabilidade `chance` no mês. */
function occasional(def) {
  return {
    ...def,
    schedule(ctx) {
      if (ctx.rng() >= def.chance) return [];
      return [{
        day: randInt(ctx.rng, def.days[0], def.days[1]),
        cents: randInt(ctx.rng, def.range[0], def.range[1]),
        description: pick(ctx.rng, def.descriptions),
      }];
    },
    expected: () => def.expectedCents,
  };
}

/** Eventos datados (viagens, presentes, Black Friday...). */
function events(def) {
  return {
    ...def,
    schedule: (ctx) => def.occurrences(ctx),
    expected: def.expected,
  };
}

const PLAN = [
  /* ----------------------------- RECEITAS ----------------------------- */
  monthly({
    key: 'sal_lucas', category: 'cat_salarios', kind: 'income', visibility: 'shared', owner: 'usr_lucas', rule: RULE.lucas,
    account: 'acc_lucas_cc', description: 'Salário — Lucas', day: 5,
    amount: (ctx) => (since(ctx, 1, 3) ? multiplyByBps(680000, 10600) : 680000),
  }),
  monthly({
    key: 'sal_marina', category: 'cat_salarios', kind: 'income', visibility: 'shared', owner: 'usr_marina', rule: RULE.marina,
    account: 'acc_marina_cc', description: 'Salário — Marina', day: 5,
    amount: (ctx) => (since(ctx, 1, 7) ? multiplyByBps(500000, 10500) : 500000),
  }),
  monthly({
    key: 'vr_marina', category: 'cat_beneficios', kind: 'income', visibility: 'private', owner: 'usr_marina',
    account: 'acc_marina_vr', description: 'Crédito do vale-refeição', day: 1, amount: () => 80000,
  }),
  events({
    key: 'decimo_lucas', category: 'cat_decimo', kind: 'income', visibility: 'shared', owner: 'usr_lucas', rule: RULE.lucas,
    account: 'acc_lucas_cc',
    occurrences: (ctx) => {
      const salary = since(ctx, 1, 3) ? multiplyByBps(680000, 10600) : 680000;
      if (ctx.m === 11) return [{ day: 27, cents: multiplyByBps(salary, 5000), description: '13º salário — 1ª parcela (Lucas)' }];
      if (ctx.m === 12) return [{ day: 18, cents: multiplyByBps(salary, 3820), description: '13º salário — 2ª parcela (Lucas)' }];
      return [];
    },
    expected: (ctx) => {
      const salary = since(ctx, 1, 3) ? multiplyByBps(680000, 10600) : 680000;
      if (ctx.m === 11) return multiplyByBps(salary, 5000);
      if (ctx.m === 12) return multiplyByBps(salary, 3800);
      return 0;
    },
  }),
  events({
    key: 'decimo_marina', category: 'cat_decimo', kind: 'income', visibility: 'shared', owner: 'usr_marina', rule: RULE.marina,
    account: 'acc_marina_cc',
    occurrences: (ctx) => {
      const salary = since(ctx, 1, 7) ? multiplyByBps(500000, 10500) : 500000;
      if (ctx.m === 11) return [{ day: 26, cents: multiplyByBps(salary, 5000), description: '13º salário — 1ª parcela (Marina)' }];
      if (ctx.m === 12) return [{ day: 19, cents: multiplyByBps(salary, 3980), description: '13º salário — 2ª parcela (Marina)' }];
      return [];
    },
    expected: (ctx) => {
      const salary = since(ctx, 1, 7) ? multiplyByBps(500000, 10500) : 500000;
      if (ctx.m === 11) return multiplyByBps(salary, 5000);
      if (ctx.m === 12) return multiplyByBps(salary, 3950);
      return 0;
    },
  }),
  events({
    key: 'plr_lucas', category: 'cat_decimo', kind: 'income', visibility: 'private', owner: 'usr_lucas',
    account: 'acc_lucas_cc',
    occurrences: (ctx) => (ctx.m === 2 ? [{ day: 20, cents: ctx.rel === 0 ? 410000 : 452000, description: 'PLR — participação nos lucros' }] : []),
    expected: (ctx) => (ctx.m === 2 ? 400000 : 0),
  }),
  occasional({
    key: 'freela_lucas', category: 'cat_extra', kind: 'income', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    chance: 0.35, days: [12, 25], range: [120000, 260000], expectedCents: 60000,
    descriptions: ['Consultoria freelance', 'Projeto de consultoria', 'Mentoria técnica'],
  }),
  occasional({
    key: 'freela_marina', category: 'cat_extra', kind: 'income', visibility: 'private', owner: 'usr_marina', account: 'acc_marina_cc',
    chance: 0.5, days: [10, 26], range: [80000, 180000], expectedCents: 60000,
    descriptions: ['Projeto de design (freela)', 'Identidade visual — cliente', 'Ilustrações sob encomenda'],
  }),

  /* --------------------------- DESPESAS FIXAS -------------------------- */
  monthly({
    key: 'aluguel', category: 'cat_moradia', kind: 'expense', visibility: 'shared', rule: RULE.income, account: 'acc_conjunta',
    description: 'Aluguel do apartamento', day: 10, attachment: { sample: 'aluguel', chance: 1 },
    amount: (ctx) => (since(ctx, 1, 4) ? 284000 : 270000),
  }),
  monthly({
    key: 'condominio', category: 'cat_moradia', kind: 'expense', visibility: 'shared', rule: RULE.income, account: 'acc_conjunta',
    description: 'Condomínio', day: 10, attachment: { sample: 'generico', chance: 1 },
    amount: (ctx) => (ctx.rel === 1 ? 66000 : 62000),
  }),
  monthly({
    key: 'iptu', category: 'cat_moradia', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    description: 'IPTU (parcela)', day: 15, attachment: { sample: 'generico', chance: 1 },
    amount: (ctx) => (between(ctx, 2, 11) ? (ctx.rel === 1 ? 18500 : 17200) : 0),
  }),
  monthly({
    key: 'energia', category: 'cat_contas', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    description: 'Conta de energia', day: 15, attachment: { sample: 'energia', chance: 1 }, varyBps: 1200,
    amount: (ctx) => {
      const seasonal = ctx.m === 12 || ctx.m <= 3 ? 13500 : between(ctx, 6, 8) ? 9000 : 10000;
      return multiplyByBps(19000, seasonal);
    },
    expected: () => 22000,
  }),
  monthly({
    key: 'agua', category: 'cat_contas', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    description: 'Água e esgoto', day: 18, varyBps: 1000, amount: () => 8500, expected: () => 9000,
  }),
  monthly({
    key: 'gas', category: 'cat_contas', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    description: 'Gás encanado', day: 20, varyBps: 1500, amount: () => 6500, expected: () => 7000,
  }),
  monthly({
    key: 'internet', category: 'cat_contas', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_cartao',
    description: 'Internet e celulares', day: 12, attachment: { sample: 'generico', chance: 0.3 },
    amount: (ctx) => (ctx.rel === 1 ? 19990 : 18990),
  }),
  monthly({
    key: 'plano_saude', category: 'cat_saude', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    description: 'Plano de saúde do casal', day: 8, attachment: { sample: 'generico', chance: 1 },
    amount: (ctx) => (since(ctx, 1, 5) ? 115000 : 105000),
  }),
  monthly({
    key: 'academia_lucas', category: 'cat_saude', kind: 'expense', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    description: 'Academia', day: 6, amount: () => 11990,
  }),
  monthly({
    key: 'academia_marina', category: 'cat_saude', kind: 'expense', visibility: 'private', owner: 'usr_marina', account: 'acc_marina_cc',
    description: 'Pilates', day: 6, amount: () => 13990,
  }),
  monthly({
    key: 'pos_marina', category: 'cat_educacao', kind: 'expense', visibility: 'private', owner: 'usr_marina', account: 'acc_marina_cc',
    description: 'Pós-graduação (mensalidade)', day: 7, attachment: { sample: 'generico', chance: 0.5 },
    amount: (ctx) => (since(ctx, 0, 3) ? 59000 : 0),
  }),
  monthly({
    key: 'ingles_lucas', category: 'cat_educacao', kind: 'expense', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    description: 'Curso de inglês', day: 9, amount: () => 32000,
  }),
  monthly({
    key: 'streaming', category: 'cat_assinaturas', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_cartao',
    description: 'Streaming de vídeo', day: 14, amount: () => 5590,
  }),
  monthly({
    key: 'musica', category: 'cat_assinaturas', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_cartao',
    description: 'Streaming de música (plano família)', day: 16, amount: (ctx) => (ctx.rel === 1 ? 3690 : 3490),
  }),
  monthly({
    key: 'jogos_lucas', category: 'cat_assinaturas', kind: 'expense', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    description: 'Assinatura de jogos', day: 21, amount: () => 5990,
  }),
  monthly({
    key: 'app_design_marina', category: 'cat_assinaturas', kind: 'expense', visibility: 'private', owner: 'usr_marina', account: 'acc_marina_cc',
    description: 'Software de design', day: 3, amount: () => 9900,
  }),
  monthly({
    key: 'seguro_carro', category: 'cat_veiculo', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    description: 'Seguro do carro', day: 20, amount: (ctx) => (ctx.rel === 1 ? 21200 : 19800),
  }),
  monthly({
    key: 'ipva', category: 'cat_veiculo', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    description: 'IPVA (parcela)', day: 25, attachment: { sample: 'generico', chance: 1 },
    amount: (ctx) => (ctx.m <= 3 ? (ctx.rel === 1 ? 61000 : 58000) : 0),
  }),

  /* ------------------------- DESPESAS VARIÁVEIS ------------------------ */
  recurring({
    key: 'mercado', category: 'cat_mercado', kind: 'expense', visibility: 'shared', rule: RULE.equal,
    accounts: [['acc_cartao', 50], ['acc_lucas_cc', 25], ['acc_marina_cc', 25]],
    count: [4, 5], range: [22000, 48000], expectedCents: 160000, attachment: { sample: 'mercado', chance: 0.45 },
    descriptions: ['Compra no supermercado', 'Reposição da semana', 'Compra grande do mês', 'Mercadinho do bairro'],
  }),
  recurring({
    key: 'feira', category: 'cat_mercado', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    count: [3, 4], range: [5500, 11000], expectedCents: 32000, descriptions: ['Feira e hortifrúti', 'Hortifrúti', 'Padaria e feira'],
  }),
  recurring({
    key: 'restaurantes', category: 'cat_restaurantes', kind: 'expense', visibility: 'shared', rule: RULE.equal,
    accounts: [['acc_lucas_cc', 45], ['acc_marina_cc', 30], ['acc_cartao', 25]],
    count: [4, 7], range: [6500, 22000], expectedCents: 70000,
    descriptions: ['Jantar fora', 'Delivery de pizza', 'Almoço de domingo', 'Delivery japonês', 'Hamburgueria', 'Café da tarde'],
  }),
  recurring({
    key: 'almoco_lucas', category: 'cat_restaurantes', kind: 'expense', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    count: [5, 8], range: [2800, 4800], expectedCents: 26000, descriptions: ['Almoço no trabalho', 'Lanche no trabalho'],
  }),
  recurring({
    key: 'almoco_marina', category: 'cat_restaurantes', kind: 'expense', visibility: 'private', owner: 'usr_marina', account: 'acc_marina_vr',
    count: [7, 10], range: [3000, 4300], expectedCents: 32000, descriptions: ['Almoço (VR)', 'Almoço com a equipe (VR)'],
  }),
  recurring({
    key: 'combustivel', category: 'cat_transporte', kind: 'expense', visibility: 'shared', rule: RULE.equal,
    accounts: [['acc_lucas_cc', 70], ['acc_cartao', 30]],
    count: [2, 3], range: [18000, 26000], expectedCents: 45000, descriptions: ['Combustível', 'Abastecimento'],
  }),
  recurring({
    key: 'apps_lucas', category: 'cat_transporte', kind: 'expense', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    count: [2, 5], range: [1500, 4200], expectedCents: 9000, descriptions: ['Corrida por aplicativo'],
  }),
  recurring({
    key: 'apps_marina', category: 'cat_transporte', kind: 'expense', visibility: 'private', owner: 'usr_marina', account: 'acc_marina_cc',
    count: [3, 6], range: [1500, 3900], expectedCents: 11000, descriptions: ['Corrida por aplicativo'],
  }),
  events({
    key: 'revisao_carro', category: 'cat_transporte', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_conjunta',
    attachment: { sample: 'generico', chance: 1 },
    occurrences: (ctx) => (ctx.m === 10 ? [{ day: 17, cents: ctx.rel === 1 ? 118000 : 106000, description: 'Revisão do carro' }] : []),
    expected: (ctx) => (ctx.m === 10 ? 100000 : 0),
  }),
  recurring({
    key: 'farmacia', category: 'cat_farmacia', kind: 'expense', visibility: 'shared', rule: RULE.equal,
    accounts: [['acc_marina_cc', 60], ['acc_cartao', 40]],
    count: [1, 3], range: [3500, 16000], expectedCents: 18000, attachment: { sample: 'generico', chance: 0.3 },
    descriptions: ['Farmácia', 'Farmácia — vitaminas', 'Farmácia — remédios'],
  }),
  recurring({
    key: 'lazer', category: 'cat_lazer', kind: 'expense', visibility: 'shared', rule: RULE.equal,
    accounts: [['acc_cartao', 50], ['acc_lucas_cc', 25], ['acc_marina_cc', 25]],
    count: [2, 4], range: [5000, 22000], expectedCents: 38000,
    descriptions: ['Cinema', 'Show', 'Passeio no parque', 'Bar com amigos', 'Teatro', 'Museu e café'],
  }),
  events({
    key: 'carnaval', category: 'cat_lazer', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_cartao',
    occurrences: (ctx) => (ctx.m === 2 ? [{ day: ctx.rel === 1 ? 16 : 14, cents: ctx.rel === 1 ? 34000 : 31000, description: 'Carnaval — blocos e passeios' }] : []),
    expected: (ctx) => (ctx.m === 2 ? 30000 : 0),
  }),
  events({
    key: 'viagens', category: 'cat_viagens', kind: 'expense', visibility: 'shared', rule: RULE.income, account: 'acc_cartao',
    attachment: { sample: 'generico', chance: 0.6 },
    occurrences: (ctx) => {
      const current = ctx.rel === 1;
      switch (ctx.m) {
        case 1: return [
          { day: 4, cents: current ? 196000 : 180000, description: 'Hospedagem — férias de verão' },
          { day: 4, cents: current ? 138000 : 124000, description: 'Passagens aéreas — férias' },
          { day: 9, cents: randInt(ctx.rng, 15000, 22000), description: 'Passeios e ingressos — férias' },
          { day: 11, cents: randInt(ctx.rng, 12000, 20000), description: 'Restaurantes na viagem' },
        ];
        case 4: return current ? [{ day: 18, cents: 65000, description: 'Viagem de feriado (Tiradentes)' }] : [];
        case 7: return [
          { day: 12, cents: current ? 112000 : 96000, description: 'Hospedagem — férias de julho' },
          { day: 12, cents: current ? 94000 : 88000, description: 'Passagens aéreas — férias de julho' },
        ];
        case 11: return current ? [] : [{ day: 14, cents: 52000, description: 'Viagem de feriado (Proclamação)' }];
        case 12: return current ? [] : [{ day: 28, cents: 98000, description: 'Réveillon — hospedagem' }];
        default: return [];
      }
    },
    expected: (ctx) => {
      const current = ctx.rel === 1;
      const plan = { 1: current ? 330000 : 300000, 4: current ? 60000 : 0, 7: current ? 200000 : 180000, 11: current ? 0 : 50000, 12: 100000 };
      return plan[ctx.m] ?? 0;
    },
  }),
  recurring({
    key: 'pet', category: 'cat_pet', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_cartao',
    count: [1, 1], range: [16000, 19500], expectedCents: 18000, descriptions: ['Ração e areia da Pipoca'],
  }),
  events({
    key: 'veterinario', category: 'cat_pet', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_marina_cc',
    attachment: { sample: 'generico', chance: 1 },
    occurrences: (ctx) => {
      const visits = ctx.rel === 1 ? { 3: 32000, 9: 26000 } : { 6: 28000 };
      return visits[ctx.m] ? [{ day: 13, cents: visits[ctx.m], description: 'Veterinário — consulta e vacinas' }] : [];
    },
    expected: () => 0,
  }),
  recurring({
    key: 'casa', category: 'cat_casa', kind: 'expense', visibility: 'shared', rule: RULE.equal,
    accounts: [['acc_cartao', 60], ['acc_conjunta', 40]],
    count: [0, 2], range: [3000, 42000], expectedCents: 20000,
    descriptions: ['Utensílios de cozinha', 'Reparo hidráulico', 'Material de limpeza extra', 'Decoração', 'Conserto de eletrodoméstico'],
  }),
  events({
    key: 'black_friday_casa', category: 'cat_casa', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_cartao',
    attachment: { sample: 'generico', chance: 1 },
    occurrences: (ctx) => (ctx.m === 11
      ? [{
        day: blackFridayDay(ctx.y),
        cents: ctx.rel === 1 ? 128900 : 149900,
        description: ctx.rel === 1 ? 'Air fryer e jogo de panelas (Black Friday)' : 'Aspirador robô (Black Friday)',
      }]
      : []),
    expected: (ctx) => (ctx.m === 11 ? 120000 : 0),
  }),
  recurring({
    key: 'pessoal_lucas', category: 'cat_pessoal', kind: 'expense', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    count: [1, 2], range: [8000, 32000], expectedCents: 22000, descriptions: ['Roupas', 'Barbearia', 'Livros', 'Tênis de corrida'],
  }),
  recurring({
    key: 'pessoal_marina', category: 'cat_pessoal', kind: 'expense', visibility: 'private', owner: 'usr_marina', account: 'acc_marina_cc',
    count: [1, 2], range: [7000, 30000], expectedCents: 22000, descriptions: ['Roupas', 'Salão de beleza', 'Cosméticos', 'Livros'],
  }),
  events({
    key: 'black_friday_lucas', category: 'cat_pessoal', kind: 'expense', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    occurrences: (ctx) => (ctx.m === 11 && ctx.rel === 1 ? [{ day: blackFridayDay(ctx.y) + 1, cents: 69900, description: 'Fone de ouvido (Black Friday)' }] : []),
    expected: () => 0,
  }),
  events({
    key: 'presentes_casal', category: 'cat_presentes', kind: 'expense', visibility: 'shared', rule: RULE.equal, account: 'acc_cartao',
    occurrences: (ctx) => {
      if (ctx.m === 5) return [{ day: 8, cents: ctx.rel === 1 ? 26000 : 24000, description: 'Presente de Dia das Mães' }];
      if (ctx.m === 8) return [{ day: 7, cents: ctx.rel === 1 ? 23000 : 22000, description: 'Presente de Dia dos Pais' }];
      if (ctx.m === 12) return [{ day: 15, cents: 84000, description: 'Presentes de Natal da família' }];
      return [];
    },
    expected: (ctx) => ({ 5: 25000, 8: 25000, 12: 80000 }[ctx.m] ?? 0),
  }),
  events({
    key: 'presente_para_marina', category: 'cat_presentes', kind: 'expense', visibility: 'private', owner: 'usr_lucas', account: 'acc_lucas_cc',
    occurrences: (ctx) => {
      if (ctx.m === 8) return [{ day: 20, cents: ctx.rel === 1 ? 45000 : 42000, description: 'Presente de aniversário da Marina (surpresa)' }];
      if (ctx.m === 12) return [{ day: 20, cents: 33000, description: 'Presente de Natal da Marina (surpresa)' }];
      return [];
    },
    expected: (ctx) => ({ 8: 40000, 12: 30000 }[ctx.m] ?? 0),
  }),
  events({
    key: 'presente_para_lucas', category: 'cat_presentes', kind: 'expense', visibility: 'private', owner: 'usr_marina', account: 'acc_marina_cc',
    occurrences: (ctx) => {
      if (ctx.m === 3) return [{ day: 12, cents: ctx.rel === 1 ? 36000 : 32000, description: 'Presente de aniversário do Lucas (surpresa)' }];
      if (ctx.m === 12) return [{ day: 21, cents: 29000, description: 'Presente de Natal do Lucas (surpresa)' }];
      return [];
    },
    expected: (ctx) => ({ 3: 30000, 12: 30000 }[ctx.m] ?? 0),
  }),

  /* ---------------------- DESTINO DO RESULTADO (aportes) ---------------------- */
  monthly({
    key: 'aporte_lucas', category: 'cat_investimentos', kind: 'allocation', visibility: 'private', owner: 'usr_lucas',
    account: 'acc_lucas_inv', description: 'Aporte mensal na corretora', day: 7, amount: () => 50000,
  }),
  occasional({
    key: 'aporte_extra_lucas', category: 'cat_investimentos', kind: 'allocation', visibility: 'private', owner: 'usr_lucas',
    account: 'acc_lucas_inv', chance: 0.25, days: [24, 27], range: [60000, 120000], expectedCents: 0,
    descriptions: ['Aporte extra (renda de freela)'],
  }),
  monthly({
    key: 'aporte_marina', category: 'cat_investimentos', kind: 'allocation', visibility: 'private', owner: 'usr_marina',
    account: 'acc_marina_cc', description: 'Aplicação no Tesouro Direto', day: 8, amount: () => 20000,
  }),
];

/* ------------------------------------------------------------------------ */
/* Geração                                                                   */
/* ------------------------------------------------------------------------ */

const pad2 = (n) => String(n).padStart(2, '0');

function isoTimestamp(year, month, day, hourBRT, minute) {
  // São Paulo = UTC-3 (sem horário de verão desde 2019)
  return new Date(Date.UTC(year, month - 1, day, hourBRT + 3, minute)).toISOString();
}

function addHours(iso, hours) {
  return new Date(new Date(iso).getTime() + hours * 3_600_000).toISOString();
}

function minIso(a, b) {
  return a < b ? a : b;
}

function otherMember(userId) {
  return COUPLE_MEMBER_IDS.find((id) => id !== userId) ?? userId;
}

function cardDueDate(year, month) {
  const dueMonth = month === 12 ? 1 : month + 1;
  const dueYear = month === 12 ? year + 1 : year;
  return toISODate(dueYear, dueMonth, 10);
}

function createBudgetAccumulator() {
  const map = new Map();
  return {
    add(scope, userId, categoryId, cents) {
      if (!cents) return;
      const key = `${scope}|${userId ?? ''}|${categoryId}`;
      map.set(key, (map.get(key) ?? 0) + cents);
    },
    entries() {
      return Array.from(map.entries()).map(([key, cents]) => {
        const [scope, userId, categoryId] = key.split('|');
        return { scope, user_id: userId || null, category_id: categoryId, cents };
      });
    },
  };
}

/**
 * Cria o banco de demonstração.
 * @param {{ today?: string, now?: string }} [options] today 'YYYY-MM-DD' (fuso SP); now ISO UTC
 */
export function createMockDatabase({ today = todayISO(), now = new Date().toISOString() } = {}) {
  const { year: currentYear, month: currentMonth, day: currentDay } = parseISODate(today);
  const years = [currentYear - 1, currentYear];
  const nowIso = minIso(now, isoTimestamp(currentYear, currentMonth, currentDay, 20, 59));
  const transactions = [];
  const budgets = [];
  const attachmentsById = new Map();

  let reserveBalance = 2_800_000; // saldo inicial da reserva do casal (R$ 28.000,00)

  years.forEach((year, rel) => {
    for (let month = 1; month <= 12; month += 1) {
      const isFutureMonth = year === currentYear && month > currentMonth;
      const isCurrentMonth = year === currentYear && month === currentMonth;
      const budget = createBudgetAccumulator();
      let sequence = 0;

      const pushTransaction = (item, occurrence, rng) => {
        if (isFutureMonth || (isCurrentMonth && occurrence.day > currentDay)) return;
        sequence += 1;
        transactions.push(buildTransaction({ item, occurrence, rng, year, month, sequence, nowIso, attachmentsById }));
      };

      // Rendimento da reserva (creditado no dia 1) e aporte do casal (dia 6)
      const yieldCents = multiplyByBps(reserveBalance, 85);
      const reserveItems = {
        yield: {
          key: 'rendimento_reserva', category: 'cat_rendimentos', kind: 'income', visibility: 'shared', rule: RULE.income,
          account: 'acc_reserva', description: 'Rendimento da reserva de emergência',
        },
        contribution: {
          key: 'aporte_reserva', category: 'cat_reserva', kind: 'allocation', visibility: 'shared', rule: RULE.income,
          account: 'acc_conjunta', description: 'Aporte na reserva de emergência',
        },
      };
      const expectedYield = roundToStep(multiplyByBps(reserveBalance, 80), 1000);
      addExpected(budget, reserveItems.yield, expectedYield);
      addExpected(budget, reserveItems.contribution, 150000);

      if (!isFutureMonth) {
        const rngYield = rngFor('rendimento_reserva', year, month);
        pushTransaction(reserveItems.yield, { day: 1, cents: yieldCents }, rngYield);
        // Em janeiro o casal pula o aporte por causa das férias (gera desvio real)
        const contributes = month !== 1;
        if (contributes) pushTransaction(reserveItems.contribution, { day: 6, cents: 150000 }, rngFor('aporte_reserva', year, month));
        reserveBalance += yieldCents + (contributes ? 150000 : 0);
      } else {
        reserveBalance += expectedYield + 150000;
      }

      const ctxBase = { y: year, m: month, rel };
      for (const item of PLAN) {
        addExpected(budget, item, item.expected({ ...ctxBase }));
        if (isFutureMonth) continue;
        const rng = rngFor(item.key, year, month);
        for (const occurrence of item.schedule({ ...ctxBase, rng })) {
          pushTransaction(item, occurrence, rng);
        }
      }

      for (const entry of budget.entries()) {
        budgets.push({
          id: `bgt_${entry.scope}_${entry.user_id ?? 'casal'}_${entry.category_id}_${year}${pad2(month)}`,
          workspace_id: WORKSPACE_ID,
          scope: entry.scope,
          user_id: entry.user_id,
          category_id: entry.category_id,
          year,
          month,
          amount_cents: roundToStep(entry.cents, 100),
        });
      }
    }
  });

  transactions.sort((a, b) => (a.occurred_on === b.occurred_on ? a.id.localeCompare(b.id) : a.occurred_on < b.occurred_on ? -1 : 1));

  return {
    today,
    years,
    workspace: WORKSPACE,
    users: USERS,
    memberships: MEMBERSHIPS,
    accounts: ACCOUNTS,
    categories: CATEGORIES,
    transactions,
    budgets,
    attachments: attachmentsById,
  };
}

function addExpected(budget, item, cents) {
  if (!cents) return;
  if (item.visibility === 'shared') {
    budget.add('couple', null, item.category, cents);
    for (const share of splitByRule(cents, item.rule, COUPLE_MEMBER_IDS)) {
      budget.add('individual', share.user_id, item.category, share.cents);
    }
  } else {
    budget.add('individual', item.owner, item.category, cents);
  }
}

function buildTransaction({ item, occurrence, rng, year, month, sequence, nowIso, attachmentsById }) {
  const day = Math.min(occurrence.day, daysInMonth(year, month));
  const id = `tx_${year}${pad2(month)}_${String(sequence).padStart(4, '0')}`;
  const occurredOn = toISODate(year, month, day);
  const accountId = occurrence.account ?? (item.accounts ? weightedPick(rng, item.accounts) : item.account);
  const account = ACCOUNTS_BY_ID.get(accountId);
  const paidBy = account.visibility === 'private' ? account.owner_id : null;
  const shared = item.visibility === 'shared';

  const creator = shared ? (paidBy ?? item.owner ?? pick(rng, COUPLE_MEMBER_IDS)) : item.owner;
  const lateEntryDays = rng() < 0.2 ? randInt(rng, 1, 2) : 0;
  let createdAt = isoTimestamp(year, month, day + lateEntryDays, randInt(rng, 7, 20), randInt(rng, 0, 59));
  if (createdAt > nowIso) createdAt = nowIso;

  const dueDate = account.kind === 'credit_card' ? cardDueDate(year, month) : occurredOn;
  const settledOn = dueDate <= nowIso.slice(0, 10) ? dueDate : null;

  let attachment = null;
  if (item.attachment && rng() < item.attachment.chance) {
    const attachmentId = `att_${id.slice(3)}`;
    attachment = {
      id: attachmentId,
      transaction_id: id,
      storage_key: `workspaces/${WORKSPACE_ID}/receipts/${year}/${pad2(month)}/${attachmentId}.webp`,
      mime_type: 'image/webp',
      size_bytes: randInt(rng, 42_000, 310_000),
      sample: item.attachment.sample,
      uploaded_by: creator,
      created_at: createdAt,
    };
    attachmentsById.set(attachmentId, attachment);
  }

  const description = occurrence.description ?? item.description;
  const history = [{ action: 'create', actor_id: creator, at: createdAt, changes: [] }];
  let updatedBy = creator;
  let updatedAt = createdAt;
  let version = 1;

  if (rng() < (shared ? 0.12 : 0.04)) {
    const editor = shared ? otherMember(creator) : creator;
    const editedAt = minIso(addHours(createdAt, randInt(rng, 3, 52)), nowIso);
    if (editedAt > createdAt) {
      const kindOfChange = pick(rng, ['amount', 'description', 'amount']);
      let changes;
      if (kindOfChange === 'amount') {
        const delta = randInt(rng, 150, 3200) * (rng() < 0.5 ? -1 : 1);
        const previous = Math.max(100, occurrence.cents + delta);
        changes = [{ field: 'amount_cents', from: previous, to: occurrence.cents }];
      } else {
        changes = [{ field: 'description', from: 'Lançamento sem descrição', to: description }];
      }
      history.push({ action: 'update', actor_id: editor, at: editedAt, changes });
      updatedBy = editor;
      updatedAt = editedAt;
      version = 2;
    }
  }

  return {
    id,
    workspace_id: WORKSPACE_ID,
    kind: item.kind,
    category_id: item.category,
    description,
    occurred_on: occurredOn,
    settled_on: settledOn,
    amount_cents: occurrence.cents,
    currency: 'BRL',
    visibility: item.visibility,
    owner_id: shared ? creator : item.owner,
    split_rule: shared ? item.rule : null,
    paid_by: paidBy,
    account_id: accountId,
    attachment_id: attachment ? attachment.id : null,
    created_by: creator,
    created_at: createdAt,
    updated_by: updatedBy,
    updated_at: updatedAt,
    version,
    history,
    deleted_at: null,
  };
}
