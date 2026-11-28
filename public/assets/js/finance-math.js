/**
 * Financinhas — finance-math.js
 * ---------------------------------------------------------------------------
 * Aritmética monetária exata em CENTAVOS INTEIROS.
 *
 * Regras:
 *  - Todo valor monetário é um inteiro seguro (Number.isSafeInteger) em centavos:
 *    R$ 4.370,47  ->  437047
 *  - Nenhuma operação financeira usa ponto flutuante. Multiplicações por taxas e
 *    divisões usam BigInt com regra de arredondamento explícita.
 *  - Percentuais são inteiros em basis points (1 bp = 0,01%; 10000 bps = 100%).
 *  - A formatação para exibição converte centavos em string decimal exata e só
 *    então chama Intl.NumberFormat — o número nunca passa por um float.
 *
 * Módulo isomórfico: sem DOM. Roda no navegador, no Node (testes) e no
 * Cloudflare Workers (a API pode reutilizar exatamente estas regras).
 */

export const LOCALE = 'pt-BR';
export const CURRENCY = 'BRL';
export const BPS_SCALE = 10_000;

/** Modos de arredondamento suportados nas divisões. */
export const Rounding = Object.freeze({
  /** Meio para o par (NBR 5891 / bancário): 2,5 -> 2 ; 3,5 -> 4 */
  HALF_EVEN: 'half-even',
  /** Meio para longe do zero (comercial): 2,5 -> 3 ; -2,5 -> -3 */
  HALF_UP: 'half-up',
  /** Trunca em direção ao zero. */
  DOWN: 'down',
});

export class MoneyError extends Error {
  /**
   * @param {string} message mensagem legível (pt-BR)
   * @param {string} code    código estável para tratamento programático
   */
  constructor(message, code) {
    super(message);
    this.name = 'MoneyError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------------ */
/* Validação e operações básicas                                             */
/* ------------------------------------------------------------------------ */

/** @returns {boolean} true quando o valor é um inteiro seguro (centavos válidos). */
export function isCents(value) {
  return Number.isSafeInteger(value);
}

/** Garante que o valor é um inteiro seguro em centavos; lança MoneyError caso contrário. */
export function assertCents(value, label = 'valor') {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(
      `${label} precisa ser um inteiro em centavos (recebido: ${String(value)}).`,
      'NOT_INTEGER_CENTS',
    );
  }
  return value;
}

function checked(result, operation) {
  if (!Number.isSafeInteger(result)) {
    throw new MoneyError(`Resultado fora da faixa segura em ${operation}.`, 'OVERFLOW');
  }
  return result === 0 ? 0 : result; // normaliza -0
}

export function addCents(a, b) {
  assertCents(a, 'parcela A');
  assertCents(b, 'parcela B');
  return checked(a + b, 'soma');
}

export function subtractCents(a, b) {
  assertCents(a, 'minuendo');
  assertCents(b, 'subtraendo');
  return checked(a - b, 'subtração');
}

export function negateCents(a) {
  assertCents(a);
  return a === 0 ? 0 : -a;
}

export function absCents(a) {
  assertCents(a);
  return Math.abs(a);
}

/**
 * Soma uma coleção de centavos (ou de objetos, via seletor) com checagem de estouro
 * a cada passo.
 * @template T
 * @param {Iterable<T>} values
 * @param {(item: T) => number} [selector]
 */
export function sumCents(values, selector) {
  let total = 0;
  for (const item of values) {
    const value = selector ? selector(item) : item;
    assertCents(value, 'parcela');
    total = checked(total + value, 'somatório');
  }
  return total;
}

/* ------------------------------------------------------------------------ */
/* Divisão inteira com arredondamento explícito (BigInt)                     */
/* ------------------------------------------------------------------------ */

/**
 * Divide dois BigInt arredondando conforme o modo informado.
 * @param {bigint} numerator
 * @param {bigint} denominator
 * @param {string} mode valor de Rounding
 * @returns {bigint}
 */
export function divRound(numerator, denominator, mode = Rounding.HALF_EVEN) {
  if (denominator === 0n) throw new MoneyError('Divisão por zero.', 'DIVISION_BY_ZERO');
  let n = numerator;
  let d = denominator;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const quotient = n / d; // BigInt trunca em direção ao zero
  const remainder = n % d; // mesmo sinal de n
  if (remainder === 0n || mode === Rounding.DOWN) return quotient;

  const twiceAbsRemainder = (remainder < 0n ? -remainder : remainder) * 2n;
  const awayFromZero = n < 0n ? quotient - 1n : quotient + 1n;

  if (twiceAbsRemainder > d) return awayFromZero;
  if (twiceAbsRemainder < d) return quotient;
  // Empate exato (,5)
  if (mode === Rounding.HALF_UP) return awayFromZero;
  return quotient % 2n === 0n ? quotient : awayFromZero; // HALF_EVEN
}

function toSafeNumber(big, operation) {
  if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new MoneyError(`Resultado fora da faixa segura em ${operation}.`, 'OVERFLOW');
  }
  const value = Number(big);
  return value === 0 ? 0 : value;
}

