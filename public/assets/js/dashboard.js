/**
 * Financinhas — dashboard.js
 * ---------------------------------------------------------------------------
 * Orquestra o painel: sessão, filtros globais (sincronizados com a URL),
 * carregamento de dados pela API (com cache e cancelamento de requisições
 * obsoletas), guarda de privacidade de escopo e renderização das abas.
 *
 * Fluxo: filtros -> api.js (mock ou Workers/D1) -> statements.js (centavos)
 *        -> vistas (DOM seguro + SVG). Nenhuma soma é feita na camada de vista.
 */

import { config } from './config.js';
import { api, ApiError } from './api.js';
import { initAuth, getSession, can, keepAlive, logout, listDemoPersonas, switchDemoPersona, ROLE_LABELS } from './auth.js';
import { buildStatementModel, enforceScopePrivacy, computeSettlement } from './statements.js';
import { formatBRL } from './finance-math.js';
import { parseISODate, MONTHS_LONG, monthLabel, formatDate } from './format.js';
import { el, icon, clear, qs, qsa } from './dom.js';
import { setTooltipElement, hideTooltip } from './charts.js';
import { createDrawer } from './views/drawer.js';
import { renderRealVsMeta, renderStatementTable, renderBridge } from './views/real-vs-meta.js';
import { renderHorizontal } from './views/horizontal.js';
import { renderVertical } from './views/vertical.js';
import { renderExpenses } from './views/expenses.js';
import { openCategoryDetail, openTransactionDetail, openSettlementDetail } from './views/details.js';
import { openTransactionForm } from './views/transaction-form.js';
import { avatar, toast, SCOPE_LABELS } from './views/ui.js';

const TABS = ['real-meta', 'horizontal', 'vertical', 'expenses'];
const URL_KEYS = {
  tab: { param: 'aba', toUrl: { 'real-meta': 'real-vs-meta', horizontal: 'horizontal', vertical: 'vertical', expenses: 'despesas' } },
  scope: { param: 'escopo', toUrl: { couple: 'casal', individual: 'individual' } },
  scenario: { param: 'cenario', toUrl: { budget: 'orcado', previous_year: 'ano-anterior' } },
};
const fromUrl = (key, value) => Object.entries(URL_KEYS[key].toUrl).find(([, v]) => v === value)?.[0];

const state = {
  tab: 'real-meta',
  statementView: 'table',
  filters: { scope: 'couple', scenario: 'budget', year: 0, month: 1, accountId: 'all' },
  expanded: new Set(['g:income', 'g:fixed', 'g:variable', 't:result']),
  ahMode: 'values',
  expenseFilter: { query: '', visibility: 'all', onlyAttachments: false },
  cache: { categories: null, accounts: new Map(), transactions: new Map(), budgets: new Map() },
  view: null,
  loadSequence: 0,
  controller: null,
};

let drawer = null;
const dom = {};

/* ------------------------------------------------------------------------ */
/* Carregamento de dados (com cache por escopo/ano/conta)                    */
/* ------------------------------------------------------------------------ */

function workspaceId() {
  return getSession().workspace.id;
}

async function getCategories(signal) {
  state.cache.categories ??= await api.listCategories(workspaceId(), { signal });
  return state.cache.categories;
}

async function getAccounts(scope, signal) {
  if (!state.cache.accounts.has(scope)) state.cache.accounts.set(scope, await api.listAccounts(workspaceId(), { scope }, { signal }));
  return state.cache.accounts.get(scope);
}

async function getTransactions(scope, year, accountId, signal) {
  const key = `${scope}|${year}|${accountId}`;
  if (!state.cache.transactions.has(key)) {
    const result = await api.listTransactions(workspaceId(), { scope, from: `${year}-01-01`, to: `${year}-12-31`, accountId }, { signal });
    state.cache.transactions.set(key, result);
  }
  return state.cache.transactions.get(key);
}

async function getBudgets(scope, year, signal) {
  const key = `${scope}|${year}`;
  if (!state.cache.budgets.has(key)) state.cache.budgets.set(key, await api.listBudgets(workspaceId(), { scope, year }, { signal }));
  return state.cache.budgets.get(key);
}

function clearDataCache() {
  state.cache.accounts.clear();
  state.cache.transactions.clear();
  state.cache.budgets.clear();
}

