/**
 * Ajustes: perfil, compartilhamento do casal (com consentimento), segurança
 * e — só para o administrador — pessoas, categorias, atividades e exportação.
 */

import { el, icon } from '../dom.js';
import { api } from '../api.js';
import { config } from '../config.js';
import { formatDate, formatDateTime, todayISO } from '../format.js';
import { card, toast, confirmDialog, setBusy, segmented } from './ui.js';
import { getTheme, setTheme } from './theme.js';
import { periodRangeLabel, currentPeriod } from './ui.js';
import {
  openPasswordForm, openInviteForm, openCategoryForm, showCode,
} from './forms.js';

const STATUS_BADGES = {
  active: { text: 'Ativo', className: 'badge--ok' },
  invited: { text: 'Convite pendente', className: 'badge--warn' },
  disabled: { text: 'Desativado', className: 'badge--muted' },
};

function button(label, { variant = 'ghost', iconName, size = 'sm', onClick } = {}) {
  const node = el('button', { class: ['btn', `btn--${variant}`, size ? `btn--${size}` : null], type: 'button' },
    iconName ? icon(iconName) : null, label);
  if (onClick) {
    node.addEventListener('click', async () => {
      if (node.disabled) return;
      setBusy(node, true, 'Aguarde…');
      try {
        await onClick();
      } finally {
        if (node.isConnected) setBusy(node, false);
      }
    });
  }
  return node;
}

/* ------------------------------------------------------------------------ */
/* Perfil                                                                     */
/* ------------------------------------------------------------------------ */

function profileCard(ctx) {
  const { user, is_admin: isAdmin } = ctx.state.me;
  return el('section', { class: 'card profile' },
    el('div', { class: 'profile__avatar', 'aria-hidden': 'true', text: user.name.trim().charAt(0).toUpperCase() || '?' }),
    el('div', { class: 'profile__text' },
      el('p', { class: 'profile__name', text: user.name }),
      el('p', { class: 'profile__email', text: user.email })),
    el('span', { class: ['badge', isAdmin ? null : 'badge--muted'], text: isAdmin ? 'Administrador' : 'Membro' }));
}

/* ------------------------------------------------------------------------ */
/* Compartilhamento do casal                                                  */
/* ------------------------------------------------------------------------ */

