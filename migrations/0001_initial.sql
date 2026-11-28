-- =============================================================================
-- Financinhas — esquema do banco (Cloudflare D1 / SQLite)
-- -----------------------------------------------------------------------------
-- Princípios:
--   * dinheiro sempre em centavos inteiros (INTEGER > 0), nunca REAL;
--   * cada registro tem dono (owner_id). Itens privados: partnership_id NULL.
--     Itens do casal: partnership_id da parceria — visíveis aos dois somente
--     enquanto a parceria estiver ATIVA (aceita pelos dois);
--   * senhas nunca chegam ao servidor: o navegador envia uma chave derivada
--     (PBKDF2-SHA256, 600 mil iterações) e o banco guarda SHA-256(sal || chave);
--   * sessões e códigos de convite guardados apenas como hash;
--   * exclusão lógica (deleted_at) para permitir desfazer e auditoria;
--   * nenhum dado fictício: apenas as categorias padrão são criadas.
-- =============================================================================

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(email) BETWEEN 3 AND 254),
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  role          TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  status        TEXT NOT NULL CHECK (status IN ('invited', 'active', 'disabled')),
  server_salt   TEXT CHECK (server_salt IS NULL OR length(server_salt) = 32),
  password_hash TEXT CHECK (password_hash IS NULL OR length(password_hash) = 64),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  last_login_at TEXT,
  CHECK (status = 'invited' OR password_hash IS NOT NULL)
);

CREATE TABLE sessions (
  id              TEXT PRIMARY KEY,             -- SHA-256 do token do cookie (o token não é salvo)
  user_id         TEXT NOT NULL REFERENCES users(id),
  remember        INTEGER NOT NULL DEFAULT 0 CHECK (remember IN (0, 1)),
  created_at      TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  idle_expires_at TEXT NOT NULL,
  expires_at      TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions (user_id);

-- Códigos de uso único: convite (criar senha) ou redefinição de senha
CREATE TABLE access_codes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  purpose    TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
  code_hash  TEXT NOT NULL CHECK (length(code_hash) = 64),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT
);
CREATE INDEX idx_codes_user ON access_codes (user_id);

-- Parceria do casal: só vale depois que os DOIS confirmam (pending -> active)
CREATE TABLE partnerships (
  id          TEXT PRIMARY KEY,
  user_a      TEXT NOT NULL REFERENCES users(id),   -- quem convidou
  user_b      TEXT NOT NULL REFERENCES users(id),   -- quem precisa aceitar
  status      TEXT NOT NULL CHECK (status IN ('pending', 'active', 'ended')),
  created_at  TEXT NOT NULL,
  accepted_at TEXT,
  ended_at    TEXT,
  ended_by    TEXT REFERENCES users(id),
  CHECK (user_a <> user_b)
);
CREATE INDEX idx_partnerships_a ON partnerships (user_a, status);
CREATE INDEX idx_partnerships_b ON partnerships (user_b, status);

CREATE TABLE categories (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  icon        TEXT NOT NULL CHECK (length(icon) BETWEEN 1 AND 8),
  sort_order  INTEGER NOT NULL DEFAULT 100,
  archived_at TEXT,
  UNIQUE (kind, name)
);

CREATE TABLE entries (
  id             TEXT PRIMARY KEY,                -- UUID gerado no aparelho (evita duplicar em reenvio)
  owner_id       TEXT NOT NULL REFERENCES users(id),
  partnership_id TEXT REFERENCES partnerships(id), -- NULL = privado
  kind           TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  category_id    TEXT NOT NULL REFERENCES categories(id),
  amount_cents   INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0 AND amount_cents <= 100000000000),
  occurred_on    TEXT NOT NULL CHECK (date(occurred_on) = occurred_on),
  description    TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 120),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  updated_by     TEXT NOT NULL REFERENCES users(id),
  deleted_at     TEXT,
  deleted_by     TEXT REFERENCES users(id)
);
CREATE INDEX idx_entries_owner ON entries (owner_id, occurred_on);
CREATE INDEX idx_entries_partnership ON entries (partnership_id, occurred_on);

