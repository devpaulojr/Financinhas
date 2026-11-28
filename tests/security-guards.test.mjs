/**
 * Guardas estáticas de segurança sobre tudo o que é publicado (public/).
 * Falham o CI se alguém introduzir Base64, HTML a partir de strings, scripts
 * inline ou remover cabeçalhos obrigatórios do Cloudflare Pages.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.svg', '.json', '.txt', '']);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const files = walk(PUBLIC_DIR);
const textFiles = files.filter((file) => TEXT_EXTENSIONS.has(extname(file)));
const read = (file) => readFileSync(file, 'utf8');

test('nenhum dado em Base64 (data URI, atob/btoa) nos arquivos publicados', () => {
  const offenders = textFiles.filter((file) => /;base64,|data:image\/|url\(\s*['"]?data:|\batob\(|\bbtoa\(/i.test(read(file)));
  assert.deepEqual(offenders, []);
});

test('imagens publicadas são apenas SVG ou WebP', () => {
  const images = files.filter((file) => file.includes(`${join('assets', 'img')}`));
  const invalid = images.filter((file) => !['.svg', '.webp'].includes(extname(file)));
  assert.deepEqual(invalid, []);
});

test('JavaScript não gera HTML a partir de strings', () => {
  const sinks = /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(|\beval\s*\(|new\s+Function\s*\(|createContextualFragment\s*\(/;
  const offenders = textFiles.filter((file) => ['.js', '.mjs'].includes(extname(file)) && sinks.test(read(file)));
  assert.deepEqual(offenders, []);
});

test('HTML compatível com a CSP: sem script/estilo inline nem handlers on*', () => {
  for (const file of textFiles.filter((f) => extname(f) === '.html')) {
    const html = read(file);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${file}: script inline`);
    assert.doesNotMatch(html, /<style[\s>]/i, `${file}: <style> inline`);
    assert.doesNotMatch(html, /\sstyle\s*=/i, `${file}: atributo style`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${file}: handler inline`);
    assert.doesNotMatch(html, /\b(src|href)=["']https?:\/\//i, `${file}: recurso de terceiros`);
  }
});

test('_headers do Cloudflare Pages contém as proteções obrigatórias', () => {
  const headers = read(join(PUBLIC_DIR, '_headers'));
  for (const required of [
    'X-Frame-Options: DENY',
    'X-Content-Type-Options: nosniff',
    'Referrer-Policy: strict-origin-when-cross-origin',
    'Content-Security-Policy:',
    "frame-ancestors 'none'",
    "object-src 'none'",
    "require-trusted-types-for 'script'",
  ]) {
    assert.ok(headers.includes(required), `faltando: ${required}`);
  }
  const csp = headers.split('\n').find((line) => line.includes('Content-Security-Policy:'));
  assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'/);
});

test('arquivos essenciais do deploy existem', () => {
  for (const name of ['index.html', 'entrar.html', 'app.html', '404.html', '_headers', '_redirects', 'robots.txt', 'favicon.svg']) {
    assert.ok(files.includes(join(PUBLIC_DIR, name)), name);
  }
});

test('/app e /entrar não são redirecionados e ficam fora dos buscadores', () => {
  const rules = read(join(PUBLIC_DIR, '_redirects')).split('\n').filter((line) => line.trim() && !line.trim().startsWith('#'));
  for (const rule of rules) {
    const [from] = rule.trim().split(/\s+/);
    assert.ok(!['/app', '/entrar'].includes(from), `regra quebraria o app: ${rule}`);
  }
  const headers = read(join(PUBLIC_DIR, '_headers'));
  assert.match(headers, /^\/app\n\s+X-Robots-Tag: noindex, nofollow/m);
  assert.match(headers, /^\/entrar\n\s+X-Robots-Tag: noindex, nofollow/m);
});

test('nenhum dado fictício ou modo demonstração publicado', () => {
  const offenders = textFiles.filter((file) => /mock-db|mock-server|dados fictícios|demonstração com dados/i.test(read(file)));
  assert.deepEqual(offenders, []);
});
