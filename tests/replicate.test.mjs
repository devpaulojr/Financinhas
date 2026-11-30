/**
 * Replicar do "Meu" para o "Nós dois": lançamentos, parcelamentos inteiros e
 * movimentos de caixinha, no mês escolhido, sem duplicar e sem vazar nada.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, createAdmin, api, fakeKey, uuid } from './helpers/harness.mjs';
import { derivePasswordKey } from '../public/assets/js/password-key.js';

let env;
let admin;
let marina;

async function member(name, email) {
  const invite = await api(env, 'POST', '/admin/invites', { cookie: admin, body: { name, email } });
  const res = await api(env, 'POST', '/auth/code', { body: { email, code: invite.data.code, key: fakeKey(email) } });
  return { cookie: res.cookie, id: invite.data.user.id };
}

beforeEach(async () => {
  env = createEnv();
  const { email, password } = await createAdmin(env);
  admin = (await api(env, 'POST', '/auth/login', { body: { email, key: await derivePasswordKey(email, password) } })).cookie;
  marina = await member('Marina', 'marina@example.com');
  await api(env, 'POST', '/partnership/request', { cookie: admin, body: { partnerId: marina.id } });
  await api(env, 'POST', '/partnership/accept', { cookie: marina.cookie, body: {} });
});

const entry = async (cookie, overrides) => (await api(env, 'POST', '/entries', {
  cookie,
  body: { id: uuid(), kind: 'expense', amount_cents: 20000, category_id: 'cat_mercado', occurred_on: '2026-12-05', period: '2026-12', description: '', ...overrides },
})).data.entry;
const summary = (cookie, scope, month) => api(env, 'GET', `/summary?scope=${scope}&month=${month}`, { cookie }).then((r) => r.data);

async function boxWithMoves(cookie, moves) {
  const box = (await api(env, 'POST', '/investments', { cookie, body: { id: uuid(), name: 'Reserva', kind: 'reserva', goal_cents: 1000000 } })).data.investment;
  const ids = [];
  for (const [type, amount] of moves) {
    const id = uuid();
    const res = await api(env, 'POST', `/investments/${box.id}/moves`, { cookie, body: { id, type, amount_cents: amount, occurred_on: '2026-12-06', period: '2026-12' } });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    ids.push(id);
  }
  return { box, ids };
}

describe('replicar do "Meu" para o "Nós dois"', () => {
  test('copia entradas, saídas, o parcelamento inteiro e os movimentos da caixinha; o "Meu" não muda', async () => {
    const salary = await entry(admin, { kind: 'income', category_id: 'cat_salario', amount_cents: 1000000, description: 'Salário' });
    const market = await entry(admin, { description: 'Mercado' });
    const planId = uuid();
    await api(env, 'POST', '/plans', { cookie: admin, body: { id: planId, category_id: 'cat_compras', description: 'Geladeira', installments: 4, total_cents: 30900, first_on: '2026-12-01', first_period: '2026-12' } });
    const { ids: moveIds } = await boxWithMoves(admin, [['aporte', 30000], ['resgate', 5000]]);

    const candidates = (await api(env, 'GET', '/replicate?month=2026-12', { cookie: admin })).data;
    assert.equal(candidates.entries.length, 3);
    assert.equal(candidates.moves.length, 2);
    const installment = candidates.entries.find((e) => e.plan);
    assert.ok(candidates.entries.every((e) => !e.replicated));

    const meBefore = await summary(admin, 'me', '2026-12');
    const res = await api(env, 'POST', '/replicate', {
      cookie: admin,
      body: { from_period: '2026-12', period: '2026-12', entries: [salary.id, market.id, installment.id], moves: moveIds },
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data.created, { plans: 1, installments: 4, entries: 2, boxes: 1, moves: 2 });

    const couple = await summary(marina.cookie, 'couple', '2026-12');
    assert.equal(couple.income_cents, 1000000);
    assert.equal(couple.expense_cents, 20000 + 7725);
    assert.equal(couple.invested_cents, 25000);
    assert.deepEqual(await summary(admin, 'me', '2026-12'), meBefore, 'o "Meu" continua igual');

    const couplePlans = (await api(env, 'GET', '/plans?scope=couple&month=2027-01', { cookie: marina.cookie })).data.plans;
    assert.equal(couplePlans[0].current_no, 2, 'o parcelamento copiado também mostra 2/4 em janeiro');
    const boxes = (await api(env, 'GET', '/investments?scope=couple&month=2026-12', { cookie: marina.cookie })).data;
    assert.equal(boxes.investments[0].name, 'Reserva');
    assert.equal(boxes.investments[0].balance_cents, 25000);

    const mine = (await api(env, 'GET', '/entries?scope=me&month=2026-12', { cookie: admin })).data.entries;
    assert.ok(mine.every((e) => e.replicated), 'o "Meu" mostra o que já foi replicado');
  });

  test('replicar de novo não duplica; depois de remover a cópia, dá para replicar outra vez', async () => {
    const market = await entry(admin, { description: 'Mercado' });
    const body = { from_period: '2026-12', period: '2026-12', entries: [market.id] };
    assert.equal((await api(env, 'POST', '/replicate', { cookie: admin, body })).data.created.entries, 1);
    assert.equal((await api(env, 'POST', '/replicate', { cookie: admin, body })).data.created.entries, 0);
    const [copy] = (await api(env, 'GET', '/entries?scope=couple&month=2026-12', { cookie: admin })).data.entries;
    assert.equal(copy.copy, true);
    await api(env, 'DELETE', `/entries/${copy.id}`, { cookie: admin });
    assert.equal((await api(env, 'POST', '/replicate', { cookie: admin, body })).data.created.entries, 1);
  });

  test('escolhendo outro mês de destino: dezembro do "Meu" vai para janeiro do "Nós dois"', async () => {
    const market = await entry(admin, { description: 'Mercado' });
    await api(env, 'POST', '/replicate', { cookie: admin, body: { from_period: '2026-12', period: '2027-01', entries: [market.id] } });
    assert.equal((await summary(admin, 'couple', '2027-01')).expense_cents, 20000);
    assert.equal((await summary(admin, 'couple', '2026-12')).expense_cents, 0);
  });

  test('resgate sem o aporte na caixinha do casal é ignorado (saldo não fica negativo)', async () => {
    const { ids } = await boxWithMoves(admin, [['aporte', 30000], ['resgate', 5000]]);
    const res = await api(env, 'POST', '/replicate', { cookie: admin, body: { from_period: '2026-12', period: '2026-12', moves: [ids[1]] } });
    assert.equal(res.data.created.moves, 0);
    assert.equal(res.data.skipped.length, 1);
  });

  test('ninguém replica o que é de outra pessoa; sem compartilhamento não há replicar', async () => {
    const secret = await entry(admin, { description: 'Presente surpresa' });
    const res = await api(env, 'POST', '/replicate', { cookie: marina.cookie, body: { from_period: '2026-12', period: '2026-12', entries: [secret.id] } });
    assert.equal(res.data.created.entries, 0, 'ids de outra pessoa são ignorados');
    assert.equal((await summary(marina.cookie, 'couple', '2026-12')).expense_cents, 0);
    const candidates = (await api(env, 'GET', '/replicate?month=2026-12', { cookie: marina.cookie })).data;
    assert.equal(candidates.entries.length, 0, 'a lista dela não mostra nada do admin');

    await api(env, 'POST', '/partnership/end', { cookie: admin, body: {} });
    assert.equal((await api(env, 'GET', '/replicate?month=2026-12', { cookie: admin })).status, 409);
    assert.equal((await api(env, 'POST', '/replicate', { cookie: admin, body: { from_period: '2026-12', period: '2026-12', entries: [secret.id] } })).status, 409);
  });

  test('ao encerrar o compartilhamento, as cópias não voltam para o "Meu" (sem contar em dobro)', async () => {
    const market = await entry(admin, { description: 'Mercado' });
    const { ids } = await boxWithMoves(admin, [['aporte', 30000]]);
    await api(env, 'POST', '/replicate', { cookie: admin, body: { from_period: '2026-12', period: '2026-12', entries: [market.id], moves: ids } });
    const before = await summary(admin, 'me', '2026-12');
    await api(env, 'POST', '/partnership/end', { cookie: marina.cookie, body: {} });
    const after = await summary(admin, 'me', '2026-12');
    assert.equal(after.expense_cents, before.expense_cents);
    assert.equal(after.invested_cents, before.invested_cents);
    const boxes = (await api(env, 'GET', '/investments?scope=me&month=2026-12', { cookie: admin })).data.investments;
    assert.equal(boxes.length, 1, 'a caixinha espelho do casal não aparece no "Meu"');
  });
});
