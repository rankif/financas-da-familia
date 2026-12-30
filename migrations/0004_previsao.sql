-- Estimativas opcionais e margem de segurança. Só acrescenta; nenhuma tabela é refeita.
ALTER TABLE accounts ADD COLUMN safety_margin INTEGER NOT NULL DEFAULT 0 CHECK (safety_margin >= 0);

CREATE TABLE estimates (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  account_id INTEGER REFERENCES accounts(id),
  card_id INTEGER REFERENCES cards(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  CHECK ((account_id IS NULL) <> (card_id IS NULL))
) STRICT;
CREATE UNIQUE INDEX estimates_account ON estimates(category_id, account_id) WHERE account_id IS NOT NULL;
CREATE UNIQUE INDEX estimates_card ON estimates(category_id, card_id) WHERE card_id IS NOT NULL;
