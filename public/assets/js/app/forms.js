/**
 * Formulários do app (lançamento, caixinha, movimentos, senha, convites,
 * categorias). Todos os valores trafegam em centavos inteiros.
 */

import { el, icon } from '../dom.js';
import { api } from '../api.js';
import { formatDate, formatDateTime, todayISO, isValidISODate } from '../format.js';
import { derivePasswordKey, passwordProblem } from '../password-key.js';
import {
  money, moneyField, toast, formError, setBusy, segmented, newId, yesterdayISO, confirmDialog,
} from './ui.js';

export const INVESTMENT_KINDS = Object.freeze([
  { value: 'reserva', emoji: '🛟', label: 'Reserva de emergência' },
  { value: 'renda_fixa', emoji: '🏦', label: 'Renda fixa (CDB, LCI…)' },
  { value: 'tesouro', emoji: '🏛️', label: 'Tesouro Direto' },
  { value: 'acoes', emoji: '📊', label: 'Ações e FIIs' },
  { value: 'previdencia', emoji: '🧓', label: 'Previdência' },
  { value: 'cripto', emoji: '🪙', label: 'Cripto' },
  { value: 'objetivo', emoji: '🎯', label: 'Objetivo (viagem, carro…)' },
  { value: 'outro', emoji: '📦', label: 'Outro' },
]);

export const kindInfo = (kind) => INVESTMENT_KINDS.find((item) => item.value === kind) ?? INVESTMENT_KINDS.at(-1);

function dateField(initial = todayISO()) {
  const input = el('input', { class: 'input', type: 'date', name: 'date', value: initial, max: '2100-12-31', min: '2000-01-01', 'aria-label': 'Data' });
  const quick = el('div', { class: 'chips', role: 'group', 'aria-label': 'Atalhos de data' });
  const options = [['Hoje', todayISO()], ['Ontem', yesterdayISO()]];
  const sync = () => {
    for (const chip of quick.children) chip.setAttribute('aria-pressed', String(chip.dataset.date === input.value));
  };
  for (const [label, value] of options) {
    const chip = el('button', { class: 'chip', type: 'button', dataset: { date: value }, text: label });
    chip.addEventListener('click', () => {
      input.value = value;
      sync();
    });
    quick.append(chip);
  }
  input.addEventListener('change', sync);
  sync();
  return {
    wrapper: el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Data' }), quick, input),
    get value() { return input.value; },
  };
}

function visibilityField(ctx, initialShared) {
  const partnership = ctx.state.me.partnership;
  if (partnership?.status !== 'active') return { wrapper: null, get shared() { return false; } };
  let shared = initialShared;
  const control = segmented(
    [{ value: 'private', label: 'Só eu' }, { value: 'shared', label: `Nós dois (com ${partnership.partner.name})` }],
    shared ? 'shared' : 'private',
    { label: 'Quem vê', onChange: (value) => { shared = value === 'shared'; } },
  );
  return {
    wrapper: el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Quem vê' }), control,
      el('span', { class: 'field__hint', text: '"Só eu" é privado: ninguém mais vê, nem o administrador.' })),
    get shared() { return shared; },
  };
}

function submitButton(label) {
  return el('button', { class: 'btn btn--primary btn--block', type: 'submit', text: label });
}

/* ------------------------------------------------------------------------ */
/* Lançamento (entrada / saída)                                              */
/* ------------------------------------------------------------------------ */

