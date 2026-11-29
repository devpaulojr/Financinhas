/**
 * Testes de integração da API real (Worker) com banco SQLite idêntico ao D1.
 * Cobrem autenticação, privacidade, consentimento do casal e permissões.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, createAdmin, api, fakeKey, uuid, thisMonth, today, BASE } from './helpers/harness.mjs';
import { derivePasswordKey } from '../public/assets/js/password-key.js';

let env;
let adminCookie;

async function loginAdmin() {
  const { email, password } = await createAdmin(env);
  const key = await derivePasswordKey(email, password);
  const res = await api(env, 'POST', '/auth/login', { body: { email, key } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.cookie;
}

/** Convida e ativa um membro; devolve o cookie de sessão dele. */
async function addMember(name, email) {
  const invite = await api(env, 'POST', '/admin/invites', { cookie: adminCookie, body: { name, email } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const res = await api(env, 'POST', '/auth/code', { body: { email, code: invite.data.code, key: fakeKey(email) } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return { cookie: res.cookie, id: invite.data.user.id };
}

async function addEntry(cookie, overrides = {}) {
  const body = {
    id: uuid(), kind: 'expense', amount_cents: 12345, category_id: 'cat_mercado',
    occurred_on: today(), description: 'Teste', shared: false, ...overrides,
  };
  return api(env, 'POST', '/entries', { cookie, body });
}

async function share(fromCookie, toId, toCookie) {
  const req = await api(env, 'POST', '/partnership/request', { cookie: fromCookie, body: { partnerId: toId } });
  assert.equal(req.status, 200, JSON.stringify(req.data));
  const acc = await api(env, 'POST', '/partnership/accept', { cookie: toCookie, body: {} });
  assert.equal(acc.status, 200, JSON.stringify(acc.data));
}

beforeEach(async () => {
  env = createEnv();
  adminCookie = await loginAdmin();
});

describe('autenticação e sessão', () => {
  test('cookie de sessão é HttpOnly, Secure, SameSite=Strict e __Host-', async () => {
    const { email, password } = { email: 'admin@example.com', password: 'senha-forte-123' };
    const res = await api(env, 'POST', '/auth/login', { body: { email, key: await derivePasswordKey(email, password) } });
    assert.match(res.setCookie, /^__Host-fx_sess=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Secure; Max-Age=\d+$/);
    // o token não é guardado em claro
    const stored = env.DB.raw.prepare('SELECT id FROM sessions').all().map((r) => r.id);
    assert.ok(!stored.includes(res.cookie.split('=')[1]));
  });

  test('senha errada recebe mensagem genérica e bloqueia após 5 tentativas', async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await api(env, 'POST', '/auth/login', { body: { email: 'admin@example.com', key: fakeKey(`errada${i}`) } });
      assert.equal(res.status, 401);
      assert.equal(res.data.error.message, 'E-mail ou senha incorretos.');
    }
    const blocked = await api(env, 'POST', '/auth/login', { body: { email: 'admin@example.com', key: fakeKey('qualquer') } });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('Retry-After')) > 0);
  });

  test('e-mail inexistente responde igual a senha errada (sem revelar contas)', async () => {
    const res = await api(env, 'POST', '/auth/login', { body: { email: 'ninguem@example.com', key: fakeKey('x') } });
    assert.equal(res.status, 401);
    assert.equal(res.data.error.message, 'E-mail ou senha incorretos.');
  });

  test('sem sessão, toda rota de dados responde 401', async () => {
    for (const path of ['/me', `/entries?month=${thisMonth()}`, `/summary?month=${thisMonth()}`, '/investments', '/admin/users']) {
      assert.equal((await api(env, 'GET', path)).status, 401, path);
    }
  });

  test('requisição de outro site é recusada (CSRF)', async () => {
    const res = await addEntry(adminCookie);
    assert.equal(res.status, 201);
    const evil = await api(env, 'POST', '/entries', {
      cookie: adminCookie, origin: 'https://site-malicioso.example', site: 'cross-site',
      body: { id: uuid(), kind: 'expense', amount_cents: 100, category_id: 'cat_mercado', occurred_on: today() },
    });
    assert.equal(evil.status, 403);
  });

  test('corpo precisa ser JSON', async () => {
    const res = await api(env, 'POST', '/entries', { cookie: adminCookie, body: 'kind=expense', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(res.status, 415);
  });

  test('logout invalida a sessão no servidor', async () => {
    await api(env, 'POST', '/auth/logout', { cookie: adminCookie, body: {} });
    assert.equal((await api(env, 'GET', '/me', { cookie: adminCookie })).status, 401);
  });

  test('convite: código de uso único, ligado ao e-mail', async () => {
    const invite = await api(env, 'POST', '/admin/invites', { cookie: adminCookie, body: { name: 'Marina', email: 'marina@example.com' } });
    assert.match(invite.data.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{2}$/);
    const wrongEmail = await api(env, 'POST', '/auth/code', { body: { email: 'outra@example.com', code: invite.data.code, key: fakeKey('m') } });
    assert.equal(wrongEmail.status, 400);
    const ok = await api(env, 'POST', '/auth/code', { body: { email: 'marina@example.com', code: invite.data.code, key: fakeKey('m') } });
    assert.equal(ok.status, 200);
    const reuse = await api(env, 'POST', '/auth/code', { body: { email: 'marina@example.com', code: invite.data.code, key: fakeKey('n') } });
    assert.equal(reuse.status, 400);
    // A senha (chave) definida no convite funciona no login.
    const login = await api(env, 'POST', '/auth/login', { body: { email: 'marina@example.com', key: fakeKey('m') } });
    assert.equal(login.status, 200);
  });

  test('trocar senha exige a senha atual e derruba outros aparelhos', async () => {
    const member = await addMember('Marina', 'marina@example.com');
    const other = await api(env, 'POST', '/auth/login', { body: { email: 'marina@example.com', key: fakeKey('marina@example.com') } });
    const wrong = await api(env, 'POST', '/me/password', { cookie: member.cookie, body: { currentKey: fakeKey('errada'), newKey: fakeKey('nova') } });
    assert.equal(wrong.status, 422);
    const ok = await api(env, 'POST', '/me/password', { cookie: member.cookie, body: { currentKey: fakeKey('marina@example.com'), newKey: fakeKey('nova') } });
    assert.equal(ok.status, 200);
    assert.equal((await api(env, 'GET', '/me', { cookie: member.cookie })).status, 200);
    assert.equal((await api(env, 'GET', '/me', { cookie: other.cookie })).status, 401);
  });

  test('acesso desativado perde a sessão na hora', async () => {
    const member = await addMember('Marina', 'marina@example.com');
    const res = await api(env, 'POST', `/admin/users/${member.id}/status`, { cookie: adminCookie, body: { status: 'disabled' } });
    assert.equal(res.status, 200);
    assert.equal((await api(env, 'GET', '/me', { cookie: member.cookie })).status, 401);
  });
});

describe('privacidade: cada pessoa vê só o que é seu', () => {
  test('espaço novo começa vazio', async () => {
    const entries = await api(env, 'GET', `/entries?scope=me&month=${thisMonth()}`, { cookie: adminCookie });
    assert.deepEqual(entries.data.entries, []);
    const summary = await api(env, 'GET', `/summary?scope=me&month=${thisMonth()}`, { cookie: adminCookie });
    assert.equal(summary.data.income_cents, 0);
    assert.equal(summary.data.expense_cents, 0);
  });

  test('o administrador NÃO vê lançamentos privados da esposa (e vice-versa)', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    const mine = await addEntry(marina.cookie, { description: 'Presente surpresa', amount_cents: 50000 });
    await addEntry(adminCookie, { description: 'Lançamento do admin' });

    const adminView = await api(env, 'GET', `/entries?scope=me&month=${thisMonth()}`, { cookie: adminCookie });
    assert.ok(adminView.data.entries.every((e) => e.description !== 'Presente surpresa'));
    const marinaView = await api(env, 'GET', `/entries?scope=me&month=${thisMonth()}`, { cookie: marina.cookie });
    assert.deepEqual(marinaView.data.entries.map((e) => e.description), ['Presente surpresa']);

    // Nem por ID direto (anti-IDOR): 404, sem revelar que existe.
    const remove = await api(env, 'DELETE', `/entries/${mine.data.entry.id}`, { cookie: adminCookie });
    assert.equal(remove.status, 404);
    const edit = await api(env, 'PATCH', `/entries/${mine.data.entry.id}`, { cookie: adminCookie, body: { amount_cents: 1 } });
    assert.equal(edit.status, 404);
  });

  test('sem compartilhamento ativo não existe visão do casal', async () => {
    const res = await api(env, 'GET', `/entries?scope=couple&month=${thisMonth()}`, { cookie: adminCookie });
    assert.equal(res.status, 409);
    const shared = await addEntry(adminCookie, { shared: true });
    assert.equal(shared.status, 409);
  });
});

describe('compartilhamento do casal com consentimento', () => {
  test('só vale depois que os dois confirmam; privados continuam privados', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    const request = await api(env, 'POST', '/partnership/request', { cookie: adminCookie, body: { partnerId: marina.id } });
    assert.equal(request.data.partnership.status, 'pending');
    // Pendente: ainda não há visão do casal.
    assert.equal((await api(env, 'GET', `/entries?scope=couple&month=${thisMonth()}`, { cookie: marina.cookie })).status, 409);
    // Quem convidou não pode aceitar por conta própria.
    assert.equal((await api(env, 'POST', '/partnership/accept', { cookie: adminCookie, body: {} })).status, 403);
    assert.equal((await api(env, 'POST', '/partnership/accept', { cookie: marina.cookie, body: {} })).status, 200);

    await addEntry(adminCookie, { description: 'Aluguel', shared: true, category_id: 'cat_moradia', amount_cents: 280000 });
    await addEntry(marina.cookie, { description: 'Mercado do casal', shared: true, amount_cents: 45678 });
    await addEntry(marina.cookie, { description: 'Privado da Marina', shared: false });

    const coupleForAdmin = await api(env, 'GET', `/entries?scope=couple&month=${thisMonth()}`, { cookie: adminCookie });
    assert.deepEqual(coupleForAdmin.data.entries.map((e) => e.description).sort(), ['Aluguel', 'Mercado do casal']);
    const summary = await api(env, 'GET', `/summary?scope=couple&month=${thisMonth()}`, { cookie: marina.cookie });
    assert.equal(summary.data.expense_cents, 280000 + 45678);
  });

  test('ao encerrar, os itens do casal somem para o parceiro; ao reativar, voltam', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    await share(adminCookie, marina.id, marina.cookie);
    const entry = await addEntry(marina.cookie, { description: 'Feira', shared: true });
    assert.equal((await api(env, 'POST', '/partnership/end', { cookie: marina.cookie, body: {} })).status, 200);

    assert.equal((await api(env, 'GET', `/entries?scope=couple&month=${thisMonth()}`, { cookie: adminCookie })).status, 409);
    assert.equal((await api(env, 'DELETE', `/entries/${entry.data.entry.id}`, { cookie: adminCookie })).status, 404);
    // A dona continua vendo no próprio espaço.
    const own = await api(env, 'GET', `/entries?scope=me&month=${thisMonth()}`, { cookie: marina.cookie });
    assert.equal(own.data.entries.length, 1);

    await share(adminCookie, marina.id, marina.cookie);
    const back = await api(env, 'GET', `/entries?scope=couple&month=${thisMonth()}`, { cookie: adminCookie });
    assert.deepEqual(back.data.entries.map((e) => e.description), ['Feira']);
  });

  test('um terceiro nunca vê os itens do casal', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    const terceiro = await addMember('Outra Pessoa', 'outra@example.com');
    await share(adminCookie, marina.id, marina.cookie);
    const entry = await addEntry(marina.cookie, { shared: true, description: 'Do casal' });
    assert.equal((await api(env, 'GET', `/entries?scope=couple&month=${thisMonth()}`, { cookie: terceiro.cookie })).status, 409);
    assert.equal((await api(env, 'DELETE', `/entries/${entry.data.entry.id}`, { cookie: terceiro.cookie })).status, 404);
    // E ninguém pode pedir compartilhamento com quem já compartilha.
    const req = await api(env, 'POST', '/partnership/request', { cookie: terceiro.cookie, body: { partnerId: marina.id } });
    assert.equal(req.status, 409);
  });
});

