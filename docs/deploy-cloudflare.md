# Deploy no Cloudflare (GitHub → Pages) e integração futura com Workers + D1 + R2

Este guia tem duas partes:

1. **Agora:** publicar o frontend (landing + painel com dados simulados) no **Cloudflare Pages**, conectado
   diretamente ao repositório do GitHub — cada `push` vira um deploy.
2. **Depois:** ligar a API real (**Pages Functions/Workers + D1 + R2**) sem reescrever nenhuma tela.

---

## Parte 1 — Publicar o frontend no Cloudflare Pages

O projeto não tem etapa de build: o que está em `public/` é exatamente o que vai para a edge.

### 1. Conectar o repositório

1. No painel da Cloudflare, abra **Workers & Pages → Create** e escolha a aba **Pages**.
2. Clique em **Connect to Git** (importar um repositório existente) e autorize o app da Cloudflare no GitHub.
   Dê acesso apenas ao repositório `Financinhas`.
3. Preencha a configuração de build:

   | Campo | Valor |
   | --- | --- |
   | Project name | `financinhas` (gera `financinhas.pages.dev`) |
   | Production branch | `main` |
   | Framework preset | `None` |
   | Build command | *(vazio — se o painel exigir algo, use `exit 0`)* |
   | Build output directory | `public` |
   | Root directory | *(padrão, raiz do repositório)* |
   | Environment variables | nenhuma nesta fase |

4. **Save and Deploy.** Em poucos segundos o site está em `https://financinhas.pages.dev`.

### 2. Como os deploys funcionam a partir daí

- Push/merge na `main` → **produção**.
- Push em qualquer outra branch (ou PR) → **preview** com URL própria, no formato
  `<hash-ou-branch>.financinhas.pages.dev`. O `config.js` reconhece esse formato como ambiente `preview`.
- O workflow `.github/workflows/ci.yml` roda `npm test` em todo push/PR (centavos, privacidade, contrato da
  API, guardas de CSP/Base64) e valida a migração SQL. Proteja a `main` exigindo esse check em
  **GitHub → Settings → Branches → Branch protection rules**.

### 3. Domínio próprio (opcional)

No projeto do Pages: **Custom domains → Set up a custom domain**. Com o domínio na Cloudflare, o DNS e o
certificado TLS são configurados automaticamente.

### 4. O que o Pages lê de `public/`

| Arquivo | Função |
| --- | --- |
| `_headers` | Cabeçalhos de segurança (CSP com Trusted Types, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, HSTS, `Permissions-Policy`) e cache por pasta. |
| `_redirects` | Atalhos amigáveis (`/painel`, `/app`, `/login` → `/dashboard`). |
| `404.html` | Página de erro para rotas inexistentes (sem ela o Pages trataria o site como SPA e devolveria `index.html` com status 200). |

URLs limpas são nativas: `/dashboard` serve `dashboard.html`, e `/dashboard.html` redireciona para `/dashboard`.

Para conferir depois do deploy:

```bash
curl -sI https://financinhas.pages.dev/dashboard | grep -iE "content-security|x-frame|referrer|x-robots"
```

### 5. Ajustes recomendados na zona (domínio próprio)

- Desative **Rocket Loader** e **Email Address Obfuscation**: eles reescrevem o HTML/inserem scripts e
  quebram a CSP estrita (`script-src 'self'` + Trusted Types).
- Se ativar o **Web Analytics** com injeção automática, acrescente na CSP do `_headers`:
  `script-src 'self' https://static.cloudflareinsights.com` e `connect-src 'self' https://cloudflareinsights.com`.
- Configure regras de **Rate Limiting** (WAF) para `/api/v1/session*` quando a API existir.

### Alternativas de publicação

- **Deploy pelo GitHub Actions (testes bloqueiam o deploy):** em vez da integração Git do Pages, crie um
  projeto do tipo *Direct Upload* e adicione um job com `cloudflare/wrangler-action@v3` executando
  `pages deploy public --project-name=financinhas`, usando os secrets `CLOUDFLARE_API_TOKEN` e
  `CLOUDFLARE_ACCOUNT_ID` do repositório. O job deve depender (`needs`) do job de testes.
- **Workers com Static Assets:** o mesmo diretório `public/` pode ser servido por um Worker. Um
  `wrangler.jsonc` mínimo seria:

  ```jsonc
  {
    "name": "financinhas",
    "compatibility_date": "2026-11-01",
    "assets": { "directory": "./public", "not_found_handling": "404-page" }
  }
  ```

---

## Parte 2 — Onde plugar Workers + D1 + R2

O frontend já fala com a API pelo contrato descrito em [`docs/api-contract.md`](./api-contract.md).
Hoje `config.API.USE_MOCK = true` faz o `api.js` atender esse contrato em memória
(`public/assets/js/mock/mock-server.js`). A API real substitui o mock sem mudar telas.

```
Navegador ──HTTPS──▶ Cloudflare Pages  (public/: HTML, CSS, JS, _headers, _redirects)
     │
     └── /api/v1/* ──▶ Pages Functions (functions/) = Workers na MESMA origem
                          ├── D1  (binding DB)        → dados financeiros em centavos INTEGER
                          ├── R2  (binding RECEIPTS)  → comprovantes (privados) e avatares
                          └── Secrets                 → pepper de sessão, chaves S3 do R2
```

Mesma origem significa: sem CORS, cookie de sessão `HttpOnly; Secure; SameSite=Strict` e a CSP
`connect-src 'self'` continua valendo.

### Passo a passo

1. **Wrangler (CLI da Cloudflare)**

   ```bash
   npm install --save-dev wrangler
   ```

   ```bash
   npx wrangler login
   ```

