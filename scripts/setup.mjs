#!/usr/bin/env node
/**
 * Financinhas — configuração e publicação
 * ---------------------------------------------------------------------------
 *   npm run setup          primeira vez: banco D1 + tabelas + conta de
 *                          administrador + publicação na Cloudflare
 *   npm run deploy         publica uma nova versão (garante o banco e aplica
 *                          migrações pendentes antes)
 *   npm run admin          cria ou redefine a conta de administrador
 *                          (use se esquecer a sua senha)
 *   npm run setup:local    banco local para testar com `npm run dev`
 *
 * A senha é digitada sem aparecer na tela e nunca é gravada: o banco guarda
 * só um hash irreversível (mesmo cálculo do navegador). O e-mail do
 * administrador fica apenas no banco D1, nunca no código.
 *
 * Para automação (opcional): ADMIN_EMAIL, ADMIN_NAME e ADMIN_PASSWORD.
 * Funciona no Windows (CMD/PowerShell), macOS e Linux.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { buildAdminCommand, validateAdminInput } from './lib/admin-account.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONFIG = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));
const WRANGLER = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const DB_NAME = 'financinhas-db';
const PLACEHOLDER_ID = '00000000-0000-0000-0000-000000000000';

const args = new Set(process.argv.slice(2));
const MODE = args.has('--local') ? 'local' : args.has('--deploy') ? 'deploy' : args.has('--admin') ? 'admin' : 'setup';
const WHERE = MODE === 'local' ? '--local' : '--remote';

const color = (code) => (text) => (process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = color('1');
const green = color('32');
const red = color('31');
const dim = color('2');

function step(number, total, text) {
  console.log(`\n${bold(`[${number}/${total}]`)} ${text}`);
}

function fail(message, details) {
  console.error(`\n${red('✖')} ${message}`);
  if (details) console.error(dim(details.trim().split('\n').slice(-12).join('\n')));
  process.exit(1);
}

/**
 * Roda o wrangler instalado no projeto com o próprio Node (sem shell: funciona
 * igual no Windows). stdin fica desligado para o wrangler nunca travar
 * esperando uma resposta; `show` repassa a saída para a tela.
 */
