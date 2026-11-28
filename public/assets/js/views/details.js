/**
 * Financinhas — views/details.js
 * Conteúdo do drawer de detalhes:
 *  - categoria do mês (todos os lançamentos que formam a linha da tabela);
 *  - lançamento individual (metadados de auditoria, divisão e comprovante);
 *  - acerto de contas do casal.
 *
 * Comprovantes: o JSON nunca traz o arquivo nem uma URL permanente. Ao clicar
 * em "Gerar link temporário", a API valida a permissão e devolve uma URL
 * pré-assinada de curta duração; a imagem só é baixada nesse momento.
 */

import { el, icon, clear, safeUrl } from '../dom.js';
import { api } from '../api.js';
import { formatBRL, formatBps, negateCents } from '../finance-math.js';
import { formatDate, formatDateTime, formatCountdown, formatBytes, monthLongLabel } from '../format.js';
import { categoryComposition, computeSettlement } from '../statements.js';
import { money, person, splitRuleLabel, visibilityBadge, compositionBadge, deltaBadge, emptyState, SCOPE_LABELS } from './ui.js';

const KIND_LABELS = { income: 'Receita', expense: 'Despesa', allocation: 'Aporte' };
const FIELD_LABELS = { amount_cents: 'valor', description: 'descrição', category_id: 'categoria', occurred_on: 'competência', visibility: 'visibilidade' };

function signedForKind(tx, cents) {
  return tx.kind === 'expense' ? negateCents(cents) : cents;
}

function scopeEyebrow(ctx) {
  return `${monthLongLabel(ctx.filters.year, ctx.filters.month)} · ${SCOPE_LABELS[ctx.filters.scope]}`;
}

/* ------------------------------------------------------------------------ */
/* Comprovante com URL pré-assinada                                          */
/* ------------------------------------------------------------------------ */

function attachmentBlock(ctx, tx) {
  const attachment = tx.attachment;
  const container = el('div', { class: 'attachment' });
  const result = el('div', { class: 'attachment__result' });
  const mimeLabel = attachment.mime_type === 'application/pdf' ? 'PDF' : attachment.mime_type.replace('image/', '').toUpperCase();

  const button = el('button', { class: 'btn btn--subtle', type: 'button' }, icon('link'), 'Gerar link temporário');
  let timer = null;
  let objectUrl = null;

  const reset = () => {
    clearInterval(timer);
    timer = null;
    clear(result);
  };
  ctx.drawer.onCleanup(reset);

  button.addEventListener('click', async () => {
    reset();
    button.disabled = true;
    result.append(el('p', { class: 'form-status', text: 'Validando permissão e gerando link temporário…' }));
    try {
      const signed = await api.getAttachmentUrl(attachment.id);
      clear(result);
      const url = safeUrl(signed.url);
      if (!url) throw new Error('URL de comprovante inválida.');
      objectUrl = url.startsWith('blob:') ? url : null;

      const expiresAt = new Date(signed.expires_at).getTime();
      const expiry = el('span', { class: 'attachment__expiry' }, icon('clock'), el('span'));
      const tick = () => {
        const seconds = Math.round((expiresAt - Date.now()) / 1000);
        if (seconds <= 0) {
          reset();
          result.append(el('p', { class: 'form-status' }, 'Link expirado. Gere um novo para visualizar novamente.'));
          return;
        }
        expiry.lastChild.textContent = `Link expira em ${formatCountdown(seconds)}`;
      };
      tick();
      timer = setInterval(tick, 1000);

      const preview = signed.mime_type === 'application/pdf'
        ? el('a', { class: 'btn btn--ghost', href: url, target: '_blank', rel: 'noopener noreferrer' }, icon('external-link'), 'Abrir PDF (link temporário)')
        : el('img', {
          class: 'attachment__preview',
          src: url,
          alt: `Comprovante de “${tx.description}”`,
          loading: 'lazy',
          decoding: 'async',
          referrerpolicy: 'no-referrer',
        });

      result.append(
        expiry,
        preview,
        el('dl', { class: 'meta-grid' },
          el('div', { class: 'meta-grid__wide' }, el('dt', { text: 'Chave no object storage (R2)' }), el('dd', {}, el('code', { class: 'code', text: signed.storage_key }))),
          el('div', { class: 'meta-grid__wide' }, el('dt', { text: 'attachment_url (pré-assinada, uso único na sessão)' }), el('dd', {}, el('code', { class: 'code', text: objectUrl ? 'blob: (upload local da demonstração)' : `${url.slice(0, 96)}…` })))),
      );
    } catch (error) {
      clear(result);
      result.append(el('p', { class: 'form-field__error', text: error.message ?? 'Não foi possível gerar o link.' }));
    } finally {
      button.disabled = false;
    }
  });

  container.append(
    el('div', { class: 'attachment__head' },
      el('span', {}, icon('paperclip'), ` Comprovante · ${mimeLabel} · ${formatBytes(attachment.size_bytes)}`),
      button),
    result,
  );
  return container;
}

