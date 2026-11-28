/**
 * Financinhas — views/transaction-form.js
 * Formulário de novo lançamento (drawer).
 *
 *  - Valor digitado no padrão brasileiro e convertido para centavos inteiros.
 *  - Visibilidade explícita: privado (só o dono vê) ou compartilhado (casal),
 *    com regra de divisão e prévia das partes em centavos exatos.
 *  - Comprovante: tipo real validado pelos primeiros bytes do arquivo, envio
 *    direto ao object storage por URL pré-assinada (nunca Base64 no JSON).
 *  - Idempotência: a mesma Idempotency-Key é reaproveitada se o envio falhar e
 *    for repetido sem alterações — o servidor não duplica o lançamento.
 */

import { el, icon, clear, uid } from '../dom.js';
import { api, createIdempotencyKey, ApiError } from '../api.js';
import { tryParseBRLToCents, splitByRule, formatBRL, formatDecimal } from '../finance-math.js';
import { todayISO, isValidISODate } from '../format.js';
import { config } from '../config.js';
import { toast } from './ui.js';

const SIGNATURES = [
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', test: (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v) },
  { mime: 'image/webp', test: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 },
  { mime: 'application/pdf', test: (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d },
];

/** Descobre o tipo real do arquivo pelos "magic bytes" (não confia na extensão). */
export async function sniffMimeType(file) {
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  return SIGNATURES.find((signature) => signature.test(bytes))?.mime ?? null;
}

/** Valida tamanho, tipo declarado e tipo real do comprovante. */
export async function validateAttachment(file) {
  if (!file) return { ok: true };
  if (file.size === 0) return { ok: false, message: 'O arquivo está vazio.' };
  if (file.size > config.STORAGE.ATTACHMENT_MAX_BYTES) return { ok: false, message: 'O comprovante precisa ter até 5 MB.' };
  if (!config.STORAGE.ATTACHMENT_MIME_TYPES.includes(file.type)) return { ok: false, message: 'Formato não permitido. Use JPG, PNG, WebP ou PDF.' };
  const detected = await sniffMimeType(file);
  if (detected !== file.type) return { ok: false, message: 'O conteúdo do arquivo não corresponde ao formato informado.' };
  return { ok: true };
}

const KINDS = [
  { value: 'expense', title: 'Despesa', text: 'Saída que reduz o resultado', groups: ['fixed', 'variable'] },
  { value: 'income', title: 'Receita', text: 'Entrada de dinheiro', groups: ['income'] },
  { value: 'allocation', title: 'Aporte', text: 'Destino do resultado (reserva, investimento)', groups: ['allocation'] },
];
const GROUP_LABELS = { fixed: 'Despesas fixas', variable: 'Despesas variáveis', income: 'Receitas', allocation: 'Destino do resultado' };

function field(labelText, control, { hint, wide = false, id } = {}) {
  const errorId = uid('err');
  const hintId = hint ? uid('hint') : null;
  control.setAttribute('aria-describedby', [hintId, errorId].filter(Boolean).join(' '));
  if (id) control.id = id;
  const error = el('p', { class: 'form-field__error', id: errorId, hidden: true });
  const wrapper = el('div', { class: ['form-field', wide ? 'form-field--wide' : null] },
    el('label', { class: 'form-field__label', for: control.id, text: labelText }),
    control,
    hint ? el('p', { class: 'form-field__hint', id: hintId, text: hint }) : null,
    error);
  return { wrapper, control, error };
}

function radioCards(name, options, checkedValue, legendText) {
  const group = el('fieldset', { class: 'form-field form-field--wide' },
    el('legend', { class: 'form-field__label', text: legendText }));
  const cards = el('div', { class: 'radio-cards' });
  for (const option of options) {
    cards.append(el('label', { class: 'radio-card' },
      el('input', { type: 'radio', name, value: option.value, checked: option.value === checkedValue }),
      el('span', {}, el('span', { class: 'radio-card__title', text: option.title }), el('span', { class: 'radio-card__text', text: option.text }))));
  }
  const error = el('p', { class: 'form-field__error', hidden: true });
  group.append(cards, error);
  return { wrapper: group, error };
}

/**
 * Abre o formulário no drawer.
 * @param {object} ctx contexto do painel
 * @param {{accounts: object[], onCreated: (tx: object) => Promise<void>}} options
 */
export function openTransactionForm(ctx, { accounts, onCreated }) {
  const workspaceId = ctx.session.workspace.id;
  const viewerId = ctx.session.user.id;
  const partnerId = ctx.coupleMemberIds.find((id) => id !== viewerId) ?? null;
  const name = (id) => ctx.membersById.get(id)?.short_name ?? id;
  const ratio = ctx.session.workspace.split_defaults?.income_ratio_bps ?? {};
  const ratioText = ctx.coupleMemberIds.map((id) => String((ratio[id] ?? 0) / 100).replace('.', ',')).join('/');

  const submission = {
    idempotencyKey: createIdempotencyKey(),
    uploadKey: createIdempotencyKey(),
    lastPayload: null,
    uploaded: null,
    submitting: false,
  };

  /* ------------------------------ Campos ------------------------------ */
  const kind = radioCards('kind', KINDS, 'expense', 'Tipo de lançamento');
  const description = field('Descrição', el('input', { class: 'input', type: 'text', maxlength: 120, autocomplete: 'off', required: true, placeholder: 'Ex.: Compra no supermercado' }), { wide: true, id: uid('desc') });
  const amountInput = el('input', { class: 'input', type: 'text', inputmode: 'decimal', autocomplete: 'off', required: true, placeholder: '0,00' });
  const amount = field('Valor', el('div', { class: 'money-field' }, el('span', { class: 'money-field__prefix', 'aria-hidden': 'true', text: 'R$' }), amountInput), { hint: 'Use vírgula para os centavos. Guardado em centavos inteiros.' });
  // O rótulo aponta para o input real dentro do wrapper monetário.
  amountInput.id = uid('amount');
  amount.wrapper.querySelector('label').setAttribute('for', amountInput.id);
  amountInput.setAttribute('aria-describedby', amount.control.getAttribute('aria-describedby'));
  amount.control.removeAttribute('aria-describedby');

  const occurredOn = field('Data de competência', el('input', { class: 'input', type: 'date', required: true, value: todayISO() }), { hint: 'Mês em que o gasto/receita conta no demonstrativo.', id: uid('occ') });
  const settledOn = field('Data de pagamento (opcional)', el('input', { class: 'input', type: 'date' }), { hint: 'Liquidação no caixa — ex.: vencimento da fatura.', id: uid('set') });
  const category = field('Categoria', el('select', { class: 'select', required: true }), { id: uid('cat') });
  const visibility = radioCards('visibility', [
    { value: 'private', title: 'Privado', text: 'Só você vê. Entra apenas no seu espaço individual.' },
    { value: 'shared', title: 'Compartilhado', text: 'Visível ao casal, com autor e regra de divisão.' },
  ], ctx.filters.scope === 'couple' ? 'shared' : 'private', 'Visibilidade');
  const account = field('Conta/Carteira', el('select', { class: 'select', required: true }), { id: uid('acc') });
  const split = field('Regra de divisão', el('select', { class: 'select' },
    el('option', { value: 'equal', text: 'Meio a meio (50/50)' }),
    el('option', { value: 'income_ratio', text: `Proporcional à renda (${ratioText})` }),
    el('option', { value: `owner:${viewerId}`, text: `100% ${name(viewerId)}` }),
    partnerId ? el('option', { value: `owner:${partnerId}`, text: `100% ${name(partnerId)}` }) : null), { id: uid('split') });
  const splitPreview = el('p', { class: 'split-preview', 'aria-live': 'polite' });
  split.wrapper.append(splitPreview);
  const file = field('Comprovante (opcional)', el('input', { class: 'file-input', type: 'file', accept: config.STORAGE.ATTACHMENT_MIME_TYPES.join(',') }), {
    wide: true,
    hint: 'JPG, PNG, WebP ou PDF até 5 MB. Enviado direto ao armazenamento por URL temporária.',
    id: uid('file'),
  });

  const formError = el('p', { class: 'alert', role: 'alert', hidden: true });
  const status = el('p', { class: 'form-status', 'aria-live': 'polite' });
  const submit = el('button', { class: 'btn btn--primary', type: 'submit' }, icon('check'), el('span', { text: 'Salvar lançamento' }));
  const cancel = el('button', { class: 'btn btn--ghost', type: 'button', text: 'Cancelar' });
  cancel.addEventListener('click', () => ctx.drawer.close());

  const form = el('form', { class: 'form', novalidate: true },
    kind.wrapper,
    el('div', { class: 'form-grid' },
      description.wrapper,
      amount.wrapper,
      category.wrapper,
      occurredOn.wrapper,
      settledOn.wrapper),
    visibility.wrapper,
    el('div', { class: 'form-grid' }, account.wrapper, split.wrapper),
    file.wrapper,
    formError,
    el('div', { class: 'form-actions' }, status, cancel, submit));

  /* --------------------------- Comportamento --------------------------- */
  const currentKind = () => form.elements.namedItem('kind').value;
  const currentVisibility = () => form.elements.namedItem('visibility').value;

  const fillCategories = () => {
    const definition = KINDS.find((k) => k.value === currentKind());
    const select = category.control;
    const previous = select.value;
    clear(select);
    select.append(el('option', { value: '', text: 'Selecione…' }));
    for (const group of definition.groups) {
      const optgroup = el('optgroup', { label: GROUP_LABELS[group] });
      for (const item of ctx.categories.filter((c) => c.group === group).sort((a, b) => a.order - b.order)) {
        optgroup.append(el('option', { value: item.id, text: item.name }));
      }
      select.append(optgroup);
    }
    if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  };

  const fillAccounts = () => {
    const select = account.control;
    const previous = select.value;
    clear(select);
    const allowed = accounts.filter((item) => currentVisibility() === 'shared' || item.visibility === 'private');
    for (const item of allowed) select.append(el('option', { value: item.id, text: item.name }));
    if (allowed.some((item) => item.id === previous)) select.value = previous;
    split.wrapper.hidden = currentVisibility() !== 'shared';
  };

  const currentRule = () => {
    const value = split.control.value;
    if (value === 'equal') return { type: 'equal' };
    if (value === 'income_ratio') return { type: 'income_ratio', weights_bps: { ...ratio } };
    return { type: 'owner', user_id: value.split(':')[1] };
  };

  const updatePreview = () => {
    const parsed = tryParseBRLToCents(amountInput.value);
    if (currentVisibility() !== 'shared' || !parsed.ok || parsed.cents <= 0) {
      splitPreview.textContent = 'Informe o valor para ver as partes de cada um.';
      return;
    }
    const shares = splitByRule(parsed.cents, currentRule(), ctx.coupleMemberIds);
    splitPreview.textContent = `Partes: ${shares.map((share) => `${name(share.user_id)} ${formatBRL(share.cents)}`).join(' · ')}`;
  };

  form.addEventListener('change', (event) => {
    if (event.target.name === 'kind') fillCategories();
    if (event.target.name === 'visibility') fillAccounts();
    updatePreview();
  });
  amountInput.addEventListener('input', updatePreview);
  amountInput.addEventListener('blur', () => {
    const parsed = tryParseBRLToCents(amountInput.value);
    if (parsed.ok && parsed.cents > 0) amountInput.value = formatDecimal(parsed.cents);
  });
  file.control.addEventListener('change', async () => {
    const chosen = file.control.files?.[0];
    const check = await validateAttachment(chosen);
    setError(file, check.ok ? null : check.message);
  });

  function setError(target, message) {
    const control = target === amount ? amountInput : target.control;
    target.error.textContent = message ?? '';
    target.error.hidden = !message;
    if (control) control.setAttribute('aria-invalid', String(Boolean(message)));
  }

  const fieldMap = { description, amount_cents: amount, occurred_on: occurredOn, settled_on: settledOn, category_id: category, account_id: account, split_rule: split, attachment_id: file };

  async function collect() {
    const errors = {};
    const text = description.control.value.trim();
    if (text.length === 0) errors.description = 'Descreva o lançamento.';
    else if (text.length > 120) errors.description = 'Use no máximo 120 caracteres.';

    const parsed = tryParseBRLToCents(amountInput.value);
    if (!parsed.ok) errors.amount_cents = parsed.error.message;
    else if (parsed.cents <= 0) errors.amount_cents = 'O valor deve ser maior que zero.';

    if (!isValidISODate(occurredOn.control.value)) errors.occurred_on = 'Informe uma data válida.';
    if (settledOn.control.value && !isValidISODate(settledOn.control.value)) errors.settled_on = 'Informe uma data válida.';
    if (!category.control.value) errors.category_id = 'Escolha uma categoria.';
    if (!account.control.value) errors.account_id = 'Escolha uma conta.';

    const chosen = file.control.files?.[0] ?? null;
    const check = await validateAttachment(chosen);
    if (!check.ok) errors.attachment_id = check.message;

    const shared = currentVisibility() === 'shared';
    return {
      errors: Object.keys(errors).length ? errors : null,
      file: chosen,
      payload: {
        kind: currentKind(),
        category_id: category.control.value,
        description: text,
        amount_cents: parsed.ok ? parsed.cents : 0,
        occurred_on: occurredOn.control.value,
        settled_on: settledOn.control.value || null,
        account_id: account.control.value,
        visibility: currentVisibility(),
        split_rule: shared ? currentRule() : null,
      },
    };
  }

  function showErrors(errors) {
    for (const [key, message] of Object.entries(errors)) {
      if (fieldMap[key]) setError(fieldMap[key], message);
    }
    const firstKey = Object.keys(fieldMap).find((key) => errors[key]);
    const target = firstKey === 'amount_cents' ? amountInput : fieldMap[firstKey]?.control;
    target?.focus();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submission.submitting) return; // além da idempotência, bloqueia o duplo clique na origem
    formError.hidden = true;
    Object.values(fieldMap).forEach((target) => setError(target, null));

    const { errors, file: chosenFile, payload } = await collect();
    if (errors) {
      showErrors(errors);
      return;
    }

    submission.submitting = true;
    submit.disabled = true;
    form.setAttribute('aria-busy', 'true');
    try {
      let attachmentId = null;
      if (chosenFile) {
        const signature = `${chosenFile.name}:${chosenFile.size}:${chosenFile.lastModified}`;
        if (submission.uploaded?.signature === signature) {
          attachmentId = submission.uploaded.attachmentId;
        } else {
          status.textContent = 'Solicitando URL pré-assinada de upload…';
          const upload = await api.createAttachmentUpload(workspaceId, { mimeType: chosenFile.type, sizeBytes: chosenFile.size }, { idempotencyKey: submission.uploadKey });
          status.textContent = 'Enviando comprovante direto para o armazenamento…';
          await api.uploadToPresignedUrl(upload, chosenFile);
          submission.uploaded = { signature, attachmentId: upload.attachment_id };
          submission.uploadKey = createIdempotencyKey();
          attachmentId = upload.attachment_id;
        }
      }

      const body = { ...payload, attachment_id: attachmentId };
      const serialized = JSON.stringify(body);
      // Conteúdo diferente exige chave nova; repetição idêntica reutiliza a mesma chave.
      if (submission.lastPayload !== null && submission.lastPayload !== serialized) submission.idempotencyKey = createIdempotencyKey();
      submission.lastPayload = serialized;

      status.textContent = 'Salvando lançamento…';
      const result = await api.createTransaction(workspaceId, body, { idempotencyKey: submission.idempotencyKey });
      toast(result.idempotent_replay
        ? 'Este lançamento já estava registrado: a repetição foi ignorada, nada foi duplicado.'
        : 'Lançamento salvo com sucesso.', { type: 'success' });
      ctx.drawer.close();
      await onCreated(result.transaction);
    } catch (error) {
      status.textContent = '';
      if (error instanceof ApiError && error.code === 'VALIDATION_FAILED' && error.details?.fields) {
        showErrors(error.details.fields);
      } else {
        formError.textContent = `${error.message}${error.requestId ? ` (referência: ${error.requestId})` : ''} Você pode tentar de novo com segurança: o envio é idempotente.`;
        formError.hidden = false;
      }
    } finally {
      submission.submitting = false;
      submit.disabled = false;
      form.removeAttribute('aria-busy');
    }
  });

  fillCategories();
  fillAccounts();
  updatePreview();

  ctx.drawer.open({
    title: 'Novo lançamento',
    eyebrow: ctx.filters.scope === 'couple' ? 'Espaço Compartilhado Casal' : 'Meu Espaço Individual',
    content: form,
  });
  description.control.focus();
}
