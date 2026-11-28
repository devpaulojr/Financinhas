# Financinhas

SaaS de **controle financeiro individual e do casal** — a planilha do casal transformada em um painel
analítico moderno, hospedado na edge da **Cloudflare (Workers & Pages)** e publicado direto do **GitHub**.

- **Landing page** editorial (azul-marinho + off-white, títulos serifados, CTAs dourados).
- **Painel** em dark mode analítico: *Real vs. Meta* com 4 KPIs, demonstrativo hierárquico (Tabela/Bridge) e
  evolução anual (resultado mensal, desvio %, acumulado YTD); abas de **Análise Horizontal**, **Análise
  Vertical** (com referência 50/30/20) e **Análise de Despesas** (extrato, acerto de contas, comprovantes).
- **Escopos isolados:** *Meu Espaço Individual* × *Espaço Compartilhado Casal*. Lançamentos `private` nunca
  entram em KPIs, tabelas ou gráficos do casal.
- **Precisão de centavo:** todo valor é um inteiro em centavos; rateios pelo maior resto (a soma sempre fecha).
- **Zero Base64:** comprovantes e avatares vivem no object storage (R2); o JSON só carrega metadados e o
  comprovante é aberto por **URL pré-assinada** de curta duração.
- **HTML5 + CSS3 (design tokens) + JavaScript ES modules**, sem framework e sem dependências de runtime.

A base de conhecimento que originou o projeto está em [`Financinhas/`](./Financinhas) (visão do produto,
referências visuais e especificação do dashboard).

## Rodando localmente

Sem instalar nada (Node.js 20+), com um servidor que imita a edge — URLs limpas, `_headers` (CSP real),
`_redirects` e `404.html`:

```bash
npm run dev
```

Abra `http://127.0.0.1:8788` (landing) e `http://127.0.0.1:8788/dashboard` (painel).

Com o runtime oficial da Cloudflare (Node.js 22.12+; o Wrangler fica fixado em `devDependencies`):

```bash
npm ci
```

```bash
npm run dev:cf
```

Na demonstração, o menu do usuário permite **ver o painel como Lucas (proprietário), Marina (membro) ou Ana
(leitora)** — útil para comprovar o isolamento: a Marina nunca vê os lançamentos privados do Lucas, e a Ana só
tem acesso de leitura ao espaço do casal.

```bash
npm test
```

Roda 32 testes (`node:test`): aritmética em centavos, rateios, motor do demonstrativo, isolamento de
privacidade, contrato e autorização da API (CSRF, idempotência, anti-IDOR, URLs pré-assinadas), guardas
estáticas sobre `public/` (sem Base64, sem HTML montado por string, sem script/estilo inline, cabeçalhos
obrigatórios presentes) e a configuração de deploy (`wrangler.jsonc` apontando para `public/`).
`npm run check:deploy` valida o deploy sem publicar (`wrangler deploy --dry-run`).

## Estrutura

```
.
├── wrangler.jsonc                  ← Worker "financinhas": publica public/ como Static Assets
├── package.json · package-lock.json   scripts (dev, dev:cf, check:deploy, deploy, test) e Wrangler fixado
├── public/                         ← arquivos publicados na edge
│   ├── index.html                  landing page
│   ├── dashboard.html              aplicação principal
│   ├── 404.html
│   ├── _headers                    CSP + Trusted Types, X-Frame-Options, nosniff, Referrer-Policy, HSTS, cache
│   ├── _redirects                  /painel, /app, /login → /dashboard
│   ├── robots.txt · favicon.svg
│   └── assets/
│       ├── css/  tokens.css · landing.css · dashboard.css
│       ├── fonts/  Inter + Cinzel (woff2 auto-hospedadas, SIL OFL)
│       ├── img/  icons.svg (sprite) · logo · padrões SVG · mock-r2/ (avatares e comprovantes WebP fictícios)
│       └── js/
│           ├── config.js           ambiente, endpoints públicos, flag USE_MOCK
│           ├── auth.js             sessão (cookie HttpOnly), CSRF em memória, inatividade, papéis
│           ├── api.js              cliente HTTP: timeout, retry com backoff, Idempotency-Key, erros normalizados
│           ├── finance-math.js     centavos inteiros, BigInt, rateio, parsing/formatação pt-BR
│           ├── statements.js       motor do DRE: Real vs. Meta, YTD, AV/AH, bridge, narrativas, acerto
│           ├── charts.js           gráficos SVG nativos acessíveis (sem CDN)
│           ├── dom.js · format.js  DOM seguro (só textContent) e datas
│           ├── landing.js · dashboard.js
│           ├── views/              abas, drawer de auditoria, formulário de lançamento
│           └── mock/               banco determinístico + servidor simulado do contrato da API
├── migrations/0001_initial_schema.sql   esquema D1 (centavos INTEGER, visibilidade, auditoria, idempotência)
├── docs/
│   ├── deploy-cloudflare.md        GitHub → Cloudflare (Worker/Pages) e como plugar D1 + R2
│   └── api-contract.md             contrato /api/v1 usado pelo frontend
├── scripts/dev-server.mjs          servidor local que imita a edge (zero dependências)
├── tests/                          node:test
└── .github/workflows/ci.yml        testes + wrangler deploy --dry-run em todo push/PR
```

