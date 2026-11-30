# Financinhas

Controle financeiro **individual e do casal**, feito para o celular. Cada pessoa tem um espaço próprio e
privado; quando os dois aceitam, surge também a visão **"Nós dois"**, só com o que cada um escolher
compartilhar. Os dados ficam no banco **Cloudflare D1**, atrás de uma API própria no Worker.

- **Privado por padrão:** o que é "Só eu" ninguém mais vê — nem o administrador.
- **Compartilhar só com o aceite dos dois**, e qualquer um pode parar quando quiser (nada é apagado).
- **Administrador** (você): convida pessoas, gera códigos de acesso, cuida das categorias, corrige
  lançamentos do casal, vê a atividade e exporta CSV.
- **Membros**: adicionam e removem os próprios lançamentos e caixinhas.
- **Caixinhas de investimento** com meta, aportes, resgates, "atualizar saldo" (rendimentos) e histórico.
- **Relatórios** simples: para onde foi o dinheiro e a sobra dos últimos 12 meses.
- **Parcelamentos** como no cartão: cada parcela entra sozinha no mês dela (1/4, 2/4…), com antecipar e cancelar.
- **Replicar**: copie do "Meu" para o "Nós dois" só o que quiser, escolhendo o mês, sem lançar de novo.
- **Centavos inteiros** do aparelho ao banco; lançamentos repetidos por duplo toque não duplicam.

## Começar (Windows, CMD)

```bash
npm ci
```

```bash
npx wrangler login
```

```bash
npm run setup
```

O `setup` cria o banco D1, as tabelas e a sua conta de administrador (e-mail, nome e senha digitados no
seu computador) e publica o app. Passo a passo completo, convites e problemas comuns:
[`docs/deploy-cloudflare.md`](./docs/deploy-cloudflare.md).

## Comandos

| Comando | O que faz |
| --- | --- |
| `npm run setup` | Primeira configuração: banco, tabelas, administrador e publicação |
| `npm run deploy` | Publica uma nova versão (confere o banco e aplica migrações antes) |
| `npm run admin` | Cria ou redefine a conta de administrador |
| `npm run setup:local` | Banco local (pasta `.wrangler/`) com um administrador de teste |
| `npm run dev` | App local em <http://localhost:8787> (`wrangler dev`) |
| `npm test` | 81 testes: API, privacidade, permissões, centavos, deploy e guardas de segurança |
| `npm run check:deploy` | Valida o pacote do Worker sem publicar (`wrangler deploy --dry-run`) |

## Estrutura

```
wrangler.jsonc              Worker "financinhas": API + Static Assets + D1 (binding DB)
migrations/0001_initial.sql Esquema do banco (sem dados fictícios; só categorias padrão)
src/
  worker.js                 Rotas /api/v1 e entrega dos arquivos estáticos
  auth.js                   Login, códigos de convite, sessões, troca de senha, limite de tentativas
  lib/                      http (erros, cabeçalhos, CSRF), crypto, validate, db
  routes/                   access (regras de privacidade), entries, investments, summary,
                            partnership, admin, account
public/
  index.html                Página pública
  entrar.html               Login e "Tenho um código"
  app.html                  O app (Início, Investimentos, Relatórios, Ajustes)
  assets/js/app/            Telas: main, home, investments, reports, settings, forms, sheet, ui
  assets/js/                api, password-key (PBKDF2 no aparelho), dom (DOM seguro), charts, format…
  _headers / _redirects     CSP e segurança das páginas / redirecionamentos
scripts/setup.mjs           setup, deploy, admin e banco local
tests/                      node --test (D1 simulado com node:sqlite)
docs/                       deploy, contrato da API e análise de segurança
```

## Segurança, em uma frase por item

Senha derivada no aparelho (PBKDF2-SHA256, 600 mil iterações) e guardada só como hash; sessão em cookie
`__Host-` HttpOnly/Secure/SameSite=Strict; bloqueio após 5 tentativas; regras de acesso checadas no
servidor em toda rota (item alheio responde 404); CSRF por origem + JSON; CSP estrita com Trusted Types e
DOM sem HTML vindo de texto; auditoria sem valores; histórico de segurança visível para cada pessoa.
Detalhes, matriz de permissões e **riscos residuais**: [`docs/analise-seguranca.md`](./docs/analise-seguranca.md).
API: [`docs/api-contract.md`](./docs/api-contract.md).

## Licenças

Código sob licença MIT ([`LICENSE`](./LICENSE)). Fontes Inter e Cinzel sob SIL Open Font License 1.1
([`public/assets/fonts/LICENSE-OFL.txt`](./public/assets/fonts/LICENSE-OFL.txt)). Ícones derivados do
Lucide (ISC) — aviso no cabeçalho de `public/assets/img/icons.svg`.