-- Caixinhas de investimento
CREATE TABLE investments (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL REFERENCES users(id),
  partnership_id TEXT REFERENCES partnerships(id),
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  kind           TEXT NOT NULL CHECK (kind IN ('reserva', 'renda_fixa', 'tesouro', 'acoes', 'previdencia', 'cripto', 'objetivo', 'outro')),
  goal_cents     INTEGER CHECK (goal_cents IS NULL OR (typeof(goal_cents) = 'integer' AND goal_cents > 0 AND goal_cents <= 100000000000)),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  deleted_by     TEXT REFERENCES users(id)
);
CREATE INDEX idx_investments_owner ON investments (owner_id);
CREATE INDEX idx_investments_partnership ON investments (partnership_id);

-- Movimentos: inicial (+, dinheiro que já estava guardado antes do app),
-- aporte (+), resgate (−), rendimento (+), perda (−)
CREATE TABLE investment_moves (
  id            TEXT PRIMARY KEY,
  investment_id TEXT NOT NULL REFERENCES investments(id),
  created_by    TEXT NOT NULL REFERENCES users(id),
  type          TEXT NOT NULL CHECK (type IN ('inicial', 'aporte', 'resgate', 'rendimento', 'perda')),
  amount_cents  INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0 AND amount_cents <= 100000000000),
  occurred_on   TEXT NOT NULL CHECK (date(occurred_on) = occurred_on),
  note          TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 80),
  created_at    TEXT NOT NULL,
  deleted_at    TEXT,
  deleted_by    TEXT REFERENCES users(id)
);
CREATE INDEX idx_moves_investment ON investment_moves (investment_id, occurred_on);
CREATE INDEX idx_moves_creator ON investment_moves (created_by, occurred_on);

-- Registro de atividades (sem valores nem descrições: só quem, o quê e quando)
CREATE TABLE audit_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id       TEXT REFERENCES users(id),
  action         TEXT NOT NULL,
  target_type    TEXT,
  target_id      TEXT,
  scope          TEXT NOT NULL CHECK (scope IN ('admin', 'couple', 'security')),
  partnership_id TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_audit_created ON audit_log (created_at);

-- Limite de tentativas (login e códigos)
CREATE TABLE auth_attempts (
  bucket            TEXT PRIMARY KEY,
  failures          INTEGER NOT NULL,
  window_started_at TEXT NOT NULL,
  locked_until      TEXT
);

-- Categorias padrão (estrutura, não dados). O administrador pode criar, renomear e arquivar.
INSERT INTO categories (id, kind, name, icon, sort_order) VALUES
  ('cat_moradia',      'expense', 'Moradia',             '🏠', 10),
  ('cat_mercado',      'expense', 'Mercado',             '🛒', 20),
  ('cat_contas',       'expense', 'Contas da casa',      '💡', 30),
  ('cat_transporte',   'expense', 'Transporte',          '🚗', 40),
  ('cat_restaurantes', 'expense', 'Restaurantes',        '🍽️', 50),
  ('cat_saude',        'expense', 'Saúde',               '🩺', 60),
  ('cat_educacao',     'expense', 'Educação',            '🎓', 70),
  ('cat_lazer',        'expense', 'Lazer',               '🎬', 80),
  ('cat_assinaturas',  'expense', 'Assinaturas',         '📺', 90),
  ('cat_compras',      'expense', 'Compras pessoais',    '🛍️', 100),
  ('cat_pet',          'expense', 'Pet',                 '🐾', 110),
  ('cat_presentes',    'expense', 'Presentes',           '🎁', 120),
  ('cat_viagens',      'expense', 'Viagens',             '✈️', 130),
  ('cat_impostos',     'expense', 'Impostos e taxas',    '🧾', 140),
  ('cat_outros_saida', 'expense', 'Outros',              '📦', 990),
  ('cat_salario',      'income',  'Salário',             '💼', 10),
  ('cat_extra',        'income',  'Renda extra',         '💰', 20),
  ('cat_rendimentos',  'income',  'Rendimentos',         '📈', 30),
  ('cat_reembolsos',   'income',  'Reembolsos',          '🔁', 40),
  ('cat_outros_entrada','income', 'Outros',              '📦', 990);