export function openEntryForm(ctx, { kind: initialKind = 'expense', entry = null } = {}) {
  const editing = Boolean(entry);
  const id = entry?.id ?? newId(); // mesmo id em reenvios: o servidor não duplica
  let kind = entry?.kind ?? initialKind;
  let categoryId = entry?.category.id ?? null;

  const amount = moneyField({ label: 'Valor', big: true, initialCents: entry?.amount_cents ?? 0 });
  const description = el('input', { class: 'input', type: 'text', name: 'description', maxlength: 120, placeholder: kind === 'expense' ? 'Ex.: compra do mês' : 'Ex.: salário de novembro', value: entry?.description ?? '' });
  const categories = el('div', { class: 'chips', role: 'group', 'aria-label': 'Categoria' });
  const date = dateField(entry?.occurred_on);
  const visibility = editing ? { wrapper: null, shared: entry.shared } : visibilityField(ctx, ctx.state.scope === 'couple');

  const paintCategories = () => {
    categories.replaceChildren();
    for (const category of ctx.state.me.categories.filter((c) => c.kind === kind)) {
      const chip = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(category.id === categoryId), dataset: { id: category.id } },
        el('span', { class: 'chip__emoji', 'aria-hidden': 'true', text: category.icon }), category.name);
      categories.append(chip);
    }
  };
  categories.addEventListener('click', (event) => {
    const chip = event.target instanceof Element ? event.target.closest('[data-id]') : null;
    if (!chip) return;
    categoryId = chip.dataset.id;
    for (const item of categories.children) item.setAttribute('aria-pressed', String(item === chip));
  });

  const kindControl = editing ? null : segmented(
    [{ value: 'expense', label: 'Saída', className: 'segmented__item--expense' }, { value: 'income', label: 'Entrada', className: 'segmented__item--income' }],
    kind,
    {
      label: 'Tipo',
      onChange: (value) => {
        kind = value;
        categoryId = null;
        description.placeholder = kind === 'expense' ? 'Ex.: compra do mês' : 'Ex.: salário de novembro';
        paintCategories();
      },
    },
  );
  paintCategories();

  const submit = submitButton(editing ? 'Salvar alterações' : 'Salvar');
  const form = el('form', { class: 'form', novalidate: true },
    kindControl,
    amount.wrapper,
    el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Categoria' }), categories),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Descrição (opcional)' }), description),
    date.wrapper,
    visibility.wrapper,
    submit);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    if (amount.cents <= 0) return formError(form, 'Digite o valor.');
    if (!categoryId) return formError(form, 'Escolha uma categoria.');
    if (!isValidISODate(date.value)) return formError(form, 'Escolha uma data válida.');
    formError(form, null);
    setBusy(submit, true);
    try {
      if (editing) {
        await api.updateEntry(id, { amount_cents: amount.cents, category_id: categoryId, occurred_on: date.value, description: description.value });
        toast('Lançamento atualizado.');
      } else {
        await api.createEntry({ id, kind, amount_cents: amount.cents, category_id: categoryId, occurred_on: date.value, description: description.value, shared: visibility.shared });
        toast(kind === 'expense' ? 'Saída registrada.' : 'Entrada registrada.');
      }
      ctx.sheet.close();
      ctx.refresh();
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });

  ctx.sheet.open(editing ? 'Editar lançamento' : 'Novo lançamento', form);
  requestAnimationFrame(() => amount.input.focus());
}

/** Detalhes de um lançamento (toque na linha). */
export function openEntryDetails(ctx, entry) {
  const details = el('dl', { class: 'details-list' },
    el('dt', { text: 'Valor' }), el('dd', { class: entry.kind === 'income' ? 'amount--income' : 'amount--expense', text: `${entry.kind === 'income' ? '+' : '−'} ${money(entry.amount_cents)}` }),
    el('dt', { text: 'Categoria' }), el('dd', { text: `${entry.category.icon} ${entry.category.name}` }),
    el('dt', { text: 'Data' }), el('dd', { text: formatDate(entry.occurred_on) }),
    entry.description ? el('dt', { text: 'Descrição' }) : null, entry.description ? el('dd', { text: entry.description }) : null,
    el('dt', { text: 'Quem vê' }), el('dd', { text: entry.shared ? 'Nós dois' : 'Só você (privado)' }),
    el('dt', { text: 'Lançado por' }), el('dd', { text: `${entry.author.name} · ${formatDateTime(entry.created_at)}` }),
    entry.updated_at !== entry.created_at ? el('dt', { text: 'Alterado em' }) : null,
    entry.updated_at !== entry.created_at ? el('dd', { text: formatDateTime(entry.updated_at) }) : null);

  const actions = el('div', { class: 'actions-row' });
  if (entry.can_edit) {
    const edit = el('button', { class: 'btn btn--ghost', type: 'button' }, icon('pencil'), 'Editar');
    edit.addEventListener('click', () => openEntryForm(ctx, { entry }));
    actions.append(edit);
  }
  if (entry.can_delete) {
    const remove = el('button', { class: 'btn btn--danger', type: 'button' }, icon('trash-2'), 'Remover');
    remove.addEventListener('click', () => removeEntry(ctx, entry));
    actions.append(remove);
  }
  ctx.sheet.open(entry.description || entry.category.name, details,
    actions.childElementCount ? actions : el('p', { class: 'form-hint', text: 'Somente quem lançou (ou o administrador, nos itens do casal) pode remover.' }));
}

