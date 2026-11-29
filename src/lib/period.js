/**
 * Período (mês de competência) e dia de virada do mês.
 *  - periodOf('2026-11-28', 25) → '2026-12' (a partir do dia 25, já é o mês seguinte)
 *  - periodOf('2026-11-24', 25) → '2026-11'
 *  - dia 1 = mês do calendário.
 */

import { first } from './db.js';
import { invalid } from './http.js';
import { monthRange } from './validate.js';

const pad = (n) => String(n).padStart(2, '0');

export function shiftPeriod(period, k) {
  const [year, month] = period.split('-').map(Number);
  const index = month - 1 + k;
  return `${year + Math.floor(index / 12)}-${pad(((index % 12) + 12) % 12 + 1)}`;
}

export function periodOf(isoDate, cycleDay = 1) {
  const month = isoDate.slice(0, 7);
  return cycleDay > 1 && Number(isoDate.slice(8, 10)) >= cycleDay ? shiftPeriod(month, 1) : month;
}

/** Valida 'YYYY-MM' (opcional: undefined/null → null). */
export function cleanPeriod(value, field = 'period') {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) throw invalid('Mês inválido.', { [field]: 'Use AAAA-MM' });
  monthRange(value);
  return value;
}

export function cleanCycleDay(value) {
  if (!Number.isInteger(value) || value < 1 || value > 28) {
    throw invalid('Escolha um dia de 1 a 28.', { cycle_day: 'Dia inválido' });
  }
  return value;
}

/** Dia de virada que vale para um item: do casal (se for do casal) ou de quem lançou. */
export async function cycleDayFor(env, ownerId, partnershipId) {
  const row = partnershipId
    ? await first(env.DB, 'SELECT cycle_day FROM partnerships WHERE id = ?', partnershipId)
    : await first(env.DB, 'SELECT cycle_day FROM users WHERE id = ?', ownerId);
  return row?.cycle_day ?? 1;
}

/** Período escolhido pela pessoa ou, se não veio, o calculado pela data. */
export async function resolvePeriod(env, { explicit, date, ownerId, partnershipId }) {
  return cleanPeriod(explicit) ?? periodOf(date, await cycleDayFor(env, ownerId, partnershipId));
}
