/**
 * Financinhas — login.js (página /entrar)
 * A senha é transformada em chave no próprio aparelho (PBKDF2, 600 mil
 * iterações) antes de ser enviada; o texto da senha nunca sai do navegador.
 */

import { api, setUnauthorizedHandler } from './api.js';
import { derivePasswordKey, passwordProblem } from './password-key.js';
import { config } from './config.js';
import { qs, qsa } from './dom.js';

setUnauthorizedHandler(() => {});

const forms = {
  login: qs('[data-form="login"]'),
  code: qs('[data-form="code"]'),
};
const notice = qs('[data-notice]');

function showNotice(text) {
  notice.textContent = text;
  notice.hidden = !text;
}

function selectTab(name, { focus = false } = {}) {
  for (const tab of qsa('[data-auth-tab]')) {
    const selected = tab.dataset.authTab === name;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focus) tab.focus();
  }
  forms.login.hidden = name !== 'login';
  forms.code.hidden = name !== 'code';
  qs('#auth-title').textContent = name === 'login' ? 'Bem-vindo(a) de volta' : 'Primeiro acesso ou nova senha';
}

function setBusy(form, busy, label) {
  const button = form.querySelector('button[type="submit"]');
  button.disabled = busy;
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = label;
  } else if (button.dataset.label) {
    button.textContent = button.dataset.label;
  }
  form.setAttribute('aria-busy', String(busy));
}

function showError(form, message) {
  const box = form.querySelector('[data-error]');
  box.textContent = message ?? '';
  box.hidden = !message;
}

async function onLogin(event) {
  event.preventDefault();
  const form = forms.login;
  showError(form, null);
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  if (!email || !password) {
    showError(form, 'Preencha e-mail e senha.');
    return;
  }
  setBusy(form, true, 'Protegendo sua senha…');
  try {
    const key = await derivePasswordKey(email, password);
    setBusy(form, true, 'Entrando…');
    await api.login({ email, key, remember: form.elements.remember.checked });
    location.assign(config.APP_PATH);
  } catch (error) {
    showError(form, error.message);
    form.elements.password.select();
  } finally {
    setBusy(form, false);
  }
}

async function onCode(event) {
  event.preventDefault();
  const form = forms.code;
  showError(form, null);
  const email = form.elements.email.value.trim();
  const code = form.elements.code.value.trim();
  const password = form.elements.password.value;
  if (!email || !code) {
    showError(form, 'Preencha o e-mail e o código.');
    return;
  }
  const problem = passwordProblem(password);
  if (problem) {
    showError(form, problem);
    return;
  }
  if (password !== form.elements.confirm.value) {
    showError(form, 'As senhas não são iguais.');
    return;
  }
  setBusy(form, true, 'Protegendo sua senha…');
  try {
    const key = await derivePasswordKey(email, password);
    setBusy(form, true, 'Validando código…');
    await api.redeemCode({ email, code, key });
    location.assign(config.APP_PATH);
  } catch (error) {
    showError(form, error.message);
  } finally {
    setBusy(form, false);
  }
}

function setupPasswordToggle() {
  for (const button of qsa('[data-toggle-password]')) {
    button.addEventListener('click', () => {
      const input = button.parentElement.querySelector('input');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.setAttribute('aria-label', show ? 'Esconder senha' : 'Mostrar senha');
      button.querySelector('use').setAttribute('href', `/assets/img/icons.svg#i-${show ? 'eye-off' : 'eye'}`);
    });
  }
}

async function redirectIfLoggedIn() {
  try {
    const { authenticated } = await api.session();
    if (authenticated) location.replace(config.APP_PATH);
  } catch {
    /* sem conexão: fica na página */
  }
}

function init() {
  const params = new URLSearchParams(location.search);
  const messages = {
    expirada: 'Sua sessão terminou. Entre de novo para continuar.',
    encerrada: 'Você saiu com segurança.',
  };
  showNotice(messages[params.get('sessao')] ?? '');
  if (params.has('sessao')) history.replaceState(null, '', location.pathname);

  qs('[role="tablist"]').addEventListener('click', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('[data-auth-tab]') : null;
    if (tab) selectTab(tab.dataset.authTab);
  });
  qs('[role="tablist"]').addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    selectTab(forms.login.hidden ? 'login' : 'code', { focus: true });
  });
  forms.login.addEventListener('submit', onLogin);
  forms.code.addEventListener('submit', onCode);
  setupPasswordToggle();
  if (params.get('codigo') !== null) selectTab('code');
  redirectIfLoggedIn();
}

init();
