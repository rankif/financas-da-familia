-- Cartões, faturas, parcelas e Apple Pay.
PRAGMA defer_foreign_keys = on;

CREATE TABLE cards (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  bank TEXT NOT NULL DEFAULT '',
  credit_limit INTEGER NOT NULL CHECK (credit_limit >= 0),
  closing_day INTEGER NOT NULL CHECK (closing_day BETWEEN 1 AND 31),
  due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  archived_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE card_holders (
  card_id INTEGER NOT NULL REFERENCES cards(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  last4 TEXT NOT NULL,
  PRIMARY KEY (card_id, user_id)
) STRICT;

-- `month` é o mês do vencimento. Total e situação são sempre calculados.
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id),
  month TEXT NOT NULL,
  closing_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  account_id INTEGER REFERENCES accounts(id),
  informed_total INTEGER,
  checked_at INTEGER,
  checked_by INTEGER REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (card_id, month)
) STRICT;

CREATE TABLE purchases (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  card_id INTEGER NOT NULL REFERENCES cards(id),
  date TEXT NOT NULL,
  -- Soma das parcelas criadas no app (em andamento, só as que faltavam).
  total INTEGER NOT NULL CHECK (total > 0),
  installments INTEGER NOT NULL CHECK (installments BETWEEN 2 AND 99),
  first_installment INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE api_keys (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  device TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  day TEXT NOT NULL DEFAULT '',
  day_count INTEGER NOT NULL DEFAULT 0
) STRICT;

-- Por pessoa: os dois iPhones podem ter cartões diferentes com o mesmo nome.
CREATE TABLE wallet_cards (
  user_id INTEGER NOT NULL REFERENCES users(id),
  wallet_name TEXT NOT NULL,
  card_id INTEGER REFERENCES cards(id),
  account_id INTEGER REFERENCES accounts(id),
  PRIMARY KEY (user_id, wallet_name),
  CHECK ((account_id IS NULL) <> (card_id IS NULL))
) STRICT;

CREATE TABLE wallet_inbox (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount_text TEXT NOT NULL,
  merchant TEXT NOT NULL,
  wallet_name TEXT NOT NULL,
  date TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
) STRICT;

-- O SQLite não deixa tornar uma coluna opcional: as duas tabelas são recriadas com os mesmos dados.
-- Tudo o que as referencia sai antes e volta depois; apagar uma tabela ainda referenciada quebraria a migração.
CREATE TABLE copia_conferencias AS SELECT * FROM balance_checks;
CREATE TABLE copia_lancamentos AS SELECT * FROM transactions;
CREATE TABLE copia_recorrencias AS SELECT * FROM recurrences;
DELETE FROM balance_checks;
DELETE FROM transactions;
UPDATE recurrences SET previous_id = NULL;
DELETE FROM recurrences;
DROP TABLE transactions;
DROP TABLE recurrences;
CREATE TABLE recurrences (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('gasto', 'receita', 'transferencia')),
  description TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  account_id INTEGER REFERENCES accounts(id),
  card_id INTEGER REFERENCES cards(id),
  to_account_id INTEGER REFERENCES accounts(id),
  category_id INTEGER REFERENCES categories(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  rule TEXT NOT NULL,
  n INTEGER NOT NULL,
  weekday INTEGER NOT NULL,
  month INTEGER NOT NULL,
  offset_days INTEGER NOT NULL,
  offset_unit TEXT NOT NULL,
  non_business TEXT NOT NULL,
  calendar TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT,
  previous_id INTEGER REFERENCES recurrences(id),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  CHECK ((account_id IS NULL) <> (card_id IS NULL) AND (card_id IS NULL OR kind = 'gasto')),
  CHECK ((kind = 'transferencia') = (to_account_id IS NOT NULL))
) STRICT;
CREATE TABLE transactions (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('gasto', 'receita', 'transferencia', 'ajuste', 'estorno', 'pagamento', 'antes')),
  status TEXT NOT NULL CHECK (status IN ('previsto', 'confirmado', 'pulado')),
  date TEXT NOT NULL,
  -- Só o ajuste pode ser negativo; nos outros, o tipo define o sinal.
  amount INTEGER NOT NULL CHECK (amount > 0 OR (kind = 'ajuste' AND amount <> 0)),
  account_id INTEGER REFERENCES accounts(id),
  to_account_id INTEGER REFERENCES accounts(id) CHECK (to_account_id <> account_id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  description TEXT NOT NULL,
  name_key TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id),
  category_source TEXT CHECK (category_source IN ('manual', 'historico')),
  recurrence_id INTEGER REFERENCES recurrences(id),
  period TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at INTEGER,
  deleted_at INTEGER,
  invoice_id INTEGER REFERENCES invoices(id),
  purchase_id INTEGER REFERENCES purchases(id),
  installment INTEGER,
  -- Posta na fatura à mão: mudar o fechamento não a move.
  moved INTEGER NOT NULL DEFAULT 0,
  checked INTEGER NOT NULL DEFAULT 0,
  -- Entrou sozinha e parece repetida; espera alguém decidir.
  repeated INTEGER NOT NULL DEFAULT 0,
  -- Conta ou fatura; só o pagamento liga as duas.
  CHECK (iif(kind = 'pagamento', account_id IS NOT NULL AND invoice_id IS NOT NULL, (account_id IS NULL) <> (invoice_id IS NULL))),
  CHECK (invoice_id IS NULL OR kind IN ('gasto', 'estorno', 'ajuste', 'pagamento', 'antes')),
  CHECK ((kind = 'transferencia') = (to_account_id IS NOT NULL))
) STRICT;
INSERT INTO recurrences (id, client_id, kind, description, amount, account_id, to_account_id, category_id, user_id, rule, n, weekday, month, offset_days, offset_unit, non_business, calendar, start_date, end_date, previous_id, version, created_by, created_at) SELECT id, client_id, kind, description, amount, account_id, to_account_id, category_id, user_id, rule, n, weekday, month, offset_days, offset_unit, non_business, calendar, start_date, end_date, previous_id, version, created_by, created_at FROM copia_recorrencias ORDER BY id;
INSERT INTO transactions (id, client_id, kind, status, date, amount, account_id, to_account_id, user_id, description, name_key, category_id, category_source, recurrence_id, period, version, created_by, created_at, updated_by, updated_at, deleted_at) SELECT id, client_id, kind, status, date, amount, account_id, to_account_id, user_id, description, name_key, category_id, category_source, recurrence_id, period, version, created_by, created_at, updated_by, updated_at, deleted_at FROM copia_lancamentos ORDER BY id;
INSERT INTO balance_checks SELECT * FROM copia_conferencias;
DROP TABLE copia_conferencias;
DROP TABLE copia_lancamentos;
DROP TABLE copia_recorrencias;
CREATE UNIQUE INDEX transactions_period ON transactions(recurrence_id, period) WHERE deleted_at IS NULL;
CREATE INDEX transactions_date ON transactions(date);
CREATE INDEX transactions_account ON transactions(account_id);
CREATE INDEX transactions_to_account ON transactions(to_account_id);
CREATE INDEX transactions_name ON transactions(name_key);
CREATE INDEX transactions_invoice ON transactions(invoice_id);
CREATE INDEX transactions_purchase ON transactions(purchase_id);

-- Fatura conferida fica travada no próprio banco, qualquer que seja o caminho. Categoria, nome e pessoa podem mudar.
CREATE TRIGGER conferida_insere BEFORE INSERT ON transactions WHEN NEW.kind <> 'pagamento' AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = NEW.invoice_id AND i.checked_at IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'fatura_conferida'); END;
CREATE TRIGGER conferida_muda BEFORE UPDATE ON transactions WHEN OLD.kind <> 'pagamento' AND (OLD.amount, OLD.kind, OLD.status, OLD.date, OLD.account_id, OLD.invoice_id, OLD.deleted_at, OLD.checked) IS NOT (NEW.amount, NEW.kind, NEW.status, NEW.date, NEW.account_id, NEW.invoice_id, NEW.deleted_at, NEW.checked) AND EXISTS (SELECT 1 FROM invoices i WHERE i.id IN (OLD.invoice_id, NEW.invoice_id) AND i.checked_at IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'fatura_conferida'); END;
CREATE TRIGGER conferida_apaga BEFORE DELETE ON transactions WHEN OLD.kind <> 'pagamento' AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = OLD.invoice_id AND i.checked_at IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'fatura_conferida'); END;