export async function removeEntry(ctx, entry) {
  const ok = await confirmDialog({
    title: 'Remover lançamento?',
    text: `${entry.description || entry.category.name} — ${money(entry.amount_cents)}`,
    okLabel: 'Remover',
  });
  if (!ok) return;
  try {
    await api.deleteEntry(entry.id);
    ctx.sheet.close();
    ctx.refresh();
    toast('Lançamento removido.', {
      actionLabel: 'Desfazer',
      onAction: async () => {
        try {
          await api.restoreEntry(entry.id);
          ctx.refresh();
        } catch (error) {
          toast(error.message, { type: 'error' });
        }
      },
    });
  } catch (error) {
    toast(error.message, { type: 'error' });
  }
}

/* ------------------------------------------------------------------------ */
/* Caixinhas de investimento                                                 */
/* ------------------------------------------------------------------------ */

export function openInvestmentForm(ctx, { preset } = {}) {
  const id = newId();
  let kind = preset?.kind ?? 'reserva';
  const name = el('input', { class: 'input', type: 'text', name: 'name', maxlength: 40, required: true, value: preset?.name ?? '', placeholder: 'Ex.: Reserva de emergência' });
  const kinds = el('div', { class: 'chips', role: 'group', 'aria-label': 'Tipo' });
  for (const item of INVESTMENT_KINDS) {
    kinds.append(el('button', { class: 'chip', type: 'button', 'aria-pressed': String(item.value === kind), dataset: { kind: item.value } },
      el('span', { class: 'chip__emoji', 'aria-hidden': 'true', text: item.emoji }), item.label));
  }
  kinds.addEventListener('click', (event) => {
    const chip = event.target instanceof Element ? event.target.closest('[data-kind]') : null;
    if (!chip) return;
    kind = chip.dataset.kind;
    for (const item of kinds.children) item.setAttribute('aria-pressed', String(item === chip));
    if (!name.value.trim()) name.value = kindInfo(kind).label.replace(/ \(.+\)$/, '');
  });
  const goal = moneyField({ label: 'Meta (opcional)', name: 'goal', hint: 'Quanto você quer juntar nessa caixinha.' });
  const initial = moneyField({ label: 'Quanto já tem guardado? (opcional)', name: 'initial', hint: 'Entra como saldo inicial: não conta como investido neste mês.' });
  const visibility = visibilityField(ctx, ctx.state.scope === 'couple');
  const submit = submitButton('Criar caixinha');
  const form = el('form', { class: 'form', novalidate: true },
    el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Tipo' }), kinds),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Nome' }), name),
    goal.wrapper, initial.wrapper, visibility.wrapper, submit);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!name.value.trim()) return formError(form, 'Dê um nome para a caixinha.');
    formError(form, null);
    setBusy(submit, true);
    try {
      await api.createInvestment({ id, name: name.value, kind, goal_cents: goal.cents > 0 ? goal.cents : null, shared: visibility.shared });
      if (initial.cents > 0) {
        await api.addMove(id, { id: newId(), type: 'inicial', amount_cents: initial.cents, occurred_on: todayISO(), note: 'Saldo inicial' });
      }
      toast('Caixinha criada.');
      ctx.sheet.close();
      ctx.refresh();
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });
  ctx.sheet.open('Nova caixinha', form);
}

