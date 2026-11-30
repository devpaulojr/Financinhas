/**
 * Formulários do app (lançamento, caixinha, movimentos, senha, convites,
 * categorias). Todos os valores trafegam em centavos inteiros.
 */

import { el, icon } from '../dom.js';
import { api } from '../api.js';
import { formatDate, formatDateTime, todayISO, isValidISODate, MONTHS_SHORT } from '../format.js';
import { derivePasswordKey, passwordProblem } from '../password-key.js';
import { openReplicate, offerReplicate } from './replicate.js';
import {
  money, moneyField, toast, formError, setBusy, segmented, newId, yesterdayISO, confirmDialog,
  shiftMonth, monthNameShort, monthName, periodOf, cycleDayOf, currentPeriod, periodRangeLabel,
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

function dateField(initial = todayISO(), title = 'Data') {
  const input = el('input', { class: 'input', type: 'date', name: 'date', value: initial, max: '2100-12-31', min: '2000-01-01', 'aria-label': title });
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
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    quick.append(chip);
  }
  input.addEventListener('change', sync);
  sync();
  return {
    wrapper: el('div', { class: 'field' }, el('span', { class: 'field__label', text: title }), quick, input),
    get value() { return input.value; },
  };
}

const shortPeriod = (month) => `${MONTHS_SHORT[Number(month.slice(5, 7)) - 1]}/${month.slice(2, 4)}`;

/**
 * "Conta em": o mês (período) em que o valor entra nos totais — pode ser
 * diferente da data (ex.: salário pago em 28/11 que é de dezembro).
 * Começa no mês que está na tela. Se a data mudar, acompanha a data pelo dia
 * de virada da aba, até a pessoa escolher um mês na mão.
 */
function periodField(ctx, date, { initial = ctx.state.month, label = 'Conta em' } = {}) {
  const day = cycleDayOf(ctx);
  let period = initial;
  let manual = isValidISODate(date.value) && period !== periodOf(date.value, day);
  const listeners = [];
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': label });
  const note = el('p', { class: 'form-hint period-note' });
  const title = el('span', { class: 'field__label', text: label });
  function paint() {
    chips.replaceChildren();
    for (const option of [shiftMonth(period, -1), period, shiftMonth(period, 1)]) {
      const chip = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(option === period), dataset: { period: option }, text: shortPeriod(option) });
      chip.addEventListener('click', () => {
        manual = true;
        set(option);
      });
      chips.append(chip);
    }
    const range = periodRangeLabel(period, day);
    note.textContent = `${monthName(period)}${range ? `: de ${range}` : ''}${period === currentPeriod(ctx) ? ' (mês em andamento)' : ''}.`;
  }
  function set(value) {
    period = value;
    paint();
    for (const fn of listeners) fn(period);
  }
  date.wrapper.addEventListener('change', () => {
    if (!manual && isValidISODate(date.value)) set(periodOf(date.value, day));
  });
  paint();
  return {
    wrapper: el('div', { class: 'field period-field' }, title, chips, note),
    get value() { return period; },
    setLabel(text) { title.textContent = text; },
    onChange(fn) { listeners.push(fn); },
  };
}

/** Fora do mês em andamento da aba? Confirma antes de salvar. */
export async function confirmPeriod(ctx, period, what = 'Este lançamento') {
  const current = currentPeriod(ctx);
  if (period === current) return true;
  return confirmDialog({
    title: `Contar em ${monthName(period).toLowerCase()}?`,
    text: `${what} vai contar em ${monthName(period).toLowerCase()}, e não em ${monthName(current).toLowerCase()} (mês em andamento). Os totais de ${monthNameShort(current)} não mudam.`,
    okLabel: `Sim, em ${monthNameShort(period)}`,
    danger: false,
  });
}

/**
 * A aba atual decide onde o item é salvo: "Meu" (só você vê) ou "Nós dois".
 * As abas nunca se somam, então não há escolha extra para errar.
 */
function destination(ctx) {
  const partnership = ctx.state.me.partnership;
  const shared = ctx.state.scope === 'couple' && partnership?.status === 'active';
  return {
    shared,
    wrapper: el('p', { class: ['destination', shared ? 'destination--couple' : null] },
      icon(shared ? 'heart-handshake' : 'lock'),
      el('span', { text: shared ? `Vai para "Nós dois": você e ${partnership.partner.name} veem.` : 'Vai para "Meu": só você vê.' })),
  };
}

