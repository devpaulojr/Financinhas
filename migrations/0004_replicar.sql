-- =============================================================================
-- Financinhas — replicar do "Meu" para o "Nós dois"
-- -----------------------------------------------------------------------------
-- A cópia guarda de onde veio (copied_from). Assim o app sabe o que já foi
-- replicado e nunca duplica: os índices únicos abaixo garantem uma cópia viva
-- por item (por casal). Removida a cópia, dá para replicar de novo.
-- A cópia é independente: mudar o original não muda a cópia.
-- =============================================================================

ALTER TABLE entries ADD COLUMN copied_from TEXT;
ALTER TABLE investment_moves ADD COLUMN copied_from TEXT;
ALTER TABLE investments ADD COLUMN copied_from TEXT;
ALTER TABLE installment_plans ADD COLUMN copied_from TEXT;

CREATE UNIQUE INDEX idx_entries_copied ON entries (copied_from, partnership_id)
  WHERE copied_from IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX idx_moves_copied ON investment_moves (copied_from)
  WHERE copied_from IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX idx_investments_copied ON investments (copied_from, partnership_id)
  WHERE copied_from IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX idx_plans_copied ON installment_plans (copied_from, partnership_id)
  WHERE copied_from IS NOT NULL AND deleted_at IS NULL;
