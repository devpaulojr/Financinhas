
# Nota de Especificação — Dashboard Principal (Individual e Casal)

## 1. Direção Visual e Identidade do Dashboard

- **Tema e Superfícies:** Tema escuro sofisticado (_Dark Mode_ corporativo/analítico) com fundo em azul-marinho/grafite profundo (`#151924` / `#1D2231`) e cartões elevados com bordas sutis de baixo contraste (`#272D3F`), mantendo continuidade visual com a identidade da página inicial.
    
- **Semântica de Cores Financeiras:**
    
    - **Positivo / Dentro da Meta:** Verde esmeralda (`#22C55E`) com indicadores ascendentes (`↑`) ou ícones de validação.
        
    - **Negativo / Acima do Orçado (Despesas):** Vermelho coral (`#EF4444`) com indicadores descendentes (`↓`) ou alertas de desvio.
        
    - **Destaque Ativo / Navegação:** Azul-violeta/índigo suave (`#6366F1` / `#7C83FD`) para abas selecionadas e linhas de tendência.
        
- **Tipografia e Alinhamento:** Números com espaçamento tabular (`tabular-nums`) alinhados à direita nas tabelas para leitura rápida de centavos e comparações verticais.
    

## 2. Arquitetura do Layout (Baseado na Referência)

### 2.1 Barra Superior de Navegação Analítica (Abas)

Abas horizontais no topo com ícone + rótulo e indicador inferior na aba ativa:

1. **Real vs. Meta** (Visão principal de orçamento vs. realizado).
    
2. **Análise Horizontal** (Evolução mês a mês das receitas e despesas).
    
3. **Análise Vertical** (Peso percentual de cada categoria sobre a renda total).
    
4. **Análise de Despesas** (Detalhamento granular por centro de custo/categoria e comprovantes).
    

### 2.2 Cabeçalho Contextual e Filtros Globais

- **Título Dinâmico:** Ex.: `DEMONSTRATIVO FINANCEIRO | Realizado vs. Orçado — [Escopo: Meu Espaço / Casal] em [Mês/Ano]`.
    
- **Seletor de Escopo (Toggle Principal SaaS):** Alternância imediata entre **Visão Individual (Privada)**, **Visão do Parceiro (se autorizada)** e **Visão Consolidada (Casal)** — substituindo o filtro "Filial" da referência.
    
- **Filtros Secundários:** `Cenário/Meta` (Orçado vs. Realizado), `Ano`, `Mês` e `Conta/Carteira`.
    

### 2.3 Linha de 4 Cards de KPI (Resumo Executivo)

Quatro cartões horizontais no topo esquerdo com ícone discreto no canto superior direito, valor principal em destaque e rodapé comparativo:

1. **Receita Total (Renda):** Valor líquido/bruto do período + comparação com o melhor mês do ano e percentual vs. orçado.
    
2. **Margem / Capacidade de Poupança:** Receita menos custos essenciais + percentual da análise vertical.
    
3. **Despesas Totais:** Gastos consolidados do período + impacto percentual na renda e desvio da meta.
    
4. **Resultado Líquido (Saldo do Mês):** Sobra/déficit final do período + variação percentual frente à meta de economia.
    

### 2.4 Bloco Inferior Esquerdo: Demonstrativo Hierárquico (Tabela / Bridge)

- **Alternador de Visualização:** Abas internas para alternar entre **Tabela** (DRE Pessoal/Familiar) e **Bridge** (Gráfico de cascata explicando o que consumiu a renda até chegar ao saldo final).
    
- **Estrutura Expansível (Árvore de Contas):**
    
    - Linhas principais em caixa alta (`(+) RECEITAS`, `(-) DESPESAS FIXAS`, `(-) DESPESAS VARIÁVEIS`, `(=) RESULTADO LÍQUIDO`) com subcategorias expansíveis (`[+]`) abaixo.
        
    - Colunas comparativas: `Status (KPI)`, `Realizado (Mês)`, `Meta (Mês)`, `% Desvio`, `Realizado YTD (Acumulado Ano)`, `Meta YTD` e `% YTD`.
        
    - **Indicador de Propriedade/Anexo:** Ícone discreto indicando se o lançamento é individual, dividido (50/50 ou proporcional) e se possui comprovante anexado (carregado sob demanda via URL assinada, nunca em Base64).
        

