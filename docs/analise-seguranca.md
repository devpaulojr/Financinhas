# Análise completa — segurança, privacidade e produto (v2.0)

Este documento descreve como o Financinhas protege os dados, quem pode ver e fazer o quê, quais ameaças
foram consideradas e quais riscos continuam existindo. Ele vale para a versão 2.0, com o banco de dados
real (Cloudflare D1) e sem nenhum dado fictício.

---

## 1. Resumo

| Pedido | Como ficou |
| --- | --- |
| Base real, salva no banco da Cloudflare | API própria no Worker `financinhas` gravando no banco **D1 `financinhas-db`**. Nada de demonstração ou dados de exemplo. |
| Cada pessoa vê a própria visualização | Toda informação tem dono. O que é **"Só eu"** só aparece para quem lançou — **nem o administrador vê**. |
| Compartilhar só se o casal confirmar | A visão **"Nós dois"** só existe depois que uma pessoa pede e a outra **aceita**. Qualquer um encerra quando quiser; nada é apagado. |
| Eu como administrador, com mais acesso | Conta criada pelo `npm run setup` com o seu e-mail. Convida pessoas, gera códigos, ativa/desativa acessos, gerencia categorias, corrige e remove itens do casal, vê a atividade e exporta CSV. |
| Outras pessoas só inserem e removem | Membros adicionam e removem os **próprios** lançamentos e caixinhas. Não editam, não removem o que é do outro, não acessam a administração. |
| Espaço vazio para cada usuário | Cada conta nova começa sem nenhum lançamento ou caixinha; a tela inicial explica o primeiro passo. |
| Área de investimentos melhor | "Caixinhas" com tipo, meta e barra de progresso, aporte, resgate, **atualizar saldo** (a diferença vira rendimento ou perda), saldo inicial e histórico. |
| Simples, intuitivo e no celular | Navegação inferior, botões grandes, valor digitado como no app do banco, categorias com emoji, "Desfazer", textos curtos. |

Validação: **81 testes automatizados** (API, privacidade, permissões, centavos, configuração do deploy e
guardas de segurança) e um **teste de ponta a ponta com 2 pessoas** (computador + iPhone) no servidor local
da Cloudflare (`wrangler dev`): 36 verificações, nenhum erro de console, de CSP ou do servidor.

---

## 2. Arquitetura

```
 Navegador (celular ou computador)
   │  HTTPS
   ▼
 Cloudflare — Worker "financinhas"
   ├── /api/v1/*  → src/worker.js  (sempre executa primeiro: autenticação, permissões, validação)
   │                    │
   │                    ▼
   │               D1 "financinhas-db" (SQLite gerenciado; binding DB)
   │
   └── demais rotas → arquivos estáticos de public/ (Static Assets)
                       com public/_headers (CSP, HSTS, X-Frame-Options…) e public/_redirects
```