const COUNT_SHORTCUTS = [2, 3, 4, 6, 10, 12, 24, 36, 48];

/** "À vista" ou "Parcelado" (só para saídas novas). */
function paymentFields(amount, date, getPeriod = () => (date.value || todayISO()).slice(0, 7)) {
  const state = { mode: 'single', count: 2, amountIs: 'total' };
  const amountLabel = amount.wrapper.querySelector('.field__label');
  const dateLabel = date.wrapper.querySelector('.field__label');
  const countInput = el('input', { class: 'input input--count', type: 'number', inputmode: 'numeric', min: 2, max: 120, value: '2', 'aria-label': 'Número de parcelas' });
  const shortcuts = el('div', { class: 'chips', role: 'group', 'aria-label': 'Atalhos de parcelas' });
  for (const n of COUNT_SHORTCUTS) {
    const chip = el('button', { class: 'chip', type: 'button', dataset: { count: String(n) }, text: `${n}x` });
    chip.addEventListener('click', () => {
      countInput.value = String(n);
      sync();
    });
    shortcuts.append(chip);
  }
  const amountIs = segmented([{ value: 'total', label: 'Digitei o total' }, { value: 'each', label: 'Digitei a parcela' }], 'total', {
    label: 'O valor digitado é',
    onChange: (value) => {
      state.amountIs = value;
      sync();
    },
  });
  const preview = el('p', { class: 'notice plan-preview', 'aria-live': 'polite' });
  const box = el('div', { class: 'plan-box', hidden: true },
    el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Em quantas vezes?' }), shortcuts, countInput),
    el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'O valor digitado é' }), amountIs),
    preview);

  function sync() {
    const n = Number(countInput.value);
    state.count = n;
    for (const chip of shortcuts.children) chip.setAttribute('aria-pressed', String(Number(chip.dataset.count) === n));
    const plan = state.mode === 'plan';
    box.hidden = !plan;
    amountLabel.textContent = plan ? (state.amountIs === 'each' ? 'Valor de cada parcela' : 'Valor total') : 'Valor';
    dateLabel.textContent = plan ? '1ª parcela em' : 'Data';
    if (!plan) return;
    if (!Number.isInteger(n) || n < 2 || n > 120) {
      preview.textContent = 'Escolha de 2 a 120 parcelas.';
      return;
    }
    const cents = amount.cents;
    const each = state.amountIs === 'each' ? cents : Math.floor(cents / n);
    const total = state.amountIs === 'each' ? cents * n : cents;
    const firstMonth = getPeriod();
    const lastMonth = shiftMonth(firstMonth, n - 1);
    const rest = state.amountIs === 'each' ? 0 : total - each * n;
    preview.textContent = cents > 0
      ? `${n}x de ${money(each)}${rest ? ` (as ${rest} primeiras com 1 centavo a mais)` : ''} = ${money(total)}. Uma parcela por mês, de ${monthNameShort(firstMonth)}/${firstMonth.slice(0, 4)} a ${monthNameShort(lastMonth)}/${lastMonth.slice(0, 4)}. Você não precisa lançar de novo.`
      : `${n} parcelas mensais. Digite o valor acima.`;
  }
  countInput.addEventListener('input', sync);
  amount.input.addEventListener('input', sync);
  date.wrapper.addEventListener('click', () => requestAnimationFrame(sync));
  date.wrapper.addEventListener('change', sync);

  const control = segmented([{ value: 'single', label: 'À vista' }, { value: 'plan', label: 'Parcelado' }], 'single', {
    label: 'Forma de pagamento',
    onChange: (value) => {
      state.mode = value;
      sync();
    },
  });
  return {
    wrapper: el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Forma de pagamento' }), control),
    box,
    state,
    sync,
    reset() {
      state.mode = 'single';
      control.querySelector('[data-value="single"]').click();
    },
    show(visible) {
      control.parentElement.hidden = !visible;
    },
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
  const date = dateField(editing ? entry.occurred_on : todayISO());
  const period = periodField(ctx, date, { initial: editing ? entry.period : ctx.state.month });
  const target = editing ? { wrapper: null, shared: entry.shared } : destination(ctx);
  const payment = editing ? null : paymentFields(amount, date, () => period.value);
  period.onChange(() => payment?.sync());
  if (payment) {
    payment.box.addEventListener('click', () => requestAnimationFrame(() => period.setLabel(payment.state.mode === 'plan' ? '1ª parcela conta em' : 'Conta em')));
    payment.wrapper.addEventListener('click', () => requestAnimationFrame(() => period.setLabel(payment.state.mode === 'plan' ? '1ª parcela conta em' : 'Conta em')));
  }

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
        if (kind !== 'expense') payment.reset();
        payment.show(kind === 'expense');
        paintCategories();
      },
    },
  );
  paintCategories();
  payment?.show(kind === 'expense');

  const submit = submitButton(editing ? 'Salvar alterações' : 'Salvar');
  const form = el('form', { class: 'form', novalidate: true },
    kindControl,
    amount.wrapper,
    payment?.wrapper,
    payment?.box,
    el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Categoria' }), categories),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Descrição (opcional)' }), description),
    date.wrapper,
    period.wrapper,
    target.wrapper,
    submit);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    if (amount.cents <= 0) return formError(form, 'Digite o valor.');
    if (!categoryId) return formError(form, 'Escolha uma categoria.');
    if (!isValidISODate(date.value)) return formError(form, 'Escolha uma data válida.');
    const parcelado = payment?.state.mode === 'plan';
    const count = payment?.state.count;
    if (parcelado && (!Number.isInteger(count) || count < 2 || count > 120)) return formError(form, 'Escolha de 2 a 120 parcelas.');
    if (parcelado && payment.state.amountIs === 'total' && amount.cents < count) return formError(form, 'O total é pequeno demais para tantas parcelas.');
    formError(form, null);
    const changedPeriod = !editing || period.value !== entry.period;
    if (changedPeriod && !(await confirmPeriod(ctx, period.value, parcelado ? 'A 1ª parcela' : (kind === 'income' ? 'Esta entrada' : 'Esta saída')))) return;
    setBusy(submit, true);
    try {
      if (parcelado) {
        await api.createPlan({
          id, kind, category_id: categoryId, description: description.value, first_on: date.value, first_period: period.value, installments: count, shared: target.shared,
          ...(payment.state.amountIs === 'each' ? { installment_cents: amount.cents } : { total_cents: amount.cents }),
        });
        offerReplicate(ctx, `Parcelado em ${count}x. As próximas parcelas já estão nos meses seguintes.`, { plans: [id] }, period.value);
      } else if (editing) {
        await api.updateEntry(id, { amount_cents: amount.cents, category_id: categoryId, occurred_on: date.value, period: period.value, description: description.value });
        toast('Lançamento atualizado.');
      } else {
        await api.createEntry({ id, kind, amount_cents: amount.cents, category_id: categoryId, occurred_on: date.value, period: period.value, description: description.value, shared: target.shared });
        offerReplicate(ctx, kind === 'expense' ? 'Saída registrada.' : 'Entrada registrada.', { entries: [id] }, period.value);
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
    el('dt', { text: 'Conta em' }), el('dd', { text: monthName(entry.period) }),
    entry.replicated ? el('dt', { text: 'Nós dois' }) : null,
    entry.replicated ? el('dd', { text: 'Já replicado ✓ (a cópia é independente)' }) : null,
    entry.copy ? el('dt', { text: 'Origem' }) : null,
    entry.copy ? el('dd', { text: `Copiado do "Meu" de ${entry.author.name}` }) : null,
    entry.plan ? el('dt', { text: 'Parcela' }) : null,
    entry.plan ? el('dd', { text: entry.plan.number ? `${entry.plan.number} de ${entry.plan.of}` : 'Antecipação de parcelas' }) : null,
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
  const canReplicate = ctx.state.scope === 'me' && entry.mine && !entry.copy && !entry.shared && ctx.state.me.partnership?.status === 'active';
  if (canReplicate && !entry.replicated) {
    const replicate = el('button', { class: 'btn btn--soft', type: 'button' }, icon('share-2'), 'Replicar em "Nós dois"');
    replicate.addEventListener('click', () => openReplicate(ctx, { fromPeriod: entry.period, preselect: { entries: [entry.id] } }));
    actions.append(replicate);
  }
  if (entry.plan) {
    const open = el('button', { class: 'btn btn--soft', type: 'button' }, icon('list'), 'Ver parcelamento');
    open.addEventListener('click', () => openPlanDetails(ctx, entry.plan.id));
    actions.append(open);
  } else if (entry.can_delete) {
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
  const initial = moneyField({ label: 'Quanto já tem guardado? (opcional)', name: 'initial', hint: `Sai da sobra de ${monthNameShort(ctx.state.month)} (o mês na tela), como um aporte.` });
  const target = destination(ctx);
  const submit = submitButton('Criar caixinha');
  const form = el('form', { class: 'form', novalidate: true },
    el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Tipo' }), kinds),
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Nome' }), name),
    goal.wrapper, initial.wrapper, target.wrapper, submit);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!name.value.trim()) return formError(form, 'Dê um nome para a caixinha.');
    formError(form, null);
    setBusy(submit, true);
    try {
      await api.createInvestment({ id, name: name.value, kind, goal_cents: goal.cents > 0 ? goal.cents : null, shared: target.shared });
      if (initial.cents > 0) {
        await api.addMove(id, { id: newId(), type: 'inicial', amount_cents: initial.cents, occurred_on: todayISO(), period: ctx.state.month, note: 'Saldo inicial' });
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

/** Quanto ainda sobra no mês escolhido, na aba atual (entradas − saídas − investido). */
function leftoverHint(ctx, period) {
  const node = el('p', { class: 'notice', text: 'Calculando a sobra do mês…' });
  const tab = ctx.state.scope === 'couple' ? '"Nós dois"' : '"Meu"';
  const load = () => {
    const month = period.value;
    api.summary(ctx.state.scope, month).then((summary) => {
      if (period.value !== month) return;
      node.textContent = `Sobra de ${monthNameShort(month)} em ${tab} antes deste aporte: ${money(summary.leftover_cents)}. O aporte sai dessa sobra.`;
    }).catch(() => node.remove());
  };
  period.onChange(load);
  load();
  return node;
}

export function openMoveForm(ctx, investment, type) {
  const id = newId();
  const text = MOVE_TEXT[type];
  const amount = moneyField({ label: 'Valor', big: true });
  const date = dateField(todayISO());
  const period = periodField(ctx, date, { label: type === 'aporte' ? 'Desconta da entrada de' : 'Volta para a sobra de' });
  const note = el('input', { class: 'input', type: 'text', maxlength: 80, placeholder: 'Opcional' });
  const submit = submitButton(text.button);
  const form = el('form', { class: 'form', novalidate: true },
    el('p', { class: 'form-hint', text: `Saldo atual da caixinha: ${money(investment.balance_cents)}` }),
    amount.wrapper, date.wrapper, period.wrapper,
    type === 'aporte' ? leftoverHint(ctx, period) : null,
    el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Observação' }), note),
    submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    if (amount.cents <= 0) return formError(form, 'Digite o valor.');
    if (type === 'resgate' && amount.cents > investment.balance_cents) return formError(form, 'O valor é maior que o saldo da caixinha.');
    formError(form, null);
    if (!(await confirmPeriod(ctx, period.value, type === 'aporte' ? 'Este aporte' : 'Este resgate'))) return;
    setBusy(submit, true);
    try {
      await api.addMove(investment.id, { id, type, amount_cents: amount.cents, occurred_on: date.value, period: period.value, note: note.value });
      offerReplicate(ctx, text.done, { moves: [id] }, period.value);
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

/* ------------------------------------------------------------------------ */
/* Parcelamentos                                                             */
/* ------------------------------------------------------------------------ */

const monthYear = (month) => `${monthNameShort(month)}/${month.slice(0, 4)}`;

/**
 * Detalhes de um parcelamento, sempre em relação ao mês na tela: qual parcela
 * cai neste mês, quantas faltam depois e quando termina. Cada parcela entra
 * sozinha no mês dela — não há nada para "pagar" no app.
 */
export async function openPlanDetails(ctx, planId) {
  const month = ctx.state.month;
  let data;
  try {
    data = await api.plan(planId, month);
  } catch (error) {
    toast(error.message, { type: 'error' });
    return;
  }
  const { plan, entries } = data;
  const label = plan.description || plan.category.name;
  const notStarted = !plan.current_no && plan.first_period > month;
  const summary = el('dl', { class: 'details-list' },
    el('dt', { text: `Em ${monthNameShort(month)}` }),
    el('dd', { class: 'amount--expense', text: notStarted
      ? `Ainda não começou (1ª parcela em ${monthYear(plan.first_period)})`
      : plan.current_no ? `Parcela ${plan.current_no} de ${plan.installments} · ${money(plan.month_cents)}` : (plan.month_cents ? money(plan.month_cents) : 'Nenhuma parcela neste mês') }),
    el('dt', { text: 'Depois deste mês' }), el('dd', { text: plan.remaining_count ? `Faltam ${plan.remaining_count} · ${money(plan.remaining_cents)}` : 'Nenhuma: é a última' }),
    el('dt', { text: 'Período' }), el('dd', { text: `De ${monthYear(plan.first_period)} a ${monthYear(plan.last_period)}` }),
    el('dt', { text: 'Total' }), el('dd', { text: `${money(plan.total_cents)} em ${plan.installments}x de ${money(plan.installment_cents ?? 0)}` }),
    el('dt', { text: 'Categoria' }), el('dd', { text: `${plan.category.icon} ${plan.category.name}` }),
    el('dt', { text: 'Quem vê' }), el('dd', { text: plan.shared ? 'Nós dois' : 'Só você' }),
    el('dt', { text: 'Lançado por' }), el('dd', { text: plan.owner.name }));

  const rows = el('ul', { class: 'list' });
  for (const entry of entries) {
    const state = entry.current ? 'Neste mês' : entry.future ? 'Próximas' : 'Já passou';
    rows.append(el('li', { class: ['item', 'item--compact', !entry.future && !entry.current ? 'is-past' : null, entry.current ? 'is-current' : null] },
      el('span', { class: 'item__icon', 'aria-hidden': 'true', text: entry.current ? '📍' : entry.future ? '🗓️' : '✅' }),
      el('span', { class: 'item__main' },
        el('span', { class: 'item__title', text: entry.installment_no ? `Parcela ${entry.installment_no}/${plan.installments}` : 'Antecipação' }),
        el('span', { class: 'item__meta', text: `${monthYear(entry.period)} · ${state}` })),
      el('span', { class: 'item__amount', text: money(entry.amount_cents) }),
      el('span', { 'aria-hidden': 'true' })));
  }
  const list = el('details', { class: 'data-details' }, el('summary', { text: `Ver as ${entries.length} parcelas` }), rows);

  const actions = el('div', { class: 'actions-row' });
  if (plan.can_manage && plan.remaining_count > 0) {
    const anticipate = el('button', { class: 'btn btn--primary', type: 'button' }, icon('arrow-down-left'), 'Antecipar parcelas');
    anticipate.addEventListener('click', () => openAnticipateForm(ctx, plan, entries));
    const cancel = el('button', { class: 'btn btn--ghost', type: 'button' }, icon('x'), 'Cancelar as próximas');
    cancel.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Cancelar as próximas parcelas?',
        text: `${plan.remaining_count} parcela(s) de "${label}" depois de ${monthNameShort(month)} (${money(plan.remaining_cents)}) deixam de aparecer. As até ${monthNameShort(month)} continuam.`,
        okLabel: 'Cancelar parcelas',
      });
      if (!ok) return;
      await runPlanAction(ctx, () => api.cancelPlan(plan.id, 'future', month), 'Próximas parcelas canceladas.');
    });
    actions.append(anticipate, cancel);
  }
  if (plan.can_manage) {
    const remove = el('button', { class: 'btn btn--danger', type: 'button' }, icon('trash-2'), 'Excluir tudo');
    remove.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Excluir o parcelamento inteiro?',
        text: `Todas as parcelas de "${label}", inclusive as que já passaram, saem dos meses. Use só se lançou por engano.`,
        okLabel: 'Excluir',
      });
      if (!ok) return;
      await runPlanAction(ctx, () => api.cancelPlan(plan.id, 'all', month), 'Parcelamento excluído.');
    });
    actions.append(remove);
  }
  if (plan.mine && !plan.shared && !plan.copy && ctx.state.me.partnership?.status === 'active') {
    const replicate = el('button', { class: 'btn btn--soft', type: 'button' }, icon('share-2'), 'Replicar em "Nós dois"');
    replicate.addEventListener('click', async () => {
      openReplicate(ctx, { fromPeriod: plan.current_no ? month : plan.first_period, preselect: { plans: [plan.id] } });
    });
    actions.append(replicate);
  }
  ctx.sheet.open(`${plan.category.icon} ${label}`,
    el('p', { class: 'notice', text: 'Cada parcela entra sozinha no mês dela. Não precisa marcar como paga: ao avançar o mês, a próxima aparece.' }),
    summary,
    list,
    actions.childElementCount ? actions : el('p', { class: 'form-hint', text: 'Somente quem lançou (ou o administrador, no casal) antecipa ou cancela parcelas.' }));
}