async function loadData(signal) {
  const { scope, year, scenario } = state.filters;
  const [categories, accounts] = await Promise.all([getCategories(signal), getAccounts(scope, signal)]);
  if (state.filters.accountId !== 'all' && !accounts.some((account) => account.id === state.filters.accountId)) {
    state.filters.accountId = 'all';
  }
  const { accountId } = state.filters;
  const wantsBudget = scenario === 'budget' && accountId === 'all';
  const [transactions, budgets, previous] = await Promise.all([
    getTransactions(scope, year, accountId, signal),
    wantsBudget ? getBudgets(scope, year, signal) : Promise.resolve(null),
    scenario === 'previous_year' ? getTransactions(scope, year - 1, accountId, signal) : Promise.resolve(null),
  ]);
  return { categories, accounts, transactions, budgets, previous };
}

function computeView({ categories, accounts, transactions, budgets, previous }) {
  const session = getSession();
  const { scope, scenario, year, month } = state.filters;
  const viewerId = session.user.id;

  // Defesa em profundidade: a API já filtra, mas a interface também nunca soma o que não pode.
  const guard = enforceScopePrivacy(transactions.data, { scope, viewerId });
  const previousGuard = previous ? enforceScopePrivacy(previous.data, { scope, viewerId }) : null;
  const dropped = guard.dropped + (previousGuard?.dropped ?? 0);
  if (dropped > 0) console.warn(`[privacidade] ${dropped} lançamento(s) fora do escopo foram descartados antes do cálculo.`);

  const today = parseISODate(session.today);
  const lastDataMonth = year < today.year ? 12 : year === today.year ? today.month : 0;
  const inProgressMonth = year === today.year ? today.month : null;
  let comparison = null;
  if (scenario === 'budget' && budgets) comparison = { kind: 'budget', budgets };
  if (scenario === 'previous_year' && previousGuard) comparison = { kind: 'previous_year', transactions: previousGuard.kept };
  const comparisonLabel = scenario === 'budget' ? 'orçado' : 'ano anterior';

  const model = buildStatementModel({
    categories,
    transactions: guard.kept,
    comparison,
    year,
    month,
    scope,
    lastDataMonth,
    inProgressMonth,
    toleranceBps: config.STATUS_TOLERANCE_BPS,
    comparisonLabel,
  });
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  return {
    model,
    categories,
    categoriesById: new Map(categories.map((category) => [category.id, category])),
    accounts,
    txYear: guard.kept,
    txMonth: guard.kept.filter((tx) => tx.occurred_on.startsWith(prefix)),
    comparisonLabel,
    comparisonShort: scenario === 'budget' ? 'Meta' : 'Ano ant.',
    ownPrivateExcluded: transactions.meta?.own_private_excluded ?? 0,
    dropped,
    inProgressMonth,
    today,
  };
}

/* ------------------------------------------------------------------------ */
/* Contexto entregue às vistas                                               */
/* ------------------------------------------------------------------------ */

function buildContext() {
  const session = getSession();
  const members = session.workspace.members;
  return {
    ...state.view,
    session,
    state,
    filters: { ...state.filters },
    drawer,
    membersById: new Map(members.map((member) => [member.id, member])),
    coupleMemberIds: session.workspace.couple_member_ids,
    actions: {
      openCategory: (categoryId) => openCategoryDetail(buildContext(), categoryId),
      openTransaction: (transactionId) => openTransactionDetail(buildContext(), transactionId),
      openSettlement: () => openSettlementDetail(buildContext()),
    },
  };
}

/* ------------------------------------------------------------------------ */
/* Renderização                                                              */
/* ------------------------------------------------------------------------ */

