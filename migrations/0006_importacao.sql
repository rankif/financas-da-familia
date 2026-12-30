-- Importação de extratos e faturas. Só acrescenta tabelas.
-- `target`: "3" é a conta 3; "k3" é o cartão 3, como no formulário de lançamento.
CREATE TABLE import_formats (
  target TEXT PRIMARY KEY,
  format TEXT NOT NULL,
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL
) STRICT;

-- De quem é cada cartão físico da mesma fatura. Só os 4 últimos números.
CREATE TABLE card_endings (
  card_id INTEGER NOT NULL REFERENCES cards(id),
  last4 TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (card_id, last4)
) STRICT;

CREATE TABLE imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL UNIQUE,
  target TEXT NOT NULL,
  account_id INTEGER REFERENCES accounts(id),
  card_id INTEGER REFERENCES cards(id),
  month TEXT,
  source TEXT NOT NULL,
  first_date TEXT,
  last_date TEXT,
  total INTEGER,
  closing_date TEXT,
  problem TEXT,
  note TEXT,
  -- Linhas não reconhecidas; apagadas ao concluir.
  unread TEXT,
  skipped INTEGER NOT NULL DEFAULT 0,
  known INTEGER NOT NULL DEFAULT 0,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  check_id INTEGER,
  -- Se a conta passou a começar na primeira data do extrato: data e saldo de antes e de depois.
  opening TEXT,
  status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'concluida', 'desfeita')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  CHECK ((account_id IS NULL) <> (card_id IS NULL) AND (card_id IS NULL) = (month IS NULL))
) STRICT;
CREATE UNIQUE INDEX imports_open ON imports(target) WHERE status = 'aberta';

-- AUTOINCREMENT: o número da linha identifica o lançamento criado por ela e não pode ser reaproveitado.
CREATE TABLE import_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES imports(id),
  target TEXT NOT NULL,
  hash TEXT NOT NULL,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  installment INTEGER,
  installments INTEGER,
  base_date TEXT,
  approximate INTEGER NOT NULL DEFAULT 0,
  last4 TEXT,
  hint TEXT NOT NULL DEFAULT '',
  -- Apagada ao concluir.
  description TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'pendente' CHECK (decision IN ('pendente', 'criada', 'ligada', 'ignorada', 'mantida')),
  reason TEXT NOT NULL DEFAULT '',
  transaction_id INTEGER REFERENCES transactions(id),
  tx_version INTEGER,
  -- Como estava o lançamento ligado, para desfazer.
  before TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (target, hash),
  CHECK ((decision IN ('criada', 'ligada', 'mantida')) = (transaction_id IS NOT NULL))
) STRICT;
CREATE INDEX import_lines_import ON import_lines(import_id);
CREATE INDEX import_lines_transaction ON import_lines(transaction_id);
