/**
 * Financinhas — app (/app)
 * ---------------------------------------------------------------------------
 * Estado mínimo (pessoa, mês, "Meu" ou "Nós dois", tela) e roteamento por
 * hash (#inicio, #investimentos, #relatorios, #ajustes). Todos os dados vêm
 * da API; a sessão é um cookie HttpOnly que o JavaScript não lê.
 */

import { el, qs, qsa } from '../dom.js';
import { api, ApiError } from '../api.js';
import { setTooltipElement, hideTooltip } from '../charts.js';
import { createSheet } from './sheet.js';
import { bindThemeToggle } from './theme.js';
import { currentMonth, shiftMonth, monthName, errorState, toast, currentPeriod, cycleDayOf, periodRangeLabel } from './ui.js';
import { openEntryForm, openInvestmentForm } from './forms.js';
import { homeScreen } from './home.js';
import { investmentsScreen } from './investments.js';
import { reportsScreen } from './reports.js';
import { settingsScreen } from './settings.js';

const SCREENS = {
  inicio: {
    title: 'Início', render: homeScreen, month: true, scope: true,
    fab: { label: 'Adicionar', aria: 'Adicionar lançamento', action: (ctx) => openEntryForm(ctx) },
  },
  investimentos: {
    title: 'Investimentos', render: investmentsScreen, month: true, scope: true,
    fab: { label: 'Caixinha', aria: 'Criar caixinha de investimento', action: (ctx) => openInvestmentForm(ctx) },
  },
  relatorios: { title: 'Relatórios', render: reportsScreen, month: true, scope: true },
  ajustes: { title: 'Ajustes', render: settingsScreen, month: false, scope: false },
};

const SCOPE_KEY = 'financinhas:scope';
const REFRESH_AFTER_MS = 60_000;

const root = qs('[data-screen-root]');
const monthBox = qs('.month');
const monthLabel = qs('[data-month-label]');
const scopeTabs = qs('[data-scope-tabs]');
const fab = qs('[data-fab]');
const sheetDialog = qs('[data-sheet]');

const state = {
  me: null,
  scope: 'me',
  month: currentMonth(),
  screen: 'inicio',
};

function readScope() {
  try {
    return sessionStorage.getItem(SCOPE_KEY) === 'couple' ? 'couple' : 'me';
  } catch {
    return 'me';
  }
}

function saveScope(scope) {
  try {
    sessionStorage.setItem(SCOPE_KEY, scope);
  } catch {
    /* navegação privada: tudo bem não lembrar */
  }
}

