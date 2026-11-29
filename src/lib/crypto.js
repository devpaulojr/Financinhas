/**
 * Utilidades criptográficas (Web Crypto: funciona no Workers e no Node).
 */

const encoder = new TextEncoder();

export function toHex(bytes) {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) throw new TypeError('hex inválido');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function randomHex(bytes) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return toHex(buffer);
}

export async function sha256Hex(input) {
  const data = typeof input === 'string' ? encoder.encode(input) : input;
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
}

/** Comparação em tempo constante de duas strings (hashes hex). */
export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * O navegador envia a chave derivada da senha (PBKDF2-SHA256, 600 mil
 * iterações, sal = e-mail). O servidor guarda SHA-256(sal_aleatório || chave):
 * um vazamento do banco ainda exige o PBKDF2 completo para cada tentativa.
 */
export async function hashPasswordKey(clientKeyHex, saltHex) {
  const salt = fromHex(saltHex);
  const key = fromHex(clientKeyHex);
  const data = new Uint8Array(salt.length + key.length);
  data.set(salt, 0);
  data.set(key, salt.length);
  return sha256Hex(data);
}

/** Códigos legíveis (sem 0/O, 1/I/L) e sem viés: ~50 bits com 10 caracteres. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function randomCode(length = 10) {
  let code = '';
  const limit = 256 - (256 % CODE_ALPHABET.length);
  while (code.length < length) {
    const bytes = new Uint8Array(length * 2);
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < limit && code.length < length) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
  }
  return code;
}

export function normalizeCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Formato exibido ao administrador: ABCD-EFGH-JK */
export function formatCode(code) {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}
