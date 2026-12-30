import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { getPlatformProxy } from 'wrangler'
import { LIMPEZA } from '../src/domain/limpeza.ts'

let db: D1Database, fechar: () => Promise<void>
const rodar = (sql: string[]) => db.batch(sql.map(x => db.prepare(x)))
const migrar = (n: string) => rodar(readFileSync(`migrations/${n}.sql`, 'utf8').replace(/^\s*--.*$/gm, '').split(/;\s*\n/).filter(x => x.trim()))
const tudo = async (t: string) => (await db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()).results
before(async () => { const p = await getPlatformProxy<Env>({ persist: false, remoteBindings: false }); db = p.env.DB; fechar = p.dispose })
after(() => fechar())

test('A migração dos cartões preserva os dados da etapa 2; PU-02: a limpeza mantém os acessos', async () => {
  await migrar('0001_acesso'); await migrar('0002_dia_a_dia')
  await rodar([
    "INSERT INTO users (id, name, login, created_at, password_hash) VALUES (1, 'Ana', 'ana', 0, 'h')", "INSERT INTO sessions VALUES ('s', 1, 'full', 'x', 0, 0, 0)",
    "INSERT INTO accounts (id, client_id, name, kind, opening_balance, opening_date, is_free, created_by, created_at) VALUES (1, 'a', 'BB', 'corrente', 100, '2027-01-01', 1, 1, 0), (2, 'b', 'Cofre', 'caixinha', 0, '2027-01-01', 0, 1, 0)", 'UPDATE accounts SET parent_id = 1 WHERE id = 2',
    ...[1, 2].map(i => `INSERT INTO recurrences (id, client_id, kind, description, amount, account_id, user_id, rule, n, weekday, month, offset_days, offset_unit, non_business, calendar, start_date, previous_id, created_by, created_at) VALUES (${i}, 'r${i}', 'gasto', 'Luz', 5, 1, 1, 'dia_mes', 1, 1, 1, 0, 'uteis', 'manter', 'bancos', '2027-01-01', ${i === 2 ? 1 : 'NULL'}, 1, 0)`),
    "INSERT INTO transactions (id, client_id, kind, status, date, amount, account_id, to_account_id, user_id, description, name_key, recurrence_id, period, created_by, created_at) VALUES (7, 't', 'gasto', 'confirmado', '2027-01-02', 5, 1, NULL, 1, 'x', 'x', 2, '2027-01', 1, 0), (8, 'u', 'transferencia', 'confirmado', '2027-01-02', 5, 1, 2, 1, '', '', NULL, NULL, 1, 0)",
    "INSERT INTO balance_checks (account_id, date, informed, difference, resolution, transaction_id, created_by, created_at) VALUES (1, '2027-01-02', 1, 1, 'ajuste', 7, 1, 0)",
  ])
  const antes = [await tudo('recurrences'), await tudo('transactions'), await tudo('balance_checks')]
  await migrar('0003_cartoes'); await migrar('0004_previsao'); await migrar('0005_ia'); await migrar('0006_importacao')
  const depois = [await tudo('recurrences'), await tudo('transactions'), await tudo('balance_checks')]
  antes.forEach((l, i) => l.forEach((x, j) => { for (const [k, v] of Object.entries(x)) assert.deepEqual(depois[i][j][k], v, k) }))
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, [])
  await assert.rejects(rodar(["INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, recurrence_id, period, created_by, created_at) VALUES ('v', 'gasto', 'confirmado', '2027-01-02', 5, 1, 1, '', '', 2, '2027-01', 1, 0)"]), /UNIQUE/)
  await rodar([
    "INSERT INTO cards (id, client_id, name, credit_limit, closing_day, due_day, account_id, created_by, created_at) VALUES (1, 'c', 'Nu', 0, 1, 2, 1, 1, 0)", "INSERT INTO invoices (id, card_id, month, closing_date, due_date) VALUES (1, 1, '2027-01', '2027-01-01', '2027-01-02')",
    "INSERT INTO transactions (client_id, kind, status, date, amount, invoice_id, user_id, description, name_key, created_by, created_at) VALUES ('w', 'gasto', 'confirmado', '2027-01-01', 5, 1, 1, '', '', 1, 0)", 'UPDATE invoices SET checked_at = 1',
  ])
  await rodar(["INSERT INTO ai_answers VALUES ('padaria sol', 1, 0.9, 'x', 0)", "INSERT INTO ai_usage VALUES ('2027-01-01', 1, 1)", "INSERT INTO settings VALUES ('ia', '1', 1, 0)"])
  await rodar(LIMPEZA)
  for (const t of ['accounts', 'cards', 'invoices', 'transactions', 'recurrences', 'balance_checks', 'ai_answers', 'ai_usage', 'settings']) assert.deepEqual(await tudo(t), [], t)
  assert.equal((await db.prepare("SELECT password_hash h FROM users JOIN sessions ON user_id = users.id").first<{ h: string }>())!.h, 'h')
  assert.ok((await tudo('categories')).length > 15 && (await tudo('holidays')).length > 5)
})
