Web Service SaaS de Gestão Financeira Compartilhada

Nome do web service: Financinhas 

- **Objetivo:** Permitir que usuários gerenciem dados financeiros pessoais e compartilhem informações específicas ou workspaces com parceiros/terceiros (ex.: casal) com segurança, rastreabilidade e isolamento adequado de dados.
    
- **Modelo:** Multi-tenant SaaS (isolamento lógico por organização/workspace/família e controle granular de acesso por usuário).
    
- **Princípios centrais:** Segurança por padrão, consistência financeira (precisão monetária), baixa latência em operações de leitura/escrita, escalabilidade de armazenamento e manutenibilidade.

## 2. Arquitetura de Compartilhamento e Regras de Negócio

### 2.1 Modelos de Compartilhamento

1. **Workspace Compartilhado (ex.: "Finanças do Casal"):** Ambos os usuários acessam o mesmo espaço com visão conjunta de contas, despesas, receitas e metas compartilhadas.
    
2. **Dados Privados vs. Compartilhados (Visibilidade Granular):**
    
    - Um usuário pode ter contas/lançamentos **privados** (visíveis apenas para o dono) e itens **compartilhados** (visíveis para os membros autorizados do grupo).
        
    - Regra crítica: nunca vazar saldos, extratos ou descrições privadas em relatórios consolidados se o nível de permissão não autorizar.
        

### 2.2 Papéis e Permissões (RBAC)

- **Owner (Proprietário):** Gerencia membros, convites, permissões, configurações críticas e encerramento do espaço.
    
- **Editor / Member (Membro):** Cria, edita e categoriza lançamentos permitidos dentro do escopo compartilhado.
    
- **Viewer (Leitor):** Apenas consulta dashboards, extratos e relatórios (ideal para acompanhamento sem risco de alteração acidental).
    

### 2.3 Regras Críticas de Integridade Financeira

- **Precisão monetária:** Nunca usar ponto flutuante binário (`float` padrão) para cálculos financeiros. Utilizar tipos decimais exatos (`DECIMAL`/`NUMERIC` no banco e centavos inteiros ou `Decimal` na aplicação).
    
- **Auditoria e Rastreabilidade:** Todo lançamento ou alteração relevante deve registrar `created_by`, `updated_by`, `created_at`, `updated_at` e, quando aplicável, histórico de alterações (quem criou ou editou uma despesa compartilhada).
    
- **Idempotência:** Operações de criação de transações, pagamentos ou sincronizações devem suportar chaves de idempotência para evitar lançamentos duplicados em falhas de rede ou duplo clique.
    
- **Fuso horário e competência:** Separar claramente **data de ocorrência/competência** da **data de registro/liquidação** para evitar divergências entre usuários em horários distintos ou fechamentos mensais.
    
- **Convites e revogação:** Convites devem ter expiração e token único; revogar acesso de um membro deve bloquear imediatamente o acesso às APIs do workspace compartilhado.
    

## 3. Gestão de Imagens e Arquivos (Por que Evitar Base64)

### 3.1 Regra Principal: Não Armazenar Base64 no Banco ou em Payloads Pesados

- **Evitar Base64** para comprovantes, recibos, fotos de perfil, documentos ou anexos de lançamentos.
    
- **Motivos:**
    
    - Aumenta o tamanho em cerca de 33% em relação ao arquivo binário original.
        
    - Infla o banco de dados relacional, degrada backups, aumenta custos de I/O e memória e prejudica cache.
        
    - Aumenta o payload das requisições HTTP/JSON, deixando APIs mais lentas e propensas a timeouts ou limites de tamanho.
        

### 3.2 Estratégia Recomendada para Imagens e Anexos

1. **Object Storage:** Armazenar arquivos binários em armazenamento de objetos (ex.: S3, Cloudflare R2, MinIO, GCS), organizados por prefixo/caminho lógico (ex.: `workspaces/{workspace_id}/receipts/{year}/{month}/{file_id}.webp`).
    
