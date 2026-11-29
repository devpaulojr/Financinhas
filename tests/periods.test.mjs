/**
 * Período (mês em que conta) e dia de virada: o seu, o da esposa e o do casal.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, createAdmin, api, fakeKey, uuid } from './helpers/harness.mjs';
import { derivePasswordKey } from '../public/assets/js/password-key.js';
import { periodOf, shiftPeriod } from '../src/lib/period.js';

let env;
let admin;
let marina;

beforeEach(async () => {
  env = createEnv();
  const { email, password } = await createAdmin(env);
  admin = (await api(env, 'POST', '/auth/login', { body: { email, key: await derivePasswordKey(email, password) } })).cookie;
  const invite = await api(env, 'POST', '/admin/invites', { cookie: admin, body: { name: 'Marina', email: 'marina@example.com' } });
  const res = await api(env, 'POST', '/auth/code', { body: { email: 'marina@example.com', code: invite.data.code, key: fakeKey('marina@example.com') } });
  marina = { cookie: res.cookie, id: invite.data.user.id };
  await api(env, 'POST', '/partnership/request', { cookie: admin, body: { partnerId: marina.id } });
  await api(env, 'POST', '/partnership/accept', { cookie: marina.cookie, body: {} });
});

const entry = (cookie, overrides) => api(env, 'POST', '/entries', {
  cookie,
  body: { id: uuid(), kind: 'income', amount_cents: 1000000, category_id: 'cat_salario', occurred_on: '2026-11-28', description: '', ...overrides },
});
const summary = (cookie, scope, month) => api(env, 'GET', `/summary?scope=${scope}&month=${month}`, { cookie }).then((r) => r.data);

describe('período e dia de virada', () => {
  test('cálculo do período pela data e pelo dia de virada', () => {
    assert.equal(periodOf('2026-11-28', 25), '2026-12');
    assert.equal(periodOf('2026-11-24', 25), '2026-11');
    assert.equal(periodOf('2026-12-26', 25), '2027-01');
    assert.equal(periodOf('2026-11-28', 1), '2026-11');
    assert.equal(shiftPeriod('2026-12', 1), '2027-01');
  });

  test('salário de 28/11 com virada no dia 25 conta em dezembro, não em novembro', async () => {
    assert.equal((await api(env, 'PATCH', '/me/cycle', { cookie: admin, body: { cycle_day: 25 } })).status, 200);
    const created = await entry(admin, { description: 'Salário' });
    assert.equal(created.data.entry.period, '2026-12');
    assert.equal(created.data.entry.occurred_on, '2026-11-28', 'a data real do pagamento é mantida');
    assert.equal((await summary(admin, 'me', '2026-12')).income_cents, 1000000);
    assert.equal((await summary(admin, 'me', '2026-11')).income_cents, 0);
    const me = await api(env, 'GET', '/me', { cookie: admin });
    assert.equal(me.data.user.cycle_day, 25);
  });

  test('cada pessoa tem o seu dia; o "Nós dois" tem o dia do casal', async () => {
    await api(env, 'PATCH', '/me/cycle', { cookie: admin, body: { cycle_day: 25 } });
    await api(env, 'PATCH', '/me/cycle', { cookie: marina.cookie, body: { cycle_day: 5 } });
    const couple = await api(env, 'POST', '/partnership/cycle', { cookie: marina.cookie, body: { cycle_day: 10 } });
    assert.equal(couple.data.partnership.cycle_day, 10);

    assert.equal((await entry(admin, {})).data.entry.period, '2026-12', 'meu: virada dia 25');
    assert.equal((await entry(marina.cookie, {})).data.entry.period, '2026-12', 'dela: dia 28 ≥ 5 → dezembro');
    assert.equal((await entry(marina.cookie, { occurred_on: '2026-11-03' })).data.entry.period, '2026-11', 'dela: dia 3 < 5 → novembro');
    assert.equal((await entry(admin, { shared: true, occurred_on: '2026-11-08' })).data.entry.period, '2026-11', 'casal: dia 8 < 10 → novembro');
    assert.equal((await entry(admin, { shared: true, occurred_on: '2026-11-12' })).data.entry.period, '2026-12', 'casal: dia 12 ≥ 10 → dezembro');
  });

  test('dá para escolher o mês na hora de lançar', async () => {
    const created = await entry(admin, { occurred_on: '2026-11-10', period: '2027-01' });
    assert.equal(created.data.entry.period, '2027-01');
    assert.equal((await summary(admin, 'me', '2027-01')).income_cents, 1000000);
    assert.equal((await entry(admin, { period: '2026-13' })).status, 422);
  });

  test('aporte em novembro descontado da entrada de dezembro', async () => {
    await entry(admin, { occurred_on: '2026-11-28', period: '2026-12' });
    const box = await api(env, 'POST', '/investments', { cookie: admin, body: { id: uuid(), name: 'Reserva', kind: 'reserva' } });
    const move = await api(env, 'POST', `/investments/${box.data.investment.id}/moves`, {
      cookie: admin, body: { id: uuid(), type: 'aporte', amount_cents: 300000, occurred_on: '2026-11-29', period: '2026-12' },
    });
    assert.equal(move.status, 201);
    const dec = await summary(admin, 'me', '2026-12');
    assert.equal(dec.invested_cents, 300000);
    assert.equal(dec.leftover_cents, 700000);
    assert.equal((await summary(admin, 'me', '2026-11')).invested_cents, 0);
    const boxes = await api(env, 'GET', '/investments?scope=me&month=2026-12', { cookie: admin });
    assert.equal(boxes.data.totals.month_contributed_cents, 300000);
  });

  test('parcelamento: 1ª parcela no período escolhido e as seguintes nos meses depois', async () => {
    const id = uuid();
    await api(env, 'POST', '/plans', { cookie: admin, body: { id, category_id: 'cat_saude', installments: 2, total_cents: 40000, first_on: '2026-11-28', first_period: '2026-12' } });
    const detail = await api(env, 'GET', `/plans/${id}`, { cookie: admin });
    assert.deepEqual(detail.data.entries.map((e) => e.period), ['2026-12', '2027-01']);
  });

  test('mudar o dia de virada não mexe no que já foi lançado', async () => {
    await api(env, 'PATCH', '/me/cycle', { cookie: admin, body: { cycle_day: 25 } });
    const before = await entry(admin, {});
    await api(env, 'PATCH', '/me/cycle', { cookie: admin, body: { cycle_day: 1 } });
    const list = await api(env, 'GET', '/entries?scope=me&month=2026-12', { cookie: admin });
    assert.equal(list.data.entries[0].id, before.data.entry.id);
    assert.equal((await entry(admin, {})).data.entry.period, '2026-11', 'o novo dia vale para os próximos');
  });

  test('dia de virada precisa ser de 1 a 28', async () => {
    assert.equal((await api(env, 'PATCH', '/me/cycle', { cookie: admin, body: { cycle_day: 29 } })).status, 422);
    assert.equal((await api(env, 'POST', '/partnership/cycle', { cookie: admin, body: { cycle_day: 0 } })).status, 422);
  });
});
