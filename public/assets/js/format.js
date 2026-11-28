/**
 * Financinhas — format.js
 * Formatação de datas e rótulos de período (camada de exibição).
 * Datas de competência trafegam como string 'YYYY-MM-DD' (sem fuso), evitando
 * divergência entre usuários em horários distintos; carimbos de auditoria
 * trafegam em ISO-8601 UTC e são exibidos no fuso de São Paulo.
 */

export const TIME_ZONE = 'America/Sao_Paulo';

export const MONTHS_SHORT = Object.freeze(['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']);
export const MONTHS_LONG = Object.freeze([
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
]);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Valida 'YYYY-MM-DD' de calendário real (inclui anos bissextos). */
export function isValidISODate(value) {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** '2026-11-05' -> { year: 2026, month: 11, day: 5 } */
export function parseISODate(value) {
  const match = ISO_DATE.exec(value);
  if (!match) throw new TypeError(`Data inválida: ${String(value)}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

export function toISODate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** '2026-11-05' -> '05/11/2026' (sem passar por Date: não há fuso envolvido) */
export function formatDate(isoDate) {
  if (!isValidISODate(isoDate)) return '—';
  const { year, month, day } = parseISODate(isoDate);
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
}

/** '2026-11-05' -> '05 nov' */
export function formatDayMonth(isoDate) {
  if (!isValidISODate(isoDate)) return '—';
  const { month, day } = parseISODate(isoDate);
  return `${String(day).padStart(2, '0')} ${MONTHS_SHORT[month - 1].toLowerCase()}`;
}

const dateTimeFormatter = new Intl.DateTimeFormat('pt-BR', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** ISO UTC -> '12/05/2026 14:32' no fuso de São Paulo */
export function formatDateTime(isoTimestamp) {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return dateTimeFormatter.format(date);
}

/** (2026, 11) -> 'Nov/26' */
export function monthLabel(year, month) {
  return `${MONTHS_SHORT[month - 1]}/${String(year).slice(-2)}`;
}

/** (2026, 11) -> 'Novembro de 2026' */
export function monthLongLabel(year, month) {
  return `${MONTHS_LONG[month - 1]} de ${year}`;
}

/** Data de hoje no fuso de São Paulo, como 'YYYY-MM-DD'. */
export function todayISO(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** 299 -> '4:59' (contagem regressiva de links temporários) */
export function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** 248913 -> '243 KB' */
export function formatBytes(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
}
