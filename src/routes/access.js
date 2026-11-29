/**
 * Regras centrais de acesso (privacidade e permissões).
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

/** Resolve o escopo pedido ('me' | 'couple') em um filtro SQL seguro. */
export async function resolveScope(env, session, scope, column = 'owner_id', partnershipColumn = 'partnership_id', alias = 'e') {
  const partnership = await activePartnership(env, session.user.id);
  if (scope === 'couple') {
    if (!partnership) throw conflict('O compartilhamento do casal não está ativo.');
    return { partnership, where: `${alias}.${partnershipColumn} = ?`, params: [partnership.id] };
  }
  if (scope !== 'me' && scope !== undefined && scope !== null) throw invalid('Escopo inválido.', { scope: 'Use me ou couple' });
  return { partnership, where: `${alias}.${column} = ?`, params: [session.user.id] };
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
    shared: Boolean(row.partnership_id),
    can_delete: mine || (isAdmin(session) && sharedActive),
    can_edit: isAdmin(session) && (mine || sharedActive),
  };
}

export function assertAdmin(session) {
  if (!isAdmin(session)) throw forbidden('Somente o administrador pode fazer isso.');
}