/**
 * Aplica uma taxa em basis points a um valor em centavos.
 * Ex.: reajuste de 6% -> multiplyByBps(720000, 10600) === 763200
 */
export function multiplyByBps(cents, bps, mode = Rounding.HALF_EVEN) {
  assertCents(cents);
  assertCents(bps, 'taxa (bps)');
  return toSafeNumber(divRound(BigInt(cents) * BigInt(bps), BigInt(BPS_SCALE), mode), 'aplicação de taxa');
}

/**
 * Razão numerator/denominator em basis points (ex.: análise vertical).
 * @returns {number | null} null quando o denominador é zero (indefinido).
 */
export function ratioBps(numerator, denominator, mode = Rounding.HALF_UP) {
  assertCents(numerator, 'numerador');
  assertCents(denominator, 'denominador');
  if (denominator === 0) return null;
  return toSafeNumber(divRound(BigInt(numerator) * BigInt(BPS_SCALE), BigInt(denominator), mode), 'razão');
}

/**
 * Variação percentual de `actual` em relação a `reference`, em bps, usando |reference|
 * como base — para valores com sinal em que "maior é melhor" (receitas positivas,
 * despesas negativas) o sinal do resultado indica favorabilidade.
 * @returns {number | null} null quando a referência é zero.
 */
export function variationBps(actual, reference, mode = Rounding.HALF_UP) {
  assertCents(actual, 'realizado');
  assertCents(reference, 'referência');
  if (reference === 0) return null;
  const diff = BigInt(actual) - BigInt(reference);
  const base = BigInt(Math.abs(reference));
  return toSafeNumber(divRound(diff * BigInt(BPS_SCALE), base, mode), 'variação');
}

/** Arredonda centavos para o múltiplo de `step` mais próximo (ex.: step 1000 = R$ 10). */
export function roundToStep(cents, step, mode = Rounding.HALF_UP) {
  assertCents(cents);
  if (!Number.isSafeInteger(step) || step <= 0) {
    throw new MoneyError('O passo de arredondamento precisa ser um inteiro positivo.', 'INVALID_STEP');
  }
  return toSafeNumber(divRound(BigInt(cents), BigInt(step), mode) * BigInt(step), 'arredondamento');
}

/* ------------------------------------------------------------------------ */
/* Rateio exato (método do maior resto / Hamilton)                           */
/* ------------------------------------------------------------------------ */

/**
 * Distribui `total` centavos em partes proporcionais a `weights` (inteiros >= 0).
 * A soma das partes é SEMPRE igual ao total — nenhum centavo some ou aparece.
 * Desempate determinístico: em restos iguais, o menor índice recebe o centavo.
 *
 * allocateCents(10001, [1, 1])        -> [5001, 5000]
 * allocateCents(100000, [6000, 4000]) -> [60000, 40000]
 * allocateCents(-10, [1, 1, 1])       -> [-4, -3, -3]
 */
export function allocateCents(total, weights) {
  assertCents(total, 'total');
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new MoneyError('Informe ao menos um peso para o rateio.', 'INVALID_WEIGHTS');
  }
  let weightSum = 0n;
  const bigWeights = weights.map((weight) => {
    if (!Number.isSafeInteger(weight) || weight < 0) {
      throw new MoneyError('Pesos do rateio precisam ser inteiros não negativos.', 'INVALID_WEIGHTS');
    }
    weightSum += BigInt(weight);
    return BigInt(weight);
  });
  if (weightSum === 0n) {
    throw new MoneyError('A soma dos pesos do rateio não pode ser zero.', 'INVALID_WEIGHTS');
  }

  const sign = total < 0 ? -1n : 1n;
  const absTotal = BigInt(Math.abs(total));
  const parts = bigWeights.map((weight) => (absTotal * weight) / weightSum);
  const remainders = bigWeights.map((weight, index) => ({ index, rest: (absTotal * weight) % weightSum }));

  let leftover = absTotal - parts.reduce((acc, part) => acc + part, 0n);
  remainders.sort((a, b) => {
    if (a.rest === b.rest) return a.index - b.index;
    return a.rest > b.rest ? -1 : 1;
  });
  for (let k = 0; leftover > 0n; k += 1, leftover -= 1n) {
    parts[remainders[k].index] += 1n;
  }
  return parts.map((part) => toSafeNumber(part * sign, 'rateio'));
}