## Arquitetura e decisões

**Hospedagem.** Frontend estático publicado como **Worker com Static Assets** (`wrangler.jsonc` → `public/`,
sem build; o deploy roda `npx wrangler deploy` a cada push na `main`). O mesmo `public/` também funciona como
projeto Pages. A API futura roda no próprio Worker, na **mesma origem** em `/api/v1`, com D1 para dados e R2
para arquivos — sem CORS e com cookie `SameSite=Strict`. Passo a passo em
[`docs/deploy-cloudflare.md`](./docs/deploy-cloudflare.md).

**Camada de dados desacoplada.** As telas só conversam com `api.js`. Com `USE_MOCK = true` (padrão atual) o
contrato é atendido em memória por `mock/mock-server.js`, que já aplica as mesmas regras do servidor real
(papéis, privacidade, 404 para recursos alheios, CSRF, idempotência, URLs pré-assinadas). Trocar para a API
real é mudar uma flag.

**Precisão monetária.** Valores em centavos inteiros do banco à tela; multiplicações por taxa e divisões
usam `BigInt` com arredondamento explícito; percentuais em basis points. A formatação converte centavos em
string decimal exata antes do `Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })`.

**Privacidade em três camadas.** (1) o servidor só devolve o que o escopo permite; (2)
`enforceScopePrivacy` descarta no cliente qualquer item fora do escopo antes de qualquer soma; (3) testes
automatizados provam o isolamento por persona. Contas pessoais do parceiro aparecem mascaradas no modo casal.

**Segurança no navegador.** CSP sem `unsafe-inline`/`unsafe-eval`, com `require-trusted-types-for 'script'`;
todo conteúdo dinâmico entra por `textContent` (`dom.js` bloqueia `on*`, `style` e URLs perigosas); sessão
em cookie HttpOnly (nenhum token em `localStorage`); encerramento por inatividade com aviso e logout
propagado entre abas; fontes e ícones auto-hospedados (nenhuma requisição a terceiros).

**Gráficos.** SVG nativo: barras finas com ponta arredondada, linhas de 2px, tooltip por mês também via
teclado (setas), legenda sempre que há duas séries e tabela "Ver dados do gráfico" como alternativa
acessível. Paleta de séries validada para daltonismo contra a superfície escura.

## Premissas de produto adotadas

A especificação do dashboard deixou seis perguntas em aberto; o MVP assume:

1. **Divisão:** definida por lançamento — 50/50, proporcional à renda (pesos do workspace, ex.: 60/40),
   100% de um membro ou percentuais personalizados.
2. **Transparência:** compartilhados são vistos linha a linha pelo casal (descrição, autor, divisão,
   comprovante); privados nunca aparecem para o parceiro, nem como total.
3. **Competência × caixa:** o demonstrativo usa a data de competência (`occurred_on`); a liquidação
   (`settled_on`, ex.: vencimento da fatura do cartão) é guardada e exibida no detalhe.
4. **Metas:** por categoria, mês e escopo. Próximos passos: copiar do mês anterior e sugestão 50/30/20.
5. **Acerto de contas:** calculado por quem pagou com conta pessoal × parte devida; a transferência de
   acerto é movimentação entre membros e não infla receitas nem despesas.
6. **Moeda e carteiras:** somente BRL, com carteiras separadas (conta corrente, cartão, VR, reserva, corretora).

## Licenças

Código sob licença MIT ([`LICENSE`](./LICENSE)). Fontes Inter e Cinzel sob SIL Open Font License 1.1
([`public/assets/fonts/LICENSE-OFL.txt`](./public/assets/fonts/LICENSE-OFL.txt)). Ícones derivados do Lucide
(ISC) — aviso no cabeçalho de `public/assets/img/icons.svg`. Nomes, documentos e valores da demonstração são
fictícios.
