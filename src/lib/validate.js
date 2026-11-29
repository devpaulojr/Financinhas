/**
 * Validação de entrada. Tudo que vem do cliente é tratado como não confiável.
 */

import { invalid } from './http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^(\d{4})-(\d{2})$/;
const EMAIL = /^[^\s@<>"'`;,]+@[^\s@<>"'`;,]+\.[^\s@<>"'`;,]{2,}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u2028\u2029]/g;
export const MAX_CENTS = 100_000_000_000; // R$ 1 bilhão

export function isUuid(value) {
  return typeof value === 'string' && UUID.test(value.toLowerCase());
}

export function isIsoDate(value) {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function monthRange(month) {
  const match = MONTH.exec(String(month ?? ''));
  if (!match) throw invalid('Mês inválido (use AAAA-MM).', { month: 'Formato AAAA-MM' });
  const year = Number(match[1]);
  const m = Number(match[2]);
  if (year < 2000 || year > 2100 || m < 1 || m > 12) throw invalid('Mês inválido.', { month: 'Fora do intervalo' });
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return { from: `${match[1]}-${match[2]}-01`, to: `${match[1]}-${match[2]}-${String(last).padStart(2, '0')}`, year, month: m };
}

/** Lista dos últimos `count` meses terminando em `month` ('YYYY-MM'). */
export function previousMonths(month, count) {
  const { year, month: m } = monthRange(month);
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const date = new Date(Date.UTC(year, m - 1 - i, 1));
    out.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

export function cleanText(value, { max, required = false, field }) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw invalid('Texto inválido.', { [field]: 'Texto inválido' });
  const text = value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  if (required && text.length === 0) throw invalid('Preencha os campos obrigatórios.', { [field]: 'Obrigatório' });
  if (text.length > max) throw invalid(`Use no máximo ${max} caracteres.`, { [field]: `Máximo ${max} caracteres` });
  return text;
}

export function cleanEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length < 3 || email.length > 254 || !EMAIL.test(email)) {
    throw invalid('Informe um e-mail válido.', { email: 'E-mail inválido' });
  }
  return email;
}

export function cents(value, field = 'amount_cents') {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_CENTS) {
    throw invalid('Valor inválido: use um número maior que zero.', { [field]: 'Valor inválido' });
  }
  return value;
}

export function optionalCents(value, field) {
  if (value === null || value === undefined || value === '') return null;
  return cents(value, field);
}

export function date(value, field = 'occurred_on') {
  if (!isIsoDate(value)) throw invalid('Data inválida.', { [field]: 'Data inválida' });
  return value;
}

export function uuid(value, field = 'id') {
  if (!isUuid(value)) throw invalid('Identificador inválido.', { [field]: 'Identificador inválido' });
  return value.toLowerCase();
}

export function oneOf(value, allowed, field) {
  if (!allowed.includes(value)) throw invalid('Opção inválida.', { [field]: 'Opção inválida' });
  return value;
}

export function clientKey(value, field = 'key') {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw invalid('Credencial em formato inválido.', { [field]: 'Formato inválido' });
  }
  return value;
}