/* ------------------------------------------------------------------------ */
/* Histórico de auditoria (carregado sob demanda)                            */
/* ------------------------------------------------------------------------ */

function describeChange(change) {
  const field = FIELD_LABELS[change.field] ?? change.field;
  if (change.field === 'amount_cents') return `alterou o ${field} de ${formatBRL(change.from)} para ${formatBRL(change.to)}`;
  return `alterou a ${field} de “${change.from}” para “${change.to}”`;
}

function historyBlock(tx) {
  const list = el('ol', { class: 'audit__list' });
  const details = el('details', { class: 'audit' }, el('summary', { text: `Histórico de alterações (${tx.history_count})` }), list);
  let loaded = false;
  details.addEventListener('toggle', async () => {
    if (!details.open || loaded) return;
    loaded = true;
    list.append(el('li', { class: 'form-status', text: 'Carregando histórico…' }));
    try {
      const full = await api.getTransaction(tx.id);
      clear(list);
      for (const entry of full.history) {
        const action = entry.action === 'create'
          ? 'criou o lançamento'
          : entry.changes.map(describeChange).join('; ') || 'atualizou o lançamento';
        list.append(el('li', { class: 'audit__item' },
          el('strong', { text: entry.actor?.short_name ?? 'Usuário removido' }), ` ${action}`,
          el('div', { class: 'audit__when', text: formatDateTime(entry.at) })));
      }
    } catch (error) {
      loaded = false;
      clear(list);
      list.append(el('li', { class: 'form-field__error', text: error.message }));
    }
  });
  return details;
}

/* ------------------------------------------------------------------------ */
/* Cartão de lançamento                                                      */
/* ------------------------------------------------------------------------ */

export function transactionCard(ctx, tx) {
  const category = ctx.categoriesById.get(tx.category_id);
  const isShared = tx.visibility === 'shared';
  const scoped = ctx.filters.scope === 'couple' ? tx.amount_cents : tx.viewer_share_cents;
  const paidBy = !isShared ? null : tx.paid_by ? `${tx.paid_by.short_name} (conta pessoal)` : 'Caixa comum do casal';

  let settlement = 'Mesma data';
  if (!tx.settled_on) settlement = 'Pendente (fatura a vencer)';
  else if (tx.settled_on !== tx.occurred_on) settlement = formatDate(tx.settled_on);

  const shares = isShared
    ? tx.shares.map((share) => `${ctx.membersById.get(share.user_id)?.short_name ?? share.user_id} ${formatBRL(share.cents)} (${formatBps(share.bps, { fractionDigits: 0 })})`).join(' · ')
    : null;

  return el('article', { class: 'tx-card' },
    el('header', { class: 'tx-card__head' },
      el('div', {},
        el('h3', { class: 'tx-card__title', text: tx.description }),
        el('p', { class: 'tx-card__sub', text: `${formatDate(tx.occurred_on)} · ${category?.name ?? 'Sem categoria'} · ${tx.account?.name ?? '—'}` })),
      el('div', { class: 'tx-card__amount' },
        money(signedForKind(tx, scoped)),
        isShared && ctx.filters.scope === 'individual' ? el('small', { text: `Sua parte de ${formatBRL(tx.amount_cents)}` }) : null,
        isShared && ctx.filters.scope === 'couple' ? el('small', { text: `${KIND_LABELS[tx.kind]} do casal (100%)` }) : null)),
    el('div', { class: 'badges' },
      visibilityBadge(tx, ctx.membersById),
      tx.attachment ? el('span', { class: 'scope-badge scope-badge--private' }, icon('paperclip'), 'Com comprovante') : null,
      tx.version > 1 ? el('span', { class: 'scope-badge scope-badge--mixed' }, icon('history'), `Editado · v${tx.version}`) : null),
    el('dl', { class: 'meta-grid' },
      el('div', {}, el('dt', { text: 'Criado por (created_by)' }), el('dd', {}, person(tx.created_by), el('span', { class: 'muted', text: formatDateTime(tx.created_at) }))),
      el('div', {}, el('dt', { text: 'Atualizado em (updated_at)' }), el('dd', {}, person(tx.updated_by), el('span', { class: 'muted', text: formatDateTime(tx.updated_at) }))),
      el('div', {}, el('dt', { text: 'Competência' }), el('dd', { text: formatDate(tx.occurred_on) })),
      el('div', {}, el('dt', { text: 'Liquidação (caixa)' }), el('dd', { text: settlement })),
      isShared ? el('div', {}, el('dt', { text: 'Pago por' }), el('dd', { text: paidBy })) : null,
      el('div', {}, el('dt', { text: 'Regra de divisão (split_rule)' }), el('dd', { text: splitRuleLabel(tx.split_rule, ctx.membersById) })),
      shares ? el('div', { class: 'meta-grid__wide' }, el('dt', { text: 'Partes calculadas (centavos exatos)' }), el('dd', { class: 'num', text: shares })) : null),
    tx.attachment ? attachmentBlock(ctx, tx) : null,
    historyBlock(tx));
}

