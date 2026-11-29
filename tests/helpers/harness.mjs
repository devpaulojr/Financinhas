/**
 * Executa o Worker real contra um banco SQLite em memória com a mesma
 * migração do D1 (node:sqlite), sem rede e sem Cloudflare.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../src/worker.js';
import { buildAdminCommand } from '../../scripts/lib/admin-account.mjs';

export const BASE = 'https://financinhas.test';
const MIGRATIONS_DIR = new URL('../../migrations/', import.meta.url);
// Todas as migrações, em ordem, como o `wrangler d1 migrations apply` faz.
const MIGRATION = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => readFileSync(new URL(name, MIGRATIONS_DIR), 'utf8'))
  .join('\n');

/** Implementação mínima da API do D1 sobre node:sqlite. */
export function createD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(MIGRATION);
  const statement = (sql, params = []) => ({
    bind: (...args) => statement(sql, args),
    async first(column) {
      const row = db.prepare(sql).get(...params);
      if (!row) return null;
      const plain = { ...row };
      return column ? plain[column] : plain;
    },
    async all() {
      return { success: true, results: db.prepare(sql).all(...params).map((row) => ({ ...row })) };
    },
    async run() {
      const info = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
    },
  });
  return {
    prepare: (sql) => statement(sql),
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const item of statements) results.push(await item.run());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    exec: (sql) => db.exec(sql),
    raw: db,
  };
}

export function createEnv() {
  return { DB: createD1(), ASSETS: { fetch: async () => new Response('asset') } };
}

/** Cria o administrador exatamente como o script de setup. */
export async function createAdmin(env, { email = 'admin@example.com', name = 'Paulo', password = 'senha-forte-123' } = {}) {
  env.DB.exec(await buildAdminCommand({ email, name, password }));
  return { email, password };
}

/**
 * Chama a API. Simula um navegador do mesmo site (Origin + Sec-Fetch-Site),
 * a menos que `origin` seja informado.
 */
export async function api(env, method, path, { body, cookie, origin = BASE, site = 'same-origin', headers = {}, ip = '203.0.113.10' } = {}) {
  const init = { method, headers: { 'CF-Connecting-IP': ip, ...headers } };
  if (cookie) init.headers.Cookie = cookie;
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    init.headers['Content-Type'] = init.headers['Content-Type'] ?? 'application/json';
  }
  if (method !== 'GET') {
    if (origin) init.headers.Origin = origin;
    if (site) init.headers['Sec-Fetch-Site'] = site;
  }
  const response = await worker.fetch(new Request(`${BASE}/api/v1${path}`, init), env);
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* CSV ou vazio */
  }
  const setCookie = response.headers.get('Set-Cookie');
  return { status: response.status, data, headers: response.headers, setCookie, cookie: setCookie ? setCookie.split(';')[0] : null };
}

/** Chave "de teste" no formato aceito pela API (64 hex). */
export function fakeKey(seed) {
  return Array.from({ length: 64 }, (_, i) => ((seed.charCodeAt(i % seed.length) + i) % 16).toString(16)).join('');
}

export const uuid = () => crypto.randomUUID();
export const thisMonth = () => new Date().toISOString().slice(0, 7);
export const today = () => new Date().toISOString().slice(0, 10);
