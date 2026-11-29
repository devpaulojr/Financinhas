/**
 * Guarda da configuração de deploy na Cloudflare: `wrangler deploy` publica um
 * Worker ("financinhas") com a API em src/worker.js, os arquivos de public/
 * como Static Assets e o banco D1 no binding DB.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

function readJsonc(path) {
  const withoutComments = readFileSync(root(path), 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  return JSON.parse(withoutComments);
}

test('wrangler.jsonc publica public/ como Static Assets do Worker "financinhas"', () => {
  const config = readJsonc('wrangler.jsonc');
  assert.equal(config.name, 'financinhas', 'precisa ser igual ao nome do Worker no painel');
  assert.equal(config.assets?.directory, './public');
  assert.equal(config.assets?.not_found_handling, '404-page', 'rotas inexistentes devem receber 404.html, não index.html');
  assert.match(config.compatibility_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(existsSync(root('public/index.html')));
  assert.ok(existsSync(root('public/404.html')));
});

test('Worker com API primeiro em /api/* e banco D1 no binding DB', () => {
  const config = readJsonc('wrangler.jsonc');
  assert.equal(config.main, 'src/worker.js');
  assert.ok(existsSync(root(config.main)));
  assert.equal(config.assets?.binding, 'ASSETS', 'o Worker devolve os arquivos estáticos pelo binding ASSETS');
  assert.deepEqual(config.assets?.run_worker_first, ['/api/*'], 'só a API passa pelo Worker');
  assert.equal(config.preview_urls, false, 'URLs de preview usariam o banco de produção');
  const [database] = config.d1_databases ?? [];
  assert.equal(config.d1_databases?.length, 1);
  assert.equal(database.binding, 'DB');
  assert.equal(database.database_name, 'financinhas-db');
  assert.match(database.database_id, /^[0-9a-f-]{36}$/, 'npm run setup troca o id provisório pelo id real');
  assert.ok(existsSync(root(`${database.migrations_dir}/0001_initial.sql`)));
});

test('scripts do npm para setup, deploy e desenvolvimento', () => {
  const pkg = JSON.parse(readFileSync(root('package.json'), 'utf8'));
  assert.equal(pkg.scripts.setup, 'node scripts/setup.mjs');
  assert.equal(pkg.scripts.deploy, 'node scripts/setup.mjs --deploy', 'deploy aplica migrações pendentes antes de publicar');
  assert.match(pkg.scripts.dev, /migrations apply financinhas-db --local/);
  assert.ok(existsSync(root('scripts/setup.mjs')));
});

test('versão do wrangler fixada (builds reproduzíveis)', () => {
  const pkg = JSON.parse(readFileSync(root('package.json'), 'utf8'));
  const version = pkg.devDependencies?.wrangler;
  assert.match(version ?? '', /^\d+\.\d+\.\d+$/, 'use versão exata, sem ^ ou ~');
  assert.ok(existsSync(root('package-lock.json')), 'package-lock.json garante a mesma árvore no build da Cloudflare');
});

test('nenhum segredo versionado junto da configuração', () => {
  const raw = readFileSync(root('wrangler.jsonc'), 'utf8');
  assert.doesNotMatch(raw, /secret|password|api[_-]?token|access[_-]?key/i);
  const ignore = readFileSync(root('.gitignore'), 'utf8');
  for (const entry of ['.dev.vars', '.env', 'node_modules/', '.wrangler/']) assert.ok(ignore.includes(entry), entry);
});
