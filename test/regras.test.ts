import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { categoriaPeloHistorico, limparNome } from '../src/domain/categorize.ts'
import { Calendarios, feriadosDoAno, hoje, ocorrencias, type Feriado, type Regra } from '../src/domain/dates.ts'
import { centavos, reais } from '../src/domain/dinheiro.ts'

// A própria lista gravada pela migração.
const lista = [...readFileSync('migrations/0002_dia_a_dia.sql', 'utf8').matchAll(/\('(\d{4}-\d\d-\d\d)', '[^']+', '(trabalho)'\)/g)].map(m => ({ date: m[1], calendar: m[2] }) as Feriado)
const cal = new Calendarios(lista, [2027])
const regra = (r: Partial<Regra>): Regra => ({ rule: 'dia_mes', n: 1, weekday: 0, month: 1, offset_days: 0, offset_unit: 'uteis', non_business: 'manter', calendar: 'bancos', start_date: '2027-01-01', end_date: null, ...r })
const datas = (r: Partial<Regra>, ate = '2027-12-31', c = cal) => ocorrencias(regra(r), c, ate).map(o => o.data)
const em = (mes: string, r: Partial<Regra>) => datas(r).filter(d => d.startsWith(mes))
const salario = { rule: 'util_fim', n: 1, calendar: 'trabalho' } as const

test('Feriados móveis de 2027 e 2028', () => {
  assert.deepEqual(feriadosDoAno(2027).filter(f => /Carnaval|Santa|Corpus/.test(f[1])).map(f => f[0]), ['2027-02-08', '2027-02-09', '2027-03-26', '2027-05-27'])
  assert.deepEqual(feriadosDoAno(2028).filter(f => /Carnaval|Santa|Corpus/.test(f[1])).map(f => f[0]), ['2028-02-28', '2028-02-29', '2028-04-14', '2028-06-15'])
})
test('RE-01: salário no último dia útil do trabalho', () => assert.deepEqual(datas(salario),
  ['2027-01-29', '2027-02-26', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30', '2027-07-30', '2027-08-31', '2027-09-30', '2027-10-29', '2027-11-30', '2027-12-24']))
test('RE-02: auxílio 3 dias úteis antes', () => assert.deepEqual(datas({ ...salario, offset_days: -3 }),
  ['2027-01-26', '2027-02-23', '2027-03-25', '2027-04-27', '2027-05-25', '2027-06-25', '2027-07-27', '2027-08-26', '2027-09-27', '2027-10-26', '2027-11-25', '2027-12-21']))
test('RE-03: terceira segunda-feira', () => assert.deepEqual(em('2027-02', { rule: 'semana_mes', n: 3, weekday: 1 }), ['2027-02-15']))
test('RE-04: 6º dia útil em cada calendário', () => {
  assert.deepEqual(em('2027-02', { rule: 'dia_util', n: 6 }), ['2027-02-10'])
  assert.deepEqual(em('2027-02', { rule: 'dia_util', n: 6, calendar: 'trabalho' }), ['2027-02-11'])
})
test('RE-05: dia 31 em fevereiro', () => {
  const o = (non_business: Regra['non_business']) => ocorrencias(regra({ n: 31, non_business }), cal, '2027-12-31').find(x => x.periodo === '2027-02')!.data
  assert.deepEqual([o('manter'), o('adiar'), o('antecipar')], ['2027-02-28', '2027-03-01', '2027-02-26'])
})
test('RE-06: dia 10 em um domingo, com adiar', () => assert.deepEqual(em('2027-01', { n: 10, non_business: 'adiar' }), ['2027-01-11']))
test('RE-07: última sexta-feira', () => assert.deepEqual(em('2027-05', { rule: 'semana_mes', n: 5, weekday: 5 }), ['2027-05-28']))
test('RE-14: feriado só do trabalho não muda uma conta', () => assert.deepEqual(em('2027-02', { n: 10, non_business: 'adiar' }), ['2027-02-10']))
test('RE-15: sem a lista do ano, a data é provável', () => {
  const jan = ocorrencias(regra(salario), cal, '2028-01-31').at(-1)
  assert.deepEqual(jan, { periodo: '2028-01', data: '2028-01-31', provavel: true })
  assert.equal(ocorrencias(regra(salario), new Calendarios([], []), '2027-12-31').at(-1)!.data, '2027-12-30') // 31/12 nunca
})
test('Semanal, anual, início e fim', () => {
  assert.deepEqual(datas({ rule: 'semanal', weekday: 3, start_date: '2027-01-07' }, '2027-01-31'), ['2027-01-13', '2027-01-20', '2027-01-27'])
  assert.deepEqual(datas({ rule: 'anual', n: 29, month: 2 }, '2028-12-31'), ['2027-02-28', '2028-02-29'])
  assert.deepEqual(datas({ n: 5, start_date: '2027-01-10', end_date: '2027-03-04' }), ['2027-02-05'])
  assert.deepEqual(datas({ n: 2, offset_days: -3, offset_unit: 'corridos', start_date: '2027-02-10' }, '2027-02-28'), ['2027-02-27']) // vem do período de março
})
test('LA-02: o dia vira à meia-noite do fuso do app', () => {
  assert.equal(hoje(Date.parse('2027-01-08T03:30:00Z')), '2027-01-07')
  assert.equal(hoje(Date.parse('2027-01-08T04:00:00Z')), '2027-01-08')
})
test('Dinheiro em centavos', () => {
  for (const [t, v] of [['R$ 1.234,56', 123456], ['1234,5', 123450], ['1234.56', 123456], ['1.234', 123400], ['0,01', 1], ['45', 4500]] as const) assert.equal(centavos(t), v, t)
  for (const t of ['', 'abc', '-5', '1,234', '1.23,4', '10000000,00', '1e3']) assert.equal(centavos(t), undefined, t)
  assert.equal(centavos('-19,75', true), -1975)
  assert.equal(reais(-123456), '−\u00a0R$\u00a01.234,56')
})
test('CA-01 a CA-03: categoria pelo histórico', () => {
  const h = [['Mercatu 0123', 1], ['Posto Avenida', 2], ['Loja Central', 3], ['Farmácia Central', 4]].map(([n, category_id]) => ({ name_key: limparNome(n as string), category_id: category_id as number }))
  const c = (n: string) => categoriaPeloHistorico(limparNome(n), h)
  assert.deepEqual([c('MERCATU 0456'), c('Posto Avenida Centro'), c('Central'), c('Padaria'), c('123')], [1, 2, null, null, null])
})
test('Pix, TED e transferência: só o nome igual aproveita a categoria', () => {
  const h = [['Pix Maria Silva', 1], ['TED João Souza', 2], ['Transferência Carla Lima', 3], ['Maria Modas', 4], ['Teddy Brinquedos', 5]].map(([n, category_id]) => ({ name_key: limparNome(n as string), category_id: category_id as number }))
  const c = (n: string) => categoriaPeloHistorico(limparNome(n), h)
  assert.deepEqual(['PIX MARIA SILVA', 'Pix0312 Maria Silva', 'TED 99 Joao Souza'].map(c), [1, 1, 2])
  assert.deepEqual(['Pix João', 'Pix João Silva', 'Pix Maria', 'PIX77 Ana Silva', 'TED Maria Souza', 'Transf. Carla Lima', 'Pix Modas'].map(c), Array(7).fill(null))
  // Lojas seguem como antes, e não herdam nada de um Pix.
  assert.deepEqual([c('Maria Modas Centro'), c('Teddy Brinquedos Shopping'), c('Silva'), c('Souza')], [4, 5, null, null])
})
