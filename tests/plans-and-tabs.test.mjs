/**
 * Abas independentes ("Meu" × "Nós dois") e parcelamentos.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, createAdmin, api, fakeKey, uuid } from './helpers/harness.mjs';
import { derivePasswordKey } from '../public/assets/js/password-key.js';
import { todayBR, addMonthsClamped, splitCents } from '../src/routes/plans.js';

let env;
let admin;
let marina;

async function login() {
  const { email, password } = await createAdmin(env);
  const res = await api(env, 'POST', '/auth/login', { body: { email, key: await derivePasswordKey(email, password) } });
  return res.cookie;
}

async function member(name, email) {
  const invite = await api(env, 'POST', '/admin/invites', { cookie: admin, body: { name, email } });
  const res = await api(env, 'POST', '/auth/code', { body: { email, code: invite.data.code, key: fakeKey(email) } });
  return { cookie: res.cookie, id: invite.data.user.id };
}

async function share(fromCookie, toId, toCookie) {
  await api(env, 'POST', '/partnership/request', { cookie: fromCookie, body: { partnerId: toId } });
  await api(env, 'POST', '/partnership/accept', { cookie: toCookie, body: {} });
}

const entry = (cookie, overrides) => api(env, 'POST', '/entries', {
  cookie,
  body: { id: uuid(), kind: 'expense', amount_cents: 1000, category_id: 'cat_mercado', occurred_on: todayBR(), description: '', ...overrides },
});
const month = () => todayBR().slice(0, 7);
const summary = (cookie, scope, m = month()) => api(env, 'GET', `/summary?scope=${scope}&month=${m}`, { cookie }).then((r) => r.data);
const list = (cookie, scope, m = month()) => api(env, 'GET', `/entries?scope=${scope}&month=${m}`, { cookie }).then((r) => r.data.entries);

beforeEach(async () => {
  env = createEnv();
  admin = await login();
  marina = await member('Marina', 'marina@example.com');
  await share(admin, marina.id, marina.cookie);
});

describe('abas independentes: "Meu" não soma nada de "Nós dois"', () => {
  test('lançamento do casal aparece só em "Nós dois"; privado só em "Meu"', async () => {
    await entry(admin, { amount_cents: 10000, description: 'Privado do admin' });
    await entry(admin, { amount_cents: 50000, description: 'Aluguel', shared: true });
    await entry(marina.cookie, { amount_cents: 7000, description: 'Mercado', shared: true });

    const mine = await summary(admin, 'me');
    assert.equal(mine.expense_cents, 10000, 'o "Meu" não inclui o que é do casal');
    assert.deepEqual((await list(admin, 'me')).map((e) => e.description), ['Privado do admin']);

    const couple = await summary(admin, 'couple');
    assert.equal(couple.expense_cents, 57000, 'o "Nós dois" soma só os itens do casal');
    assert.ok((await list(admin, 'couple')).every((e) => e.shared));
  });

  test('caixinhas e investido do mês também ficam separados por aba', async () => {
    const own = await api(env, 'POST', '/investments', { cookie: admin, body: { id: uuid(), name: 'Minha', kind: 'reserva' } });
    const ours = await api(env, 'POST', '/investments', { cookie: admin, body: { id: uuid(), name: 'Viagem', kind: 'objetivo', shared: true } });
    const move = (id, amount) => api(env, 'POST', `/investments/${id}/moves`, { cookie: admin, body: { id: uuid(), type: 'aporte', amount_cents: amount, occurred_on: todayBR() } });
    await move(own.data.investment.id, 1000);
    await move(ours.data.investment.id, 5000);
    assert.equal((await summary(admin, 'me')).invested_cents, 1000);
    assert.equal((await summary(admin, 'couple')).invested_cents, 5000);
    const meBoxes = await api(env, 'GET', `/investments?scope=me&month=${month()}`, { cookie: admin });
    assert.deepEqual(meBoxes.data.investments.map((i) => i.name), ['Minha']);
  });

  test('ao parar de compartilhar, os itens do casal voltam para o "Meu" de quem lançou', async () => {
    await entry(admin, { amount_cents: 50000, description: 'Aluguel', shared: true });
    await api(env, 'POST', '/partnership/end', { cookie: marina.cookie, body: {} });
    const back = await list(admin, 'me');
    assert.equal(back[0].description, 'Aluguel');
    assert.equal(back[0].shared, false);
    assert.equal((await list(marina.cookie, 'me')).length, 0, 'a parceira não vê mais');
  });
});

describe('parcelamentos', () => {
  test('total dividido em centavos exatos e datas no mesmo dia do mês', () => {
    assert.deepEqual(splitCents(40000, 3), [13334, 13333, 13333]);
    assert.equal(addMonthsClamped('2026-01-31', 1), '2026-02-28');
    assert.equal(addMonthsClamped('2027-12-15', 2), '2028-02-15');
  });

  test('R$ 400 em 2x: cada mês recebe a sua parcela, sem lançar de novo', async () => {
    const id = uuid();
    const res = await api(env, 'POST', '/plans', { cookie: admin, body: { id, category_id: 'cat_saude', description: 'Cabelo', installments: 2, total_cents: 40000, first_on: todayBR() } });
    assert.equal(res.status, 201);
    assert.equal(res.data.plan.installment_cents, 20000);
    const now = await list(admin, 'me');
    assert.equal(now[0].amount_cents, 20000);
    assert.deepEqual(now[0].plan, { id, number: 1, of: 2 });
    const next = addMonthsClamped(todayBR(), 1).slice(0, 7);
    assert.equal((await summary(admin, 'me', next)).expense_cents, 20000, 'a 2ª parcela já está no mês seguinte');
    assert.equal((await summary(admin, 'me')).expense_cents, 20000, 'no mês atual entra só a 1ª parcela');
  });

  test('moto em 48x pelo valor da parcela; lista de parcelamentos mostra o que falta', async () => {
    const id = uuid();
    await api(env, 'POST', '/plans', { cookie: admin, body: { id, category_id: 'cat_transporte', description: 'Moto', installments: 48, installment_cents: 65000, first_on: todayBR() } });
    const plans = await api(env, 'GET', '/plans?scope=me', { cookie: admin });
    const [plan] = plans.data.plans;
    assert.equal(plan.total_cents, 65000 * 48);
    assert.equal(plan.current_no, 1, 'no mês da 1ª parcela, mostra 1/48');
    assert.equal(plan.done_count, 1);
    assert.equal(plan.remaining_count, 47);
    assert.equal(plan.remaining_cents, 65000 * 47);
    assert.equal(plans.data.totals.month_cents, 65000);
    // Mês seguinte: 2/48, sem fazer nada.
    const next = addMonthsClamped(todayBR(), 1).slice(0, 7);
    const later = (await api(env, 'GET', `/plans?scope=me&month=${next}`, { cookie: admin })).data.plans[0];
    assert.equal(later.current_no, 2);
    assert.equal(later.remaining_count, 46);
    const last = addMonthsClamped(todayBR(), 47).slice(0, 7);
    assert.equal((await summary(admin, 'me', last)).expense_cents, 65000);
    assert.equal((await summary(admin, 'me', addMonthsClamped(todayBR(), 48).slice(0, 7))).expense_cents, 0, 'acaba na 48ª');
  });

  test('antecipar as últimas parcelas com desconto e cancelar as futuras', async () => {
    const id = uuid();
    await api(env, 'POST', '/plans', { cookie: admin, body: { id, category_id: 'cat_transporte', description: 'Moto', installments: 10, installment_cents: 10000, first_on: todayBR() } });
    const anticipated = await api(env, 'POST', `/plans/${id}/anticipate`, { cookie: admin, body: { id: uuid(), count: 3, paid_cents: 27000 } });
    assert.equal(anticipated.status, 200, JSON.stringify(anticipated.data));
    assert.equal(anticipated.data.discount_cents, 3000);
    assert.equal((await summary(admin, 'me')).expense_cents, 10000 + 27000, 'antecipação entra no mês de hoje');
    const tenth = addMonthsClamped(todayBR(), 9).slice(0, 7);
    assert.equal((await summary(admin, 'me', tenth)).expense_cents, 0, 'as últimas parcelas saíram');
    let detail = await api(env, 'GET', `/plans/${id}`, { cookie: admin });
    assert.equal(detail.data.plan.remaining_count, 6);
    assert.equal((await api(env, 'POST', `/plans/${id}/anticipate`, { cookie: admin, body: { id: uuid(), count: 2, paid_cents: 999999 } })).status, 422, 'não paga mais que a soma');

    assert.equal((await api(env, 'DELETE', `/plans/${id}?mode=future`, { cookie: admin })).status, 200);
    detail = await api(env, 'GET', `/plans/${id}`, { cookie: admin });
    assert.equal(detail.data.plan.remaining_count, 0);
    const now = (await api(env, 'GET', '/plans?scope=me', { cookie: admin })).data.plans;
    assert.equal(now.length, 1, 'neste mês ainda aparece: é a última parcela');
    assert.equal(now[0].remaining_count, 0);
    const next = addMonthsClamped(todayBR(), 1).slice(0, 7);
    assert.equal((await api(env, 'GET', `/plans?scope=me&month=${next}`, { cookie: admin })).data.plans.length, 0, 'no mês seguinte já não aparece');
  });

  test('parcelamento do casal: aparece nos dois; membro não antecipa o do outro; privado não vaza', async () => {
    const shared = uuid();
    await api(env, 'POST', '/plans', { cookie: admin, body: { id: shared, category_id: 'cat_compras', description: 'Geladeira', installments: 5, total_cents: 300000, first_on: todayBR(), shared: true } });
    assert.equal((await summary(marina.cookie, 'couple')).expense_cents, 60000);
    assert.equal((await summary(admin, 'me')).expense_cents, 0, 'não aparece no "Meu"');
    assert.equal((await api(env, 'POST', `/plans/${shared}/anticipate`, { cookie: marina.cookie, body: { id: uuid(), count: 1 } })).status, 403);
    assert.equal((await api(env, 'DELETE', `/plans/${shared}?mode=all`, { cookie: marina.cookie })).status, 403);

    const own = uuid();
    await api(env, 'POST', '/plans', { cookie: marina.cookie, body: { id: own, category_id: 'cat_presentes', description: 'Surpresa', installments: 3, total_cents: 30000, first_on: todayBR() } });
    assert.equal((await api(env, 'GET', `/plans/${own}`, { cookie: admin })).status, 404, 'admin não vê parcelamento privado dela');
    assert.equal((await api(env, 'POST', `/plans/${own}/anticipate`, { cookie: marina.cookie, body: { id: uuid(), count: 2 } })).status, 200, 'ela antecipa o próprio');
  });

  test('reenviar o mesmo parcelamento não duplica; quantidade inválida é recusada', async () => {
    const body = { id: uuid(), category_id: 'cat_lazer', installments: 3, total_cents: 9000, first_on: todayBR() };
    assert.equal((await api(env, 'POST', '/plans', { cookie: admin, body })).status, 201);
    assert.equal((await api(env, 'POST', '/plans', { cookie: admin, body })).status, 200);
    const all = await api(env, 'GET', `/plans/${body.id}`, { cookie: admin });
    assert.equal(all.data.entries.length, 3);
    assert.equal((await api(env, 'POST', '/plans', { cookie: admin, body: { ...body, id: uuid(), installments: 1 } })).status, 422);
    assert.equal((await api(env, 'POST', '/plans', { cookie: admin, body: { ...body, id: uuid(), installments: 121 } })).status, 422);
  });

  test('o que vale é o mês: geladeira de 4x com 1ª parcela em dezembro mostra 1/4 em dezembro', async () => {
    const id = uuid();
    await api(env, 'POST', '/plans', { cookie: admin, body: { id, category_id: 'cat_compras', description: 'Geladeira', installments: 4, total_cents: 30900, first_on: '2026-12-01', first_period: '2026-12' } });
    const nov = (await api(env, 'GET', '/plans?scope=me&month=2026-11', { cookie: admin })).data.plans[0];
    assert.equal(nov.current_no, null, 'em novembro ainda não começou');
    assert.equal(nov.first_period, '2026-12');
    const dec = (await api(env, 'GET', '/plans?scope=me&month=2026-12', { cookie: admin })).data.plans[0];
    assert.equal(dec.current_no, 1);
    assert.equal(dec.done_count, 1);
    assert.equal(dec.month_cents, 7725);
    assert.equal(dec.remaining_count, 3);
    assert.equal(dec.last_period, '2027-03');
    const list = await api(env, 'GET', '/entries?scope=me&month=2026-12', { cookie: admin });
    assert.deepEqual(list.data.entries[0].plan, { id, number: 1, of: 4 }, 'lista e cartão mostram o mesmo 1/4');
    const mar = (await api(env, 'GET', '/plans?scope=me&month=2027-03', { cookie: admin })).data.plans[0];
    assert.equal(mar.current_no, 4);
    assert.equal((await api(env, 'GET', '/plans?scope=me&month=2027-04', { cookie: admin })).data.plans.length, 0);
  });

  test('antecipar a partir do mês na tela: saem as parcelas depois dele', async () => {
    const id = uuid();
    await api(env, 'POST', '/plans', { cookie: admin, body: { id, category_id: 'cat_compras', installments: 4, installment_cents: 10000, first_on: '2026-12-01', first_period: '2026-12' } });
    const res = await api(env, 'POST', `/plans/${id}/anticipate`, { cookie: admin, body: { id: uuid(), count: 3, paid_cents: 28000, occurred_on: '2026-12-10', period: '2026-12' } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal((await summary(admin, 'me', '2026-12')).expense_cents, 10000 + 28000);
    assert.equal((await summary(admin, 'me', '2027-01')).expense_cents, 0);
  });
});