### 2.5 Coluna Direita: Painel de Evolução Temporal (3 Gráficos Empilhados)

Bloco lateral direito dedicado à tendência anual (`Jan` a `Dez`) com texto narrativo automático no cabeçalho de cada gráfico:

1. **Resultado Líquido Mensal (Barras + Linha de Meta):** Mostra em quantos meses a meta foi batida e compara visualmente o realizado contra a linha de orçamento.
    
2. **Variação / Desvio Percentual (Gráfico Divergente):** Destaca visualmente os meses acima (`+`) ou abaixo (`-`) do planejado, apontando automaticamente o pior/melhor mês no título.
    
3. **Acumulado no Ano — YTD (Barras Crescentes):** Evolução do patrimônio/economia acumulada ao longo dos meses.
    

## 3. Regras de Negócio e Arquitetura SaaS Aplicadas ao Dashboard

- **Isolamento e Privacidade Granular:** Lançamentos marcados como `private` aparecem **apenas** quando o dono visualiza seu próprio escopo individual; na visão `Casal`, apenas transações marcadas como `shared` entram nos cálculos e gráficos, garantindo zero vazamento de dados privados.
    
- **Precisão Monetária Absoluta:** Todos os somatórios, percentuais de análise vertical/horizontal e acumulados YTD devem ser calculados no backend usando tipos decimais exatos (`NUMERIC`/`Decimal` ou centavos inteiros), nunca ponto flutuante (`float`).
    
- **Zero Base64 no Dashboard:**
    
    - Nenhum comprovante, avatar de usuário ou ícone pesado trafega em Base64 no JSON do dashboard.
        
    - Avatares dos membros do casal são entregues via URLs otimizadas em Object Storage (`WebP`).
        
    - Comprovantes vinculados às linhas da tabela de despesas só geram uma **Presigned URL de curta duração** no momento em que o usuário clica para visualizar o anexo, após validação de permissão no workspace.
        
- **Rastreabilidade Visual:** Ao passar o mouse ou abrir o detalhe de uma linha na visão de casal, exibir `Criado por [Usuário]` e `Divisão aplicada` (ex.: 50/50, 100% Usuário A, etc.).
    

## 4. Questionamentos Estratégicos para Fechar o Escopo do Sistema

Para que o banco de dados, as regras de cálculo e a API não precisem ser refeitos depois, precisamos definir os seguintes pontos:

1. **Regra de Divisão no Modo Casal:** Quando uma despesa é compartilhada, ela será sempre dividida meio a meio (50/50), poderá ter divisão proporcional à renda de cada um (ex.: 60/40), ou cada lançamento poderá ter um percentual/valor customizado?
    
2. **Privacidade vs. Transparência:** No modo "Visão de Casal", o parceiro verá apenas o **total consolidado** das despesas compartilhadas ou terá acesso linha a linha (com descrição e comprovante) de tudo que foi marcado como compartilhado?
    
3. **Cartões de Crédito e Competência:** O dashboard deve refletir a **data da compra** (regime de competência — ideal para saber quanto gastaram no mês) ou a **data de vencimento da fatura** (regime de caixa — ideal para fluxo de pagamento)?
    
4. **Metas e Orçamento ("Orçado"):** As metas exibidas na coluna `Meta` da tabela e na linha dos gráficos serão definidas manualmente por categoria todo mês, copiadas automaticamente do mês anterior, ou calculadas como um percentual fixo da renda (ex.: regra 50-30-20)?
    
5. **Reembolsos e Acerto de Contas:** O sistema terá uma funcionalidade de "acerto entre o casal" (ex.: _"Você pagou R$ 400 a mais que sua parceira este mês, transferir R$ 200 para zerar"_) e como essa transferência deve aparecer no dashboard para não inflar artificialmente as receitas/despesas?
    
6. **Multi-moeda ou Contas Específicas:** Vocês gerenciarão apenas contas em Real (`BRL`) ou haverá necessidade de separar carteiras (ex.: Conta Corrente, Vale-Alimentação/Refeição, Investimentos/Caixinhas)?

![[Page dashboard - 1.png]]
