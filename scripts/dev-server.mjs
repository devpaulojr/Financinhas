#!/usr/bin/env node
/**
 * Financinhas — servidor local que imita o Cloudflare Pages.
 * ---------------------------------------------------------------------------
 * Zero dependências (somente Node >= 20). Reproduz o que importa para testar
 * localmente com fidelidade:
 *   - URLs limpas: /dashboard -> dashboard.html e /dashboard.html -> 308 /dashboard;
 *   - cabeçalhos de public/_headers (incluindo a CSP real);
 *   - redirecionamentos de public/_redirects (exatos e com splat *);
 *   - 404.html com status 404 para rotas inexistentes;
 *   - /api/* responde 501 (a API real roda em Pages Functions/Workers).
 *
 * Uso:  npm run dev           (http://127.0.0.1:8788)
 *       PORT=3000 npm run dev
 * Para emular o runtime oficial (inclusive Functions), use:
 *       npx wrangler pages dev public
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../public', import.meta.url)));
const PORT = Number(process.env.PORT ?? 8788);
const HOST = process.env.HOST ?? '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const CONFIG_FILES = new Set(['/_headers', '/_redirects', '/_routes.json']);

function patternToRegex(pattern) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '(?<splat>.*)')
    .replace(/:(\w+)/g, '(?<$1>[^/]+)');
  return new RegExp(`^${escaped}$`);
}

function parseHeadersFile(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = { regex: patternToRegex(line), headers: [], detach: [] };
      rules.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith('!')) {
      current.detach.push(line.slice(1).trim().toLowerCase());
      continue;
    }
    const separator = line.indexOf(':');
    if (separator > 0) current.headers.push([line.slice(0, separator).trim(), line.slice(separator + 1).trim()]);
  }
  return rules;
}

function parseRedirectsFile(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [from, to, status = '302'] = line.split(/\s+/);
      return { regex: patternToRegex(from), to, status: Number(status) };
    });
}

async function readOptional(path) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}

async function loadRules() {
  const [headers, redirects] = await Promise.all([
    readOptional(resolve(ROOT, '_headers')),
    readOptional(resolve(ROOT, '_redirects')),
  ]);
  return { headers: parseHeadersFile(headers), redirects: parseRedirectsFile(redirects) };
}

function headersFor(pathname, rules) {
  const merged = new Map();
  for (const rule of rules) {
    if (!rule.regex.test(pathname)) continue;
    for (const name of rule.detach) merged.delete(name);
    for (const [name, value] of rule.headers) {
      const key = name.toLowerCase();
      const previous = merged.get(key);
      merged.set(key, previous ? { name, value: `${previous.value}, ${value}` } : { name, value });
    }
  }
  return Array.from(merged.values());
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function insideRoot(path) {
  return path === ROOT || path.startsWith(ROOT + sep);
}

async function resolveAsset(pathname) {
  const candidates = pathname.endsWith('/')
    ? [`${pathname}index.html`]
    : extname(pathname) ? [pathname] : [`${pathname}.html`, `${pathname}/index.html`];
  for (const candidate of candidates) {
    const full = resolve(ROOT, `.${candidate}`);
    if (insideRoot(full) && await isFile(full)) return full;
  }
  return null;
}

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

const server = createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    pathname = '/__invalid__';
  }
  const log = (status) => console.log(`${status} ${req.method} ${url.pathname}${url.search} ${Date.now() - started}ms`);

  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (pathname.startsWith('/api/')) {
        send(res, 501, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ error: { code: 'API_NOT_CONFIGURED', message: 'API não configurada neste servidor local.' } }));
        return log(501);
      }
      send(res, 405, { Allow: 'GET, HEAD' }, 'Method Not Allowed');
      return log(405);
    }

    if (pathname.includes('\0') || CONFIG_FILES.has(pathname)) pathname = '/__blocked__';
    const rules = await loadRules();

    if (pathname.startsWith('/api/')) {
      send(res, 501, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ error: { code: 'API_NOT_CONFIGURED', message: 'API não configurada neste servidor local (USE_MOCK=true usa dados simulados).' } }));
      return log(501);
    }

    for (const redirect of rules.redirects) {
      const match = redirect.regex.exec(pathname);
      if (!match) continue;
      const target = redirect.to.replace(':splat', match.groups?.splat ?? '');
      if (redirect.status === 200) {
        pathname = target;
        break;
      }
      send(res, redirect.status, { Location: `${target}${url.search}` });
      return log(redirect.status);
    }

    // Comportamento do Pages: /pagina.html -> /pagina e /index.html -> /
    if (pathname.endsWith('.html')) {
      const clean = pathname.endsWith('/index.html') ? pathname.slice(0, -'index.html'.length) : pathname.slice(0, -'.html'.length);
      if (await resolveAsset(pathname)) {
        send(res, 308, { Location: `${clean}${url.search}` });
        return log(308);
      }
    }

    const file = await resolveAsset(pathname);
    const status = file ? 200 : 404;
    const servedFile = file ?? resolve(ROOT, '404.html');
    const body = await readFile(servedFile);
    const headers = {
      'Content-Type': MIME_TYPES[extname(servedFile)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    };
    for (const header of headersFor(pathname, rules.headers)) headers[header.name] = header.value;
    send(res, status, headers, req.method === 'HEAD' ? undefined : body);
    return log(status);
  } catch (error) {
    console.error(error);
    send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Erro interno do servidor local.');
    return log(500);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Financinhas rodando em http://${HOST}:${PORT}  (raiz: ${ROOT})`);
});
