-- =============================================================================
-- Financinhas — esquema inicial do Cloudflare D1 (SQLite na edge)
-- -----------------------------------------------------------------------------
-- Aplicar:  npx wrangler d1 migrations apply financinhas-db --remote
--
-- Regras de negócio refletidas no esquema:
--   * dinheiro SEMPRE em centavos inteiros (INTEGER) — nunca REAL/float;
--   * visibilidade por lançamento: 'private' (só o dono) | 'shared' (casal);
--   * competência (occurred_on) separada da liquidação (settled_on);
--   * auditoria (created_by/updated_by/timestamps/version) + trilha em audit_log;
--   * anexos guardam só METADADOS e a chave do objeto no R2 (nada de Base64);
--   * idempotência persistida por usuário + chave;
--   * exclusão lógica (deleted_at) para lançamentos auditáveis.
-- Datas: 'YYYY-MM-DD' para competência; ISO-8601 UTC para carimbos de tempo.
-- =============================================================================

CREATE TABLE users (
  id            TEXT PRIMARY KEY,                       -- 'usr_' + ULID
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  short_name    TEXT NOT NULL CHECK (length(short_name) BETWEEN 1 AND 30),
  password_hash TEXT,                                   -- argon2id/PBKDF2; NULL se login externo
  avatar_key    TEXT,                                   -- chave do avatar no R2 (WebP)
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at    TEXT
);

CREATE TABLE sessions (
  id              TEXT PRIMARY KEY,                     -- SHA-256 do token do cookie (o token nunca é salvo)
  user_id         TEXT NOT NULL REFERENCES users(id),
  csrf_token_hash TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at      TEXT NOT NULL,
  revoked_at      TEXT
);
CREATE INDEX idx_sessions_user ON sessions (user_id);

CREATE TABLE workspaces (
  id         TEXT PRIMARY KEY,                          -- 'ws_' + ULID
  kind       TEXT NOT NULL CHECK (kind IN ('individual', 'couple')),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  currency   TEXT NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT
);

CREATE TABLE workspace_members (
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id),
  user_id           TEXT NOT NULL REFERENCES users(id),
  role              TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  income_weight_bps INTEGER CHECK (income_weight_bps BETWEEN 0 AND 10000), -- peso na divisão proporcional
  joined_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  revoked_at        TEXT,                                -- revogação bloqueia o acesso imediatamente
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX idx_members_user ON workspace_members (user_id) WHERE revoked_at IS NULL;

CREATE TABLE invitations (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  email        TEXT NOT NULL COLLATE NOCASE,
  role         TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  token_hash   TEXT NOT NULL UNIQUE,                     -- token de uso único (só o hash é salvo)
  expires_at   TEXT NOT NULL,
  accepted_at  TEXT,
  revoked_at   TEXT,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE accounts (
  id            TEXT PRIMARY KEY,                       -- 'acc_' + ULID
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id),
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  kind          TEXT NOT NULL CHECK (kind IN ('checking', 'credit_card', 'meal_voucher', 'savings', 'investment', 'cash')),
  visibility    TEXT NOT NULL CHECK (visibility IN ('private', 'shared')),
  owner_user_id TEXT REFERENCES users(id),              -- obrigatório para contas privadas
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  archived_at   TEXT,
  CHECK (visibility = 'shared' OR owner_user_id IS NOT NULL)
);
CREATE INDEX idx_accounts_workspace ON accounts (workspace_id);

CREATE TABLE categories (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  group_code   TEXT NOT NULL CHECK (group_code IN ('income', 'fixed', 'variable', 'allocation')),
  sort_order   INTEGER NOT NULL DEFAULT 0,
  archived_at  TEXT,
  UNIQUE (workspace_id, name)
);

