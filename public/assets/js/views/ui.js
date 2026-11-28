/**
 * Financinhas — views/ui.js
 * Componentes de interface reutilizados pelas vistas do painel. Tudo é criado
 * com dom.js (texto via textContent) — nenhum HTML é montado a partir de string.
 */

import { el, icon, clear, qs } from '../dom.js';
import { formatBRL, formatBps } from '../finance-math.js';
import { config } from '../config.js';

export const STATUS_META = Object.freeze({
  good: { icon: 'circle-check', label: 'Dentro da meta' },
  warn: { icon: 'triangle-alert', label: 'Atenção: pequeno desvio desfavorável' },
  bad: { icon: 'circle-x', label: 'Fora da meta' },
  neutral: { icon: 'minus', label: 'Sem base de comparação' },
});

export const SCOPE_LABELS = Object.freeze({
  individual: 'Meu Espaço Individual',
  couple: 'Espaço Compartilhado Casal',
});

/** Valor monetário em célula/linha (algarismos tabulares). */
export function money(cents, { compact = false, signDisplay = 'auto', className } = {}) {
  if (cents === null || cents === undefined) return el('span', { class: ['num', 'muted', className], text: '—' });
  return el('span', { class: ['num', className], text: formatBRL(cents, { compact, signDisplay }) });
}

/** Ícone de status com rótulo acessível (cor nunca é o único canal). */
export function statusIcon(status) {
  const meta = STATUS_META[status] ?? STATUS_META.neutral;
  return icon(meta.icon, { className: `status-icon status-icon--${status}`, title: meta.label });
}

/** Desvio de favorabilidade: seta + sinal + cor, com descrição acessível. */
export function deltaBadge(bps, status, { variant = 'pill' } = {}) {
  if (bps === null || bps === undefined) {
    return el('span', { class: variant === 'pill' ? 'delta delta--neutral' : 'dev dev--neutral', text: '—', title: 'Sem base de comparação' });
  }
  const text = formatBps(bps, { signDisplay: 'exceptZero' });
  const description = `${formatBps(Math.abs(bps))} ${bps >= 0 ? 'favorável' : 'desfavorável'}`;
  return el('span', {
    class: variant === 'pill' ? `delta delta--${status}` : `dev dev--${status}`,
    title: description,
  }, icon(Math.abs(bps) < 5 ? 'minus' : bps > 0 ? 'arrow-up' : 'arrow-down'), el('span', { text }), el('span', { class: 'visually-hidden', text: ` (${description})` }));
}

/**
 * Avatar: imagem servida do object storage (chave -> URL pública do bucket),
 * carregada sob demanda (loading="lazy"), com as iniciais por baixo como fallback.
 */
export function avatar(user, { size = 'md' } = {}) {
  const initials = (user?.short_name ?? user?.name ?? '?').slice(0, 1).toUpperCase();
  const pixels = size === 'sm' ? 22 : size === 'lg' ? 36 : 30;
  const node = el('span', { class: ['avatar', size === 'sm' ? 'avatar--sm' : size === 'lg' ? 'avatar--lg' : null], 'aria-hidden': 'true' },
    el('span', { class: 'avatar__initials', text: initials }));
  if (user?.avatar_key) {
    const image = el('img', {
      src: `${config.STORAGE.PUBLIC_BASE_URL}/${user.avatar_key}`,
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      width: pixels,
      height: pixels,
      referrerpolicy: 'no-referrer',
    });
    image.addEventListener('error', () => image.remove(), { once: true });
    node.append(image);
  }
  return node;
}

/** Pessoa: avatar + nome curto. */
export function person(user, { size = 'sm' } = {}) {
  if (!user) return el('span', { class: 'muted', text: '—' });
  return el('span', { class: 'person' }, avatar(user, { size }), el('span', { text: user.short_name ?? user.name }));
}