function wrangler(argv, { show = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WRANGLER, ...argv], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', FORCE_COLOR: process.stdout.isTTY ? '1' : '0' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (show) process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (show) process.stderr.write(chunk);
    });
    child.on('error', (error) => resolve({ code: 1, stdout, stderr: `${stderr}\n${error.message}` }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** Extrai o JSON da saída do wrangler, ignorando avisos impressos antes dele. */
function parseJson(text) {
  for (let index = text.search(/[[{]/); index !== -1; ) {
    try {
      return JSON.parse(text.slice(index));
    } catch {
      const next = text.slice(index + 1).search(/[[{]/);
      index = next === -1 ? -1 : index + 1 + next;
    }
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Banco D1                                                                  */
/* ------------------------------------------------------------------------ */

async function findDatabase() {
  const result = await wrangler(['d1', 'list', '--json']);
  const output = `${result.stdout}\n${result.stderr}`;
  if (/not authenticated|wrangler login|Authentication error|code: 10000/i.test(output)) {
    fail('Você não está conectado à Cloudflare. Rode primeiro:  npx wrangler login', output);
  }
  if (result.code !== 0) fail('Não foi possível listar os bancos D1 da sua conta.', output);
  const list = parseJson(result.stdout);
  if (!Array.isArray(list)) fail('Resposta inesperada do wrangler ao listar os bancos D1.', output);
  return list.find((db) => db.name === DB_NAME) ?? null;
}

async function ensureDatabase() {
  let database = await findDatabase();
  if (database) {
    console.log(`${green('✔')} Banco "${DB_NAME}" encontrado.`);
  } else {
    console.log(`Criando o banco "${DB_NAME}"…`);
    const created = await wrangler(['d1', 'create', DB_NAME, '--no-update-config']);
    if (created.code !== 0) fail('Não foi possível criar o banco D1.', `${created.stdout}\n${created.stderr}`);
    database = await findDatabase();
    if (!database) fail('O banco foi criado, mas não apareceu na lista. Rode o comando de novo em alguns segundos.');
    console.log(`${green('✔')} Banco "${DB_NAME}" criado.`);
  }
  const id = database.uuid ?? database.id;
  if (!/^[0-9a-f-]{36}$/i.test(id ?? '')) fail('Id do banco D1 em formato inesperado.');

  const config = readFileSync(CONFIG, 'utf8');
  const updated = config.replace(/("database_id"\s*:\s*")[^"]*(")/, `$1${id}$2`);
  if (!/"database_id"/.test(config)) fail('wrangler.jsonc sem "database_id". Baixe o projeto de novo.');
  if (updated !== config) {
    writeFileSync(CONFIG, updated);
    console.log(`${green('✔')} wrangler.jsonc atualizado com o id do banco.`);
  }
  return id;
}

function configuredId() {
  return readFileSync(CONFIG, 'utf8').match(/"database_id"\s*:\s*"([^"]*)"/)?.[1] ?? PLACEHOLDER_ID;
}

async function applyMigrations() {
  const result = await wrangler(['d1', 'migrations', 'apply', DB_NAME, WHERE, '--force'], { show: false });
  const output = `${result.stdout}\n${result.stderr}`;
  if (result.code !== 0) fail('Falha ao criar/atualizar as tabelas do banco.', output);
  if (/No migrations to apply/i.test(output)) console.log(`${green('✔')} Tabelas já estão atualizadas.`);
  else console.log(`${green('✔')} Tabelas criadas/atualizadas.`);
}

/* ------------------------------------------------------------------------ */
/* Conta de administrador                                                    */
/* ------------------------------------------------------------------------ */

/** Lê uma linha sem mostrar o que é digitado (senha). */
function askHidden(question) {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const rl = createInterface({ input: stdin });
    return new Promise((resolve) => rl.once('line', (line) => { rl.close(); resolve(line); }));
  }
  const ENTER = new Set([10, 13]);
  const BACKSPACE = new Set([8, 127]);
  const CTRL_C = 3;
  return new Promise((resolve) => {
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
    };
    function onData(chunk) {
      for (const char of chunk) {
        const code = char.codePointAt(0);
        if (ENTER.has(code)) {
          finish();
          resolve(value);
          return;
        }
        if (code === CTRL_C) {
          finish();
          process.exit(130);
        }
        if (BACKSPACE.has(code)) {
          value = Array.from(value).slice(0, -1).join('');
        } else if (code >= 32) {
          value += char;
        }
      }
    }
    stdin.on('data', onData);
  });
}

async function askAdmin() {
  const fromEnv = { email: process.env.ADMIN_EMAIL, name: process.env.ADMIN_NAME, password: process.env.ADMIN_PASSWORD };
  if (fromEnv.email && fromEnv.name && fromEnv.password) {
    const problem = validateAdminInput(fromEnv);
    if (problem) fail(`ADMIN_*: ${problem}`);
    return fromEnv;
  }
  console.log(dim('Use o seu e-mail: ele será o login do administrador. A senha precisa de pelo menos 10 caracteres.'));
  for (;;) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const email = (await rl.question('E-mail do administrador: ')).trim();
    const name = (await rl.question('Seu nome (aparece no app): ')).trim();
    rl.close();
    const password = await askHidden('Senha (não aparece enquanto digita): ');
    const confirm = await askHidden('Repita a senha: ');
    const problem = validateAdminInput({ email, name, password }) ?? (password === confirm ? null : 'As senhas não são iguais.');
    if (!problem) return { email, name, password };
    console.log(`${red('✖')} ${problem} Vamos tentar de novo.\n`);
  }
}

async function createAdmin() {
  const admin = await askAdmin();
  console.log('Protegendo a senha (leva alguns segundos)…');
  const sql = await buildAdminCommand(admin);
  const result = await wrangler(['d1', 'execute', DB_NAME, WHERE, '--command', sql, '--json']);
  if (result.code !== 0) fail('Não foi possível gravar a conta de administrador.', `${result.stdout}\n${result.stderr}`);
  console.log(`${green('✔')} Administrador pronto: ${admin.email}`);
  return admin.email;
}

/* ------------------------------------------------------------------------ */
/* Publicação                                                                */
/* ------------------------------------------------------------------------ */

async function deploy() {
  const result = await wrangler(['deploy'], { show: true });
  if (result.code !== 0) fail('O deploy falhou. Veja a mensagem acima.');
  return `${result.stdout}`.match(/https:\/\/[^\s]+\.workers\.dev/)?.[0] ?? null;
}

/* ------------------------------------------------------------------------ */

async function main() {
  if (!existsSync(WRANGLER)) fail('Dependências não instaladas. Rode primeiro:  npm ci');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) fail(`Node.js ${process.versions.node} é antigo. Instale o Node.js 22 LTS ou mais novo.`);

  console.log(bold(`\nFinancinhas — ${{ setup: 'configuração inicial', deploy: 'publicação', admin: 'conta de administrador', local: 'banco local' }[MODE]}`));

  if (MODE === 'local') {
    step(1, 2, 'Tabelas no banco local (.wrangler/)');
    await applyMigrations();
    step(2, 2, 'Conta de administrador (local)');
    await createAdmin();
    console.log(`\n${green('Pronto!')} Rode ${bold('npm run dev')} e abra ${bold('http://localhost:8787/entrar')}`);
    return;
  }

  const total = { setup: 4, deploy: 3, admin: 2 }[MODE];
  step(1, total, 'Banco de dados D1 na Cloudflare');
  await ensureDatabase();

  if (MODE === 'admin') {
    step(2, total, 'Conta de administrador');
    await createAdmin();
    console.log(`\n${green('Pronto!')} Entre no app com o e-mail e a nova senha.`);
    return;
  }

  step(2, total, 'Tabelas do banco');
  await applyMigrations();

  if (MODE === 'setup') {
    step(3, total, 'Conta de administrador');
    await createAdmin();
  }

  step(total, total, 'Publicando o app');
  const url = await deploy();
  console.log(`\n${green('Pronto!')} ${url ? `Abra ${bold(`${url}/entrar`)}` : 'Abra o endereço mostrado acima com /entrar no final'}${MODE === 'setup' ? ' e entre com o seu e-mail e a senha que acabou de criar.' : '.'}`);
  if (configuredId() === PLACEHOLDER_ID) console.log(red('Atenção: o id do banco não foi gravado no wrangler.jsonc.'));
}

main().catch((error) => fail(error?.message ?? String(error)));