CREATE TABLE transactions (
  id             TEXT PRIMARY KEY,                      -- 'tx_' + ULID
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id),
  account_id     TEXT NOT NULL REFERENCES accounts(id),
  category_id    TEXT NOT NULL REFERENCES categories(id),
  kind           TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'allocation', 'transfer')),
  description    TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 120),
  amount_cents   INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  currency       TEXT NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  occurred_on    TEXT NOT NULL CHECK (date(occurred_on) = occurred_on),               -- competência
  settled_on     TEXT CHECK (settled_on IS NULL OR date(settled_on) = settled_on),   -- caixa/liquidação
  visibility     TEXT NOT NULL CHECK (visibility IN ('private', 'shared')),
  owner_user_id  TEXT NOT NULL REFERENCES users(id),    -- privado: único que pode ver
  paid_by_user_id TEXT REFERENCES users(id),            -- NULL = caixa comum (conta conjunta/cartão do casal)
  split_type     TEXT NOT NULL DEFAULT 'none' CHECK (split_type IN ('none', 'equal', 'income_ratio', 'owner', 'custom')),
  version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),  -- concorrência otimista
  created_by     TEXT NOT NULL REFERENCES users(id),
  updated_by     TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at     TEXT,
  CHECK ((visibility = 'private' AND split_type = 'none') OR (visibility = 'shared' AND split_type <> 'none'))
);
CREATE INDEX idx_tx_workspace_date ON transactions (workspace_id, occurred_on) WHERE deleted_at IS NULL;
CREATE INDEX idx_tx_workspace_visibility_date ON transactions (workspace_id, visibility, occurred_on) WHERE deleted_at IS NULL;
CREATE INDEX idx_tx_owner_date ON transactions (owner_user_id, occurred_on) WHERE deleted_at IS NULL;

-- Partes calculadas de cada lançamento compartilhado (rateio exato, soma = amount_cents)
CREATE TABLE transaction_splits (
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  user_id        TEXT NOT NULL REFERENCES users(id),
  share_bps      INTEGER NOT NULL CHECK (share_bps BETWEEN 0 AND 10000),
  share_cents    INTEGER NOT NULL CHECK (typeof(share_cents) = 'integer' AND share_cents >= 0),
  PRIMARY KEY (transaction_id, user_id)
);
CREATE INDEX idx_splits_user ON transaction_splits (user_id);

CREATE TABLE budgets (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  scope        TEXT NOT NULL CHECK (scope IN ('individual', 'couple')),
  user_id      TEXT REFERENCES users(id),               -- obrigatório no escopo individual
  category_id  TEXT NOT NULL REFERENCES categories(id),
  year         INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month        INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents >= 0),
  created_by   TEXT NOT NULL REFERENCES users(id),
  updated_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((scope = 'couple' AND user_id IS NULL) OR (scope = 'individual' AND user_id IS NOT NULL))
);
CREATE UNIQUE INDEX uq_budgets_slot ON budgets (workspace_id, scope, ifnull(user_id, ''), category_id, year, month);

CREATE TABLE attachments (
  id             TEXT PRIMARY KEY,                      -- 'att_' + ULID
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id),
  transaction_id TEXT REFERENCES transactions(id),      -- NULL enquanto o upload está pendente
  storage_key    TEXT NOT NULL UNIQUE,                   -- workspaces/{ws}/receipts/{yyyy}/{mm}/{id}.{ext}
  mime_type      TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes     INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  sha256         TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'rejected')),
  uploaded_by    TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at     TEXT
);
CREATE INDEX idx_attachments_tx ON attachments (transaction_id);

-- Trilha de auditoria: sem tokens, senhas ou dados sensíveis em texto puro.
CREATE TABLE audit_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id),
  entity_type   TEXT NOT NULL CHECK (entity_type IN ('transaction', 'budget', 'account', 'member', 'attachment', 'invitation')),
  entity_id     TEXT NOT NULL,
  action        TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore', 'share', 'unshare', 'revoke')),
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  changes_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(changes_json)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_audit_entity ON audit_log (entity_type, entity_id, created_at);

-- Idempotência: a mesma chave + mesmo corpo devolve a mesma resposta
CREATE TABLE idempotency_keys (
  user_id         TEXT NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 64),
  request_hash    TEXT NOT NULL,                        -- SHA-256 do corpo canônico
  response_status INTEGER NOT NULL,
  response_body   TEXT NOT NULL CHECK (json_valid(response_body)),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at      TEXT NOT NULL,
  PRIMARY KEY (user_id, idempotency_key)
);
CREATE INDEX idx_idempotency_expiry ON idempotency_keys (expires_at);
