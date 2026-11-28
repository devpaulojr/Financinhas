/**
 * Painel inferior (celular) / janela central (computador) com <dialog> nativo:
 * foco preso, Esc e toque fora fecham.
 */

import { qs, clear } from '../dom.js';
import { hideTooltip } from '../charts.js';

export function createSheet(dialog) {
  const title = qs('[data-sheet-title]', dialog);
  const body = qs('[data-sheet-body]', dialog);

  const close = () => {
    if (dialog.open) dialog.close();
  };
  dialog.addEventListener('close', () => clear(body));
  qs('[data-sheet-close]', dialog).addEventListener('click', close);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });

  return {
    open(heading, ...content) {
      hideTooltip();
      clear(body);
      title.textContent = heading;
      body.append(...content.flat().filter(Boolean));
      if (!dialog.open) dialog.showModal();
      body.scrollTop = 0;
      const first = body.querySelector('[autofocus], input:not([type="hidden"]), select, textarea');
      if (first && window.matchMedia('(min-width: 900px)').matches) first.focus();
    },
    close,
  };
}
