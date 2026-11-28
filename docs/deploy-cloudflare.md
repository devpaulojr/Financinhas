# Deploy na Cloudflare (GitHub → Workers & Pages) e integração com Workers + D1 + R2

Este guia tem duas partes:

1. **Agora:** publicar o frontend (landing + painel com dados simulados) como **Worker com Static Assets**,
   conectado diretamente ao GitHub — cada `push` na `main` vira um deploy. É o tipo de projeto que o painel
   **Workers & Pages → Create → Import a repository** cria hoje.
2. **Depois:** ligar a API real (**Worker + D1 + R2**) sem reescrever nenhuma tela.

> **Erro "Could not detect a directory containing static files"?** O build rodou `npx wrangler deploy` sem
> encontrar o `wrangler.jsonc` (ou sem o código no branch de produção). Garanta que a `main` contém este
> projeto: `wrangler.jsonc` aponta `assets.directory` para `./public`.

---

## Parte 1 — Publicar o frontend

O projeto não tem etapa de build: o que está em `public/` é exatamente o que vai para a edge.
O `wrangler.jsonc` da raiz diz ao Wrangler o que publicar:

```jsonc
{
  "name": "financinhas",                 // igual ao nome do Worker no painel
  "compatibility_date": "2026-09-01",
  "assets": {
    "directory": "./public",
    "html_handling": "auto-trailing-slash",  // /dashboard serve dashboard.html
    "not_found_handling": "404-page"         // rota inexistente → 404.html com status 404
  },
  "observability": { "enabled": true }
}
```

O Wrangler está fixado em `devDependencies` (versão exata + `package-lock.json`): o build da Cloudflare
instala sempre a mesma versão validada no CI, em vez de baixar "a mais recente" com `npx`.

### 1. Conectar o repositório (Worker)

1. Painel da Cloudflare → **Workers & Pages → Create → Import a repository** → escolha `Financinhas`
   (autorize o app da Cloudflare no GitHub se pedido).
2. Configuração (no projeto existente: **Settings → Build**):

   | Campo | Valor |
   | --- | --- |
   | Project / Worker name | `financinhas` (precisa bater com `name` no `wrangler.jsonc`) |
   | Production branch | `main` |
   | Build command | *(vazio)* |
   | Deploy command | `npx wrangler deploy` |
   | Non-production branch deploy command | `npx wrangler versions upload` (padrão) |
   | Root directory | `/` |
   | Build variables | nenhuma nesta fase |

3. Faça push/merge na `main`. O log do build deve mostrar
   `Read N files from the assets directory .../public` seguido do upload e da URL
   `https://financinhas.<seu-subdominio>.workers.dev`.

### 2. Como os deploys funcionam a partir daí

- Push/merge na `main` → **produção**.
- Push em outras branches → **versão de preview** (com *Preview URLs* habilitadas em **Settings → Domains &
  Routes**), no formato `<prefixo>-financinhas.<subdominio>.workers.dev`. O `config.js` reconhece esse formato
  como ambiente `preview`.
- O workflow `.github/workflows/ci.yml` roda em todo push/PR: `npm test` (centavos, privacidade, contrato da
  API, guardas de CSP/Base64, configuração de deploy), `wrangler deploy --dry-run` e a migração SQL.
  Proteja a `main` exigindo esse check em **GitHub → Settings → Branches**.

### 3. Domínio próprio (opcional)

No Worker: **Settings → Domains & Routes → Add → Custom domain**. Com o domínio na Cloudflare, DNS e
certificado TLS são configurados automaticamente.

### 4. O que o servidor de assets lê de `public/`

| Arquivo | Função |
| --- | --- |
| `_headers` | Cabeçalhos de segurança (CSP com Trusted Types, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, HSTS, `Permissions-Policy`) e cache por pasta. |
| `_redirects` | Atalhos amigáveis (`/painel`, `/app`, `/login` → `/dashboard`). |
| `404.html` | Página de erro com status 404 (`not_found_handling: "404-page"`). |

Esses arquivos de configuração não são servidos publicamente. Para conferir depois do deploy:

```bash
curl -sI https://financinhas.SEU-SUBDOMINIO.workers.dev/dashboard | grep -iE "content-security|x-frame|referrer|x-robots"
```

### 5. Testar localmente

Sem instalar nada (servidor Node que imita o comportamento da edge):

```bash
npm run dev
```

Com o runtime oficial da Cloudflare (mesmo servidor de assets da produção):

```bash
npm ci
```

```bash
npm run dev:cf
```

Validar o deploy sem publicar (o mesmo passo do CI):

```bash
npm run check:deploy
```

### 6. Ajustes recomendados na zona (domínio próprio)

