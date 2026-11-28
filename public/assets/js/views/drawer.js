/**
 * Financinhas — views/drawer.js
 * Controlador do painel lateral (elemento <dialog> nativo em modo modal):
 * foco preso no painel, Esc fecha, foco volta ao elemento de origem e
 * clique no fundo fecha. Rotinas de limpeza (ex.: contagem regressiva de
 * links temporários) rodam sempre que o conteúdo é trocado ou fechado.
 */

import { qs, clear } from '../dom.js';
import { hideTooltip } from '../charts.js';

export function createDrawer(dialog) {
  const titleNode = qs('[data-drawer-title]', dialog);
  const eyebrowNode = qs('[data-drawer-eyebrow]', dialog);
  const body = qs('[data-drawer-body]', dialog);
  const cleanups = [];

  const runCleanups = () => {
    for (const fn of cleanups.splice(0)) {
      try {
        fn();
      } catch (error) {
        console.error('[drawer] falha ao limpar recurso', error);
      }
    }
  };

  const close = () => {
    if (dialog.open) dialog.close();
  };

  dialog.addEventListener('close', () => {
    runCleanups();
    clear(body);
  });
  qs('[data-drawer-close]', dialog).addEventListener('click', close);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });

  return {
    /**
     * @param {{title: string, eyebrow?: string, content: Node | Node[]}} options
     */
    open({ title, eyebrow = '', content }) {
      runCleanups();
      clear(body);
      titleNode.textContent = title;
      eyebrowNode.textContent = eyebrow;
      body.append(...[content].flat().filter(Boolean));
      hideTooltip();
      if (!dialog.open) dialog.showModal();
      body.scrollTop = 0;
    },
    close,
    /** Registra uma função chamada quando o conteúdo atual sair de cena. */
    onCleanup(fn) {
      cleanups.push(fn);
    },
    get isOpen() {
      return dialog.open;
    },
  };
}