2. **Upload Direto ou Pré-assinado (Presigned URLs):**
    
    - O backend valida permissão e gera uma URL pré-assinada de curta duração (ou rota autenticada com validação rigorosa).
        
    - O cliente envia o arquivo diretamente ao storage (ou via endpoint com limite de tamanho e streaming), e o banco guarda apenas **metadados** (`storage_key`, `mime_type`, `size_bytes`, `uploaded_by`, `created_at`).
        
3. **Acesso Seguro a Imagens Privadas/Financeiras:**
    
    - Comprovantes financeiros são dados sensíveis. Evitar URLs públicas permanentes adivinháveis.
        
    - Servir imagens via **URLs assinadas de curta validade** ou endpoint autenticado que verifica se o usuário pertence ao workspace e tem permissão para ver o lançamento vinculado.
        
4. **Validação e Otimização de Imagens:**
    
    - Validar tipo real do arquivo (magic bytes/MIME permitido, como `image/jpeg`, `image/png`, `image/webp`, `application/pdf` quando aplicável) e tamanho máximo.
        
    - Comprimir/redimensionar imagens no pipeline de upload (quando apropriado) para economizar espaço e acelerar visualização mobile.
        

## 4. Segurança, Autenticação e Isolamento de Dados (Padrões SaaS)

- **Autenticação:** Tokens de curta duração (ex.: JWT de acesso curto + refresh token rotativo com revogação ou sessão segura `HttpOnly`, `Secure`, `SameSite`).
    
- **Autorização em Toda Rota (Object-Level Security):** Nunca confiar apenas no `workspace_id` enviado pelo cliente sem validar na API se `user_id` pertence àquele workspace e possui permissão para a ação.
    
- **Prevenção de IDOR:** Validar propriedade/pertencimento de cada recurso (`transaction_id`, `account_id`, `attachment_id`) ao workspace ativo do usuário.
    
- **Proteção de Dados Sensíveis:**
    
    - TLS/HTTPS obrigatório em trânsito.
        
    - Criptografia em repouso no banco e no object storage.
        
    - Logs de aplicação não devem registrar tokens, senhas ou dados financeiros sensíveis em texto puro.
        
- **Rate Limiting e Proteção contra Abuso:** Limitar tentativas de login, envio de convites e uploads.
    

## 5. Boas Práticas de API e Dados para o Web Service

- **Contratos claros e versionados:** Padronizar respostas de erro, paginação (`limit`/`offset` ou cursor) e filtros por período, categoria, conta e autor.
    
- **Separação de responsabilidades:** Camada de autenticação/identidade do usuário separada da camada de domínio financeiro e compartilhamento.
    
- **Concorrência:** Lidar com edições simultâneas (ex.: ambos editam o mesmo lançamento ou meta) com timestamps/versão de registro e feedback claro no frontend.
    
- **Soft Delete vs. Hard Delete:** Avaliar exclusão lógica (`deleted_at`) para lançamentos financeiros auditáveis, mantendo regras claras para exclusão de anexos órfãos.
    

## 6. Checklist Inicial para Implementação do MVP

- [ ] Definir entidades principais: `Users`, `Workspaces`, `WorkspaceMembers`, `Accounts`, `Categories`, `Transactions`, `Attachments`.
    
- [ ] Implementar middleware de autenticação e verificação de associação + papel no `workspace`.
    
- [ ] Padronizar valores monetários sem `float` (ex.: `numeric(14,2)` ou centavos inteiros).
    
- [ ] Configurar bucket de object storage e fluxo sem `base64` (salvando apenas chave/metadados no banco).
    
- [ ] Implementar controle de acesso para visualização de comprovantes/imagens vinculado ao lançamento e ao workspace.
    
- [ ] Criar trilha básica de auditoria (`created_by`, `updated_by`, timestamps) nos lançamentos compartilhados.
    
- [ ] Testar cenários de permissão: usuário fora do workspace, membro sem permissão de escrita e revogação de acesso.