/** "Casal 50/50", "Casal 60/40 (renda)", "100% Lucas" ... */
export function splitRuleLabel(rule, membersById) {
  if (!rule) return 'Individual';
  const pct = (bps) => String(bps / 100).replace('.', ',');
  switch (rule.type) {
    case 'equal':
      return 'Casal 50/50';
    case 'income_ratio':
    case 'custom': {
      const parts = Object.keys(rule.weights_bps ?? {}).sort().map((id) => pct(rule.weights_bps[id]));
      return `Casal ${parts.join('/')}${rule.type === 'income_ratio' ? ' (renda)' : ''}`;
    }
    case 'owner':
      return `100% ${membersById.get(rule.user_id)?.short_name ?? 'de um membro'}`;
    default:
      return 'Casal';
  }
}

/** Badge de escopo de um lançamento. */
export function visibilityBadge(tx, membersById) {
  if (tx.visibility === 'private') {
    return el('span', { class: 'scope-badge scope-badge--private' }, icon('lock'), 'Individual · privado');
  }
  return el('span', { class: 'scope-badge scope-badge--shared' }, icon('users'), splitRuleLabel(tx.split_rule, membersById));
}

/** Badge de composição de uma categoria (linha do demonstrativo). */
export function compositionBadge(composition, membersById) {
  if (!composition || composition.count === 0) return el('span', { class: 'muted', text: '—' });
  if (composition.shared === 0) {
    return el('span', { class: 'scope-badge scope-badge--private', title: `${composition.private} lançamento(s) privado(s)` }, icon('lock'), 'Individual');
  }
  if (composition.private === 0) {
    const rules = Array.from(composition.rules.values());
    const text = rules.length === 1 ? splitRuleLabel(rules[0].rule, membersById) : 'Casal · regras mistas';
    const title = rules.map((entry) => `${splitRuleLabel(entry.rule, membersById)}: ${entry.count}`).join(' · ');
    return el('span', { class: 'scope-badge scope-badge--shared', title }, icon('users'), text);
  }
  return el('span', {
    class: 'scope-badge scope-badge--mixed',
    title: `${composition.shared} compartilhado(s) · ${composition.private} individual(is)`,
  }, icon('layers'), 'Misto');
}

/** Cartão com cabeçalho padrão. */
export function card({ title, subtitle, actions, className } = {}, ...body) {
  const header = el('header', { class: 'card__header' },
    el('div', {}, el('h2', { class: 'card__title', text: title }), subtitle ? el('p', { class: 'card__subtitle', text: subtitle }) : null),
    actions ?? null);
  return el('section', { class: ['card', className] }, header, el('div', { class: 'card__body' }, ...body));
}

/** Legenda: chave retangular para barras, chave de linha para linhas. */
export function legend(container, items) {
  clear(container);
  for (const item of items) {
    container.append(el('span', { class: 'legend-item' },
      el('span', { class: ['legend-key', item.kind === 'line' ? 'legend-key--line' : 'legend-key--rect'], style: { background: item.color } }),
      el('span', { text: item.label })));
  }
}

/** Tabela de dados (alternativa acessível aos gráficos). */
export function dataTable({ caption, columns, rows }) {
  return el('table', { class: 'data-table' },
    caption ? el('caption', { class: 'visually-hidden', text: caption }) : null,
    el('thead', {}, el('tr', {}, ...columns.map((column) => el('th', { scope: 'col', text: column })))),
    el('tbody', {}, ...rows.map((cells) => el('tr', {}, ...cells.map((cell, index) => (index === 0
      ? el('th', { scope: 'row', text: cell })
      : el('td', { class: 'num', text: cell })))))));
}

/** Estado vazio padronizado. */
export function emptyState(text, iconName = 'info') {
  return el('div', { class: 'empty-state' }, icon(iconName), el('p', { text }));
}

let toastRegion = null;

/** Notificação breve (região aria-live). */
export function toast(message, { type = 'info', timeout = 4500 } = {}) {
  toastRegion ??= qs('[data-toasts]');
  if (!toastRegion) return;
  const iconName = type === 'success' ? 'circle-check' : type === 'error' ? 'circle-alert' : 'info';
  const node = el('div', { class: ['toast', `toast--${type}`], role: type === 'error' ? 'alert' : 'status' }, icon(iconName), el('span', { text: message }));
  toastRegion.append(node);
  setTimeout(() => node.remove(), timeout);
}

/** Normaliza texto para busca sem acento/maiúsculas. */
export function normalizeText(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}
