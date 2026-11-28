/**
 * Contrato e regras de autorização da API, exercitados no servidor simulado.
 * Os mesmos cenários devem virar testes do Worker real (docs/api-contract.md).
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetMockDatabase, handleMockRequest, setDemoPersona, MockHttpError } from '../public/assets/js/mock/mock-server.js';

const WS = 'ws_casal_demo';
const call = async (method, path, { query, body, headers } = {}) => (await handleMockRequest({ method, path, query, body, headers })).data;

async function session(userId) {
  setDemoPersona(userId);
  return call('GET', '/session');
}

async function expectHttpError(promise, status, code) {
  await assert.rejects(promise, (error) => error instanceof MockHttpError && error.status === status && (!code || error.code === code));
}

beforeEach(() => {
  resetMockDatabase({ today: '2026-11-28', now: '2026-11-28T15:00:00.000Z' });
});

test('leitor (viewer) não tem escopo individual', async () => {
  await session('usr_ana');
  await expectHttpError(call('GET', `/workspaces/${WS}/transactions`, { query: { scope: 'individual' } }), 403, 'FORBIDDEN_SCOPE');
  const couple = await call('GET', `/workspaces/${WS}/transactions`, { query: { scope: 'couple', from: '2026-11-01', to: '2026-11-30' } });
  assert.ok(couple.data.length > 0);
  assert.equal(couple.meta.own_private_excluded, 0);
});

test('lançamento privado de outra pessoa responde 404 (anti-IDOR)', async () => {
  await session('usr_lucas');
  const own = await call('GET', `/workspaces/${WS}/transactions`, { query: { scope: 'individual', from: '2026-11-01', to: '2026-11-30' } });
  const privateTx = own.data.find((tx) => tx.visibility === 'private');
  assert.ok(privateTx);
  await session('usr_marina');
  await expectHttpError(call('GET', `/transactions/${privateTx.id}`), 404, 'NOT_FOUND');
});

test('workspace alheio também responde 404', async () => {
  await session('usr_lucas');
  await expectHttpError(call('GET', '/workspaces/ws_de_outra_pessoa/transactions', { query: { scope: 'couple' } }), 404);
});

test('conta privada do parceiro chega mascarada no modo casal', async () => {
  await session('usr_lucas');
  const couple = await call('GET', `/workspaces/${WS}/transactions`, { query: { scope: 'couple', from: '2026-01-01', to: '2026-12-31' } });
  const fromPartner = couple.data.find((tx) => tx.account.masked);
  assert.ok(fromPartner, 'esperava ao menos um compartilhado pago com conta pessoal da Marina');
  assert.equal(fromPartner.account.id, null);
  assert.match(fromPartner.account.name, /^Conta pessoal de /);
});

test('comprovante: URL pré-assinada curta e somente para quem pode ver', async () => {
  await session('usr_lucas');
  const own = await call('GET', `/workspaces/${WS}/transactions`, { query: { scope: 'individual', from: '2026-01-01', to: '2026-12-31' } });
  const sharedWithReceipt = own.data.find((tx) => tx.visibility === 'shared' && tx.attachment);
  const signed = await call('GET', `/attachments/${sharedWithReceipt.attachment.id}/url`);
  assert.equal(signed.expires_in, 300);
  assert.match(signed.url, /X-Amz-Signature=[0-9a-f]{64}/);
  assert.ok(!('url' in sharedWithReceipt.attachment), 'listagem não pode trazer URL do arquivo');

  const marina = await session('usr_marina');
  const marinaTx = await call('GET', `/workspaces/${WS}/transactions`, { query: { scope: 'individual', from: '2026-01-01', to: '2026-12-31' } });
  const marinaPrivateReceipt = marinaTx.data.find((tx) => tx.visibility === 'private' && tx.attachment);
  assert.ok(marina.user.id === 'usr_marina' && marinaPrivateReceipt);
  await session('usr_lucas');
  await expectHttpError(call('GET', `/attachments/${marinaPrivateReceipt.attachment.id}/url`), 404);
});

test('criação exige CSRF e Idempotency-Key; repetição não duplica', async () => {
  const { csrf_token: csrf } = await session('usr_lucas');
  const body = {
    kind: 'expense',
    category_id: 'cat_mercado',
    description: 'Compra de teste',
    amount_cents: 12345,
    occurred_on: '2026-11-28',
    account_id: 'acc_cartao',
    visibility: 'shared',
    split_rule: { type: 'equal' },
  };
  const path = `/workspaces/${WS}/transactions`;
  await expectHttpError(call('POST', path, { body, headers: { 'Idempotency-Key': 'b7c5f8a0-1234-4abc-9def-000000000001' } }), 403, 'CSRF_INVALID');
  await expectHttpError(call('POST', path, { body, headers: { 'X-CSRF-Token': csrf } }), 400, 'IDEMPOTENCY_KEY_REQUIRED');

  const headers = { 'X-CSRF-Token': csrf, 'Idempotency-Key': 'b7c5f8a0-1234-4abc-9def-000000000002' };
  const first = await call('POST', path, { body, headers });
  const second = await call('POST', path, { body, headers });
  assert.equal(first.transaction.id, second.transaction.id);
  assert.equal(second.idempotent_replay, true);

  const list = await call('GET', path, { query: { scope: 'couple', from: '2026-11-28', to: '2026-11-28' } });
  assert.equal(list.data.filter((tx) => tx.description === 'Compra de teste').length, 1);

  await expectHttpError(call('POST', path, { body: { ...body, amount_cents: 999 }, headers }), 422, 'IDEMPOTENCY_KEY_REUSED');
});

test('validação do servidor: centavos inteiros, conta própria e divisão válida', async () => {
  const { csrf_token: csrf } = await session('usr_lucas');
  const headers = { 'X-CSRF-Token': csrf, 'Idempotency-Key': 'c7c5f8a0-1234-4abc-9def-000000000003' };
  const path = `/workspaces/${WS}/transactions`;
  const base = {
    kind: 'expense', category_id: 'cat_mercado', description: 'X', occurred_on: '2026-11-28', visibility: 'shared', split_rule: { type: 'equal' },
  };
  await assert.rejects(
    call('POST', path, { body: { ...base, amount_cents: 10.5, account_id: 'acc_marina_cc' }, headers }),
    (error) => error.status === 422 && Boolean(error.details.fields.amount_cents) && Boolean(error.details.fields.account_id),
  );
  await assert.rejects(
    call('POST', path, { body: { ...base, amount_cents: 100, account_id: 'acc_cartao', split_rule: { type: 'custom', weights_bps: { usr_lucas: 9000 } } }, headers }),
    (error) => error.status === 422 && Boolean(error.details.fields.split_rule),
  );
});

test('leitor não cria lançamentos', async () => {
  const { csrf_token: csrf } = await session('usr_ana');
  await expectHttpError(call('POST', `/workspaces/${WS}/transactions`, {
    body: {},
    headers: { 'X-CSRF-Token': csrf, 'Idempotency-Key': 'd7c5f8a0-1234-4abc-9def-000000000004' },
  }), 403, 'FORBIDDEN');
});
