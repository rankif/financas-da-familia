-- Categorias com IA. Só acrescenta; nenhuma tabela é refeita.
-- Preenchida enquanto a categoria for uma sugestão que ninguém confirmou.
ALTER TABLE transactions ADD COLUMN ai_probability REAL CHECK (ai_probability BETWEEN 0 AND 1);
ALTER TABLE categories ADD COLUMN hint TEXT NOT NULL DEFAULT '';
CREATE INDEX transactions_ai ON transactions(ai_probability) WHERE ai_probability IS NOT NULL;

-- O mesmo nome não é enviado duas vezes. `catalog` identifica a lista de categorias usada na resposta.
CREATE TABLE ai_answers (
  name TEXT PRIMARY KEY,
  category_id INTEGER REFERENCES categories(id),
  probability REAL NOT NULL,
  catalog TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE ai_usage (
  day TEXT PRIMARY KEY,
  names INTEGER NOT NULL,
  tokens INTEGER NOT NULL
) STRICT;

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL
) STRICT;

UPDATE categories SET hint = 'supermercado, atacado, padaria, açougue, hortifruti' WHERE name = 'Mercado' AND kind = 'gasto';
UPDATE categories SET hint = 'restaurante, lanchonete, bar, café, pizzaria, entrega de comida' WHERE name = 'Restaurante' AND kind = 'gasto';
UPDATE categories SET hint = 'posto de gasolina, etanol, diesel' WHERE name = 'Combustível' AND kind = 'gasto';
UPDATE categories SET hint = 'aplicativo de corrida, táxi, ônibus, passagem, estacionamento, pedágio, oficina' WHERE name = 'Transporte' AND kind = 'gasto';
UPDATE categories SET hint = 'aluguel, condomínio, móveis, material de construção, reforma, utilidades' WHERE name = 'Casa' AND kind = 'gasto';
UPDATE categories SET hint = 'luz, água, gás, internet, telefone' WHERE name = 'Contas da casa' AND kind = 'gasto';
UPDATE categories SET hint = 'farmácia, médico, dentista, exame, hospital, plano de saúde' WHERE name = 'Saúde' AND kind = 'gasto';
UPDATE categories SET hint = 'escola, curso, livraria, material escolar' WHERE name = 'Escola' AND kind = 'gasto';
UPDATE categories SET hint = 'brinquedo, fralda, festa infantil' WHERE name = 'Crianças' AND kind = 'gasto';
UPDATE categories SET hint = 'roupa, calçado, acessório' WHERE name = 'Roupas' AND kind = 'gasto';
UPDATE categories SET hint = 'cinema, parque, viagem, hotel, esporte, jogo' WHERE name = 'Lazer' AND kind = 'gasto';
UPDATE categories SET hint = 'streaming, aplicativo, assinatura mensal, academia' WHERE name = 'Assinaturas' AND kind = 'gasto';
UPDATE categories SET hint = 'tarifa de banco, juros, IOF, anuidade, imposto, multa' WHERE name = 'Impostos e tarifas' AND kind = 'gasto';