async function runPlanAction(ctx, action, message) {
  try {
    await action();
    toast(message);
    ctx.sheet.close();
    ctx.refresh();
  } catch (error) {
    toast(error.message, { type: 'error' });
  }
}

/** Antecipar: as últimas parcelas depois do mês na tela viram um lançamento só neste mês. */
function openAnticipateForm(ctx, plan, entries) {
  const id = newId();
  const month = ctx.state.month;
  const future = entries.filter((entry) => entry.future && entry.installment_no).sort((a, b) => (a.period < b.period ? 1 : -1));
  const max = future.length;
  let count = max;
  const sumOf = (n) => future.slice(0, n).reduce((total, entry) => total + entry.amount_cents, 0);

  const paid = moneyField({ label: 'Quanto você pagou?', big: true, initialCents: sumOf(count), hint: 'Teve desconto? Digite o valor que pagou de verdade.' });
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Quantas parcelas' });
  const options = [...new Set([1, 2, 3, 6, 12].filter((n) => n < max).concat(max))];
  const detail = el('p', { class: 'form-hint' });
  const sync = () => {
    for (const chip of chips.children) chip.setAttribute('aria-pressed', String(Number(chip.dataset.count) === count));
    const kept = future.slice(count);
    detail.textContent = `${count} parcela(s) somam ${money(sumOf(count))}. ${count === max
      ? `Depois de ${monthNameShort(month)} não sobra nenhuma.`
      : `As últimas saem primeiro: o parcelamento passa a terminar em ${monthYear(kept[0].period)}.`}`;
  };
  for (const n of options) {
    const chip = el('button', { class: 'chip', type: 'button', dataset: { count: String(n) }, text: n === max ? `Todas (${n})` : String(n) });
    chip.addEventListener('click', () => {
      count = n;
      paid.cents = sumOf(n);
      sync();
    });
    chips.append(chip);
  }
  sync();
  const date = dateField(todayISO(), 'Data do pagamento');
  const submit = submitButton('Antecipar');
  const form = el('form', { class: 'form', novalidate: true },
    el('div', { class: 'field' }, el('span', { class: 'field__label', text: 'Quantas parcelas?' }), chips, detail),
    paid.wrapper, date.wrapper,
    el('p', { class: 'notice', text: `O valor pago conta em ${monthName(month).toLowerCase()} (o mês na tela).` }),
    submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    if (paid.cents <= 0) return formError(form, 'Digite o valor pago.');
    if (paid.cents > sumOf(count)) return formError(form, 'O valor pago não pode ser maior que a soma das parcelas.');
    if (!isValidISODate(date.value)) return formError(form, 'Escolha uma data válida.');
    formError(form, null);
    setBusy(submit, true);
    try {
      const result = await api.anticipatePlan(plan.id, { id, count, paid_cents: paid.cents, occurred_on: date.value, period: month });
      toast(result.discount_cents ? `Parcelas antecipadas com ${money(result.discount_cents)} de desconto.` : 'Parcelas antecipadas.');
      ctx.sheet.close();
      ctx.refresh();
    } catch (error) {
      formError(form, error.message);
    } finally {
      setBusy(submit, false);
    }
  });
  ctx.sheet.open(`Antecipar · ${plan.description || plan.category.name}`, form);
}
