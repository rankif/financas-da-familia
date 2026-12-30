-- "No banco": `checked` já existia para a fatura e passa a valer também na conta; `to_checked` é o lado do destino da transferência.
ALTER TABLE transactions ADD COLUMN to_checked INTEGER NOT NULL DEFAULT 0;
-- Ao juntar com uma transferência que já existia: qual delas recebeu a marca deste, para desfazer.
ALTER TABLE transactions ADD COLUMN mark_on INTEGER;
-- Já estava marcado quando a importação foi concluída: desfazer mantém a marca.
ALTER TABLE import_lines ADD COLUMN seen INTEGER NOT NULL DEFAULT 0;
-- O que veio de importação concluída já apareceu no extrato. Nenhum valor, data ou situação muda.
UPDATE transactions SET checked = 1 WHERE status = 'confirmado' AND deleted_at IS NULL AND account_id IS NOT NULL AND EXISTS (SELECT 1 FROM import_lines l JOIN imports m ON m.id = l.import_id WHERE l.transaction_id = transactions.id AND l.decision IN ('criada', 'ligada') AND m.status = 'concluida' AND m.account_id = transactions.account_id);
UPDATE transactions SET to_checked = 1 WHERE status = 'confirmado' AND deleted_at IS NULL AND to_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM import_lines l JOIN imports m ON m.id = l.import_id WHERE l.transaction_id = transactions.id AND l.decision IN ('criada', 'ligada') AND m.status = 'concluida' AND m.account_id = transactions.to_account_id);
-- O ajuste nasce da comparação com o banco: não há o que procurar no extrato.
UPDATE transactions SET checked = 1 WHERE account_id IN (SELECT id FROM accounts WHERE kind <> 'dinheiro') AND deleted_at IS NULL AND (kind = 'ajuste' OR id IN (SELECT transaction_id FROM balance_checks WHERE transaction_id IS NOT NULL));
