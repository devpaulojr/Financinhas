# Contrato da API — `/api/v1`

Implementada em `src/worker.js` (rotas) e `src/routes/*` (regras). Mesma origem das páginas.

## Convenções

- **Autenticação:** cookie `__Host-fx_sess` (HttpOnly). Todas as rotas exigem sessão, exceto as marcadas como *pública*.
- **Requisições que alteram dados** (`POST`, `PATCH`, `DELETE`): mesma origem (`Origin`/`Sec-Fetch-Site`),
  `Content-Type: application/json` (exceto `DELETE`) e corpo de até 16 KB.
- **Dinheiro:** sempre `*_cents`, inteiro positivo (1 a 100.000.000.000). Datas: `YYYY-MM-DD`. Mês: `YYYY-MM`.
- **Período (mês em que conta):** lançamentos, parcelas e movimentos de caixinha têm `period` (`YYYY-MM`), separado da data. Se não for enviado, é calculado pela data e pelo dia de virada da aba: o da pessoa no "Meu" e o do casal no "Nós dois" (`cycle_day`, de 1 a 28). Com dia 25, tudo a partir de 25/11 conta em dezembro. Resumo, listas e investido filtram por `period`.
- **Ids** de lançamentos, caixinhas e movimentos são UUIDs gerados no aparelho: reenviar o mesmo id não duplica.
- **Escopo** `scope=me` (aba "Meu": itens da pessoa fora do casal) ou `scope=couple` (aba "Nós dois": só itens do casal; exige compartilhamento ativo). As abas nunca se somam.
- **Erros:** `{ "error": { "code": "...", "message": "...", "fields": { ... } } }`

| Status | Código | Quando |
| --- | --- | --- |
| 400 | `BAD_REQUEST` / `INVALID_CODE` | JSON inválido / código em formato inválido |
| 401 | `UNAUTHENTICATED` | sem sessão, sessão expirada, e-mail/senha ou código incorretos (mensagem genérica) |
| 403 | `FORBIDDEN` | origem diferente ou falta de permissão |
| 404 | `NOT_FOUND` | não existe **ou não é visível para você** |
| 405 | `METHOD_NOT_ALLOWED` | método fora de GET/POST/PATCH/DELETE |
| 409 | `CONFLICT` | estado não permite (ex.: casal sem compartilhamento ativo) |
| 413 | `PAYLOAD_TOO_LARGE` | corpo acima de 16 KB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | corpo não é JSON |
| 422 | `VALIDATION_FAILED` | campo inválido (`fields` diz qual) |
| 429 | `TOO_MANY_ATTEMPTS` | bloqueio temporário (`Retry-After`) |
| 503 | `DB_NOT_CONFIGURED` | Worker sem o binding `DB` |

## Autenticação

| Método e rota | Corpo | Resposta |
| --- | --- | --- |
| `GET /auth/session` *(pública)* | — | `{ authenticated }` |
| `POST /auth/login` *(pública)* | `{ email, key, remember }` | `{ ok }` + cookie |
| `POST /auth/code` *(pública)* | `{ email, code, key }` — aceita convite ou código de nova senha | `{ ok }` + cookie |
| `POST /auth/logout` *(pública)* | `{}` | `{ ok }` e apaga o cookie |
| `POST /auth/logout-all` | `{}` | encerra todas as sessões da pessoa |

`key` = PBKDF2-SHA256(senha NFC, `"financinhas:v1:" + email minúsculo`, 600.000 iterações, 256 bits) em
hexadecimal — calculada no aparelho (`public/assets/js/password-key.js`). A senha nunca é enviada.

## Conta

| Método e rota | Resposta |
| --- | --- |
| `GET /me` | `{ user: { id, email, name, role }, is_admin, partnership, categories[] }` |
| `GET /me/activity` | `{ events: [{ what, at, alert }] }` — histórico de segurança da própria conta |
| `PATCH /me/cycle` | corpo `{ cycle_day }` (1–28): dia em que vira o mês do "Meu"; vale para os próximos lançamentos |
| `POST /me/password` | corpo `{ currentKey, newKey }`; encerra as sessões dos outros aparelhos |

## Compartilhamento do casal

| Método e rota | Corpo | Resposta |
| --- | --- | --- |
| `GET /partnership` | — | `{ partnership, candidates[] }` |
| `POST /partnership/request` | `{ partnerId }` | `{ partnership }` com `status: "pending"`, `direction: "outgoing"` |
| `POST /partnership/accept` | `{}` | só a pessoa convidada; `status: "active"` |
| `POST /partnership/cycle` | `{ cycle_day }` | dia em que vira o mês do "Nós dois" (qualquer um dos dois) |
| `POST /partnership/end` | `{}` | cancelar, recusar ou encerrar (qualquer um dos dois) |

`partnership` = `{ id, status, direction, partner: { id, name }, since }` ou `null`.

## Resumo e lançamentos

| Método e rota | Corpo / parâmetros | Resposta |
| --- | --- | --- |
| `GET /summary?scope&month` | — | `{ income_cents, expense_cents, invested_cents, leftover_cents, entries_count, categories[], series[12] }` |
| `GET /entries?scope&month` | — | `{ entries[] }` |
| `POST /entries` | `{ id, kind: "income"\|"expense", amount_cents, category_id, occurred_on, period?, description?, shared? }` | `201` (criado) ou `200` (reenvio) |
| `PATCH /entries/:id` | `{ amount_cents?, category_id?, occurred_on?, description? }` | **somente administrador**, nos próprios e nos do casal |
| `DELETE /entries/:id` | — | dono; administrador também nos do casal |
| `POST /entries/:id/restore` | `{}` | desfaz a remoção (quem removeu, até 7 dias) |