function renderHeaderInfo() {
  const view = state.view;
  const { scope, scenario, year, month, accountId } = state.filters;
  const scenarioText = scenario === 'budget' ? 'Realizado vs. Orçado' : 'Realizado vs. Ano anterior';
  dom.subtitle.textContent = `${scenarioText} — ${SCOPE_LABELS[scope]} em ${monthLabel(year, month)}`;
  document.title = `${SCOPE_LABELS[scope]} · ${monthLabel(year, month)} — Financinhas`;

  clear(dom.chips);
  if (config.API.USE_MOCK) dom.chips.append(el('span', { class: 'chip chip--accent' }, icon('sparkles'), 'Dados fictícios de demonstração'));
  if (view.inProgressMonth === month && view.today.year === year) {
    dom.chips.append(el('span', { class: 'chip chip--warn' }, icon('clock'), `Mês em andamento · lançamentos até ${formatDate(getSession().today)}`));
  }
  if (accountId !== 'all') {
    const account = view.accounts.find((item) => item.id === accountId);
    dom.chips.append(el('span', { class: 'chip' }, icon('wallet'), `Carteira: ${account?.name ?? accountId}`));
    if (scenario === 'budget') {
      dom.chips.append(el('span', { class: 'chip chip--warn' }, icon('info'), 'Metas valem para todas as carteiras: use "Ano anterior" para comparar esta carteira'));
    }
  }
  if (scope === 'couple') {
    const settlement = computeSettlement(view.txMonth, getSession().workspace.couple_member_ids);
    if (settlement.transfer) {
      const members = new Map(getSession().workspace.members.map((member) => [member.id, member]));
      const chip = el('button', { class: 'chip', type: 'button', title: 'Ver como o acerto é calculado' }, icon('arrow-left-right'),
        `Acerto do mês: ${members.get(settlement.transfer.from)?.short_name} → ${members.get(settlement.transfer.to)?.short_name} ${formatBRL(settlement.transfer.cents)}`);
      chip.addEventListener('click', () => openSettlementDetail(buildContext()));
      dom.chips.append(chip);
    }
  }

  clear(dom.privacy);
  dom.privacy.hidden = false;
  if (scope === 'couple') {
    const count = view.ownPrivateExcluded;
    dom.privacy.append(icon('lock'), el('span', {},
      el('strong', { text: 'Modo casal: ' }),
      'somente lançamentos compartilhados entram nos indicadores, na tabela e nos gráficos. ',
      count > 0 ? `${count} lançamento(s) privado(s) seu(s) de ${year} ficam fora desta visão.` : 'Nenhum lançamento privado seu foi afetado.'));
  } else {
    dom.privacy.append(icon('user'), el('span', {},
      el('strong', { text: 'Meu espaço: ' }),
      'seus lançamentos privados + a sua parte de cada lançamento compartilhado. Itens privados de outras pessoas nunca são carregados.'));
  }
  if (view.dropped > 0) {
    dom.privacy.append(el('span', { class: 'chip chip--warn' }, `${view.dropped} item(ns) bloqueado(s) pela verificação local`));
  }
}

function renderActivePanel() {
  if (!state.view) return;
  const ctx = buildContext();
  hideTooltip();
  switch (state.tab) {
    case 'horizontal':
      renderHorizontal(qs('[data-view-root="horizontal"]'), ctx);
      break;
    case 'vertical':
      renderVertical(qs('[data-view-root="vertical"]'), ctx);
      break;
    case 'expenses':
      renderExpenses(qs('[data-view-root="expenses"]'), ctx);
      break;
    default:
      renderRealVsMeta(ctx);
  }
}

/** Remove da tela todo dado carregado (usado na troca de usuário). */
function resetViews() {
  state.loadSequence += 1; // descarta respostas ainda em voo do usuário anterior
  state.controller?.abort();
  state.view = null;
  hideTooltip();
  const containers = [
    qs('[data-kpis]'), qs('[data-statement-table]'), qs('[data-statement-bridge]'), dom.chips,
    ...qsa('[data-view-root]'), ...qsa('[data-chart]'), ...qsa('[data-chart-table]'), ...qsa('[data-legend]'),
  ];
  for (const node of containers) clear(node);
  for (const node of qsa('[data-narrative]')) node.textContent = '';
  dom.subtitle.textContent = 'Carregando…';
  dom.privacy.hidden = true;
}

function renderAll() {
  renderHeaderInfo();
  populateAccountOptions(state.view.accounts);
  renderActivePanel();
}

function setLoading(loading) {
  dom.main.classList.toggle('is-loading', loading);
  dom.main.setAttribute('aria-busy', String(loading));
}

function showError(error) {
  clear(dom.error);
  const retry = el('button', { class: 'btn btn--subtle', type: 'button' }, icon('refresh-cw'), 'Tentar novamente');
  retry.addEventListener('click', () => loadAndRender());
  dom.error.append(icon('circle-alert'), el('span', { text: error?.message ?? 'Não foi possível carregar os dados.' }), retry);
  if (error?.requestId) dom.error.append(el('span', { class: 'alert__ref', text: `ref.: ${error.requestId}` }));
  dom.error.hidden = false;
}

