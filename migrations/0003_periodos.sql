-- =============================================================================
-- Financinhas — período (mês de competência) e dia de virada do mês
-- -----------------------------------------------------------------------------
-- Cada lançamento e movimento de caixinha guarda o mês em que CONTA (period,
-- 'YYYY-MM'), que pode ser diferente da data em que aconteceu. Ex.: salário
-- recebido em 28/11 que é de dezembro.
--
-- O mês de cada um vira no seu dia (cycle_day): com dia 25, tudo de 25/11 em
-- diante conta em dezembro. "Meu" usa o dia da pessoa; "Nós dois" usa o dia
-- do casal. Dia 1 = mês do calendário. Mudar o dia vale só para os próximos
-- lançamentos: o período já gravado não muda.
-- =============================================================================

ALTER TABLE users ADD COLUMN cycle_day INTEGER NOT NULL DEFAULT 1 CHECK (cycle_day BETWEEN 1 AND 28);
ALTER TABLE partnerships ADD COLUMN cycle_day INTEGER NOT NULL DEFAULT 1 CHECK (cycle_day BETWEEN 1 AND 28);

ALTER TABLE entries ADD COLUMN period TEXT CHECK (period IS NULL OR period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]');
ALTER TABLE investment_moves ADD COLUMN period TEXT CHECK (period IS NULL OR period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]');

-- O que já existe conta no mês do calendário da data (como era antes).
UPDATE entries SET period = substr(occurred_on, 1, 7) WHERE period IS NULL;
UPDATE investment_moves SET period = substr(occurred_on, 1, 7) WHERE period IS NULL;

CREATE INDEX idx_entries_owner_period ON entries (owner_id, period);
CREATE INDEX idx_entries_partnership_period ON entries (partnership_id, period);
CREATE INDEX idx_moves_investment_period ON investment_moves (investment_id, period);
