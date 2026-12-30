-- Valores em centavos; datas em AAAA-MM-DD; instantes em segundos UTC.
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('corrente', 'poupanca', 'dinheiro', 'beneficio', 'caixinha')),
  bank TEXT NOT NULL DEFAULT '',
  opening_balance INTEGER NOT NULL,
  opening_date TEXT NOT NULL,
  is_free INTEGER NOT NULL CHECK (is_free IN (0, 1) AND (is_free = 0 OR kind NOT IN ('beneficio', 'caixinha'))),
  parent_id INTEGER REFERENCES accounts(id),
  available_from TEXT,
  archived_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('gasto', 'receita')),
  color TEXT NOT NULL,
  archived_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (kind, name)
) STRICT;

CREATE TABLE holidays (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  calendar TEXT NOT NULL CHECK (calendar IN ('bancos', 'trabalho', 'ambos')),
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (date, calendar)
) STRICT;

CREATE TABLE recurrences (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('gasto', 'receita', 'transferencia')),
  description TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  account_id INTEGER NOT NULL REFERENCES accounts(id),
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
  CHECK ((kind = 'transferencia') = (to_account_id IS NOT NULL))
) STRICT;

CREATE TABLE transactions (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('gasto', 'receita', 'transferencia', 'ajuste')),
  status TEXT NOT NULL CHECK (status IN ('previsto', 'confirmado', 'pulado')),
  date TEXT NOT NULL,
  -- Só o ajuste pode ser negativo; nos outros, o tipo define o sinal.
  amount INTEGER NOT NULL CHECK (amount > 0 OR (kind = 'ajuste' AND amount <> 0)),
  account_id INTEGER NOT NULL REFERENCES accounts(id),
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
  CHECK ((kind = 'transferencia') = (to_account_id IS NOT NULL))
) STRICT;
-- A mesma ocorrência não entra duas vezes; excluída, volta a ficar pendente.
CREATE UNIQUE INDEX transactions_period ON transactions(recurrence_id, period) WHERE deleted_at IS NULL;
CREATE INDEX transactions_date ON transactions(date);
CREATE INDEX transactions_account ON transactions(account_id);
CREATE INDEX transactions_to_account ON transactions(to_account_id);
CREATE INDEX transactions_name ON transactions(name_key);

CREATE TABLE balance_checks (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  informed INTEGER NOT NULL,
  difference INTEGER NOT NULL,
  resolution TEXT NOT NULL CHECK (resolution IN ('nenhuma', 'ajuste', 'rendimento', 'imposto')),
  transaction_id INTEGER REFERENCES transactions(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX balance_checks_account ON balance_checks(account_id, date);

INSERT INTO categories (name, kind, color) VALUES
  ('Mercado', 'gasto', '#2f8f5b'), ('Restaurante', 'gasto', '#d9822b'), ('Combustível', 'gasto', '#8a6d3b'), ('Transporte', 'gasto', '#4a7fb5'),
  ('Casa', 'gasto', '#a65e3a'), ('Contas da casa', 'gasto', '#5b6fae'), ('Saúde', 'gasto', '#c2476b'), ('Escola', 'gasto', '#7a5bb0'),
  ('Crianças', 'gasto', '#e0a100'), ('Roupas', 'gasto', '#b0568f'), ('Lazer', 'gasto', '#1f9aa8'), ('Assinaturas', 'gasto', '#6b7a3a'),
  ('Impostos e tarifas', 'gasto', '#8c4a4a'), ('Outros', 'gasto', '#7b8580'),
  ('Salário', 'receita', '#2f8f5b'), ('Benefício', 'receita', '#d9822b'), ('Rendimento', 'receita', '#4a7fb5'), ('Reembolso', 'receita', '#7a5bb0'), ('Outras receitas', 'receita', '#7b8580');

-- Anos em que a lista do trabalho foi declarada completa; nos outros, a data é provável.
CREATE TABLE work_calendars (
  year INTEGER PRIMARY KEY,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO work_calendars (year) VALUES (2027);

-- Lista fictícia do trabalho para 2027, só como exemplo. Os feriados nacionais são calculados.
INSERT INTO holidays (date, name, calendar) VALUES
  ('2027-02-10', 'Quarta-feira de Cinzas', 'trabalho'),
  ('2027-12-27', 'Recesso', 'trabalho'),
  ('2027-12-28', 'Recesso', 'trabalho'),
  ('2027-12-29', 'Recesso', 'trabalho'),
  ('2027-12-30', 'Recesso', 'trabalho'),
  ('2027-12-31', 'Recesso', 'trabalho');