const MOVE_TEXT = {
  aporte: { title: 'Aportar', button: 'Guardar', done: 'Aporte registrado.' },
  resgate: { title: 'Resgatar', button: 'Resgatar', done: 'Resgate registrado.' },
};

export function openMoveForm(ctx, investment, type) {
  const id = newId();
  const text = MOVE_TEXT[type];
  const amount = moneyField({ label: 'Valor', big: true });
  const date = dateField();
  const note = el('input', { class: 'input', type: 'text', maxlength: 80, placeholder: 'Opcional' });
  const submit = submitButton(text.button);
  const form = el('form', { class: 'form', novalidate: true },
    el('p', { class: 'form-hint', text: `Saldo atual: ${money(investment.balance_cents)}` }),
    amount.wrapper, date.wrapper,
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Observação' }), note),
    submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    if (amount.cents <= 0) return formError(form, 'Digite o valor.');
    if (type === 'resgate' && amount.cents > investment.balance_cents) return formError(form, 'O valor é maior que o saldo da caixinha.');
    formError(form, null);
    setBusy(submit, true);
    try {
      await api.addMove(investment.id, { id, type, amount_cents: amount.cents, occurred_on: date.value, note: note.value });
      toast(text.done);
      ctx.sheet.close();
      ctx.refresh();
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });
  ctx.sheet.open(`${text.title} · ${investment.name}`, form);
  requestAnimationFrame(() => amount.input.focus());
}

/** "Atualizar saldo": informa quanto há hoje; a diferença vira rendimento ou perda. */
export function openUpdateBalanceForm(ctx, investment) {
  const id = newId();
  const amount = moneyField({ label: 'Quanto tem hoje nessa caixinha?', big: true, initialCents: investment.balance_cents });
  const submit = submitButton('Atualizar');
  const form = el('form', { class: 'form', novalidate: true },
    el('p', { class: 'form-hint', text: 'Veja o valor atual no app do banco ou da corretora. A diferença entra como rendimento (ou perda).' }),
    amount.wrapper, submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const diff = amount.cents - investment.balance_cents;
    if (diff === 0) {
      toast('O saldo já está atualizado.');
      ctx.sheet.close();
      return;
    }
    setBusy(submit, true);
    try {
      await api.addMove(investment.id, {
        id, type: diff > 0 ? 'rendimento' : 'perda', amount_cents: Math.abs(diff), occurred_on: todayISO(), note: 'Atualização de saldo',
      });
      toast(diff > 0 ? `Rendimento de ${money(diff)} registrado.` : `Perda de ${money(-diff)} registrada.`);
      ctx.sheet.close();
      ctx.refresh();
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });
  ctx.sheet.open(`Atualizar saldo · ${investment.name}`, form);
}

/* ------------------------------------------------------------------------ */
/* Senha e administração                                                     */
/* ------------------------------------------------------------------------ */

export function openPasswordForm(ctx) {
  const current = el('input', { class: 'input', type: 'password', autocomplete: 'current-password', required: true });
  const next = el('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true });
  const confirm = el('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true });
  const submit = submitButton('Trocar senha');
  const form = el('form', { class: 'form', novalidate: true },
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Senha atual' }), current),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Nova senha' }), next, el('span', { class: 'field__hint', text: 'Pelo menos 10 caracteres.' })),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Repita a nova senha' }), confirm),
    submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const problem = passwordProblem(next.value);
    if (problem) return formError(form, problem);
    if (next.value !== confirm.value) return formError(form, 'As senhas novas não são iguais.');
    formError(form, null);
    setBusy(submit, true, 'Protegendo…');
    try {
      const email = ctx.state.me.user.email;
      const [currentKey, newKey] = [await derivePasswordKey(email, current.value), await derivePasswordKey(email, next.value)];
      await api.changePassword({ currentKey, newKey });
      toast('Senha trocada. Outros aparelhos precisarão entrar de novo.');
      ctx.sheet.close();
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });
  ctx.sheet.open('Trocar senha', form);
}

