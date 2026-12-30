import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calcularFaturas, datasDaFatura, debitaEm, dividir, mesDaCompra, mesmoDia, ratear, valorDaCarteira, type Entrada } from '../src/domain/cards.ts'
import { Calendarios } from '../src/domain/dates.ts'

const BB = { closing_day: 3, due_day: 10 }, NU = { closing_day: 25, due_day: 1 }
const cal = new Calendarios([], [])
test('CT-01 a CT-03: fatura certa e dia do débito', () => {
  assert.deepEqual(datasDaFatura(BB, '2027-01'), { closing_date: '2027-01-03', due_date: '2027-01-10' })
  assert.deepEqual(datasDaFatura(NU, '2027-02'), { closing_date: '2027-01-25', due_date: '2027-02-01' })
  assert.deepEqual([mesDaCompra(BB, '2027-01-02'), mesDaCompra(BB, '2027-01-03')], ['2027-01', '2027-02'])
  assert.deepEqual([mesDaCompra(NU, '2027-01-24'), mesDaCompra(NU, '2027-01-25')], ['2027-02', '2027-03'])
  assert.equal(debitaEm('2027-01-10', d => cal.util(d, 'bancos')), '2027-01-11')
  assert.deepEqual(datasDaFatura({ closing_day: 31, due_day: 10 }, '2027-03'), { closing_date: '2027-02-28', due_date: '2027-03-10' })
  assert.equal(mesDaCompra(BB, '2026-12-31'), '2027-01')
})
test('CT-04: fechamento corrigido', () => assert.equal(mesDaCompra(BB, '2027-01-04', new Map([['2027-01', '2027-01-05']])), '2027-01'))
test('PA-01 e PA-03: parcelas e mês curto', () => {
  assert.deepEqual(dividir(10000, 3), [3333, 3333, 3334])
  assert.equal(mesmoDia('2027-01-31', 1), '2027-02-28')
  assert.equal(mesmoDia('2026-12-20', 9), '2027-09-20')
})
test('Rateio soma exato, inclusive com estorno', () => {
  assert.deepEqual(ratear(5001, [3333, 3333, 3334]).reduce((a, b) => a + b), 5001)
  for (const [v, p] of [[1, [1, 1, 1]], [777, [500, -80, 333]], [100, [0, 0, 5]]] as [number, number[]][]) assert.equal(ratear(v, p).reduce((a, b) => a + b, 0), v)
})
const f = (month: string, itens: [number, number][], pagamentos: [string, number][] = []): Entrada => ({ month, closing_date: datasDaFatura(BB, month).closing_date, debita: datasDaFatura(BB, month).due_date, itens: itens.map(([chave, valor]) => ({ chave, valor })), pagamentos: pagamentos.map(([data, valor]) => ({ data, valor })) })
const calc = (e: Entrada[], hoje: string) => calcularFaturas(e, hoje)
test('PG-03: o que faltou passa para a próxima, sem virar gasto', () => {
  const e = [f('2027-01', [[1, 234000]], [['2027-01-11', 200000]]), f('2027-02', [[2, 10000]])]
  assert.deepEqual(calc(e, '2027-01-10').faturas.map(x => [x.falta, x.situacao]), [[34000, 'paga em parte'], [10000, 'aberta']])
  assert.deepEqual(calc(e, '2027-01-12').faturas.map(x => [x.anterior, x.total, x.falta]), [[0, 234000, 0], [34000, 44000, 44000]])
  e[1].pagamentos.push({ data: '2027-02-10', valor: 40000 })
  // Quita primeiro o saldo anterior (categoria 1), depois as compras.
  assert.deepEqual(calc(e, '2027-02-10').pagos.slice(1), [{ data: '2027-02-10', chave: 1, valor: 34000 }, { data: '2027-02-10', chave: 2, valor: 6000 }])
})
test('PG-04: pago a mais vira crédito', () => {
  const r = calc([f('2027-01', [[1, 234000]], [['2027-01-11', 240000]]), f('2027-02', [[1, 10000]], [['2027-02-10', 4000]])], '2027-01-12')
  assert.deepEqual(r.faturas.map(x => [x.situacao, x.anterior, x.total, x.falta]), [['paga', 0, 234000, 0], ['paga', -6000, 4000, 0]])
  assert.deepEqual(r.pagos, [{ data: '2027-01-11', chave: 1, valor: 234000 }, { data: '2027-01-11', chave: 'a_mais', valor: 6000 }, { data: '2027-02-10', chave: 1, valor: 4000 }])
})
test('Fatura sem pagamento continua esperando, e não passa adiante', () => {
  const r = calc([f('2027-01', [[1, 100]]), f('2027-02', [[1, 50]])], '2027-02-20').faturas
  assert.deepEqual(r.map(x => [x.falta, x.anterior, x.situacao]), [[100, 0, 'fechada'], [50, 0, 'fechada']])
})
test('GP-02 e GP-03: pagamento em partes, na proporção', () => {
  const e = [f('2027-01', [[1, 60000], [2, 40000]], [['2027-01-10', 50000], ['2027-02-05', 50000]])]
  assert.deepEqual(calc(e, '2027-02-06').pagos.map(p => [p.data, p.chave, p.valor]), [['2027-01-10', 1, 30000], ['2027-01-10', 2, 20000], ['2027-02-05', 1, 30000], ['2027-02-05', 2, 20000]])
  const t = calc([f('2027-01', [[1, 3333], [2, 3333], [3, 3334]], [['2027-01-10', 5001], ['2027-01-11', 4999]])], '2027-01-12').pagos
  const total = (ds: string[]) => t.filter(p => ds.includes(p.data)).reduce((a, p) => a + p.valor, 0)
  assert.deepEqual([total(['2027-01-10']), total(['2027-01-11'])], [5001, 4999])
  assert.deepEqual([1, 2, 3].map(k => t.filter(p => p.chave === k).reduce((a, p) => a + p.valor, 0)), [3333, 3333, 3334])
})
test('Crédito, parte paga e sobra: nada se perde em sequências aleatórias', () => {
  let s = 7
  const r = (n: number) => (s = (s * 48271) % 2147483647) % n
  for (let caso = 0; caso < 400; caso++) {
    const e = Array.from({ length: 4 }, (_, i) => f(`2027-0${i + 1}`, Array.from({ length: 1 + r(4) }, () => [1 + r(3), 1 + r(9000)]), Array.from({ length: r(3) }, () => [`2027-0${i + 1}-${10 + r(15)}`, 1 + r(9000)])))
    const { faturas, pagos } = calc(e, '2027-04-30'), compras = faturas.reduce((a, x) => a + x.compras, 0), pago = faturas.reduce((a, x) => a + x.pago, 0)
    assert.equal(pagos.reduce((a, p) => a + p.valor, 0), pago)
    const u = faturas.at(-1)!, aberto = faturas.reduce((a, x) => a + x.falta, 0) + (u.passou ? u.total - u.pago : 0) - Math.max(u.pago - u.total, 0)
    assert.equal(compras - pago, aberto)
  }
})
test('AP-06: valores da Carteira', () => {
  const c = (t: string) => valorDaCarteira(t)
  assert.deepEqual(['R$ 1.234,56', 'R$1,234.56', '18,50', 'R$\u00a018,50', 'BRL 7', '1.234', '18.5'].map(c), [123456, 123456, 1850, 1850, 700, 123400, 1850])
  for (const t of ['', 'US$ 10.00', '€5', '-5,00', '−5', '0,00', '1.2.3', '1,234,56', 'abc', '99999999999']) assert.equal(c(t), undefined, t)
})
