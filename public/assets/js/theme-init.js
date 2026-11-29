/* Financinhas — aplica o tema escolhido (claro/escuro) antes de desenhar a
   página, para não piscar. Sem escolha salva, segue o tema do aparelho. */
(function () {
  try {
    var theme = localStorage.getItem('financinhas:theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
  } catch (error) {
    /* navegação privada: segue o aparelho */
  }
})();
