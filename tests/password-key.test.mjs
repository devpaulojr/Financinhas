/**
 * A chave da senha é derivada no navegador (Web Crypto) e no script de setup
 * (Node). Os dois precisam dar exatamente o mesmo resultado, senão o
 * administrador criado pelo setup não conseguiria entrar.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { derivePasswordKey, passwordProblem, normalizeEmail, KDF } from '../public/assets/js/password-key.js';
import { validateAdminInput, buildAdminCommand } from '../scripts/lib/admin-account.mjs';
import { createEnv, api } from './helpers/harness.mjs';

test('PBKDF2-SHA256 com 600 mil iterações, igual ao node:crypto', async () => {
  assert.equal(KDF.iterations, 600_000);
  const email = 'pessoa@example.com';
  const password = 'Senha com ç e acentuação';
  const expected = pbkdf2Sync(password.normalize('NFC'), `financinhas:v1:${email}`, 600_000, 32, 'sha256').toString('hex');
  assert.equal(await derivePasswordKey(email, password), expected);
});

test('e-mail é normalizado (maiúsculas e espaços não mudam a chave)', async () => {
  assert.equal(normalizeEmail('  Pessoa@Example.COM '), 'pessoa@example.com');
  assert.equal(await derivePasswordKey('  Pessoa@Example.COM ', 'senha-forte-123'), await derivePasswordKey('pessoa@example.com', 'senha-forte-123'));
});

test('regras mínimas de senha', () => {
  assert.match(passwordProblem('curta'), /10 caracteres/);
  assert.match(passwordProblem('12345678901'), /números/);
  assert.match(passwordProblem('aaaaaaaaaaaa'), /repetitiva/);
  assert.equal(passwordProblem('senha-forte-123'), null);
});

test('setup valida e-mail, nome e senha do administrador', () => {
  assert.equal(validateAdminInput({ email: 'sem-arroba', name: 'X', password: 'senha-forte-123' }), 'E-mail inválido.');
  assert.match(validateAdminInput({ email: 'a@b.com', name: '', password: 'senha-forte-123' }), /nome/);
  assert.match(validateAdminInput({ email: 'a@b.com', name: 'Ana', password: '123' }), /10 caracteres/);
  assert.equal(validateAdminInput({ email: 'a@b.com', name: 'Ana', password: 'senha-forte-123' }), null);
});

test('conta criada pelo setup entra no app; aspas no nome não quebram o SQL', async () => {
  const env = createEnv();
  const email = 'Dono@Example.com';
  const password = 'outra-senha-boa-9';
  const sql = await buildAdminCommand({ email, name: "D'Ávila", password });
  assert.doesNotMatch(sql, /\n/, 'o comando vai em uma linha só');
  assert.doesNotMatch(sql, new RegExp(password), 'a senha nunca entra no SQL');
  env.DB.exec(sql);

  const login = await api(env, 'POST', '/auth/login', { body: { email, key: await derivePasswordKey(email, password) } });
  assert.equal(login.status, 200);
  const me = await api(env, 'GET', '/me', { cookie: login.cookie });
  assert.equal(me.data.user.name, "D'Ávila");
  assert.equal(me.data.is_admin, true);

  // Rodar o setup de novo (ex.: esqueceu a senha) troca a senha e derruba as sessões antigas.
  env.DB.exec(await buildAdminCommand({ email, name: "D'Ávila", password: 'senha-nova-12345' }));
  assert.equal((await api(env, 'GET', '/me', { cookie: login.cookie })).status, 401);
  const relogin = await api(env, 'POST', '/auth/login', { body: { email, key: await derivePasswordKey(email, 'senha-nova-12345') } });
  assert.equal(relogin.status, 200);
});