async function loadAndRender() {
  const sequence = ++state.loadSequence;
  state.controller?.abort();
  const controller = new AbortController();
  state.controller = controller;
  setLoading(true);
  try {
    const data = await loadData(controller.signal);
    if (sequence !== state.loadSequence) return;
    state.view = computeView(data);
    dom.error.hidden = true;
    renderAll();
  } catch (error) {
    if (sequence !== state.loadSequence || (error instanceof ApiError && error.code === 'ABORTED')) return;
    console.error(error);
    showError(error);
  } finally {
    if (sequence === state.loadSequence) setLoading(false);
  }
}

/* ------------------------------------------------------------------------ */
/* Filtros e URL                                                             */
/* ------------------------------------------------------------------------ */

function readUrlState() {
  const session = getSession();
  const params = new URLSearchParams(location.search);
  const today = parseISODate(session.today);
  const years = session.data_years ?? [today.year - 1, today.year];

  state.tab = fromUrl('tab', params.get('aba')) ?? 'real-meta';
  state.filters.scope = fromUrl('scope', params.get('escopo')) ?? 'couple';
  if (state.filters.scope === 'individual' && !can('scope:individual')) state.filters.scope = 'couple';
  state.filters.scenario = fromUrl('scenario', params.get('cenario')) ?? 'budget';

  const year = Number(params.get('ano'));
  state.filters.year = years.includes(year) ? year : today.year;
  const maxMonth = state.filters.year === today.year ? today.month : 12;
  const month = Number(params.get('mes'));
  state.filters.month = Number.isInteger(month) && month >= 1 && month <= maxMonth ? month : maxMonth;

  const account = params.get('conta');
  state.filters.accountId = account && /^[A-Za-z0-9_-]{1,64}$/.test(account) ? account : 'all';
  if (state.filters.scenario === 'previous_year' && state.filters.year === Math.min(...years)) state.filters.scenario = 'budget';
}

function writeUrlState() {
  const params = new URLSearchParams();
  params.set('aba', URL_KEYS.tab.toUrl[state.tab]);
  params.set('escopo', URL_KEYS.scope.toUrl[state.filters.scope]);
  params.set('cenario', URL_KEYS.scenario.toUrl[state.filters.scenario]);
  params.set('ano', String(state.filters.year));
  params.set('mes', String(state.filters.month));
  if (state.filters.accountId !== 'all') params.set('conta', state.filters.accountId);
  history.replaceState(null, '', `${location.pathname}?${params.toString()}`);
}

function populateStaticOptions() {
  const session = getSession();
  const today = parseISODate(session.today);
  const years = session.data_years ?? [today.year - 1, today.year];
  const { scope, scenario, year, month } = state.filters;

  clear(dom.scope);
  if (can('scope:individual')) dom.scope.append(el('option', { value: 'individual', text: SCOPE_LABELS.individual }));
  dom.scope.append(el('option', { value: 'couple', text: SCOPE_LABELS.couple }));
  dom.scope.value = scope;

  clear(dom.year);
  for (const option of years) dom.year.append(el('option', { value: option, text: String(option) }));
  dom.year.value = String(year);

  clear(dom.month);
  MONTHS_LONG.forEach((label, index) => {
    const value = index + 1;
    const future = year === today.year && value > today.month;
    dom.month.append(el('option', { value, text: future ? `${label} (sem dados)` : label, disabled: future }));
  });
  dom.month.value = String(month);

  const previousOption = dom.scenario.querySelector('option[value="previous_year"]');
  previousOption.disabled = year === Math.min(...years);
  previousOption.textContent = previousOption.disabled ? 'Realizado vs. Ano anterior (sem histórico)' : 'Realizado vs. Ano anterior';
  dom.scenario.value = scenario;
}

function populateAccountOptions(accounts) {
  const current = state.filters.accountId;
  clear(dom.account);
  dom.account.append(el('option', { value: 'all', text: 'Todas as carteiras' }));
  for (const account of accounts) dom.account.append(el('option', { value: account.id, text: account.name }));
  dom.account.value = accounts.some((account) => account.id === current) ? current : 'all';
}

