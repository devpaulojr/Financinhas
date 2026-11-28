/**
 * Financinhas — password-key.js
 * Deriva, NO APARELHO, a chave que representa a senha (PBKDF2-SHA256,
 * 600 mil iterações — recomendação OWASP). A senha em si nunca sai do
 * navegador; o servidor recebe só esta chave e guarda SHA-256(sal || chave).
 *
 * Módulo isomórfico (navegador e Node): também é usado pelo script de setup
 * para criar a conta do administrador com exatamente o mesmo cálculo.
 */

export const KDF = Object.freeze({
  version: 'v1',
  iterations: 600_000,
  hash: 'SHA-256',
  saltPrefix: 'financinhas:v1:',
  bits: 256,
});

export const MIN_PASSWORD_LENGTH = 10;

export function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

/** Regras mínimas da senha (exibidas na interface). */
export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `Use pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`;
  }
  if (/^\d+$/.test(password)) return 'Não use apenas números.';
  if (new Set(password).size < 4) return 'Use uma senha menos repetitiva.';
  return null;
}

/**
 * @param {string} email
 * @param {string} password
 * @returns {Promise<string>} chave de 64 caracteres hexadecimais
 */
export async function derivePasswordKey(email, password) {
  const encoder = new TextEncoder();
  const material = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(String(password).normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: KDF.hash, salt: encoder.encode(KDF.saltPrefix + normalizeEmail(email)), iterations: KDF.iterations },
    material,
    KDF.bits,
  );
  return Array.from(new Uint8Array(bits), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
