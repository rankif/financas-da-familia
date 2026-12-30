import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import * as k from '../src/cartoes.ts'
import * as d from '../src/dados.ts'
import { categoria, dizer, env, novaConta, pessoa } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
const saldo = async (id: number) => (await d.conta(env, id))!.balance
export async function novoCartao(p: P, conta: number, x: Record<string, string> = {}) {
  const r = await p.post('/cartoes', { nome: 'BB', fechamento: '3', vencimento: '10', limite: '8000', conta: String(conta), ...x })
  assert.match(r.para ?? r.texto, /^\/cartoes\/\d+\?feito/)
  return +/\d+/.exec(r.para!)![0]
}
async function preparar(data = '2026-12-01') {
  await dizer(data)
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), bb = await novaConta(ana, 'Conta BB', '5000'), nu = await novaConta(ana, 'Conta Nu', '5000')
  return { ana, bruno, bb, nu, card: await novoCartao(ana, bb) }
}
async function comprar(p: P, card: number, data: string, valor: string, x: Record<string, string> = {}) {
  const r = await p.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', conta: `k${card}`, pessoa: String(p.id), data, valor, ...x })
  assert.equal(r.status, 303, r.texto)
  return (await d.lancamento(env, +/salvo=(\d+)/.exec(r.para!)![1]))!
}
const fat = async (card: number, mes: string) => (await k.fatura(env, card, mes))!.f
const url = (card: number, mes: string) => `/faturas/${card}/${mes}`
const pagar = (p: P, card: number, mes: string, valor: string, conta: number, data: string, x: Record<string, string> = {}) => p.post(`${url(card, mes)}/pagar`, { valor, conta: String(conta), data, ...x })
const itens = async (card: number, mes: string) => (await k.itensDaFatura(env, (await fat(card, mes)).id)).filter(i => i.kind !== 'pagamento')
const doMes = async (mes: string, visao: d.Visao = 'compra') => Object.fromEntries((await d.gastosDoMes(env, mes, visao)).itens.filter(i => i.atual).map(i => [i.name ?? 'sem', i.atual]))
/** Conferência: marca os itens dados (ou todos) e aplica a ação. */
const conferir = async (p: P, card: number, mes: string, total: string, acao: string, x: Record<string, string> = {}) => { const c = new URLSearchParams({ total, acao, versao: String((await fat(card, mes)).version), ...x }); for (const i of await itens(card, mes)) if (x.so === undefined || x.so.split(',').includes(String(i.id))) c.append('item', String(i.id)); return p.post(`${url(card, mes)}/conferir`, c as unknown as Record<string, string>) }