function onFilterChange(event) {
  const target = event.target;
  const today = parseISODate(getSession().today);
  switch (target.name) {
    case 'scope':
      state.filters.scope = target.value;
      state.filters.accountId = 'all';
      state.expenseFilter.visibility = 'all';
      break;
    case 'scenario':
      state.filters.scenario = target.value;
      break;
    case 'year':
      state.filters.year = Number(target.value);
      if (state.filters.year === today.year && state.filters.month > today.month) state.filters.month = today.month;
      if (state.filters.scenario === 'previous_year' && state.filters.year === Math.min(...(getSession().data_years ?? [today.year - 1]))) {
        state.filters.scenario = 'budget';
      }
      break;
    case 'month':
      state.filters.month = Number(target.value);
      break;
    case 'account':
      state.filters.accountId = target.value;
      break;
    default:
      return;
  }
  populateStaticOptions();
  writeUrlState();
  loadAndRender();
}

/* ------------------------------------------------------------------------ */
/* Abas (tablist acessível: setas, Home, End)                                */
/* ------------------------------------------------------------------------ */

function activateTab(tab, { focus = false } = {}) {
  state.tab = tab;
  for (const button of qsa('[data-tab]')) {
    const selected = button.dataset.tab === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  }
  for (const panel of qsa('[data-panel]')) panel.hidden = panel.dataset.panel !== tab;
  writeUrlState();
  renderActivePanel();
}

function setupTabs() {
  const list = qs('[data-tabs]');
  list.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-tab]') : null;
    if (button) activateTab(button.dataset.tab);
  });
  list.addEventListener('keydown', (event) => {
    const index = TABS.indexOf(state.tab);
    const moves = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: TABS.length - 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const next = (moves[event.key] + TABS.length) % TABS.length;
    activateTab(TABS[next], { focus: true });
  });
}

function setupStatementSwitch() {
  const group = qs('[data-statement-switch]');
  const select = (view, { focus = false } = {}) => {
    state.statementView = view;
    for (const button of qsa('[data-view]', group)) {
      const selected = button.dataset.view === view;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (selected && focus) button.focus();
    }
    qs('[data-statement-table]').hidden = view !== 'table';
    qs('[data-statement-bridge]').hidden = view !== 'bridge';
    if (!state.view) return;
    const ctx = buildContext();
    if (view === 'bridge') renderBridge(qs('[data-statement-bridge]'), ctx);
    else renderStatementTable(qs('[data-statement-table]'), ctx);
  };
  group.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-view]') : null;
    if (button) select(button.dataset.view);
  });
  group.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    select(state.statementView === 'table' ? 'bridge' : 'table', { focus: true });
  });
}

/* ------------------------------------------------------------------------ */
/* Sessão, usuário e personas                                                */
/* ------------------------------------------------------------------------ */

function renderUser() {
  const session = getSession();
  const fresh = avatar(session.user);
  fresh.dataset.userAvatar = '';
  dom.userAvatar.replaceWith(fresh);
  dom.userAvatar = fresh;
  dom.userName.textContent = session.user.name;
  dom.userRole.textContent = `${ROLE_LABELS[session.role] ?? session.role} · ${session.workspace.name}`;
  dom.newTransaction.hidden = !can('transactions:create');
}

async function renderPersonas() {
  if (!config.FEATURES.DEMO_PERSONAS) return;
  const personas = await listDemoPersonas();
  const section = qs('[data-persona-section]');
  const list = qs('[data-persona-list]');
  clear(list);
  for (const persona of personas) {
    const pressed = persona.user_id === getSession().user.id;
    const button = el('button', { class: 'persona', type: 'button', 'aria-pressed': String(pressed), dataset: { persona: persona.user_id } },
      avatar(persona.user, { size: 'sm' }), el('span', { text: persona.label }));
    list.append(button);
  }
  section.hidden = personas.length === 0;
}

