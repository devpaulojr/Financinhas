/**
 * Financinhas — landing.js
 * Interações da página de apresentação: cabeçalho fixo, menu móvel, seção
 * ativa na navegação, revelação ao rolar, aviso de sessão e o simulador de
 * divisão (que usa o mesmo motor em centavos inteiros do painel).
 */

import { tryParseBRLToCents, allocateCents, ratioBps, sumCents, formatBRL, formatBps, formatDecimal } from './finance-math.js';
import { qs, qsa } from './dom.js';

function initHeader() {
  const header = qs('[data-header]');
  if (!header) return;
  const update = () => header.classList.toggle('is-scrolled', window.scrollY > 12);
  update();
  window.addEventListener('scroll', update, { passive: true });
}

function initMobileNav() {
  const toggle = qs('[data-nav-toggle]');
  const nav = qs('[data-nav]');
  const label = qs('[data-nav-toggle-label]');
  if (!toggle || !nav) return;

  const setOpen = (open) => {
    nav.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (label) label.textContent = open ? 'Fechar menu' : 'Abrir menu';
  };

  toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
  nav.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a')) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav.classList.contains('is-open')) {
      setOpen(false);
      toggle.focus();
    }
  });
  window.matchMedia('(min-width: 901px)').addEventListener('change', (event) => {
    if (event.matches) setOpen(false);
  });
}

function initActiveSection() {
  const links = qsa('[data-nav-link]');
  if (!('IntersectionObserver' in window) || links.length === 0) return;
  const sections = links
    .map((link) => document.getElementById(link.getAttribute('href').slice(1)))
    .filter(Boolean);

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const link of links) {
        if (link.getAttribute('href') === `#${entry.target.id}`) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      }
    }
  }, { rootMargin: '-45% 0px -50% 0px' });
  sections.forEach((section) => observer.observe(section));
}

function initReveal() {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion || !('IntersectionObserver' in window)) return;
  document.documentElement.classList.add('reveal-ready');
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    }
  }, { rootMargin: '0px 0px -6% 0px', threshold: 0.06 });
  qsa('[data-reveal]').forEach((element) => observer.observe(element));
}

function initSessionNotice() {
  const params = new URLSearchParams(location.search);
  const messages = {
    expirada: 'Sua sessão foi encerrada por inatividade. Entre novamente para continuar.',
    encerrada: 'Você saiu do painel com segurança.',
  };
  const message = messages[params.get('sessao')];
  if (!message) return;
  const notice = qs('[data-session-notice]');
  if (notice) {
    notice.textContent = message;
    notice.hidden = false;
    setTimeout(() => {
      notice.hidden = true;
    }, 7000);
  }
  params.delete('sessao');
  const query = params.toString();
  history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
}

function initSimulator() {
  const form = qs('[data-simulator]');
  if (!form) return;

  const inputs = {
    amount: form.elements.namedItem('amount'),
    incomeA: form.elements.namedItem('incomeA'),
    incomeB: form.elements.namedItem('incomeB'),
  };
  const output = {
    a: qs('[data-sim-a]', form),
    aPct: qs('[data-sim-a-pct]', form),
    b: qs('[data-sim-b]', form),
    bPct: qs('[data-sim-b-pct]', form),
    check: qs('[data-sim-check]', form),
    checkText: qs('[data-sim-check-text]', form),
    error: qs('[data-sim-error]', form),
  };

  const showError = (message) => {
    output.error.textContent = message;
    output.error.hidden = false;
    output.check.hidden = true;
    for (const node of [output.a, output.aPct, output.b, output.bPct]) node.textContent = '—';
  };

  const update = () => {
    const parsed = {};
    let firstError = null;
    for (const [key, input] of Object.entries(inputs)) {
      const result = tryParseBRLToCents(input.value);
      let message = null;
      if (!result.ok) message = result.error.message;
      else if (result.cents < 0) message = 'Use apenas valores positivos.';
      else if (key === 'amount' && result.cents === 0) message = 'Informe um valor de despesa maior que zero.';
      input.setAttribute('aria-invalid', String(Boolean(message)));
      if (message && !firstError) firstError = message;
      parsed[key] = result.ok ? result.cents : 0;
    }

    const rule = form.elements.namedItem('rule').value;
    if (!firstError && rule === 'income_ratio' && parsed.incomeA + parsed.incomeB === 0) {
      firstError = 'Informe ao menos uma renda para dividir proporcionalmente.';
    }
    if (firstError) {
      showError(firstError);
      return;
    }

    output.error.hidden = true;
    const amount = parsed.amount;
    const weights = rule === 'equal' ? [1, 1] : [parsed.incomeA, parsed.incomeB];
    const [shareA, shareB] = allocateCents(amount, weights);
    output.a.textContent = formatBRL(shareA);
    output.b.textContent = formatBRL(shareB);
    output.aPct.textContent = `${formatBps(ratioBps(shareA, amount))} do total`;
    output.bPct.textContent = `${formatBps(ratioBps(shareB, amount))} do total`;
    output.check.hidden = false;
    output.checkText.textContent = `Soma conferida: ${formatBRL(shareA)} + ${formatBRL(shareB)} = ${formatBRL(sumCents([shareA, shareB]))} — nenhum centavo perdido.`;
  };

  for (const input of Object.values(inputs)) {
    input.addEventListener('blur', () => {
      const result = tryParseBRLToCents(input.value);
      if (result.ok && result.cents >= 0) input.value = formatDecimal(result.cents);
    });
  }
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  form.addEventListener('submit', (event) => event.preventDefault());
  update();
}

function initYear() {
  const year = String(new Date().getFullYear());
  qsa('[data-year]').forEach((node) => {
    node.textContent = year;
  });
}

initHeader();
initMobileNav();
initActiveSection();
initReveal();
initSessionNotice();
initSimulator();
initYear();
