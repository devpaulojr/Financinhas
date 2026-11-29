-- =============================================================================
-- Financinhas — parcelamentos (como no cartão de crédito)
-- -----------------------------------------------------------------------------
-- Um parcelamento gera, de uma vez, um lançamento por mês (parcela 1/N, 2/N…)
-- em entries. Assim o resumo, os relatórios e a lista do mês continuam
-- somando só lançamentos comuns, sempre em centavos inteiros.
-- Antecipar troca as últimas parcelas futuras por um único lançamento.
-- =============================================================================

CREATE TABLE installment_plans (
  id             TEXT PRIMARY KEY,                 -- UUID gerado no aparelho
  owner_id       TEXT NOT NULL REFERENCES users(id),
  partnership_id TEXT REFERENCES partnerships(id), -- NULL = "Meu"
  kind           TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  category_id    TEXT NOT NULL REFERENCES categories(id),
  description    TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 120),
  total_cents    INTEGER NOT NULL CHECK (typeof(total_cents) = 'integer' AND total_cents > 0 AND total_cents <= 100000000000),
  installments   INTEGER NOT NULL CHECK (installments BETWEEN 2 AND 120),
  first_on       TEXT NOT NULL CHECK (date(first_on) = first_on),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  deleted_by     TEXT REFERENCES users(id)
);
CREATE INDEX idx_plans_owner ON installment_plans (owner_id);
CREATE INDEX idx_plans_partnership ON installment_plans (partnership_id);

ALTER TABLE entries ADD COLUMN plan_id TEXT REFERENCES installment_plans(id);
ALTER TABLE entries ADD COLUMN installment_no INTEGER CHECK (installment_no IS NULL OR installment_no BETWEEN 1 AND 120);
CREATE INDEX idx_entries_plan ON entries (plan_id, occurred_on);