function setupUserMenu() {
  const trigger = qs('[data-user-menu-trigger]');
  const panel = qs('[data-user-menu-panel]');
  const setOpen = (open) => {
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
  };
  trigger.addEventListener('click', () => setOpen(panel.hidden));
  document.addEventListener('click', (event) => {
    if (!panel.hidden && !qs('[data-user-menu]').contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) {
      setOpen(false);
      trigger.focus();
    }
  });

  panel.addEventListener('click', async (event) => {
    const personaButton = event.target instanceof Element ? event.target.closest('[data-persona]') : null;
    if (personaButton) {
      setOpen(false);
      drawer.close();
      // Nada do usuário anterior pode continuar na tela sob a nova identidade.
      resetViews();
      setLoading(true);
      const session = await switchDemoPersona(personaButton.dataset.persona);
      clearDataCache();
      state.cache.categories = null;
      if (state.filters.scope === 'individual' && !can('scope:individual')) state.filters.scope = 'couple';
      state.filters.accountId = 'all';
      state.expenseFilter = { query: '', visibility: 'all', onlyAttachments: false };
      renderUser();
      populateStaticOptions();
      writeUrlState();
      renderPersonas().catch((error) => console.error(error));
      await loadAndRender();
      toast(`Agora você vê a demonstração como ${session.user.short_name} (${ROLE_LABELS[session.role]}).`, { type: 'success' });
      return;
    }
    if (event.target instanceof Element && event.target.closest('[data-action="logout"]')) {
      setOpen(false);
      logout('encerrada');
    }
  });
}

function setupSessionDialog() {
  const dialog = qs('[data-session-dialog]');
  const countdown = qs('[data-session-countdown]');
  let timer = null;
  const stop = () => {
    clearInterval(timer);
    timer = null;
  };
  dialog.addEventListener('close', stop);
  dialog.addEventListener('cancel', (event) => event.preventDefault()); // Esc não renova a sessão sem querer
  qs('[data-session-continue]').addEventListener('click', async () => {
    try {
      await keepAlive();
      dialog.close();
      toast('Sessão renovada.', { type: 'success' });
    } catch (error) {
      toast(error.message, { type: 'error' });
    }
  });
  qs('[data-session-logout]').addEventListener('click', () => logout('encerrada'));
  return ({ secondsLeft }) => {
    let remaining = secondsLeft;
    countdown.textContent = String(remaining);
    if (!dialog.open) dialog.showModal();
    stop();
    timer = setInterval(() => {
      remaining = Math.max(0, remaining - 1);
      countdown.textContent = String(remaining);
      if (remaining === 0) stop();
    }, 1000);
  };
}

async function openNewTransaction() {
  try {
    const accounts = await getAccounts('individual');
    const ctx = buildContext();
    openTransactionForm(ctx, {
      accounts,
      onCreated: async () => {
        clearDataCache();
        await loadAndRender();
      },
    });
  } catch (error) {
    toast(error.message ?? 'Não foi possível abrir o formulário.', { type: 'error' });
  }
}

/* ------------------------------------------------------------------------ */
/* Inicialização                                                             */
/* ------------------------------------------------------------------------ */

async function init() {
  Object.assign(dom, {
    main: qs('[data-main]'),
    subtitle: qs('[data-report-subtitle]'),
    chips: qs('[data-report-chips]'),
    privacy: qs('[data-privacy-banner]'),
    error: qs('[data-error-banner]'),
    filters: qs('[data-filters]'),
    scope: qs('#f-scope'),
    scenario: qs('#f-scenario'),
    year: qs('#f-year'),
    month: qs('#f-month'),
    account: qs('#f-account'),
    userAvatar: qs('[data-user-avatar]'),
    userName: qs('[data-user-name]'),
    userRole: qs('[data-user-role]'),
    newTransaction: qs('[data-action="new-transaction"]'),
  });

  setTooltipElement(qs('[data-tooltip]'));
  drawer = createDrawer(qs('[data-drawer]'));
  const onExpiring = setupSessionDialog();
  setupTabs();
  setupStatementSwitch();
  setupUserMenu();
  dom.filters.addEventListener('change', onFilterChange);
  dom.filters.addEventListener('submit', (event) => event.preventDefault());
  dom.newTransaction.addEventListener('click', openNewTransaction);
  window.addEventListener('scroll', hideTooltip, { passive: true });

  if (config.API.USE_MOCK) {
    qs('[data-mode-footnote]').textContent = 'Modo demonstração: dados fictícios gerados no navegador; lançamentos criados ficam só nesta aba.';
  }

  try {
    await initAuth({ onExpiring });
  } catch (error) {
    showError(error);
    return;
  }
  renderUser();
  renderPersonas().catch((error) => console.error(error));
  readUrlState();
  populateStaticOptions();
  activateTab(state.tab);
  await loadAndRender();
}

init();