async function shareCard(ctx) {
  const { partnership, candidates } = await api.partnership();
  const done = async (message) => {
    toast(message);
    await ctx.reloadMe();
    ctx.refresh();
  };

  const explain = el('ol', { class: 'share-steps' },
    el('li', { text: 'Você escolhe a pessoa e pede para compartilhar.' }),
    el('li', { text: 'Ela aceita no app dela. Sem o aceite, nada é compartilhado.' }),
    el('li', { text: 'Surge a aba "Nós dois": o que for lançado nela aparece para os dois. O seu "Meu" continua separado e privado.' }),
    el('li', { text: 'Qualquer um pode parar de compartilhar quando quiser. Nada é apagado.' }));

  if (!partnership) {
    if (candidates.length === 0) {
      return card('Compartilhar com meu par', 'Ninguém disponível para compartilhar ainda.',
        explain,
        el('p', { class: 'form-hint', text: ctx.state.me.is_admin
          ? 'Convide a pessoa em "Pessoas", logo abaixo. Depois que ela entrar, volte aqui.'
          : 'Peça ao administrador para convidar a pessoa.' }));
    }
    const select = el('select', { class: 'select', 'aria-label': 'Com quem compartilhar' },
      ...candidates.map((candidate) => el('option', { value: candidate.id, text: candidate.name })));
    const ask = button('Pedir para compartilhar', {
      variant: 'primary', iconName: 'share-2', size: null,
      onClick: async () => {
        try {
          await api.requestPartnership(select.value);
          await done('Pedido enviado. Agora a outra pessoa precisa aceitar.');
        } catch (error) {
          toast(error.message, { type: 'error' });
        }
      },
    });
    return card('Compartilhar com meu par', 'Hoje tudo o que você lança é só seu.', explain,
      el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Pessoa' }), select), ask);
  }

  const partner = partnership.partner.name;
  if (partnership.status === 'pending' && partnership.direction === 'outgoing') {
    return card('Compartilhar com meu par', `Aguardando ${partner} aceitar.`,
      el('p', { class: 'notice', text: `Peça para ${partner} abrir o Financinhas e tocar em "Aceitar" em Ajustes.` }),
      button('Cancelar pedido', {
        onClick: async () => {
          try {
            await api.endPartnership();
            await done('Pedido cancelado.');
          } catch (error) {
            toast(error.message, { type: 'error' });
          }
        },
      }));
  }

  if (partnership.status === 'pending') {
    const accept = button('Aceitar', {
      variant: 'primary', iconName: 'heart-handshake', size: null,
      onClick: async () => {
        try {
          await api.acceptPartnership();
          await done(`Pronto! Agora você e ${partner} têm a visão "Nós dois".`);
        } catch (error) {
          toast(error.message, { type: 'error' });
        }
      },
    });
    const decline = button('Recusar', {
      size: null,
      onClick: async () => {
        if (!(await confirmDialog({ title: 'Recusar o convite?', text: `${partner} poderá pedir de novo depois.`, okLabel: 'Recusar' }))) return;
        try {
          await api.endPartnership();
          await done('Convite recusado.');
        } catch (error) {
          toast(error.message, { type: 'error' });
        }
      },
    });
    return card(`${partner} quer compartilhar com você`, 'Você decide.', explain, el('div', { class: 'actions-row' }, decline, accept));
  }

  const stop = button('Parar de compartilhar', {
    variant: 'danger',
    onClick: async () => {
      const ok = await confirmDialog({
        title: 'Parar de compartilhar?',
        text: `Os itens marcados como "Nós dois" deixam de aparecer para quem não os lançou. Nada é apagado e, se vocês voltarem a compartilhar, eles reaparecem.`,
        okLabel: 'Parar',
      });
      if (!ok) return;
      try {
        await api.endPartnership();
        await done('Compartilhamento encerrado.');
      } catch (error) {
        toast(error.message, { type: 'error' });
      }
    },
  });
  const coupleCycle = cycleControl(partnership.cycle_day ?? 1, {
    label: 'O mês do "Nós dois" começa no dia',
    onSave: async (value) => {
      await api.setCoupleCycle(value);
      await ctx.reloadMe();
      toast(`Pronto. O mês do casal agora começa no dia ${value}. O que já foi lançado continua no mesmo mês.`);
      ctx.refresh();
    },
  });
  const coupleDay = partnership.cycle_day ?? 1;
  return card('Compartilhando com ' + partner, `Desde ${formatDate(todayISO(new Date(partnership.since)))}`,
    el('p', { class: 'form-hint', text: 'As abas "Meu" e "Nós dois" no topo são separadas: o que você lança em cada uma fica só nela, e nenhum valor soma nas duas. Para levar algo do "Meu" para o casal sem lançar de novo, use "Replicar" no Início.' }),
    optional(coupleDay === 1 ? 'Opcional: o mês do casal vira em outro dia' : `Sugestão ativa: o mês do casal vira no dia ${coupleDay}`, coupleCycle, coupleDay !== 1),
    stop);
}

/* ------------------------------------------------------------------------ */
/* Segurança                                                                  */
/* ------------------------------------------------------------------------ */

function securityCard(ctx) {
  const list = el('ul', { class: 'settings-list' });
  const row = (title, meta, action) => el('li', { class: 'settings-row' },
    el('div', {}, el('p', { class: 'settings-row__title', text: title }), meta ? el('p', { class: 'settings-row__meta', text: meta }) : null),
    el('div', { class: 'settings-row__actions' }, action));

  list.append(
    row('Senha', 'Troque quando quiser. Outros aparelhos saem na hora.', button('Trocar', { iconName: 'key-round', onClick: () => openPasswordForm(ctx) })),
    row('Sair deste aparelho', null, button('Sair', {
      iconName: 'log-out',
      onClick: async () => {
        try {
          await api.logout();
        } finally {
          location.assign(`${config.LOGIN_PATH}?sessao=encerrada`);
        }
      },
    })),
    row('Sair de todos os aparelhos', 'Use se perdeu o celular ou entrou em um computador de outra pessoa.', button('Sair de todos', {
      variant: 'danger',
      onClick: async () => {
        if (!(await confirmDialog({ title: 'Sair de todos os aparelhos?', text: 'Você vai precisar entrar de novo em todos eles, inclusive neste.', okLabel: 'Sair de todos' }))) return;
        try {
          await api.logoutEverywhere();
        } finally {
          location.assign(`${config.LOGIN_PATH}?sessao=encerrada`);
        }
      },
    })),
  );
  return card('Segurança', null, list);
}

async function myActivityCard() {
  const { events } = await api.myActivity();
  const list = el('ul', { class: 'audit' });
  for (const event of events.slice(0, 10)) {
    list.append(el('li', { class: event.alert ? 'is-alert' : null },
      el('span', { text: event.what }),
      el('time', { datetime: event.at, text: formatDateTime(event.at) })));
  }
  return card('Atividade da sua conta', 'Se algo aqui não foi você, troque a senha e toque em "Sair de todos".',
    events.length ? list : el('p', { class: 'form-hint', text: 'Nada por aqui ainda.' }));
}

/** Seletor "o mês começa no dia N" com exemplo ao vivo. */
function cycleControl(currentDay, { label, onSave }) {
  const select = el('select', { class: 'select', 'aria-label': label },
    ...Array.from({ length: 28 }, (_, i) => el('option', { value: String(i + 1), text: i === 0 ? 'Dia 1 (mês do calendário)' : `Dia ${i + 1}`, selected: i + 1 === currentDay })));
  const example = el('p', { class: 'form-hint' });
  const paint = () => {
    const day = Number(select.value);
    const range = periodRangeLabel('2026-12', day);
    example.textContent = day === 1
      ? 'Cada mês vai do dia 1 ao último dia.'
      : `Ex.: o mês de dezembro vai de ${range}. Tudo lançado a partir do dia ${day} já conta no mês seguinte.`;
  };
  select.addEventListener('change', paint);
  paint();
  const save = button('Salvar', {
    variant: 'primary',
    onClick: async () => {
      try {
        await onSave(Number(select.value));
      } catch (error) {
        toast(error.message, { type: 'error' });
      }
    },
  });
  return el('div', { class: 'field' }, el('span', { class: 'field__label', text: label }),
    el('div', { class: 'inline-form' }, select, save), example);
}

/**
 * O que vale é o mês escolhido em "Conta em". Começar o mês em outro dia é só
 * uma sugestão automática, opcional — fica recolhida.
 */
function optional(summary, content, open = false) {
  return el('details', { class: 'data-details', open }, el('summary', { text: summary }), content);
}

function myCycleCard(ctx) {
  const day = ctx.state.me.user.cycle_day ?? 1;
  return card('Mês de cada lançamento', 'Todo lançamento conta no mês que você escolhe em "Conta em" (o mês na tela, por padrão). É ele que vale para os totais.',
    optional(day === 1 ? 'Opcional: sugerir o mês seguinte a partir de um dia' : `Sugestão ativa: o mês vira no dia ${day}`, cycleControl(day, {
      label: 'Meu mês começa no dia',
      onSave: async (value) => {
        await api.setMyCycle(value);
        await ctx.reloadMe();
        ctx.state.month = currentPeriod(ctx);
        toast(`Pronto. Seu mês agora começa no dia ${value}. O que já foi lançado continua no mesmo mês.`);
        ctx.go('ajustes');
      },
    }), day !== 1));
}

function appearanceCard() {
  const control = segmented(
    [{ value: 'auto', label: 'Automático' }, { value: 'light', label: 'Claro' }, { value: 'dark', label: 'Escuro' }],
    getTheme(),
    { label: 'Tema', onChange: (value) => setTheme(value) },
  );
  return card('Aparência', 'Automático segue o tema do celular. Também dá para trocar pelo botão de sol/lua no topo.', control);
}

function privacyCard() {
  return el('details', { class: 'card tips' },
    el('summary', { class: 'card__title', text: 'Como sua privacidade é protegida' }),
    el('ul', { class: 'share-steps' },
      el('li', { text: 'Cada pessoa tem um espaço próprio ("Meu"). Ninguém mais vê o que está nele — nem o administrador.' }),
      el('li', { text: 'A visão "Nós dois" só existe depois que os dois aceitam, e mostra apenas o que foi marcado para o casal.' }),
      el('li', { text: 'Sua senha nunca sai do aparelho: o app envia só uma chave derivada dela, que o servidor guarda de forma irreversível.' }),
      el('li', { text: 'Os dados ficam no banco D1 da Cloudflare, acessados só por esta aplicação, com conexão sempre criptografada (HTTPS).' }),
      el('li', { text: 'Depois de 5 senhas erradas, a conta fica bloqueada por 15 minutos.' })));
}

/* ------------------------------------------------------------------------ */
/* Administração                                                              */
/* ------------------------------------------------------------------------ */

async function peopleCard(ctx) {
  const { users } = await api.adminUsers();
  const list = el('ul', { class: 'settings-list' });
  for (const user of users) {
    const badge = STATUS_BADGES[user.status] ?? STATUS_BADGES.disabled;
    const isSelf = user.id === ctx.state.me.user.id;
    const actions = el('div', { class: 'settings-row__actions' });
    if (!isSelf) {
      if (user.status !== 'disabled') {
        actions.append(button(user.status === 'invited' ? 'Novo convite' : 'Código de senha', {
          iconName: 'key-round',
          onClick: async () => {
            try {
              const result = await api.issueCode(user.id);
              showCode(ctx, { name: user.name, email: user.email, code: result.code, expiresAt: result.expires_at, purpose: result.purpose });
            } catch (error) {
              toast(error.message, { type: 'error' });
            }
          },
        }));
      }
      if (user.status === 'active' || user.status === 'invited') {
        actions.append(button('Desativar', {
          variant: 'danger',
          onClick: async () => {
            const ok = await confirmDialog({ title: `Desativar ${user.name}?`, text: 'A pessoa sai de todos os aparelhos e não consegue mais entrar. Os dados dela continuam guardados.', okLabel: 'Desativar' });
            if (!ok) return;
            try {
              await api.setUserStatus(user.id, 'disabled');
              toast('Acesso desativado.');
              ctx.refresh();
            } catch (error) {
              toast(error.message, { type: 'error' });
            }
          },
        }));
      } else if (user.status === 'disabled') {
        actions.append(button('Reativar', {
          onClick: async () => {
            try {
              await api.setUserStatus(user.id, 'active');
              toast('Acesso reativado.');
              ctx.refresh();
            } catch (error) {
              toast(error.message, { type: 'error' });
            }
          },
        }));
      }
    }
    const meta = [user.email, user.last_login_at ? `último acesso ${formatDateTime(user.last_login_at)}` : 'ainda não entrou'];
    if (user.status === 'invited' && user.has_pending_code) meta.push('código enviado');
    list.append(el('li', { class: 'settings-row' },
      el('div', {},
        el('p', { class: 'settings-row__title' },
          `${user.name}${isSelf ? ' (você)' : ''} `,
          el('span', { class: ['badge', badge.className], text: user.role === 'admin' ? 'Administrador' : badge.text })),
        el('p', { class: 'settings-row__meta', text: meta.join(' · ') })),
      actions));
  }
  const invite = button('Convidar pessoa', { variant: 'primary', iconName: 'user-plus', size: null, onClick: () => openInviteForm(ctx) });
  return card('Pessoas', 'Quem pode usar o Financinhas. Cada uma tem um espaço privado.', list, invite);
}

async function categoriesCard(ctx) {
  const { categories } = await api.adminCategories();
  const reload = async () => {
    await ctx.reloadMe();
    ctx.refresh();
  };
  const group = (kind, title) => {
    const items = categories.filter((c) => c.kind === kind);
    const list = el('ul', { class: 'settings-list' });
    for (const category of items) {
      const archived = Boolean(category.archived_at);
      list.append(el('li', { class: ['settings-row', archived ? 'is-archived' : null] },
        el('div', {},
          el('p', { class: 'settings-row__title', text: `${category.icon} ${category.name}` }),
          archived ? el('p', { class: 'settings-row__meta', text: 'Arquivada: não aparece ao lançar' }) : null),
        el('div', { class: 'settings-row__actions' },
          archived ? null : button('Editar', { iconName: 'pencil', onClick: () => openCategoryForm(ctx, { category, onSaved: reload }) }),
          button(archived ? 'Reativar' : 'Arquivar', {
            onClick: async () => {
              try {
                await api.updateCategory(category.id, { archived: !archived });
                toast(archived ? 'Categoria reativada.' : 'Categoria arquivada. Os lançamentos antigos continuam com ela.');
                await reload();
              } catch (error) {
                toast(error.message, { type: 'error' });
              }
            },
          }))));
    }
    return el('details', { class: 'data-details' }, el('summary', { text: `${title} (${items.length})` }), list);
  };
  const create = button('Nova categoria', { iconName: 'tag', size: null, onClick: () => openCategoryForm(ctx, { onSaved: reload }) });
  return card('Categorias', 'Valem para todas as pessoas.', group('expense', 'Saídas'), group('income', 'Entradas'), create);
}

async function activityCard() {
  const { events } = await api.audit();
  const list = el('ul', { class: 'audit' });
  for (const event of events.slice(0, 30)) {
    list.append(el('li', {},
      el('span', {}, el('strong', { text: event.who }), ` ${event.what}`),
      el('time', { datetime: event.at, text: formatDateTime(event.at) })));
  }
  return card('Atividade recente', 'Acessos, convites e ações no que é do casal. Nunca mostra valores privados.',
    events.length ? list : el('p', { class: 'form-hint', text: 'Nada por aqui ainda.' }));
}

function exportCard(ctx) {
  const active = ctx.state.me.partnership?.status === 'active';
  const link = (label, scope) => el('a', { class: 'btn btn--ghost btn--sm', href: api.exportUrl(scope), download: '' }, icon('download'), label);
  return card('Exportar (CSV)', 'Planilha para Excel ou Google Planilhas.',
    el('div', { class: 'actions-row' }, link('Meus lançamentos', 'me'), active ? link('Lançamentos do casal', 'couple') : null));
}

export async function settingsScreen(ctx) {
  const isAdmin = ctx.state.me.is_admin;
  const [share, mine, people, categories, activity] = await Promise.all([
    shareCard(ctx),
    myActivityCard(),
    isAdmin ? peopleCard(ctx) : null,
    isAdmin ? categoriesCard(ctx) : null,
    isAdmin ? activityCard() : null,
  ]);
  return [
    profileCard(ctx),
    share,
    myCycleCard(ctx),
    appearanceCard(),
    securityCard(ctx),
    mine,
    isAdmin ? el('h2', { class: 'section-title', text: 'Administração' }) : null,
    people,
    categories,
    activity,
    isAdmin ? exportCard(ctx) : null,
    privacyCard(),
    el('p', { class: 'app-version', text: `Financinhas ${config.VERSION}` }),
  ];
}
