/** Apaga contas, cartões, lançamentos e tudo da IA, que volta a ficar desligada; mantém usuários, acessos, chaves do Apple Pay, categorias e feriados. A ordem respeita as ligações. */
export const LIMPEZA = [
  'DELETE FROM import_lines', 'DELETE FROM imports', 'DELETE FROM import_formats', 'DELETE FROM card_endings',
  'UPDATE invoices SET checked_at = NULL', 'DELETE FROM wallet_inbox', 'DELETE FROM wallet_cards', 'DELETE FROM balance_checks', 'DELETE FROM transactions', 'DELETE FROM purchases',
  'UPDATE recurrences SET previous_id = NULL', 'DELETE FROM recurrences', 'DELETE FROM invoices', 'DELETE FROM card_holders', 'DELETE FROM estimates', 'DELETE FROM cards', 'UPDATE accounts SET parent_id = NULL', 'DELETE FROM accounts',
  'DELETE FROM ai_answers', 'DELETE FROM ai_usage', 'DELETE FROM settings',
]