describe('permissões: membro só insere e remove; administrador tem mais acesso', () => {
  test('membro não edita; administrador edita os itens do casal', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    await share(adminCookie, marina.id, marina.cookie);
    const entry = await addEntry(marina.cookie, { shared: true, amount_cents: 1000 });
    assert.equal(entry.data.entry.can_edit, false);
    const memberEdit = await api(env, 'PATCH', `/entries/${entry.data.entry.id}`, { cookie: marina.cookie, body: { amount_cents: 2000 } });
    assert.equal(memberEdit.status, 403);
    const adminEdit = await api(env, 'PATCH', `/entries/${entry.data.entry.id}`, { cookie: adminCookie, body: { amount_cents: 2000 } });
    assert.equal(adminEdit.status, 200);
    assert.equal(adminEdit.data.entry.amount_cents, 2000);
  });

  test('membro remove só o que é dele; administrador remove itens do casal', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    await share(adminCookie, marina.id, marina.cookie);
    const fromAdmin = await addEntry(adminCookie, { shared: true });
    const fromMarina = await addEntry(marina.cookie, { shared: true });
    assert.equal((await api(env, 'DELETE', `/entries/${fromAdmin.data.entry.id}`, { cookie: marina.cookie })).status, 403);
    assert.equal((await api(env, 'DELETE', `/entries/${fromMarina.data.entry.id}`, { cookie: marina.cookie })).status, 200);
    const again = await addEntry(marina.cookie, { shared: true });
    assert.equal((await api(env, 'DELETE', `/entries/${again.data.entry.id}`, { cookie: adminCookie })).status, 200);
  });

  test('desfazer remoção: só quem removeu', async () => {
    const entry = await addEntry(adminCookie);
    await api(env, 'DELETE', `/entries/${entry.data.entry.id}`, { cookie: adminCookie });
    assert.equal((await api(env, 'POST', `/entries/${entry.data.entry.id}/restore`, { cookie: adminCookie, body: {} })).status, 200);
    const list = await api(env, 'GET', `/entries?scope=me&month=${thisMonth()}`, { cookie: adminCookie });
    assert.equal(list.data.entries.length, 1);
  });

  test('rotas de administração são negadas ao membro', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    for (const [method, path, body] of [
      ['GET', '/admin/users'], ['GET', '/admin/audit'], ['GET', '/admin/categories'], ['GET', '/admin/export?scope=me'],
      ['POST', '/admin/invites', { name: 'X', email: 'x@example.com' }],
      ['POST', '/admin/categories', { kind: 'expense', name: 'Nova', icon: '⭐' }],
    ]) {
      assert.equal((await api(env, method, path, { cookie: marina.cookie, body })).status, 403, path);
    }
  });

  test('código de nova senha gerado pelo admin aparece no histórico da própria pessoa', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    const issued = await api(env, 'POST', `/admin/users/${marina.id}/code`, { cookie: adminCookie, body: {} });
    assert.equal(issued.data.purpose, 'reset');
    const mine = await api(env, 'GET', '/me/activity', { cookie: marina.cookie });
    assert.equal(mine.status, 200);
    const alert = mine.data.events.find((e) => e.what === 'Paulo gerou um código de nova senha para a sua conta');
    assert.ok(alert, JSON.stringify(mine.data));
    assert.equal(alert.alert, true);
    assert.ok(mine.data.events.some((e) => e.what === 'Você aceitou o convite e criou a senha'));
    // Ela não vê eventos de outras contas (ex.: o login do administrador).
    assert.ok(!mine.data.events.some((e) => /entrou no app/.test(e.what)), 'o login do administrador não aparece para ela');
    const adminView = await api(env, 'GET', '/me/activity', { cookie: adminCookie });
    assert.ok(adminView.data.events.some((e) => e.what === 'Você entrou no app'));
    assert.ok(!adminView.data.events.some((e) => /aceitou o convite/.test(e.what)));
  });

  test('auditoria não expõe valores nem descrições', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    await share(adminCookie, marina.id, marina.cookie);
    await addEntry(marina.cookie, { shared: true, description: 'Segredo 123', amount_cents: 777777 });
    const audit = await api(env, 'GET', '/admin/audit', { cookie: adminCookie });
    const text = JSON.stringify(audit.data);
    assert.ok(audit.data.events.some((e) => e.what === 'adicionou um lançamento do casal'));
    assert.ok(!text.includes('Segredo') && !text.includes('777777'));
  });
});