/* ------------------------------------------------------------------------ */
/* Drawer: categoria do mês                                                  */
/* ------------------------------------------------------------------------ */

export function openCategoryDetail(ctx, categoryId) {
  const category = ctx.categoriesById.get(categoryId);
  const row = ctx.model.rows.flatMap((r) => [r, ...r.children]).find((r) => r.categoryId === categoryId);
  const transactions = ctx.txMonth
    .filter((tx) => tx.category_id === categoryId)
    .sort((a, b) => (a.occurred_on === b.occurred_on ? a.id.localeCompare(b.id) : a.occurred_on < b.occurred_on ? 1 : -1));
  const composition = categoryComposition(transactions);

  const summary = el('dl', { class: 'summary-grid' },
    el('div', {}, el('dt', { text: 'Realizado' }), el('dd', {}, money(row?.actual ?? 0))),
    el('div', {}, el('dt', { text: ctx.comparisonShort }), el('dd', {}, money(row?.target ?? null))),
    el('div', {}, el('dt', { text: '% Desvio' }), el('dd', {}, deltaBadge(row?.variationBps ?? null, row?.status ?? 'neutral'))),
    el('div', {}, el('dt', { text: 'Realizado YTD' }), el('dd', {}, money(row?.ytdActual ?? 0))));

  const content = [
    summary,
    el('div', { class: 'badges' }, compositionBadge(composition, ctx.membersById),
      el('span', { class: 'chip', text: `${transactions.length} lançamento(s)` }),
      composition.attachments ? el('span', { class: 'chip' }, icon('paperclip'), `${composition.attachments} comprovante(s)`) : null),
    el('p', { class: 'section-label', text: 'Lançamentos que compõem esta linha' }),
  ];
  if (transactions.length === 0) content.push(emptyState('Nenhum lançamento nesta categoria no mês selecionado.'));
  else content.push(...transactions.map((tx) => transactionCard(ctx, tx)));

  ctx.drawer.open({ title: category?.name ?? 'Categoria', eyebrow: scopeEyebrow(ctx), content });
}

/* ------------------------------------------------------------------------ */
/* Drawer: lançamento                                                        */
/* ------------------------------------------------------------------------ */

export function openTransactionDetail(ctx, transactionId) {
  const tx = ctx.txYear.find((item) => item.id === transactionId);
  if (!tx) return;
  ctx.drawer.open({
    title: tx.description,
    eyebrow: `${KIND_LABELS[tx.kind]} · ${SCOPE_LABELS[ctx.filters.scope]}`,
    content: transactionCard(ctx, tx),
  });
}

/* ------------------------------------------------------------------------ */
/* Drawer: acerto de contas                                                  */
/* ------------------------------------------------------------------------ */

export function openSettlementDetail(ctx) {
  const settlement = computeSettlement(ctx.txMonth, ctx.coupleMemberIds);
  const name = (id) => ctx.membersById.get(id)?.short_name ?? id;
  const rows = settlement.members.map((member) => el('div', { class: 'settle__item' },
    el('span', { class: 'settle__label', text: name(member.userId) }),
    el('span', { class: 'settle__value num', text: formatBRL(member.balance, { signDisplay: 'exceptZero' }) }),
    el('span', { class: 'muted', text: `Pagou ${formatBRL(member.paid)} · parte devida ${formatBRL(member.owed)}` })));

  const content = [
    el('p', { class: 'card__subtitle', text: 'Considera as despesas compartilhadas pagas com conta pessoal. O que sai do caixa comum (conta conjunta e cartão do casal) já foi dividido no aporte e não entra no acerto.' }),
    el('div', { class: 'settle' }, ...rows),
    settlement.transfer
      ? el('p', { class: 'settle__transfer' }, icon('arrow-left-right'),
        el('span', {}, el('strong', { text: name(settlement.transfer.from) }), ' transfere ', el('strong', { class: 'num', text: formatBRL(settlement.transfer.cents) }), ' para ', el('strong', { text: name(settlement.transfer.to) }), ' e o mês fica zerado.'))
      : el('p', { class: 'settle__transfer' }, icon('circle-check'), 'Contas equilibradas: ninguém deve nada neste mês.'),
    el('p', { class: 'form-status', text: `${settlement.considered} lançamento(s) considerado(s). A transferência de acerto não é receita nem despesa: é registrada como movimentação entre membros e não altera o demonstrativo.` }),
  ];
  ctx.drawer.open({ title: 'Acerto de contas do casal', eyebrow: scopeEyebrow(ctx), content });
}