/** Mostra o código gerado com a mensagem pronta para enviar. */
export function showCode(ctx, { name, email, code, expiresAt, purpose }) {
  const link = `${location.origin}/entrar?codigo`;
  const message = purpose === 'invite'
    ? `Oi, ${name}! Seu acesso ao Financinhas: abra ${link}, toque em "Tenho um código", use o e-mail ${email} e o código ${code}. Ele vale até ${formatDateTime(expiresAt)}.`
    : `Oi, ${name}! Para criar uma nova senha no Financinhas: abra ${link}, toque em "Tenho um código", use o e-mail ${email} e o código ${code}. Ele vale até ${formatDateTime(expiresAt)}.`;
  const copy = el('button', { class: 'btn btn--primary btn--block', type: 'button' }, icon('copy'), 'Copiar mensagem');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(message);
      toast('Mensagem copiada. Envie para a pessoa.');
    } catch {
      toast('Não foi possível copiar. Selecione o código e copie manualmente.', { type: 'error' });
    }
  });
  ctx.sheet.open(purpose === 'invite' ? 'Convite criado' : 'Código de nova senha',
    el('div', { class: 'code-box' },
      el('span', { class: 'field__label', text: `Código para ${name}` }),
      el('span', { class: 'code-box__code', text: code }),
      el('span', { class: 'field__hint', text: `Vale até ${formatDateTime(expiresAt)} e funciona uma única vez.` })),
    el('p', { class: 'form-hint', text: 'Por segurança, este código não aparece de novo. Envie para a pessoa por um canal de confiança (ex.: WhatsApp).' }),
    el('p', { class: 'notice', text: message }),
    copy);
}

export function openInviteForm(ctx) {
  const name = el('input', { class: 'input', type: 'text', maxlength: 60, required: true, placeholder: 'Ex.: Marina' });
  const email = el('input', { class: 'input', type: 'email', inputmode: 'email', autocomplete: 'off', required: true, placeholder: 'email@exemplo.com' });
  const submit = submitButton('Gerar convite');
  const form = el('form', { class: 'form', novalidate: true },
    el('p', { class: 'form-hint', text: 'A pessoa entra como membro: pode adicionar e remover os próprios lançamentos. Ela terá um espaço próprio e privado.' }),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Nome' }), name),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'E-mail' }), email),
    submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    setBusy(submit, true, 'Gerando…');
    try {
      const result = await api.invite({ name: name.value, email: email.value });
      ctx.refresh();
      showCode(ctx, { name: result.user.name, email: result.user.email, code: result.code, expiresAt: result.expires_at, purpose: 'invite' });
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });
  ctx.sheet.open('Convidar pessoa', form);
}

export function openCategoryForm(ctx, { category = null, onSaved } = {}) {
  let kind = category?.kind ?? 'expense';
  const name = el('input', { class: 'input', type: 'text', maxlength: 40, required: true, value: category?.name ?? '' });
  const emoji = el('input', { class: 'input', type: 'text', maxlength: 8, value: category?.icon ?? '', placeholder: 'Ex.: 🍕' });
  const submit = submitButton(category ? 'Salvar' : 'Criar categoria');
  const form = el('form', { class: 'form', novalidate: true },
    category ? null : segmented([{ value: 'expense', label: 'Saída' }, { value: 'income', label: 'Entrada' }], kind, { label: 'Tipo', onChange: (v) => { kind = v; } }),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Nome' }), name),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Emoji' }), emoji),
    submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    setBusy(submit, true);
    try {
      if (category) await api.updateCategory(category.id, { name: name.value, icon: emoji.value || '•' });
      else await api.createCategory({ kind, name: name.value, icon: emoji.value || '•' });
      toast('Categoria salva.');
      ctx.sheet.close();
      await onSaved?.();
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });
  ctx.sheet.open(category ? 'Editar categoria' : 'Nova categoria', form);
}