/**
 * Regras de divisão de um lançamento compartilhado:
 *  { type: 'equal' }                                         partes iguais (50/50)
 *  { type: 'income_ratio', weights_bps: { usr_a: 6000, ... } } proporcional à renda
 *  { type: 'custom', weights_bps: { usr_a: 7000, ... } }       percentuais livres
 *  { type: 'owner', user_id: 'usr_a' }                       100% de um membro
 *
 * @param {number} total centavos
 * @param {{type: string, weights_bps?: Record<string, number>, user_id?: string}} rule
 * @param {string[]} memberIds membros do espaço compartilhado
 * @returns {{user_id: string, cents: number, bps: number}[]} ordenado por user_id
 */
export function splitByRule(total, rule, memberIds) {
  assertCents(total, 'total');
  const members = [...new Set(memberIds)].sort();
  if (members.length === 0) throw new MoneyError('O espaço não tem membros para dividir.', 'INVALID_SPLIT');

  let weights;
  switch (rule?.type) {
    case 'equal':
      weights = members.map(() => 1);
      break;
    case 'income_ratio':
    case 'custom': {
      const map = rule.weights_bps ?? {};
      weights = members.map((id) => map[id] ?? 0);
      if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) {
        throw new MoneyError('Percentuais da divisão inválidos.', 'INVALID_SPLIT');
      }
      if (weights.reduce((acc, w) => acc + w, 0) !== BPS_SCALE) {
        throw new MoneyError('Os percentuais da divisão precisam somar 100%.', 'INVALID_SPLIT');
      }
      break;
    }
    case 'owner':
      if (!members.includes(rule.user_id)) {
        throw new MoneyError('O responsável pelo lançamento não é membro do espaço.', 'INVALID_SPLIT');
      }
      weights = members.map((id) => (id === rule.user_id ? 1 : 0));
      break;
    default:
      throw new MoneyError(`Regra de divisão desconhecida: ${String(rule?.type)}.`, 'INVALID_SPLIT');
  }

  const parts = allocateCents(total, weights);
  const weightSum = weights.reduce((acc, w) => acc + w, 0);
  const shares = allocateCents(BPS_SCALE, weights); // percentuais exatos que somam 100%
  return members.map((user_id, i) => ({
    user_id,
    cents: parts[i],
    bps: weightSum === 0 ? 0 : shares[i],
  }));
}

/* ------------------------------------------------------------------------ */
/* Conversão de texto (entrada do usuário) para centavos                     */
/* ------------------------------------------------------------------------ */

const SPACES = /[\s  ]/g;
const MAX_INTEGER_DIGITS = 13; // até R$ 9.999.999.999.999,99 (cabe com folga no inteiro seguro)

/**
 * Converte texto no padrão brasileiro para centavos inteiros, sem passar por float.
 * Aceita: "1.234,56" · "1234,56" · "R$ 1.234,5" · "-12,30" · "(12,30)" · "12.5" · "1.234"
 * Rejeita: mais de 2 casas decimais, agrupamento inválido, texto não numérico.
 * @param {string} input
 * @returns {number} centavos
 */