- Desative **Rocket Loader** e **Email Address Obfuscation**: eles reescrevem o HTML/inserem scripts e
  quebram a CSP estrita (`script-src 'self'` + Trusted Types).
- Se ativar o **Web Analytics** com injeção automática, acrescente na CSP do `_headers`:
  `script-src 'self' https://static.cloudflareinsights.com` e `connect-src 'self' https://cloudflareinsights.com`.
- Configure regras de **Rate Limiting** (WAF) para `/api/v1/session*` quando a API existir.

### Alternativa: Cloudflare Pages

Se preferir um projeto **Pages** (**Workers & Pages → Create → Pages → Connect to Git**): build command
vazio (ou `exit 0`), **build output directory** `public`. O Pages lê os mesmos `_headers`, `_redirects` e
`404.html`; ele só usa um arquivo Wrangler que tenha `pages_build_output_dir`, então o `wrangler.jsonc` do
Worker não interfere.

---

## Parte 2 — Onde plugar Workers + D1 + R2

O frontend já fala com a API pelo contrato de [`docs/api-contract.md`](./api-contract.md). Hoje
`config.API.USE_MOCK = true` faz o `api.js` atender esse contrato em memória
(`public/assets/js/mock/mock-server.js`). A API real substitui o mock sem mudar telas.

```
Navegador ──HTTPS──▶ Worker "financinhas"
                       ├── arquivos estáticos (public/: HTML, CSS, JS, _headers, _redirects)
                       └── /api/v1/* ──▶ código do Worker (src/worker.js), MESMA origem
                                           ├── D1  (binding DB)        → dados em centavos INTEGER
                                           ├── R2  (binding RECEIPTS)  → comprovantes (privados) e avatares
                                           └── Secrets                 → pepper de sessão, chaves S3 do R2
```

Mesma origem significa: sem CORS, cookie de sessão `HttpOnly; Secure; SameSite=Strict` e a CSP
`connect-src 'self'` continua valendo.

### Passo a passo

1. **Login no Wrangler** (já instalado em `devDependencies`):

   ```bash
   npx wrangler login
   ```

2. **Banco D1** — copie o `database_id` exibido:

   ```bash
   npx wrangler d1 create financinhas-db
   ```

3. **Bucket R2 privado para comprovantes** (avatares podem ir para um segundo bucket com domínio próprio, que
   vira o `STORAGE_BASE_URL` no `config.js`):

   ```bash
   npx wrangler r2 bucket create financinhas-receipts
   ```

4. **Atualize o `wrangler.jsonc`** para ter código + bindings:

   ```jsonc
   {
     "name": "financinhas",
     "main": "src/worker.js",
     "compatibility_date": "2026-09-01",
     "assets": {
       "directory": "./public",
       "binding": "ASSETS",
       "html_handling": "auto-trailing-slash",
       "not_found_handling": "404-page",
       "run_worker_first": ["/api/*"]
     },
     "d1_databases": [
       { "binding": "DB", "database_name": "financinhas-db", "database_id": "COLE-AQUI-O-ID-DO-D1", "migrations_dir": "migrations" }
     ],
     "r2_buckets": [
       { "binding": "RECEIPTS", "bucket_name": "financinhas-receipts" }
     ],
     "observability": { "enabled": true }
   }
   ```

   Nenhum arquivo de `public/` fica sob `/api/`, então essas requisições sempre chegam ao código;
   `run_worker_first` só deixa isso explícito.

5. **Aplique o esquema** (`migrations/0001_initial_schema.sql` já está pronto):

   ```bash
   npx wrangler d1 migrations apply financinhas-db --local
   ```

   ```bash
   npx wrangler d1 migrations apply financinhas-db --remote
   ```

