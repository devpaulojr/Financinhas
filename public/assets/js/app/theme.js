/**
 * Tema do app: 'auto' (segue o aparelho), 'light' ou 'dark'.
 * A escolha fica só neste aparelho (localStorage).
 */

const KEY = 'financinhas:theme';
const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

export function getTheme() {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'auto';
  } catch {
    return 'auto';
  }
}

/** Tema que está valendo agora (resolve 'auto' pelo aparelho). */
export function effectiveTheme() {
  const chosen = getTheme();
  if (chosen !== 'auto') return chosen;
  return media?.matches ? 'dark' : 'light';
}

function paintMeta() {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', effectiveTheme() === 'dark' ? '#0d111c' : '#131b2e');
}

export function setTheme(theme) {
  try {
    if (theme === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    /* sem armazenamento: vale só até recarregar */
  }
  if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
  paintMeta();
  document.dispatchEvent(new CustomEvent('financinhas:theme'));
}

/** Botão sol/lua: alterna entre claro e escuro. */
export function bindThemeToggle(button) {
  const paint = () => {
    const dark = effectiveTheme() === 'dark';
    button.setAttribute('aria-label', dark ? 'Mudar para o modo claro' : 'Mudar para o modo escuro');
    button.title = button.getAttribute('aria-label');
    button.querySelector('use').setAttribute('href', `/assets/img/icons.svg#i-${dark ? 'sun' : 'moon'}`);
  };
  button.addEventListener('click', () => setTheme(effectiveTheme() === 'dark' ? 'light' : 'dark'));
  document.addEventListener('financinhas:theme', paint);
  media?.addEventListener('change', () => {
    paint();
    paintMeta();
    document.dispatchEvent(new CustomEvent('financinhas:theme'));
  });
  paint();
  paintMeta();
}
