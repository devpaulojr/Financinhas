/**
 * Regras centrais de acesso (privacidade e permissões).
 *
 *  Abas independentes (nada aparece nas duas):
 *    - "Meu" (scope=me): itens da pessoa que NÃO são do casal ativo;
 *    - "Nós dois" (scope=couple): somente itens do casal ativo.
 *    Se o compartilhamento acabar, os itens do casal voltam para o "Meu" de
 *    quem os lançou (e retornam ao "Nós dois" se o casal voltar a compartilhar).
 *
 *  Visibilidade de um item (lançamento ou caixinha):
 *    - o dono sempre vê;
 *    - itens do casal (partnership_id) são vistos pelo parceiro somente
 *      enquanto a parceria estiver ATIVA;
 *    - o administrador NÃO vê itens privados de outras pessoas.
 *  Permissões:
 *    - qualquer pessoa: adicionar e remover os próprios itens;
 *    - administrador: também editar (próprios e do casal) e remover itens do casal.
 */

import { forbidden, conflict, invalid } from '../lib/http.js';
import { activePartnership } from './partnership.js';

export const isAdmin = (session) => session.user.role === 'admin';

/** Filtro SQL da aba pedida ('me' | 'couple') para a tabela de apelido `alias`. */
export function scopeFilter(scope, session, partnership, alias = 'e') {
  if (scope === 'couple') {
    if (!partnership) throw conflict('O compartilhamento do casal não está ativo.');
    return { where: `${alias}.partnership_id = ?`, params: [partnership.id] };
  }
  if (scope !== 'me' && scope !== undefined && scope !== null) throw invalid('Escopo inválido.', { scope: 'Use me ou couple' });
  // Cópias feitas com "Replicar" são só do casal: nunca voltam para o "Meu"
  // (senão, ao encerrar o compartilhamento, o original apareceria em dobro).
  if (!partnership) return { where: `${alias}.owner_id = ? AND ${alias}.copied_from IS NULL`, params: [session.user.id] };
  return {
    where: `${alias}.owner_id = ? AND ${alias}.copied_from IS NULL AND (${alias}.partnership_id IS NULL OR ${alias}.partnership_id <> ?)`,
    params: [session.user.id, partnership.id],
  };
}

/** Resolve o escopo pedido ('me' | 'couple') em um filtro SQL seguro. */
export async function resolveScope(env, session, scope, alias = 'e') {
  const partnership = await activePartnership(env, session.user.id);
  return { partnership, ...scopeFilter(scope, session, partnership, alias) };
}

export function canSee(row, session, partnership) {
  if (row.owner_id === session.user.id) return true;
  return Boolean(row.partnership_id && partnership && row.partnership_id === partnership.id);
}

export function permissionsFor(row, session, partnership) {
  const mine = row.owner_id === session.user.id;
  const sharedActive = Boolean(row.partnership_id && partnership && row.partnership_id === partnership.id);
  return {
    mine,
    shared: sharedActive,
    can_delete: mine || (isAdmin(session) && sharedActive),
    can_edit: isAdmin(session) && (mine || sharedActive),
  };
}

export function assertAdmin(session) {
  if (!isAdmin(session)) throw forbidden('Somente o administrador pode fazer isso.');
}
