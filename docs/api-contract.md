# Contrato da API `/api/v1`

Contrato consumido por `public/assets/js/api.js` e implementado hoje, em memória, por
`public/assets/js/mock/mock-server.js`. A implementação real (Pages Functions/Workers + D1 + R2) deve
respeitar exatamente estes formatos — assim o frontend troca de fonte apenas com `USE_MOCK = false`.

## Convenções

- **Mesma origem**, JSON UTF-8. Autenticação por cookie `__Host-fx_session` (`HttpOnly; Secure; SameSite=Strict`).
- **Dinheiro** sempre em **centavos inteiros** (`*_cents`); percentuais em **basis points** (`*_bps`, 10000 = 100%).
- **Datas de competência** em `YYYY-MM-DD`; carimbos de auditoria em ISO-8601 UTC.
- **Métodos que alteram estado** exigem `X-CSRF-Token` (recebido em `GET /session`, mantido só em memória).
- **Criações** exigem `Idempotency-Key` (UUID). Mesma chave + mesmo corpo → mesma resposta com
  `"idempotent_replay": true` e status `200`; mesma chave + corpo diferente → `422 IDEMPOTENCY_KEY_REUSED`.
- **Recursos de outra pessoa/workspace** respondem `404` (não revelam existência).
- **Arquivos nunca trafegam no JSON** (nem em Base64): só metadados e `storage_key`; leitura e envio por URL pré-assinada.