export function parseBRLToCents(input) {
  if (typeof input !== 'string') {
    throw new MoneyError('Informe o valor como texto (ex.: 1.234,56).', 'INVALID_INPUT');
  }
  let text = input.replace(SPACES, '');
  let negative = false;

  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  const takeSign = () => {
    if (text.startsWith('-') || text.startsWith('−')) {
      negative = !negative;
      text = text.slice(1);
    }
  };
  takeSign();
  if (/^R\$/i.test(text)) text = text.slice(2);
  takeSign();

  if (text === '') throw new MoneyError('Informe um valor.', 'EMPTY');

  let integerPart;
  let fractionPart = '';

  if (text.includes(',')) {
    const pieces = text.split(',');
    if (pieces.length !== 2) throw new MoneyError('Use apenas uma vírgula decimal.', 'INVALID_FORMAT');
    [integerPart, fractionPart] = pieces;
    if (integerPart.includes('.')) {
      if (!/^\d{1,3}(\.\d{3})+$/.test(integerPart)) {
        throw new MoneyError('Separador de milhar inválido (use 1.234,56).', 'INVALID_FORMAT');
      }
      integerPart = integerPart.replace(/\./g, '');
    }
  } else if (text.includes('.')) {
    const pieces = text.split('.');
    if (pieces.length === 2 && pieces[1].length > 0 && pieces[1].length <= 2) {
      [integerPart, fractionPart] = pieces; // "12.5" digitado em teclado numérico
    } else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
      integerPart = text.replace(/\./g, ''); // "1.234" = mil duzentos e trinta e quatro
    } else {
      throw new MoneyError('Formato de valor inválido (use 1.234,56).', 'INVALID_FORMAT');
    }
  } else {
    integerPart = text;
  }

  if (integerPart === '') integerPart = '0'; // ",50"
  if (!/^\d+$/.test(integerPart) || !/^\d*$/.test(fractionPart)) {
    throw new MoneyError('O valor deve conter apenas números (ex.: 1.234,56).', 'INVALID_FORMAT');
  }
  if (fractionPart.length > 2) {
    throw new MoneyError('Use no máximo 2 casas decimais.', 'TOO_MANY_DECIMALS');
  }
  const significant = integerPart.replace(/^0+/, '');
  if (significant.length > MAX_INTEGER_DIGITS) {
    throw new MoneyError('Valor acima do limite permitido.', 'OUT_OF_RANGE');
  }

  const cents = Number(significant || '0') * 100 + Number(fractionPart.padEnd(2, '0'));
  if (cents === 0) return 0;
  return negative ? -cents : cents;
}

/** Versão sem exceção: { ok: true, cents } | { ok: false, error } */
export function tryParseBRLToCents(input) {
  try {
    return { ok: true, cents: parseBRLToCents(input) };
  } catch (error) {
    if (error instanceof MoneyError) return { ok: false, error };
    throw error;
  }
}

/* ------------------------------------------------------------------------ */
/* Formatação (somente camada de exibição)                                   */
/* ------------------------------------------------------------------------ */

/** 437047 -> "4370.47" ; -5 -> "-0.05" (string decimal exata, sem float) */
export function centsToDecimalString(cents) {
  assertCents(cents);
  const digits = String(Math.abs(cents)).padStart(3, '0');
  const sign = cents < 0 ? '-' : '';
  return `${sign}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** -183 -> "-0.0183" (fração decimal exata de um valor em bps) */
export function bpsToDecimalString(bps) {
  assertCents(bps, 'bps');
  const digits = String(Math.abs(bps)).padStart(5, '0');
  const sign = bps < 0 ? '-' : '';
  return `${sign}${digits.slice(0, -4)}.${digits.slice(-4)}`;
}

const formatterCache = new Map();

function getFormatter(options) {
  const key = JSON.stringify(options);
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(LOCALE, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

/**
 * Formata centavos em BRL: 437047 -> "R$ 4.370,47".
 * Intl.NumberFormat recebe uma string decimal exata (sem conversão para float).
 * @param {number} cents
 * @param {{signDisplay?: 'auto'|'always'|'exceptZero'|'never', compact?: boolean, hideCents?: boolean}} [options]
 */
export function formatBRL(cents, { signDisplay = 'auto', compact = false, hideCents = false } = {}) {
  const fractionDigits = compact ? { minimumFractionDigits: 0, maximumFractionDigits: 1 }
    : hideCents ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
      : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  const formatter = getFormatter({
    style: 'currency',
    currency: CURRENCY,
    signDisplay,
    notation: compact ? 'compact' : 'standard',
    ...fractionDigits,
  });
  return formatter.format(centsToDecimalString(cents));
}

/**
 * Formata basis points como percentual: -183 -> "-1,8%".
 * @param {number | null} bps
 * @param {{fractionDigits?: number, signDisplay?: 'auto'|'always'|'exceptZero'|'never'}} [options]
 */
export function formatBps(bps, { fractionDigits = 1, signDisplay = 'auto' } = {}) {
  if (bps === null || bps === undefined) return '—';
  const formatter = getFormatter({
    style: 'percent',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    signDisplay,
  });
  return formatter.format(bpsToDecimalString(bps));
}

/** Centavos como número decimal pt-BR sem símbolo: 284000 -> "2.840,00" (campos de formulário). */
export function formatDecimal(cents) {
  return getFormatter({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(centsToDecimalString(cents));
}

/** Formata um número inteiro qualquer (ex.: contagens) no padrão pt-BR. */
export function formatInteger(value) {
  if (!Number.isSafeInteger(value)) throw new MoneyError('Inteiro inválido.', 'NOT_INTEGER');
  return getFormatter({ maximumFractionDigits: 0 }).format(value);
}