function screenFromHash() {
  const name = location.hash.replace(/^#/, '');
  return Object.hasOwn(SCREENS, name) ? name : 'inicio';
}

const coupleActive = () => state.me?.partnership?.status === 'active';

function paintChrome() {
  const screen = SCREENS[state.screen];
  document.title = `${screen.title} · Financinhas`;

  for (const item of qsa('[data-nav]')) {
    if (item.dataset.nav === state.screen) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }

  monthBox.hidden = !screen.month;
  monthLabel.textContent = monthName(state.month);
  // "Mês atual" = período em andamento na aba (com o dia de virada de cada um).
  const isCurrent = state.me ? state.month === currentPeriod(ctx) : state.month === currentMonth();
  const range = state.me ? periodRangeLabel(state.month, cycleDayOf(ctx)) : null;
  monthLabel.title = range ? `Período de ${range}` : 'Voltar para o mês atual';
  monthLabel.setAttribute('aria-label', `${monthName(state.month)}${range ? `, de ${range}` : ''}${isCurrent ? ' (mês atual)' : '. Toque para voltar ao mês atual'}`);
  monthLabel.classList.toggle('is-other', !isCurrent);

  if (!coupleActive() && state.scope === 'couple') {
    state.scope = 'me';
    saveScope('me');
  }
  scopeTabs.hidden = !coupleActive() || !screen.scope;
  for (const tab of qsa('[data-scope]', scopeTabs)) {
    const selected = tab.dataset.scope === state.scope;
    tab.setAttribute('aria-selected', String(selected));
    tab.setAttribute('aria-controls', 'tela');
    tab.tabIndex = selected ? 0 : -1;
  }
  document.body.dataset.activeScope = state.scope;

  fab.hidden = !screen.fab;
  if (screen.fab) {
    qs('span', fab).textContent = screen.fab.label;
    fab.setAttribute('aria-label', screen.fab.aria);
  }
}

let renderSeq = 0;
let lastRenderAt = 0;

async function render({ loading = false, focus = false } = {}) {
  const seq = ++renderSeq;
  const screen = SCREENS[state.screen];
  hideTooltip();
  if (loading) root.replaceChildren(el('p', { class: 'loading', text: 'Carregando…' }));
  root.setAttribute('aria-busy', 'true');
  try {
    const nodes = await screen.render(ctx);
    if (seq !== renderSeq) return;
    root.replaceChildren(...nodes.filter(Boolean));
    lastRenderAt = Date.now();
    if (focus) root.focus({ preventScroll: true });
  } catch (error) {
    if (seq !== renderSeq) return;
    if (error instanceof ApiError && error.status === 401) return; // api.js leva para /entrar
    if (error instanceof ApiError && error.status === 409 && state.scope === 'couple') {
      // O compartilhamento foi encerrado (talvez no outro celular).
      await reloadMe().catch(() => {});
      toast('O compartilhamento do casal não está mais ativo.');
      render();
      return;
    }
    root.replaceChildren(errorState(error, () => render({ loading: true })));
  } finally {
    if (seq === renderSeq) root.removeAttribute('aria-busy');
  }
}

async function reloadMe() {
  state.me = await api.me();
  paintChrome();
}

function setScope(scope) {
  if (scope === state.scope || (scope === 'couple' && !coupleActive())) return;
  // Estava no mês em andamento? Continua no mês em andamento da outra aba
  // (o "Meu" e o "Nós dois" podem virar em dias diferentes).
  const wasCurrent = state.month === currentPeriod(ctx);
  state.scope = scope;
  if (wasCurrent) state.month = currentPeriod(ctx);
  saveScope(scope);
  paintChrome();
  render({ loading: true });
}

const ctx = {
  state,
  sheet: createSheet(sheetDialog),
  refresh: () => render(),
  reloadMe,
  /** Abre a aba "Nós dois" no mês pedido (ex.: depois de replicar). */
  showCouple(month) {
    if (!coupleActive()) return;
    state.scope = 'couple';
    saveScope('couple');
    if (month) state.month = month;
    paintChrome();
    if (state.screen === 'inicio') render({ loading: true });
    else location.hash = 'inicio';
  },
  go(name) {
    if (!Object.hasOwn(SCREENS, name)) return;
    if (state.screen === name) render();
    else location.hash = name;
  },
};

/* ------------------------------------------------------------------------ */
/* Eventos                                                                   */
/* ------------------------------------------------------------------------ */

window.addEventListener('hashchange', () => {
  ctx.sheet.close();
  state.screen = screenFromHash();
  paintChrome();
  window.scrollTo(0, 0);
  render({ loading: true, focus: true });
});

for (const item of qsa('[data-nav]')) {
  item.addEventListener('click', () => ctx.go(item.dataset.nav));
}

for (const button of qsa('[data-month]')) {
  button.addEventListener('click', () => {
    state.month = shiftMonth(state.month, Number(button.dataset.month));
    paintChrome();
    render();
  });
}

monthLabel.addEventListener('click', () => {
  if (state.month === currentPeriod(ctx)) return;
  state.month = currentPeriod(ctx);
  paintChrome();
  render();
});

scopeTabs.addEventListener('click', (event) => {
  const tab = event.target instanceof Element ? event.target.closest('[data-scope]') : null;
  if (tab) setScope(tab.dataset.scope);
});

scopeTabs.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const next = state.scope === 'me' ? 'couple' : 'me';
  setScope(next);
  qs(`[data-scope="${next}"]`, scopeTabs).focus();
});

fab.addEventListener('click', () => SCREENS[state.screen].fab?.action(ctx));

// Voltou para o app depois de um tempo: busca o que o outro lançou.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.me || sheetDialog.open) return;
  if (Date.now() - lastRenderAt < REFRESH_AFTER_MS) return;
  reloadMe().then(() => render()).catch(() => {});
});

/* ------------------------------------------------------------------------ */
/* Início                                                                    */
/* ------------------------------------------------------------------------ */

// Trocou o tema: redesenha a tela (os gráficos leem as cores do tema).
document.addEventListener('financinhas:theme', () => {
  if (state.me && !sheetDialog.open) render();
});

async function boot() {
  setTooltipElement(qs('[data-tooltip]'));
  bindThemeToggle(qs('[data-theme-toggle]'));
  state.screen = screenFromHash();
  state.scope = readScope();
  try {
    await reloadMe();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return;
    root.replaceChildren(errorState(error, () => location.reload()));
    return;
  }
  state.month = currentPeriod(ctx);
  paintChrome();
  render({ loading: true });
}

boot();