2. **Banco D1**

   ```bash
   npx wrangler d1 create financinhas-db
   ```

   Copie o `database_id` exibido para o `wrangler.toml` (passo 4).

3. **Buckets R2**

   ```bash
   npx wrangler r2 bucket create financinhas-receipts
   ```

   Comprovantes ficam neste bucket **privado** (sem domínio público). Avatares podem ir para um segundo bucket
   com domínio próprio (ex.: `media.seudominio.com`), que passa a ser o `STORAGE_BASE_URL` no `config.js`.

4. **`wrangler.toml` na raiz do repositório** (crie só quando for ligar a API — com
   `pages_build_output_dir`, o arquivo passa a ser a fonte da verdade da configuração do projeto Pages):

   ```toml
   name = "financinhas"
   pages_build_output_dir = "./public"
   compatibility_date = "2026-11-01"

   [[d1_databases]]
   binding = "DB"
   database_name = "financinhas-db"
   database_id = "COLE-AQUI-O-ID-DO-D1"

   [[r2_buckets]]
   binding = "RECEIPTS"
   bucket_name = "financinhas-receipts"
   ```

5. **Aplicar o esquema** (`migrations/0001_initial_schema.sql` já está pronto):

   ```bash
   npx wrangler d1 migrations apply financinhas-db --local
   ```

   ```bash
   npx wrangler d1 migrations apply financinhas-db --remote
   ```

6. **Criar as Functions.** Um único arquivo catch-all atende todo o contrato:
   `functions/api/v1/[[route]].js` (a pasta `functions/` fica na **raiz do repositório**, não dentro de `public/`).
   Responsabilidades, em ordem, para toda requisição:
   1. ler o cookie `__Host-fx_session`, buscar `sessions` pelo SHA-256 do token e carregar o usuário (senão `401`);
   2. em métodos que alteram estado, validar `X-CSRF-Token` (hash salvo na sessão) e exigir `Idempotency-Key`;
   3. confirmar associação **e papel** em `workspace_members` (sem `revoked_at`) — recurso alheio responde `404`;
   4. executar a consulta já filtrada por privacidade (abaixo) e devolver JSON com cabeçalhos de segurança
      próprios (`_headers` não se aplica às respostas das Functions): `Cache-Control: no-store`,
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

   O cálculo das partes usa o mesmo `public/assets/js/finance-math.js` (é isomórfico): importe
   `splitByRule` na Function e grave o resultado em `transaction_splits` na mesma transação (`DB.batch`).

7. **Comprovantes com URL pré-assinada.** Crie um token em **R2 → Manage R2 API Tokens** (permissão de
   leitura/escrita só no bucket `financinhas-receipts`) e guarde como secrets:

   ```bash
   npx wrangler pages secret put R2_ACCESS_KEY_ID --project-name=financinhas
   ```

   ```bash
   npx wrangler pages secret put R2_SECRET_ACCESS_KEY --project-name=financinhas
   ```

   ```bash
   npx wrangler pages secret put R2_ACCOUNT_ID --project-name=financinhas
   ```

   Na Function, a rota `GET /api/v1/attachments/:id/url` valida a permissão sobre o lançamento e assina uma
   URL de 300 s (ex.: com a biblioteca `aws4fetch`, que roda no Workers):

   ```js
   import { AwsClient } from 'aws4fetch';

   const r2 = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: 's3', region: 'auto' });
   const url = new URL(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/financinhas-receipts/${attachment.storage_key}`);
   url.searchParams.set('X-Amz-Expires', '300');
   const signed = await r2.sign(new Request(url, { method: 'GET' }), { aws: { signQuery: true } });
   // responde { url: signed.url, expires_in: 300, expires_at, mime_type, size_bytes, storage_key }
   ```

   O upload segue o mesmo padrão (`POST /workspaces/:id/attachments` devolve uma URL de `PUT` assinada) e
   exige uma política de **CORS no bucket** liberando `PUT`/`GET` apenas para o seu domínio.
   Com URLs diretas do R2, acrescente o host na CSP do `_headers`:
   `img-src 'self' blob: https://<ACCOUNT_ID>.r2.cloudflarestorage.com` e o mesmo em `connect-src`.
   *Alternativa sem mexer na CSP:* servir o arquivo pela própria Function
   (`env.RECEIPTS.get(key)` → `new Response(object.body)`) com um token de curta duração.

8. **Sessão.** No login, gere um token aleatório (32 bytes), salve apenas o hash em `sessions` e responda com
   `Set-Cookie: __Host-fx_session=<token>; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=900`.
   Guarde o pepper do hash como secret (`SESSION_PEPPER`). O frontend nunca vê esse token.

9. **Desligar o mock.** Em `public/assets/js/config.js`, mude `USE_MOCK` para `false` no ambiente desejado
   (comece pelo `preview`). Nenhum outro arquivo do frontend precisa mudar.

10. **Testar localmente com Functions, D1 e R2 simulados:**

    ```bash
    npx wrangler pages dev public
    ```

### Checklist de segurança antes de abrir para usuários reais

- [ ] Toda rota checa associação + papel no workspace e responde `404` para recursos alheios (anti-IDOR).
- [ ] Revogar um membro (`revoked_at`) bloqueia as próximas requisições imediatamente.
- [ ] Nenhum log contém tokens, senhas, valores ou descrições de lançamentos.
- [ ] Rate limiting em login, convites e uploads.
- [ ] `Idempotency-Key` persistida em `idempotency_keys` com expiração (ex.: 24 h).
- [ ] Os testes de `tests/mock-api.test.mjs` reescritos contra a API real (mesmos cenários).