6. **Crie `src/worker.js`.** O ponto de entrada delega o que não é API para os arquivos estáticos:

   ```js
   import { handleApi } from './api/router.js';

   export default {
     async fetch(request, env, ctx) {
       const url = new URL(request.url);
       if (url.pathname.startsWith('/api/v1/')) return handleApi(request, env, ctx);
       return env.ASSETS.fetch(request);
     },
   };
   ```

   Responsabilidades do `handleApi`, em ordem, para toda requisição:
   1. ler o cookie `__Host-fx_session`, buscar `sessions` pelo SHA-256 do token e carregar o usuário (senão `401`);
   2. em métodos que alteram estado, validar `X-CSRF-Token` (hash salvo na sessão) e exigir `Idempotency-Key`;
   3. confirmar associação **e papel** em `workspace_members` (sem `revoked_at`) — recurso alheio responde `404`;
   4. executar a consulta já filtrada por privacidade (abaixo) e responder JSON com cabeçalhos próprios —
      o `_headers` **não** se aplica a respostas geradas por código: `Cache-Control: no-store`,
      `X-Content-Type-Options: nosniff`, `Content-Type: application/json; charset=utf-8`.

   A regra de privacidade **na consulta SQL** (a interface repete a checagem, mas a fonte da verdade é o servidor):

   ```sql
   -- Escopo casal: apenas compartilhados
   SELECT t.*
   FROM transactions t
   JOIN workspace_members m
     ON m.workspace_id = t.workspace_id AND m.user_id = ?1 AND m.revoked_at IS NULL
   WHERE t.workspace_id = ?2
     AND t.visibility = 'shared'
     AND t.deleted_at IS NULL
     AND t.occurred_on BETWEEN ?3 AND ?4;

   -- Escopo individual: meus privados + a minha parte dos compartilhados
   SELECT t.*, s.share_cents AS viewer_share_cents
   FROM transactions t
   JOIN workspace_members m
     ON m.workspace_id = t.workspace_id AND m.user_id = ?1 AND m.revoked_at IS NULL AND m.role IN ('owner', 'editor')
   LEFT JOIN transaction_splits s
     ON s.transaction_id = t.id AND s.user_id = ?1
   WHERE t.workspace_id = ?2
     AND t.deleted_at IS NULL
     AND t.occurred_on BETWEEN ?3 AND ?4
     AND ((t.visibility = 'private' AND t.owner_user_id = ?1)
       OR (t.visibility = 'shared' AND s.share_cents > 0));
   ```

   O cálculo das partes usa o mesmo `public/assets/js/finance-math.js` (é isomórfico): importe `splitByRule`
   no Worker e grave o resultado em `transaction_splits` na mesma operação (`env.DB.batch`).

7. **Comprovantes com URL pré-assinada.** Crie um token em **R2 → Manage R2 API Tokens** (leitura/escrita só
   no bucket `financinhas-receipts`) e guarde como secrets do Worker:

   ```bash
   npx wrangler secret put R2_ACCESS_KEY_ID
   ```

   ```bash
   npx wrangler secret put R2_SECRET_ACCESS_KEY
   ```

   ```bash
   npx wrangler secret put R2_ACCOUNT_ID
   ```

   A rota `GET /api/v1/attachments/:id/url` valida a permissão sobre o lançamento e assina uma URL de 300 s
   (ex.: com a biblioteca `aws4fetch`, que roda no Workers):

   ```js
   import { AwsClient } from 'aws4fetch';

   const r2 = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: 's3', region: 'auto' });
   const url = new URL(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/financinhas-receipts/${attachment.storage_key}`);
   url.searchParams.set('X-Amz-Expires', '300');
   const signed = await r2.sign(new Request(url, { method: 'GET' }), { aws: { signQuery: true } });
   // responde { url: signed.url, expires_in: 300, expires_at, mime_type, size_bytes, storage_key }
   ```

   O upload segue o mesmo padrão (`POST /workspaces/:id/attachments` devolve uma URL de `PUT` assinada) e exige
   uma política de **CORS no bucket** liberando `PUT`/`GET` apenas para o seu domínio. Com URLs diretas do R2,
   acrescente o host na CSP do `_headers`: `img-src 'self' blob: https://<ACCOUNT_ID>.r2.cloudflarestorage.com`
   e o mesmo em `connect-src`.
   *Alternativa sem mexer na CSP:* servir o arquivo pelo próprio Worker (`env.RECEIPTS.get(key)` →
   `new Response(object.body)`) protegido por um token de curta duração.

8. **Sessão.** No login, gere um token aleatório (32 bytes), salve apenas o hash em `sessions` e responda com
   `Set-Cookie: __Host-fx_session=<token>; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=900`.
   Guarde o pepper do hash como secret (`npx wrangler secret put SESSION_PEPPER`). O frontend nunca vê o token.

9. **Desligue o mock.** Em `public/assets/js/config.js`, mude `USE_MOCK` para `false` no ambiente desejado
   (comece pelo `preview`). Nenhum outro arquivo do frontend precisa mudar.

10. **Teste local com D1 e R2 simulados:**

    ```bash
    npm run dev:cf
    ```

### Checklist de segurança antes de abrir para usuários reais

- [ ] Toda rota checa associação + papel no workspace e responde `404` para recursos alheios (anti-IDOR).
- [ ] Revogar um membro (`revoked_at`) bloqueia as próximas requisições imediatamente.
- [ ] Nenhum log contém tokens, senhas, valores ou descrições de lançamentos.
- [ ] Rate limiting em login, convites e uploads.
- [ ] `Idempotency-Key` persistida em `idempotency_keys` com expiração (ex.: 24 h).
- [ ] Os cenários de `tests/mock-api.test.mjs` reescritos contra a API real.
