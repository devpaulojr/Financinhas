/**
 * Guarda da configuração de deploy na Cloudflare: o build do projeto
 * "financinhas" (Workers & Pages) roda `npx wrangler deploy`, que depende do
 * wrangler.jsonc apontar para public/. Sem isso o deploy falha com
 * "Could not detect a directory containing static files".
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