- **Uma única origem** (mesmo domínio para páginas e API): sem CORS, cookies `SameSite=Strict`.
- **Sem bibliotecas de terceiros** no navegador nem no Worker (apenas o `wrangler` para publicar).
- **Sem armazenamento local de dados financeiros**: o navegador guarda só a aba escolhida ("Meu" ou "Nós
  dois") no `sessionStorage`. As respostas da API vêm com `Cache-Control: no-store`.

---

## 3. Modelo de dados (migrations/0001_initial.sql)

| Tabela | Para quê | Regras importantes |
| --- | --- | --- |
| `users` | Pessoas | papel `admin`/`member`; status `invited`/`active`/`disabled`; senha guardada só como hash. |
| `sessions` | Sessões abertas | guarda **o SHA-256 do token**, nunca o token; expiração por inatividade e absoluta. |
| `access_codes` | Convites e códigos de nova senha | só o **hash** do código; validade de 7 dias; uso único. |
| `partnerships` | Compartilhamento do casal | `pending` → `active` (aceito) → `ended`. |
| `categories` | Categorias (20 padrão) | podem ser criadas, renomeadas e arquivadas pelo administrador. |
| `entries` | Entradas e saídas | `owner_id` (dono) e `partnership_id` (NULL = privado); valor em **centavos inteiros** > 0. |
| `investments` | Caixinhas | dono, opcionalmente do casal; meta opcional. |
| `investment_moves` | Movimentos | `inicial`, `aporte`, `resgate`, `rendimento`, `perda`. |
| `audit_log` | Atividades | **sem valores e sem descrições**. |
| `auth_attempts` | Limite de tentativas | por conta e por IP. |

Exclusões são lógicas (`deleted_at`): permitem "Desfazer" e preservam o histórico.

---

## 4. Papéis e permissões

| Ação | Membro | Administrador |
| --- | :---: | :---: |
| Ver e lançar no próprio espaço ("Só eu") | ✅ | ✅ |
| Remover os próprios lançamentos e caixinhas | ✅ | ✅ |
| Pedir, aceitar, recusar e encerrar o compartilhamento | ✅ | ✅ |
| Lançar e aportar em itens do casal (com compartilhamento ativo) | ✅ | ✅ |
| **Editar** lançamentos e caixinhas (próprios e do casal) | ❌ | ✅ |
| Remover itens do casal lançados pela outra pessoa | ❌ | ✅ |
| Convidar pessoas, gerar códigos, ativar/desativar acessos | ❌ | ✅ |
| Criar, renomear e arquivar categorias | ❌ | ✅ |
| Ver a atividade geral (acessos, convites, ações no casal) | ❌ | ✅ |
| Exportar CSV (os próprios lançamentos e os do casal) | ❌ | ✅ |
| **Ver itens "Só eu" de outra pessoa** | ❌ | ❌ |
| Ver o histórico de segurança da própria conta | ✅ | ✅ |

Todas as regras são verificadas **no servidor**, em toda requisição (`src/routes/access.js`). Esconder
botões na interface é só conveniência: tentar acessar diretamente um item de outra pessoa devolve
**404** (o servidor nem confirma que o item existe).

---

## 5. Privacidade: quem vê o quê

| Item | Quem lançou | Parceiro(a), compartilhamento ativo | Parceiro(a), sem compartilhamento | Administrador (não sendo o par) |
| --- | :---: | :---: | :---: | :---: |
| Lançamento/caixinha "Só eu" | ✅ | ❌ | ❌ | ❌ |
| Lançamento/caixinha "Nós dois" | ✅ | ✅ | ❌ | ❌ |
| Totais e relatórios | só do que a pessoa pode ver | idem | idem | idem |

- **As abas são independentes:** "Meu" mostra só os itens da pessoa que não são do casal; "Nós dois"
  mostra só os itens do casal. Nenhum valor é somado nas duas. A aba aberta no momento do lançamento
  decide onde ele fica.
- **Replicar** copia para o "Nós dois" só o que a pessoa marcar no próprio "Meu" (nada vai marcado por
  padrão). Só o dono replica os seus itens; ids de outra pessoa são ignorados. A cópia é independente e
  nunca volta para o "Meu" (sem contar em dobro), e índices únicos impedem cópias duplicadas.
- **Parcelamentos** seguem a mesma regra: cada parcela é um lançamento comum do mês dela, na aba em
  que o parcelamento foi criado. Antecipar e cancelar ficam com quem lançou (e com o administrador,
  no casal).
- Ao **encerrar** o compartilhamento, os itens do casal somem para quem não os lançou e voltam para o
  "Meu" de quem os lançou. Se o **mesmo** casal voltar a compartilhar, eles voltam ao "Nós dois".
- Uma terceira pessoa nunca vê itens de um casal do qual não faz parte.
- A atividade do administrador mostra ações (ex.: "Marina adicionou um lançamento do casal"), **nunca**
  valores, descrições ou itens privados.

---

## 6. Autenticação e sessões

**Senha que não viaja.** O navegador deriva uma chave da senha com **PBKDF2-SHA256, 600 mil iterações**
(recomendação OWASP), usando o e-mail como sal (`public/assets/js/password-key.js`). Só essa chave é
enviada. O servidor guarda **SHA-256(sal aleatório da conta ‖ chave)** e compara em tempo constante.
Benefícios: a senha original — que pode ser repetida em outros serviços — nunca chega ao servidor nem
aparece em logs; um vazamento do banco exige ataque de força bruta passando pelas 600 mil iterações.

**Regras de senha:** mínimo de 10 caracteres, não só números, pelo menos 4 caracteres diferentes.

**Sessão:** token aleatório de 256 bits em cookie `__Host-fx_sess` com `HttpOnly`, `Secure`,
`SameSite=Strict` e `Path=/`. O JavaScript não consegue ler o cookie.

| | Inatividade | Máximo absoluto |
| --- | --- | --- |
| Normal | 60 minutos | 12 horas |
| "Manter conectado" | 7 dias | 30 dias |

Trocar a senha encerra as sessões dos outros aparelhos; "Sair de todos os aparelhos" encerra todas;
desativar uma pessoa encerra as dela na hora.

**Tentativas:** 5 falhas por conta ou 30 por IP em 15 minutos bloqueiam por 15 minutos. Mensagens são
genéricas ("E-mail ou senha incorretos") e não revelam se o e-mail existe.

**Convites e códigos de nova senha:** 10 caracteres de um alfabeto sem ambiguidades (31 símbolos ≈ 8×10¹⁴
combinações), gerados com sorteio sem viés, guardados só como hash, válidos por 7 dias, de uso único e
ligados ao e-mail da pessoa. Gerar um código novo invalida o anterior. Não há envio de e-mail: o
administrador copia a mensagem pronta e envia por um canal de confiança.

**Administrador:** criado pelo `npm run setup` (e-mail, nome e senha digitados no seu computador; a senha
não aparece na tela e não é gravada). O e-mail do administrador fica **apenas no banco**, nunca no código.
Rodar `npm run admin` redefine a senha do administrador e encerra as sessões dele.

---

## 7. Proteções da aplicação web

| Proteção | Onde |
| --- | --- |
| **CSRF:** requisições que alteram dados exigem mesma origem (`Origin`/`Sec-Fetch-Site`), corpo JSON e cookie `SameSite=Strict` | `src/lib/http.js` |
| **XSS:** a interface só usa `textContent`/`createElement`; nenhuma montagem de HTML com texto; CSP sem `unsafe-inline` com **Trusted Types** (`trusted-types 'none'`) | `public/assets/js/dom.js`, `public/_headers` |
| **Clickjacking:** `X-Frame-Options: DENY` e `frame-ancestors 'none'` | `_headers` e API |
| **IDOR:** todo acesso a item checa dono/parceria no SQL; item alheio responde 404 | `src/routes/access.js` |
| **Validação de entrada:** UUIDs, datas reais, centavos inteiros (1 a 10¹¹), textos com tamanho máximo e sem caracteres de controle, corpo até 16 KB | `src/lib/validate.js`, `src/lib/http.js` |
| **SQL injection:** 100% das consultas com parâmetros (`?`) | `src/routes/*` |
| **Injeção de fórmulas no CSV:** células que começam com `= + - @` são neutralizadas | `src/routes/admin.js` |
| **Cabeçalhos da API:** `no-store`, `nosniff`, `Referrer-Policy: no-referrer`, CSP `default-src 'none'`, `CORP same-origin` | `src/lib/http.js` |
| **Cabeçalhos das páginas:** CSP estrita, HSTS, `Permissions-Policy`, COOP/CORP; `/app` e `/entrar` com `noindex` | `public/_headers` |
| **Sem Base64 / sem recursos de terceiros** (garantido por teste) | `tests/security-guards.test.mjs` |
| **URLs de preview desligadas** (versões antigas não acessam o banco de produção) | `wrangler.jsonc` |

---

## 8. Integridade dos valores

- **Centavos inteiros** do navegador ao banco (`INTEGER`, nunca `REAL`); somas feitas no SQLite; o campo
  de valor funciona como app de banco (os dígitos entram da direita para a esquerda).
- **Idempotência:** cada lançamento e movimento nasce no aparelho com um UUID. Duplo toque ou reenvio por
  internet instável não duplica nada (`ON CONFLICT DO NOTHING`).
- **Caixinhas:** resgate ou perda maiores que o saldo são recusados. Todo dinheiro colocado numa caixinha
  (aporte ou o valor que já estava guardado ao criá-la) **sai da sobra do mês da mesma aba**: caixinha do
  "Meu" desconta só do "Meu"; do "Nós dois", só do "Nós dois". Resgate devolve; rendimento e perda mudam
  apenas o saldo da caixinha.
- **Período (mês em que conta):** cada lançamento, parcela e aporte guarda o mês em que conta, separado
  da data real (ex.: salário pago em 28/11 que é de dezembro). Ele é calculado pelo dia de virada de cada
  um (o seu no "Meu", o do casal no "Nós dois") e pode ser trocado no formulário. Fora do mês em
  andamento, o app pede confirmação. Mudar o dia de virada não muda o que já foi lançado.
- **Sobra do mês** = entradas − saídas − (aportes e saldos iniciais − resgates do mês), sempre dentro da mesma aba.
- **Exclusão lógica** com "Desfazer" (só quem removeu, em até 7 dias).

---

## 9. Auditoria e transparência

- **Atividade geral (administrador):** acessos, convites, códigos, mudanças de acesso e categorias, e
  ações nos itens do casal — somente se o administrador faz parte daquele casal. Sem valores.
- **Atividade da sua conta (todas as pessoas):** entradas, tentativas com senha errada, trocas e
  redefinições de senha e **códigos de nova senha gerados pelo administrador para você**, destacados.
  Isso torna visível o único caminho pelo qual o administrador poderia assumir uma conta (seção 11).

---

## 10. Ameaças consideradas

| Ameaça | Mitigação |
| --- | --- |
| Alguém descobre a senha por tentativa e erro | PBKDF2 600 mil + bloqueio por conta e por IP + regras mínimas de senha |
| Vazamento do banco | Senhas só como hash com sal; tokens de sessão e códigos só como hash |
| Roubo de sessão por script malicioso (XSS) | Cookie HttpOnly; CSP estrita com Trusted Types; DOM sem HTML vindo de texto |
| Site malicioso usando a sessão do usuário (CSRF) | SameSite=Strict + checagem de origem + JSON obrigatório |
| Parceiro(a) tentando ver item privado pelo endereço da API | Checagem de dono no servidor; resposta 404 |
| Membro tentando funções de administrador | 403 em todas as rotas `/admin/*` |
| Celular perdido | Expiração por inatividade; "Sair de todos os aparelhos"; administrador pode desativar o acesso |
| Convite interceptado | Código de uso único, 7 dias, ligado ao e-mail, limitado por tentativas; novo código invalida o anterior |
| Duplicidade por rede instável | UUID gerado no aparelho + inserção idempotente |
| Planilha exportada executando fórmulas | Neutralização de células no CSV |
| Indexação por buscadores | `noindex` em `/app` e `/entrar`; `robots.txt` |

---

## 11. Riscos residuais (leia com atenção)

1. **Quem controla a conta da Cloudflare consegue ler o banco.** A privacidade do "Só eu" é garantida
   pela aplicação: ninguém vê pelo app, nem o administrador. Mas o banco D1 não é criptografado com chaves
   das pessoas; quem tem acesso ao painel da Cloudflare ou ao `wrangler` da conta pode consultar as tabelas
   diretamente (e um backup `.sql` contém tudo em texto). Recomendações: ative a **verificação em duas
   etapas** na Cloudflare, não compartilhe esse login e guarde backups em local protegido. Eliminar esse
   risco exigiria criptografia de ponta a ponta no aparelho, o que impediria os totais e relatórios
   calculados no servidor — fica como evolução futura, se desejado.
2. **Recuperação de conta pelo administrador.** Sem envio de e-mail, quem esquece a senha depende de um
   código gerado pelo administrador. Em tese, o administrador poderia gerar um código e usá-lo para entrar
   na conta de outra pessoa. Isso **não passa despercebido**: a senha antiga da pessoa para de funcionar,
   todas as sessões dela caem e o evento aparece destacado em "Atividade da sua conta".
3. **Endereço público.** Qualquer pessoa pode abrir a página de login. A proteção é a senha forte + o
   bloqueio por tentativas. Para uma camada extra, é possível colocar o **Cloudflare Access** (Zero Trust,
   gratuito para poucos usuários) na frente do domínio, exigindo um código por e-mail antes do app.
4. **Aparelho comprometido.** Malware ou alguém com o celular desbloqueado vê o que a pessoa vê. Use
   bloqueio de tela e evite "Manter conectado" em aparelhos compartilhados.
5. **Logs da Cloudflare.** `observability` está ligado para diagnosticar erros: ficam registrados método,
   caminho e status das requisições (sem corpo, sem senha, sem valores). Pode ser desligado no
   `wrangler.jsonc`.
6. **Limites do D1 gratuito** (armazenamento e leituras diárias) são muito maiores que o uso de um casal,
   mas existem.

---

## 12. Operação

| Tarefa | Comando |
| --- | --- |
| Primeira configuração | `npm run setup` |
| Publicar uma nova versão (aplica migrações pendentes antes) | `npm run deploy` |
| Esqueci a senha do administrador | `npm run admin` |
| Backup completo (arquivo com **todos** os dados: guarde com cuidado) | `npx wrangler d1 export financinhas-db --remote --output backup.sql` |
| Ver pontos de restauração (Time Travel do D1) | `npx wrangler d1 time-travel info financinhas-db` |
| Restaurar o banco para um momento | `npx wrangler d1 time-travel restore financinhas-db --timestamp=2026-11-28T20:00:00Z` |
| Testar no computador, sem afetar a produção | `npm run setup:local` e depois `npm run dev` |

---

## 13. Testes que garantem as regras

- `tests/api.test.mjs` — autenticação, cookie seguro, bloqueio por tentativas, CSRF, convites de uso único,
  troca de senha, desativação; espaço vazio; **admin não vê privado da parceira e vice-versa**;
  compartilhamento só com aceite; encerrar e reativar; terceiro nunca vê o casal; membro não edita e só
  remove o que é dele; desfazer; rotas de admin negadas; auditoria sem valores; histórico da própria conta;
  centavos; idempotência; resumo; caixinhas (saldo, saldo inicial, resgate maior que o saldo); CSV seguro;
  cabeçalhos.
- `tests/password-key.test.mjs` — derivação idêntica ao `node:crypto`; conta criada pelo setup consegue
  entrar; rodar o setup de novo troca a senha e derruba sessões.
- `tests/security-guards.test.mjs` — sem Base64, sem HTML a partir de texto, sem script/estilo inline, CSP
  obrigatória, `/app` e `/entrar` sem redirecionamento e com `noindex`, nenhum dado fictício publicado.
- `tests/deploy-config.test.mjs` — Worker, D1, assets, scripts e ausência de segredos no repositório.
- `tests/finance-math.test.mjs` — aritmética em centavos.

---

## 14. Próximos passos sugeridos

1. Ativar a verificação em duas etapas na conta da Cloudflare (riscos 1 e 3).
2. Opcional: domínio próprio (Workers → financinhas → Settings → Domains & Routes).
3. Opcional: Cloudflare Access na frente do app.
4. Evoluções de produto: lançamentos recorrentes (salário, aluguel), metas de gasto por categoria e envio
   de convites por e-mail.