test('CT-01 a CT-03: compra na fatura certa, sem mexer na conta', async () => {
  const { ana, card, bb } = await preparar()
  await dizer('2027-01-20')
  assert.equal((await comprar(ana, card, '2027-01-02', '10')).fatura, '2027-01')
  assert.equal((await comprar(ana, card, '2027-01-03', '10')).fatura, '2027-02')
  assert.equal(await saldo(bb), 500000)
  assert.equal((await fat(card, '2027-01')).debita, '2027-01-11')
})
test('CT-04: corrigir o fechamento realoca, menos o que foi movido à mão ou conferido', async () => {
  const { ana, card, bb } = await preparar()
  await dizer('2027-01-20')
  const x = await comprar(ana, card, '2027-01-04', '10', { descricao: 'volta' }), y = await comprar(ana, card, '2027-01-04', '20'), z = await comprar(ana, card, '2027-01-04', '90', { parcelas: '3' })
  await ana.post(`/lancamentos/${y.id}/mover`, { sentido: '1', de: '2027-02' })
  await ana.post(`/lancamentos/${y.id}/mover`, { sentido: '1', de: '2027-02' }) // toque repetido
  const datas = async (fechamento: string) => ana.post(`${url(card, '2027-01')}/datas`, { fechamento, vencimento: '2027-01-10', conta: String(bb), versao: String((await fat(card, '2027-01')).version) })
  assert.match((await datas('2027-01-05')).para!, /feito=datas/)
  const onde = async (id: number) => (await d.lancamento(env, id))!.fatura
  assert.deepEqual([await onde(x.id), await onde(y.id)], ['2027-01', '2027-03'])
  assert.deepEqual((await k.compra(env, z.purchase_id!))!.itens.map(i => i.fatura), ['2027-01', '2027-02', '2027-03'])
  await conferir(ana, card, '2027-01', '40', 'concluir')
  assert.equal((await datas('2027-01-02')).status, 422)
  assert.equal((await comprar(ana, card, '2027-01-02', '5')).fatura, '2027-02') // conferida não recebe mais nada
})
test('CT-05 e CT-06: subtotal por pessoa; não arquiva com parcela futura', async () => {
  const { ana, bruno, card, bb } = await preparar()
  await comprar(ana, card, '2026-12-01', '100'); await comprar(bruno, card, '2026-12-01', '30', { parcelas: '3' })
  assert.match((await ana.get(url(card, '2026-12'))).texto, /Ana<\/span><strong class="medio">R\$\s100,00.*Bruno<\/span><strong class="medio">R\$\s10,00/s)
  assert.match((await ana.post(`/cartoes/${card}/arquivar`)).texto, /fatura a pagar ou parcela futura/)
  assert.match((await ana.post(`/contas/${bb}/arquivar`)).texto, /saldo zero/)
})
test('PA-01, PA-02, PA-03 e PA-05: parcelas, meses e categoria', async () => {
  const { ana, card } = await preparar(), casa = await categoria('Casa'), lazer = await categoria('Lazer')
  await dizer('2027-01-31')
  const tres = await comprar(ana, card, '2027-01-31', '100', { parcelas: '3' })
  const c = (await k.compra(env, tres.purchase_id!))!
  assert.deepEqual(c.itens.map(i => [i.amount, i.date, i.fatura]), [[3333, '2027-01-31', '2027-02'], [3333, '2027-02-28', '2027-03'], [3334, '2027-03-31', '2027-04']])
  const g = await comprar(ana, card, '2026-12-20', '3000', { parcelas: '10', descricao: 'Geladeira', categoria_gasto: casa })
  await dizer('2027-10-31')
  for (const m of ['2026-12', '2027-01', '2027-09']) assert.equal((await doMes(m)).Casa, 30000, m)
  assert.equal((await doMes('2027-10')).Casa, undefined)
  const p = (await k.compra(env, g.purchase_id!))!.p
  await ana.post(`/compras/${p.id}`, { versao: String(p.version), descricao: 'Geladeira', valor: '3000', parcelas: '10', categoria_gasto: lazer, pessoa: String(ana.id) })
  assert.deepEqual(new Set((await k.compra(env, p.id))!.itens.map(i => i.categoria)), new Set(['Lazer']))
})
test('PA-04: compra em andamento cria só o que falta', async () => {
  const { ana, card } = await preparar('2027-01-05'), client_id = randomUUID()
  const x = { client_id, conta: `k${card}`, descricao: 'Sofá', valor: '250', atual: '4', parcelas: '10', fatura: '2027-02', pessoa: String(ana.id) }
  const [r] = await Promise.all([ana.post('/compras', x), ana.post('/compras', x)]), c = (await k.compra(env, +/\d+/.exec(r.para!)![0]))!
  assert.deepEqual([c.itens.length, c.itens[0].installment, c.itens.at(-1)!.installment, c.itens.reduce((t, i) => t + i.amount, 0)], [7, 4, 10, 175000])
  assert.deepEqual([c.itens[0].fatura, c.itens[0].date, c.itens.at(-1)!.fatura], ['2027-02', '2027-01-05', '2027-08'])
  assert.equal((await env.DB.prepare('SELECT count(*) n FROM purchases').first<{ n: number }>())!.n, 1)
  assert.equal((await ana.post('/compras', { ...x, client_id: '', atual: '11' })).status, 422)
})
test('PA-06 e PA-07: trocar parcelas, proteger o que foi conferido, excluir e recuperar', async () => {
  const { ana, bruno, card } = await preparar('2027-01-04'), l = await comprar(ana, card, '2027-01-04', '1000', { parcelas: '10' }), id = l.purchase_id!
  const editar = (p: P, versao: number, parcelas: string, valor = '1000') => p.post(`/compras/${id}`, { versao: String(versao), descricao: 'x', valor, parcelas, pessoa: String(ana.id) })
  assert.equal((await editar(ana, 1, '4')).status, 303)
  assert.deepEqual((await k.compra(env, id))!.itens.map(i => i.amount), [25000, 25000, 25000, 25000])
  assert.equal((await editar(bruno, 1, '2')).status, 409)
  assert.equal((await k.compra(env, id))!.itens.length, 4)
  await ana.post(`/compras/${id}/excluir`)
  assert.equal((await fat(card, '2027-02')).total, 0)
  await ana.post(`/compras/${id}/recuperar`)
  assert.deepEqual((await k.compra(env, id))!.itens.map(i => [i.fatura, i.deleted_at]), [['2027-02', null], ['2027-03', null], ['2027-04', null], ['2027-05', null]])
  await dizer('2027-02-04')
  assert.match((await conferir(ana, card, '2027-02', '250', 'concluir')).para!, /conferida/)
  assert.match((await editar(ana, 2, '5')).texto, /já conferida ou paga/)
  assert.equal((await ana.post(`/compras/${id}/excluir`)).status, 404)
  assert.equal((await ana.post(`/lancamentos/${(await itens(card, '2027-02'))[0].id}/excluir`)).status, 404)
})
test('À vista vira parcelada', async () => {
  const { ana, card } = await preparar('2027-01-04'), l = await comprar(ana, card, '2027-01-04', '100')
  const r = await ana.post(`/lancamentos/${l.id}/parcelar`, { versao: '1', parcelas: '3' })
  assert.deepEqual((await k.compra(env, +/\d+/.exec(r.para!)![0]))!.itens.map(i => [i.amount, i.fatura]), [[3333, '2027-02'], [3333, '2027-03'], [3334, '2027-04']])
  assert.equal((await d.listar(env, {})).length, 3)
})
test('PG-01, PG-02 e PG-06: pagar por qualquer conta, dividir e desfazer', async () => {
  const { ana, card, bb, nu } = await preparar()
  await dizer('2027-01-11')
  await comprar(ana, card, '2026-12-20', '2340')
  const antes = (await d.gastosDoMes(env, '2027-01')).total
  assert.match((await ana.get('/resolver')).texto, /Pagar fatura.*2\.340,00/s)
  const f = await fat(card, '2027-01'), r = await pagar(ana, card, '2027-01', '1340', nu, '2027-01-11')
  assert.equal((await fat(card, '2027-01')).situacao, 'paga em parte')
  await pagar(ana, card, '2027-01', String((f.total - 134000) / 100).replace('.', ','), bb, '2027-01-11')
  assert.deepEqual([(await fat(card, '2027-01')).situacao, await saldo(nu), await saldo(bb)], ['paga', 500000 - 134000, 500000 - (f.total - 134000)])
  assert.equal((await d.gastosDoMes(env, '2027-01')).total, antes)
  await ana.post(`/lancamentos/${/salvo=(\d+)/.exec(r.para!)![1]}/excluir`)
  assert.deepEqual([await saldo(nu), (await fat(card, '2027-01')).falta], [500000, 134000])
  await dizer('2027-01-12') // passou do dia do débito: o resto vai para a próxima, e é pago nela
  assert.deepEqual([(await fat(card, '2027-01')).falta, (await fat(card, '2027-02')).falta], [0, 134000])
})
test('PG-03 e PG-04: o que faltou e o que sobrou passam para a próxima', async () => {
  const { ana, card, bb } = await preparar(), outro = await novoCartao(ana, bb, { nome: 'Outro' })
  await dizer('2027-01-12')
  for (const c of [card, outro]) await comprar(ana, c, '2026-12-20', '2340')
  await pagar(ana, card, '2027-01', '2000', bb, '2027-01-11'); await pagar(ana, outro, '2027-01', '2400', bb, '2027-01-11')
  assert.deepEqual([(await fat(card, '2027-02')).anterior, (await fat(outro, '2027-02')).anterior], [34000, -6000])
  assert.deepEqual(await doMes('2027-01'), {})
  assert.match((await ana.get(url(card, '2027-02'))).texto, /Saldo da fatura anterior/)
})
test('PG-05: toque repetido e pagamento ao mesmo tempo', async () => {
  const { ana, bruno, card, bb } = await preparar()
  await dizer('2027-01-11'); await comprar(ana, card, '2026-12-20', '100')
  const client_id = randomUUID()
  await Promise.all([pagar(ana, card, '2027-01', '60', bb, '2027-01-11', { client_id, pago: '0' }), pagar(ana, card, '2027-01', '60', bb, '2027-01-11', { client_id, pago: '0' })])
  assert.equal((await fat(card, '2027-01')).pago, 6000)
  const r = await Promise.all([ana, bruno].map(p => pagar(p, card, '2027-01', '40', bb, '2027-01-11', { pago: '6000' })))
  assert.deepEqual(r.map(x => x.status).sort(), [303, 409])
  assert.equal((await fat(card, '2027-01')).pago, 10000)
  assert.equal((await pagar(ana, card, '2027-01', '1', bb, '2027-01-11')).status, 409)
})
test('GP-01, GP-04, GP-05 e GP-06: por compra e por pagamento', async () => {
  const { ana, card, bb } = await preparar(), mercado = await categoria('Mercado')
  await dizer('2027-01-10')
  await comprar(ana, card, '2026-12-20', '580', { categoria_gasto: mercado })
  await comprar(ana, card, '2026-12-22', '80', { categoria_gasto: mercado, estorno: '1' })
  await ana.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', conta: String(bb), pessoa: String(ana.id), data: '2027-01-05', valor: '7', categoria_gasto: await categoria('Lazer') })
  assert.deepEqual([await doMes('2026-12'), await doMes('2027-01')], [{ Mercado: 50000 }, { Lazer: 700 }])
  assert.deepEqual(await doMes('2027-01', 'pagamento'), { Lazer: 700 })
  await dizer('2027-01-11'); await pagar(ana, card, '2027-01', '500', bb, '2027-01-11')
  assert.deepEqual([await doMes('2026-12', 'pagamento'), await doMes('2027-01', 'pagamento')], [{}, { Mercado: 50000, Lazer: 700 }])
  assert.match((await ana.get('/gastos?visao=pagamento')).texto, /O que saiu das contas/)
})
test('CF-01 a CF-05: conferir até zerar, travar e reabrir', async () => {
  const { ana, bruno, card } = await preparar()
  await dizer('2027-01-04')
  const a = await comprar(ana, card, '2026-12-20', '2307'), so = String(a.id)
  await conferir(ana, card, '2027-01', '2340', 'salvar', { so })
  assert.match((await bruno.get(`${url(card, '2027-01')}/conferir`)).texto, /id="diferenca">R\$\s33,00.*/s)
  assert.match((await bruno.get(`${url(card, '2027-01')}/conferir`)).texto, new RegExp(`value="${a.id}" data-valor="230700" checked`))
  assert.match((await conferir(ana, card, '2027-01', '2340', 'concluir')).texto, /ainda não é zero/)
  const b = await comprar(ana, card, '2026-12-28', '33', { descricao: 'Anuidade' }), c = await comprar(ana, card, '2026-12-29', '12')
  assert.match((await conferir(ana, card, '2027-01', '2340', 'concluir', { so: `${a.id},${b.id}` })).texto, /Falta 1 decisão/)
  await conferir(ana, card, '2027-01', '2340', '', { so: `${a.id},${b.id}`, proxima: String(c.id) })
  assert.equal((await d.lancamento(env, c.id))!.fatura, '2027-02')
  assert.match((await conferir(ana, card, '2027-01', '2340', 'concluir')).para!, /feito=conferida/)
  const x = { versao: String((await d.lancamento(env, a.id))!.version), descricao: 'Novo nome', conta: `k${card}`, pessoa: String(ana.id), data: '2026-12-20' }
  assert.equal((await ana.post(`/lancamentos/${a.id}`, { ...x, valor: '1' })).status, 409)
  assert.equal((await ana.post(`/lancamentos/${a.id}/excluir`)).status, 409)
  assert.equal((await fat(card, '2027-01')).total, 234000)
  assert.equal((await ana.post(`/lancamentos/${a.id}`, { ...x, valor: '2307', categoria_gasto: await categoria('Casa') })).status, 303) // nome e categoria podem
  await ana.post(`${url(card, '2027-01')}/reabrir`)
  assert.equal((await ana.post(`/lancamentos/${a.id}/excluir`)).status, 303)
})
test('CF-03 e CF-06: ajuste explícito, e nada escondido se a fatura mudar', async () => {
  const { ana, card } = await preparar()
  await dizer('2027-01-04'); await comprar(ana, card, '2026-12-20', '100')
  assert.equal((await conferir(ana, card, '2027-01', '100,02', 'ajustar', { visto: '1' })).status, 422)
  const f = await fat(card, '2027-01'), s = { user_id: ana.id } as Parameters<typeof k.concluir>[1]
  await conferir(ana, card, '2027-01', '100', 'salvar')
  assert.equal(await k.concluir(env, s, { ...(await fat(card, '2027-01')), version: f.version }, false, 0), 'conflito')
  assert.equal((await fat(card, '2027-01')).checked_at, null)
  assert.match((await conferir(ana, card, '2027-01', '100,02', 'ajustar', { visto: '2' })).para!, /conferida/)
  assert.equal((await fat(card, '2027-01')).total, 10002)
  assert.deepEqual(await doMes('2026-12'), { sem: 10000 })
  await ana.post(`${url(card, '2027-01')}/reabrir`)
  assert.equal((await fat(card, '2027-01')).total, 10000)
})
test('LI-01 e PU-01: limite usado e fatura informada só pelo total', async () => {
  const { ana, card, bb } = await preparar()
  await dizer('2027-01-04')
  await ana.post(`${url(card, '2027-01')}/antes`, { valor: '2340' })
  assert.equal((await ana.post(`${url(card, '2027-01')}/antes`, { valor: '1' })).status, 422)
  await ana.post('/compras', { conta: `k${card}`, descricao: 'Sofá', valor: '400', atual: '1', parcelas: '3', fatura: '2027-02', pessoa: String(ana.id) })
  assert.equal((await k.calcularTudo(env)).get(card)!.usado, 354000)
  assert.match((await ana.get('/cartoes')).texto, /3\.540,00 de R\$\s8\.000,00/)
  assert.deepEqual(await doMes('2027-01'), { sem: 40000 })
  await pagar(ana, card, '2027-01', '2340', bb, '2027-01-04')
  assert.deepEqual(await doMes('2027-01', 'pagamento'), { 'Antes do app': 234000 })
})
test('RC-01: assinatura no cartão', async () => {
  const { ana, bb } = await preparar(), nu = await novoCartao(ana, bb, { nome: 'Nu', fechamento: '25', vencimento: '1' })
  assert.match((await ana.post('/recorrencias', { tipo: 'gasto', descricao: 'Streaming', valor: '55,90', conta: `k${nu}`, pessoa: String(ana.id), regra: 'dia_mes', n: '15', inicio: '2026-12-01', acao: 'salvar' })).para!, /feito=recorrencia/)
  await dizer('2026-12-15')
  const r = (await d.recorrencias(env))[0]
  assert.match((await ana.get('/resolver')).texto, /Streaming/)
  await ana.post(`/ocorrencias/${r.id}/2026-12`, { acao: 'confirmar' })
  assert.deepEqual([(await fat(nu, '2027-01')).total, await saldo(bb)], [5590, 500000])
  await ana.post(`/ocorrencias/${r.id}/2027-01`, { acao: 'salvar', valor: '60', data: '2027-01-26' })
  const l = (await d.listar(env, { mes: '2027-01' }))[0]
  assert.deepEqual([l.fatura, l.status], ['2027-03', 'previsto'])
  await ana.post(`/lancamentos/${l.id}/confirmar`) // antes da data: entra hoje, na fatura de hoje
  assert.deepEqual([(await d.lancamento(env, l.id))!.fatura, (await d.lancamento(env, l.id))!.date], ['2027-01', '2026-12-15'])
  assert.match((await ana.post(`/cartoes/${nu}/arquivar`)).texto, /fatura a pagar|Encerre antes/)
})
test('Trocar entre conta e cartão, e toque repetido em compra parcelada', async () => {
  const { ana, card, bb } = await preparar(), l = await comprar(ana, card, '2026-12-01', '10')
  const x = { versao: '1', valor: '10', pessoa: String(ana.id), data: '2026-12-01' }
  await ana.post(`/lancamentos/${l.id}`, { ...x, conta: String(bb) })
  assert.deepEqual([await saldo(bb), (await fat(card, '2026-12')).total], [499000, 0])
  await ana.post(`/lancamentos/${l.id}`, { ...x, versao: '2', conta: `k${card}` })
  assert.deepEqual([await saldo(bb), (await fat(card, '2026-12')).total], [500000, 1000])
  const c = { client_id: randomUUID(), tipo: 'gasto', conta: `k${card}`, pessoa: String(ana.id), data: '2026-12-01', valor: '90', parcelas: '3' }
  const r = await Promise.all([ana.post('/lancamentos', c), ana.post('/lancamentos', c), ana.post('/lancamentos', c)])
  assert.equal(new Set(r.map(y => y.para)).size, 1)
  assert.equal((await d.listar(env, {})).length, 4)
  for (const ruim of [{ parcelas: '0' }, { parcelas: '49' }, { tipo: 'receita' }, { parcelas: '3', estorno: '1' }, { conta: 'k999' }, { valor: '0,02' }] as Record<string, string>[]) assert.equal((await ana.post('/lancamentos', { ...c, client_id: randomUUID(), ...ruim })).status, 422, JSON.stringify(ruim))
})
test('Telas de cartões abrem com e sem dados', async () => {
  const { ana, card, bb } = await preparar(), l = await comprar(ana, card, '2026-12-01', '90', { parcelas: '3', descricao: '<b>TV</b>' })
  await dizer('2026-12-11'); await pagar(ana, card, '2026-12', '10', bb, '2026-12-11')
  for (const u of ['/', '/cartoes', '/cartoes/novo', `/cartoes/${card}`, url(card, '2026-12'), url(card, '2028-01'), `${url(card, '2026-12')}/pagar`, `${url(card, '2026-12')}/conferir`, '/compras/nova', `/compras/${l.purchase_id}`, `/lancamentos/${l.id}`, '/novo', '/resolver', '/gastos?visao=pagamento', `/lancamentos?conta=k${card}`, '/seguranca/apple-pay', '/excluidos', '/recorrencias/nova']) {
    const r = await ana.get(u)
    assert.equal(r.status, 200, u)
    assert.doesNotMatch(r.texto, /<b>TV|undefined|NaN|\[object|null</, u)
  }
  for (const u of ['/faturas/999/2027-01', url(card, '2027-13'), '/cartoes/999', '/compras/999']) assert.equal((await ana.get(u)).status, 404, u)
})
test('Parcela pula fatura já conferida, inclusive ao corrigir datas', async () => {
  const { ana, card, bb } = await preparar()
  await dizer('2027-02-04')
  await comprar(ana, card, '2027-01-10', '50')
  await conferir(ana, card, '2027-02', '50', 'concluir')
  const c = await comprar(ana, card, '2026-12-20', '90', { parcelas: '3' }), onde = async () => (await k.compra(env, c.purchase_id!))!.itens.map(i => i.fatura)
  assert.deepEqual(await onde(), ['2027-01', '2027-03', '2027-04'])
  const f = await fat(card, '2027-03'), corpo = { fechamento: '2027-03-04', vencimento: '2027-03-10', conta: String(bb), versao: String(f.version) }
  assert.match((await ana.post(`${url(card, '2027-03')}/datas`, corpo)).para!, /datas/)
  assert.deepEqual(await onde(), ['2027-01', '2027-03', '2027-04'])
  assert.match((await ana.post(`${url(card, '2027-03')}/datas`, corpo)).texto, /mudou enquanto você editava/)
})
test('Fila: um item recusado não prende os outros', async () => {
  const { ana, card } = await preparar()
  const item = (x: object) => ({ client_id: randomUUID(), dono: String(ana.id), tipo: 'gasto', conta: `k${card}`, pessoa: String(ana.id), data: '2026-12-01', valor: '10', ...x })
  const { resultados } = JSON.parse((await ana.json('/api/lancamentos', { itens: [item({ parcelas: '3', estorno: '1' }), item({ parcelas: '2' })] })).texto)
  assert.deepEqual(resultados.map((x: { id?: number }) => !!x.id), [false, true])
})
test('O que não foi confirmado sai da fatura conferida e continua podendo ser confirmado', async () => {
  const { ana, card } = await preparar('2027-01-01')
  await comprar(ana, card, '2027-01-01', '10'); const p = await comprar(ana, card, '2027-01-02', '5')
  assert.equal(p.status, 'previsto')
  await dizer('2027-01-04')
  assert.match((await conferir(ana, card, '2027-01', '10', 'concluir')).para!, /conferida/)
  assert.match((await ana.post(`/lancamentos/${p.id}/confirmar`)).para!, /confirmado/)
  assert.deepEqual([(await d.lancamento(env, p.id))!.fatura, (await fat(card, '2027-01')).total], ['2027-02', 1000])
})
test('CF-06: mudança em fatura anterior denuncia a conferência', async () => {
  const { ana, card, bb } = await preparar()
  await dizer('2027-02-04'); await comprar(ana, card, '2026-12-20', '2340'); await comprar(ana, card, '2027-01-10', '500')
  assert.match((await conferir(ana, card, '2027-02', '500', 'concluir')).para!, /conferida/)
  await pagar(ana, card, '2027-01', '2000', bb, '2027-02-04')
  const f = await fat(card, '2027-02')
  assert.deepEqual([f.total, f.mudou], [84000, true])
  assert.match((await ana.get(url(card, '2027-02'))).texto, /Conferir de novo.*o banco mostrava/s)
  assert.match((await ana.get('/resolver')).texto, /mudou depois de conferida/)
})
test('Página antiga não apaga as marcas do outro; fatura com crédito pode ser conferida', async () => {
  const { ana, bruno, card, bb } = await preparar()
  await dizer('2027-01-11'); await comprar(ana, card, '2026-12-20', '100'); await comprar(ana, card, '2026-12-21', '20')
  const velha = String((await fat(card, '2027-01')).version)
  await conferir(ana, card, '2027-01', '120', 'salvar')
  assert.equal((await conferir(bruno, card, '2027-01', '120', 'salvar', { versao: velha, so: '0' })).status, 409)
  assert.ok((await itens(card, '2027-01')).every(i => i.checked))
  await pagar(ana, card, '2027-01', '180', bb, '2027-01-11')
  await dizer('2027-02-04')
  assert.match((await conferir(ana, card, '2027-02', '60', 'concluir', { negativo: '1' })).para!, /conferida/)
  assert.equal((await fat(card, '2027-03')).anterior, -6000)
})
test('Parcelar e editar preservam o que já foi pago, movido ou sugerido', async () => {
  const { ana, card, bb } = await preparar(), mercado = await categoria('Mercado')
  await dizer('2027-01-11')
  const a = await comprar(ana, card, '2026-12-20', '100'); await pagar(ana, card, '2027-01', '100', bb, '2027-01-11')
  assert.match((await ana.post(`/lancamentos/${a.id}/parcelar`, { versao: '1', parcelas: '2' })).texto, /já conferida ou paga/)
  await comprar(ana, card, '2027-01-05', '1', { descricao: 'Mercatu', categoria_gasto: mercado })
  const c = await comprar(ana, card, '2027-01-05', '90', { descricao: 'Mercatu', parcelas: '3' }), ver = async () => (await k.compra(env, c.purchase_id!))!
  const x = { valor: '90', parcelas: '2', pessoa: String(ana.id), categoria_gasto: mercado, descricao: 'Mercatu' }
  await ana.post(`/compras/${c.purchase_id}`, { ...x, versao: '1' })
  assert.deepEqual((await ver()).itens.map(i => [i.moved, i.category_source]), [[0, 'historico'], [0, 'historico']])
  await ana.post(`/lancamentos/${(await ver()).itens[0].id}/categoria`, { categoria: await categoria('Casa') })
  assert.equal((await ana.post(`/compras/${c.purchase_id}`, { ...x, versao: '2' })).status, 409)
  assert.equal((await ver()).itens[0].categoria, 'Casa')
})
test('Compra parcelada repetida: "Excluir o meu" e "Recuperar" funcionam', async () => {
  const { ana, bruno, card } = await preparar(), x = { parcelas: '3' }
  await comprar(ana, card, '2026-12-01', '90', x)
  const b = await comprar(bruno, card, '2026-12-01', '90', x)
  const t = (await bruno.get(`/?salvo=${b.id}`)).texto
  assert.match(t, new RegExp(`mesma compra.*/compras/${b.purchase_id}/excluir`, 's'))
  await bruno.post(`/compras/${b.purchase_id}/excluir`)
  assert.match((await bruno.get('/excluidos')).texto, new RegExp(`/compras/${b.purchase_id}/recuperar`))
})