describe('dados: centavos, idempotência e investimentos', () => {
  test('valores precisam ser centavos inteiros positivos', async () => {
    for (const amount of [10.5, -100, 0, '100', 1e15]) {
      const res = await addEntry(adminCookie, { amount_cents: amount });
      assert.equal(res.status, 422, String(amount));
    }
    assert.equal((await addEntry(adminCookie, { occurred_on: '2026-02-30' })).status, 422);
    assert.equal((await addEntry(adminCookie, { category_id: 'cat_salario' })).status, 422); // categoria de entrada em saída
  });

  test('reenviar o mesmo lançamento não duplica', async () => {
    const id = uuid();
    const first = await addEntry(adminCookie, { id });
    const second = await addEntry(adminCookie, { id });
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(second.data.replayed, true);
    const list = await api(env, 'GET', `/entries?scope=me&month=${thisMonth()}`, { cookie: adminCookie });
    assert.equal(list.data.entries.length, 1);
  });

  test('resumo do mês soma em centavos exatos', async () => {
    await addEntry(adminCookie, { kind: 'income', category_id: 'cat_salario', amount_cents: 720800 });
    await addEntry(adminCookie, { amount_cents: 10 });
    await addEntry(adminCookie, { amount_cents: 20 });
    const summary = await api(env, 'GET', `/summary?scope=me&month=${thisMonth()}`, { cookie: adminCookie });
    assert.equal(summary.data.income_cents, 720800);
    assert.equal(summary.data.expense_cents, 30);
    assert.equal(summary.data.leftover_cents, 720770);
    assert.equal(summary.data.series.length, 12);
  });

  test('caixinha: aporte, rendimento, resgate e saldo; resgate maior que o saldo é negado', async () => {
    const created = await api(env, 'POST', '/investments', { cookie: adminCookie, body: { id: uuid(), name: 'Reserva', kind: 'reserva', goal_cents: 2000000 } });
    assert.equal(created.status, 201);
    const id = created.data.investment.id;
    const move = (type, amount) => api(env, 'POST', `/investments/${id}/moves`, { cookie: adminCookie, body: { id: uuid(), type, amount_cents: amount, occurred_on: today() } });
    assert.equal((await move('aporte', 150000)).status, 201);
    assert.equal((await move('rendimento', 1234)).status, 201);
    assert.equal((await move('resgate', 999999)).status, 422);
    const last = await move('resgate', 50000);
    assert.equal(last.data.investment.balance_cents, 150000 + 1234 - 50000);
    const summary = await api(env, 'GET', `/summary?scope=me&month=${thisMonth()}`, { cookie: adminCookie });
    assert.equal(summary.data.invested_cents, 100000); // aportes − resgates
  });

  test('todo dinheiro colocado em caixinha (inclusive o saldo inicial) sai da sobra do mês', async () => {
    await addEntry(adminCookie, { kind: 'income', category_id: 'cat_salario', amount_cents: 2000000 });
    const created = await api(env, 'POST', '/investments', { cookie: adminCookie, body: { id: uuid(), name: 'Tesouro', kind: 'tesouro' } });
    const id = created.data.investment.id;
    const move = (type, amount) => api(env, 'POST', `/investments/${id}/moves`, { cookie: adminCookie, body: { id: uuid(), type, amount_cents: amount, occurred_on: today() } });
    const initial = await move('inicial', 1000000);
    assert.equal(initial.status, 201);
    assert.equal(initial.data.investment.balance_cents, 1000000);
    assert.equal(initial.data.investment.month_contributed_cents, 1000000);
    assert.equal((await move('inicial', 500)).status, 422, 'saldo inicial só antes do primeiro movimento');
    await move('aporte', 20000);
    await move('rendimento', 999);
    const summary = await api(env, 'GET', `/summary?scope=me&month=${thisMonth()}`, { cookie: adminCookie });
    assert.equal(summary.data.invested_cents, 1020000, 'saldo inicial + aporte; rendimento não vem do salário');
    assert.equal(summary.data.leftover_cents, 2000000 - 1020000);
  });

  test('membro cria e remove a própria caixinha, mas não remove a do casal', async () => {
    const marina = await addMember('Marina', 'marina@example.com');
    await share(adminCookie, marina.id, marina.cookie);
    const own = await api(env, 'POST', '/investments', { cookie: marina.cookie, body: { id: uuid(), name: 'Minha', kind: 'tesouro' } });
    assert.equal((await api(env, 'DELETE', `/investments/${own.data.investment.id}`, { cookie: marina.cookie })).status, 200);
    const shared = await api(env, 'POST', '/investments', { cookie: adminCookie, body: { id: uuid(), name: 'Viagem', kind: 'objetivo', shared: true } });
    const sharedId = shared.data.investment.id;
    // Ela pode aportar na caixinha do casal…
    const aporte = await api(env, 'POST', `/investments/${sharedId}/moves`, { cookie: marina.cookie, body: { id: uuid(), type: 'aporte', amount_cents: 5000, occurred_on: today() } });
    assert.equal(aporte.status, 201);
    // …mas não removê-la.
    assert.equal((await api(env, 'DELETE', `/investments/${sharedId}`, { cookie: marina.cookie })).status, 403);
    // Admin não vê caixinha privada da Marina.
    const mine = await api(env, 'POST', '/investments', { cookie: marina.cookie, body: { id: uuid(), name: 'Secreta', kind: 'cripto' } });
    assert.equal((await api(env, 'GET', `/investments/${mine.data.investment.id}/moves`, { cookie: adminCookie })).status, 404);
  });

  test('exportação CSV protege contra injeção de fórmulas', async () => {
    await addEntry(adminCookie, { description: '=HYPERLINK("http://mal")' });
    const csv = await api(env, 'GET', '/admin/export?scope=me', { cookie: adminCookie });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('Content-Type'), /text\/csv/);
    assert.ok(csv.data.includes(`"'=HYPERLINK(""http://mal"")"`));
  });

  test('respostas da API trazem cabeçalhos de segurança e não são cacheadas', async () => {
    const res = await api(env, 'GET', '/me', { cookie: adminCookie });
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(res.headers.get('Content-Security-Policy'), /default-src 'none'/);
    assert.equal(res.data.user.email, 'admin@example.com');
    assert.ok(!('password_hash' in res.data.user) && !('server_salt' in res.data.user));
  });
});

test('BASE usa HTTPS (cookie seguro em produção)', () => {
  assert.ok(BASE.startsWith('https://'));
});
