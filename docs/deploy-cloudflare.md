# Publicar na Cloudflare (Windows) — passo a passo

O Financinhas roda em um único **Worker** chamado `financinhas` (páginas + API) com o banco **D1**
`financinhas-db`. Tudo é feito pelo seu computador, sem depender do GitHub.

> Os comandos abaixo são para o **Prompt de Comando (CMD)**. Funcionam igual no PowerShell, no macOS e no Linux.

## 1. Pré-requisitos (uma vez)

1. **Node.js 22 LTS** ou mais novo: <https://nodejs.org>. Confira:

   ```bash
   node -v
   ```

   Precisa mostrar `v22.12` ou maior.
2. A sua conta da Cloudflare (a mesma em que o site já está publicado).
3. Recomendado: ative a **verificação em duas etapas** na Cloudflare (My Profile → Authentication).

## 2. Colocar o projeto na pasta

1. Renomeie a pasta antiga `C:\Projetos\Financinhas` para `C:\Projetos\Financinhas-antigo`.
2. Extraia o arquivo `.zip` dentro de `C:\Projetos` (ele já traz a pasta `Financinhas`). Confira que
   existe o arquivo `C:\Projetos\Financinhas\package.json`.
3. Abra o CMD nessa pasta:

   ```bash
   cd /d C:\Projetos\Financinhas
   ```

## 3. Instalar e conectar à Cloudflare

```bash
npm ci
```

```bash
npx wrangler login
```

O navegador abre: clique em **Allow**. Volte ao CMD.

## 4. Configurar e publicar (um comando)

```bash
npm run setup
```

O script faz, em ordem:

1. encontra ou **cria o banco D1** `financinhas-db` e grava o id dele no `wrangler.jsonc`;
2. **cria as tabelas** (migrações);
3. pergunta o **seu e-mail**, o **seu nome** e uma **senha** (a senha não aparece enquanto você digita e
   precisa ser repetida). Ela não é gravada em lugar nenhum: o banco guarda só um hash;
4. **publica** o app e mostra o endereço, por exemplo `https://financinhas.SEU-SUBDOMINIO.workers.dev`.

Abra o endereço com `/entrar` no final e entre com o e-mail e a senha que você acabou de criar.

## 5. Convidar a sua esposa

1. No app: **Ajustes → Pessoas → Convidar pessoa** → nome e e-mail dela → **Gerar convite**.
2. Toque em **Copiar mensagem** e envie pelo WhatsApp. O código vale 7 dias e funciona uma vez.
3. Ela abre o link, toca em **Tenho um código**, informa o e-mail, o código e cria a própria senha.
   O espaço dela começa vazio e é só dela.

## 6. Ligar a visão "Nós dois"

1. Você: **Ajustes → Compartilhar com meu par** → escolha a pessoa → **Pedir para compartilhar**.
2. Ela: abre o app; o convite aparece no **Início** → **Ver convite** → **Aceitar**.
3. Pronto: aparecem as abas **Meu** e **Nós dois** no topo. Elas são separadas: o que for lançado
   na aba **Nós dois** aparece para os dois; o que estiver em **Meu** nunca aparece para o outro e
   não entra nas contas do casal.

## 6.1 Mês de cada um (dia de virada)

- **Ajustes → Seu mês (período):** escolha o dia em que o seu mês começa. Ex.: dia 25 → dezembro vai de
  25/11 a 24/12, e o salário que cai em 28/11 já conta em dezembro. Cada pessoa escolhe o seu.
- **Ajustes → Compartilhando com…:** escolha o dia em que começa o mês do "Nós dois".
- Em todo lançamento e aporte, o campo **Conta em** mostra o mês em que o valor entra e deixa trocar.

## 6.2 Replicar para o "Nós dois"

- Organize o seu mês no **Meu**. Em **Início → Lançamentos → Replicar**, marque o que vai para o casal
  (entradas, saídas, parcelamentos, aportes e resgates), escolha o mês de destino e toque em **Replicar**.
- Logo depois de lançar algo no **Meu**, o aviso também oferece **Replicar em "Nós dois"**.
- O que já foi replicado aparece com o selo **Nós dois** e não é copiado duas vezes.

## 7. Dia a dia

| Situação | Comando |
| --- | --- |
| Publicar uma nova versão do projeto | `npm run deploy` |
| Esqueci a senha do administrador | `npm run admin` (redefine e derruba as sessões antigas) |
| Sua esposa esqueceu a senha | No app: **Ajustes → Pessoas → Código de senha** e envie o código para ela |
| Backup (o arquivo contém **todos** os dados — guarde com cuidado) | `npx wrangler d1 export financinhas-db --remote --output backup.sql` |
| Ver pontos de restauração do banco | `npx wrangler d1 time-travel info financinhas-db` |

`npm run deploy` também confere o banco e aplica migrações novas antes de publicar.

## 8. Testar no computador (opcional)

Usa um banco local na pasta `.wrangler/`, separado do banco real:

```bash
npm run setup:local
```

```bash
npm run dev
```

Abra <http://localhost:8787/entrar>.

## 9. Problemas comuns

| Mensagem | O que fazer |
| --- | --- |
| `Você não está conectado à Cloudflare` | Rode `npx wrangler login` e depois o comando de novo. |
| `Authentication error [code: 10000]` | `npx wrangler logout`, depois `npx wrangler login`. |
| `More than one account available` | Pegue o Account ID no painel (Workers & Pages, coluna da direita) e rode `set CLOUDFLARE_ACCOUNT_ID=SEU_ID` antes do comando. |
| `Node.js ... é antigo` | Instale o Node.js 22 LTS e abra um novo CMD. |
| `Dependências não instaladas` | Rode `npm ci` dentro da pasta do projeto. |
| Página abre, mas o login responde "Banco de dados não configurado" | Rode `npm run deploy` (o banco não estava ligado ao Worker). |

## 10. Domínio próprio (opcional)

Painel da Cloudflare → **Workers & Pages → financinhas → Settings → Domains & Routes → Add → Custom
domain**. O cookie de sessão e a CSP já funcionam em qualquer domínio HTTPS.

## Como o projeto é publicado (referência)

- `wrangler.jsonc`: `main` = `src/worker.js`; `assets.directory` = `./public`;
  `assets.run_worker_first` = `["/api/*"]`; banco no binding `DB`; URLs de preview desligadas.
- `public/_headers`: CSP, HSTS e demais cabeçalhos das páginas. A API define os próprios em `src/lib/http.js`.
- `public/_redirects`: `/dashboard`, `/painel` e `/demo` → `/app`; `/login` → `/entrar`.
- Nenhum segredo fica no repositório: o único dado da sua conta no projeto é o id do banco, gravado pelo setup.