### Envelope de erro

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "Revise os campos destacados.", "details": { "fields": { "amount_cents": "Valor deve ser um inteiro positivo em centavos." } }, "request_id": "8f1c…" } }
```

| Status | `code` (exemplos) | Quando |
| --- | --- | --- |
| 400 | `INVALID_SCOPE`, `INVALID_RANGE`, `IDEMPOTENCY_KEY_REQUIRED` | parâmetros inválidos |
| 401 | `UNAUTHENTICATED` | sessão ausente/expirada (o frontend volta para `/?sessao=expirada`) |
| 403 | `CSRF_INVALID`, `FORBIDDEN`, `FORBIDDEN_SCOPE` | papel sem permissão / token CSRF inválido |
| 404 | `NOT_FOUND` | recurso inexistente **ou** sem permissão |
| 409 | `VERSION_CONFLICT` | edição concorrente (campo `version` desatualizado) |
| 422 | `VALIDATION_FAILED`, `IDEMPOTENCY_KEY_REUSED`, `UNSUPPORTED_MEDIA_TYPE`, `FILE_TOO_LARGE` | regras de negócio |
| 429 | `RATE_LIMITED` | limite de requisições (`Retry-After` é respeitado pelo cliente) |

`408/425/429/5xx` são re-tentados automaticamente pelo `api.js` com backoff exponencial — só em `GET` ou
em requisições com `Idempotency-Key`.

## Sessão

### `GET /session`

```json
{
  "user": { "id": "usr_lucas", "name": "Lucas Andrade", "short_name": "Lucas", "avatar_key": "avatars/lucas.webp", "email": "lucas@example.com" },
  "workspace": {
    "id": "ws_casal_demo", "name": "Finanças do Casal", "kind": "couple", "currency": "BRL",
    "split_defaults": { "income_ratio_bps": { "usr_lucas": 6000, "usr_marina": 4000 } },
    "members": [{ "id": "usr_lucas", "name": "Lucas Andrade", "short_name": "Lucas", "avatar_key": "avatars/lucas.webp", "role": "owner", "title": "Proprietário" }],
    "couple_member_ids": ["usr_lucas", "usr_marina"]
  },
  "role": "owner",
  "csrf_token": "…",
  "expires_at": "2026-11-28T21:15:00.000Z",
  "idle_timeout_seconds": 900,
  "today": "2026-11-28",
  "data_years": [2025, 2026]
}
```

### `POST /session/refresh` → `{ "expires_at": "…" }`  ·  `POST /session/logout` → `{ "ok": true }`

## Leitura

| Rota | Retorno |
| --- | --- |
| `GET /workspaces/{ws}/categories` | `[{ id, name, group: income\|fixed\|variable\|allocation, order }]` |
| `GET /workspaces/{ws}/accounts?scope=couple\|individual` | contas visíveis no escopo (`couple`: só compartilhadas) |
| `GET /workspaces/{ws}/transactions?scope=&from=&to=&account_id=` | `{ data: [Transaction], meta }` |
| `GET /workspaces/{ws}/budgets?scope=&year=` | `[{ id, category_id, year, month, amount_cents }]` |
| `GET /transactions/{id}` | `Transaction` + `history` |
| `GET /attachments/{id}/url` | URL pré-assinada de leitura (300 s) |

Regras de escopo aplicadas **no servidor**:

- `scope=couple` → somente `visibility = 'shared'`. Contas privadas do parceiro chegam mascaradas
  (`{ "id": null, "name": "Conta pessoal de Marina", "masked": true }`).
- `scope=individual` → privados do próprio usuário + compartilhados em que ele tem parte (`viewer_share_cents > 0`).
  Papel `viewer` recebe `403 FORBIDDEN_SCOPE`.
- `meta.own_private_excluded` conta apenas os privados **do próprio usuário** fora da visão casal (contar os do
  parceiro vazaria informação).

### Objeto `Transaction`

```json
{
  "id": "tx_202611_0004",
  "kind": "expense",
  "category_id": "cat_moradia",
  "description": "Aluguel do apartamento",
  "occurred_on": "2026-11-10",
  "settled_on": "2026-11-10",
  "amount_cents": 284000,
  "viewer_share_cents": 170400,
  "currency": "BRL",
  "visibility": "shared",
  "owner": { "id": "usr_lucas", "name": "Lucas Andrade", "short_name": "Lucas", "avatar_key": "avatars/lucas.webp" },
  "split_rule": { "type": "income_ratio", "weights_bps": { "usr_lucas": 6000, "usr_marina": 4000 } },
  "shares": [{ "user_id": "usr_lucas", "cents": 170400, "bps": 6000 }, { "user_id": "usr_marina", "cents": 113600, "bps": 4000 }],
  "paid_by": null,
  "account": { "id": "acc_conjunta", "name": "Conta conjunta", "kind": "checking", "visibility": "shared", "masked": false },
  "attachment": { "id": "att_202611_0004", "mime_type": "image/webp", "size_bytes": 182344, "storage_key": "workspaces/ws_casal_demo/receipts/2026/11/att_202611_0004.webp" },
  "created_by": { "id": "usr_lucas", "short_name": "Lucas" },
  "created_at": "2026-11-10T13:42:00.000Z",
  "updated_by": { "id": "usr_marina", "short_name": "Marina" },
  "updated_at": "2026-11-11T22:05:00.000Z",
  "version": 2,
  "history_count": 2
}
```

`split_rule.type`: `equal` · `income_ratio` · `custom` (pesos somam 10000) · `owner` (100% de um membro).
Privados têm `split_rule: null`. `paid_by: null` significa caixa comum (conta conjunta/cartão do casal) —
esses lançamentos não entram no acerto de contas.

### `GET /attachments/{id}/url`

```json
{ "url": "https://<ACCOUNT_ID>.r2.cloudflarestorage.com/financinhas-receipts/workspaces/…?X-Amz-Expires=300&X-Amz-Signature=…", "method": "GET", "expires_at": "…", "expires_in": 300, "mime_type": "image/webp", "size_bytes": 182344, "storage_key": "workspaces/…" }
```

## Escrita

### `POST /workspaces/{ws}/attachments` (reserva de upload)

Corpo: `{ "mime_type": "image/webp", "size_bytes": 182344 }` → `201`:

```json
{ "attachment_id": "att_…", "upload_url": "https://…?X-Amz-Signature=…", "method": "PUT", "headers": { "Content-Type": "image/webp" }, "storage_key": "workspaces/…", "expires_at": "…", "max_bytes": 5242880 }
```

O navegador faz `PUT` do binário direto no `upload_url` (sem cookies). O Worker confirma o objeto (tamanho e tipo)
antes de marcar o anexo como `ready`.

### `POST /workspaces/{ws}/transactions`

Cabeçalhos: `X-CSRF-Token`, `Idempotency-Key`. Corpo:

```json
{
  "kind": "expense",
  "category_id": "cat_mercado",
  "description": "Compra no supermercado",
  "amount_cents": 12345,
  "occurred_on": "2026-11-28",
  "settled_on": null,
  "account_id": "acc_cartao",
  "visibility": "shared",
  "split_rule": { "type": "equal" },
  "attachment_id": null
}
```

Validações: `amount_cents` inteiro `> 0`; categoria compatível com `kind`; conta compartilhada ou do próprio
usuário; lançamento privado exige conta pessoal; `split_rule` válida para compartilhados; anexo enviado pelo
próprio usuário, `ready` e ainda não vinculado. Resposta `201 { "transaction": Transaction }`.

## Somente demonstração

`GET /session/demo-personas` existe apenas no mock (troca de persona Lucas/Marina/Ana para demonstrar o
isolamento). Não implemente na API real.