Cada lançamento: `{ id, kind, amount_cents, occurred_on, description, category: { id, name, icon },
author: { id, name }, created_at, updated_at, mine, shared, can_edit, can_delete }`.

`invested_cents` = aportes e saldos iniciais − resgates do mês, nas caixinhas da mesma aba. `leftover_cents` = entradas − saídas − investido.

## Parcelamentos

| Método e rota | Corpo / parâmetros | Observações |
| --- | --- | --- |
| `GET /plans?scope&month` | — | `{ period, plans[], totals: { month_cents, remaining_cents } }` — parcelamentos com parcela no mês ou depois; tudo relativo ao mês (`current_no`, `done_count`, `month_cents`, `remaining_count`, `remaining_cents`, `first_period`, `last_period`) |
| `POST /plans` | `{ id, kind?, category_id, description?, first_on, installments (2–120), total_cents \| installment_cents, shared? }` | cria um lançamento por mês (mesmo dia; último dia se o mês for curto); resto dos centavos nas primeiras |
| `GET /plans/:id?month` | — | `{ plan, entries[] }` (cada parcela com `current` e `future` em relação ao mês) |
| `POST /plans/:id/anticipate` | `{ id, count, paid_cents?, occurred_on?, period? }` | as **últimas** `count` parcelas depois de `period` viram um lançamento em `period`; `paid_cents` ≤ soma (desconto) |
| `DELETE /plans/:id?mode=future\|all&after=AAAA-MM` | — | `future` remove as parcelas depois do mês `after`; `all` remove tudo |

O que vale é o mês: a parcela do mês na tela aparece como "1/4" na lista e no cartão. Não existe "pagar parcela" — cada uma conta sozinha no mês dela.

Cada parcela é um lançamento comum com `plan: { id, number, of }` (`number` nulo = antecipação).

## Replicar do "Meu" para o "Nós dois"

| Método e rota | Corpo / parâmetros | Observações |
| --- | --- | --- |
| `GET /replicate?month` | — | `{ entries[], moves[] }` do "Meu" no mês, cada um com `replicated` |
| `POST /replicate` | `{ from_period, period, entries?: [ids], plans?: [ids], moves?: [ids] }` | copia para o casal no mês `period` (deslocamento `period − from_period` para todos); parcela copia o parcelamento inteiro; movimento vai para a caixinha espelho (criada na 1ª vez); nunca duplica. Responde `{ created: { plans, installments, entries, boxes, moves }, skipped[] }` |

Só o dono replica os próprios itens; exige compartilhamento ativo (409 sem ele). Cópias têm `copy: true` e não voltam para o "Meu" se o compartilhamento acabar.

## Caixinhas de investimento

| Método e rota | Corpo | Observações |
| --- | --- | --- |
| `GET /investments?scope&month` | — | `{ investments[], totals }`; `me` = caixinhas privadas, `couple` = do casal |
| `POST /investments` | `{ id, name, kind, goal_cents?, shared? }` | `kind`: `reserva`, `renda_fixa`, `tesouro`, `acoes`, `previdencia`, `cripto`, `objetivo`, `outro` |
| `PATCH /investments/:id` | `{ name?, goal_cents? }` | somente administrador |
| `DELETE /investments/:id` | — | dono da caixinha privada; administrador também nas do casal |
| `GET /investments/:id/moves` | — | `{ investment, moves[] }` |
| `POST /investments/:id/moves` | `{ id, type, amount_cents, occurred_on, note? }` | `type`: `inicial` (só antes do 1º movimento), `aporte`, `resgate`, `rendimento`, `perda`; resgate/perda ≤ saldo |
| `DELETE /moves/:id` | — | quem fez o movimento; administrador nas próprias e nas do casal |

Cada caixinha: `{ id, name, kind, goal_cents, balance_cents, contributed_cents, yield_cents,
month_contributed_cents, moves_count, owner: { id, name }, created_at, mine, shared, can_edit, can_delete }`.

## Administração (somente administrador; membro recebe 403)

| Método e rota | Corpo | Resposta |
| --- | --- | --- |
| `GET /admin/users` | — | `{ users[] }` com status, último acesso e se há código pendente |
| `POST /admin/invites` | `{ name, email }` | `{ user, code, expires_at }` — o código aparece **uma única vez** |
| `POST /admin/users/:id/code` | `{}` | `{ purpose: "invite"\|"reset", code, expires_at }` |
| `POST /admin/users/:id/status` | `{ status: "active"\|"disabled" }` | desativar encerra as sessões da pessoa |
| `GET /admin/categories` | — | `{ categories[] }` (inclui arquivadas) |
| `POST /admin/categories` | `{ kind, name, icon }` | `201` |
| `PATCH /admin/categories/:id` | `{ name?, icon?, archived? }` | |
| `GET /admin/audit` | — | `{ events: [{ who, what, scope, at }] }` — sem valores nem descrições |
| `GET /admin/export?scope=me\|couple` | — | CSV (`;`, UTF-8 com BOM) dos próprios lançamentos ou dos do casal |
