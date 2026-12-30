import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import * as d from '../src/dados.ts'
import { categoria, dizer, env, novaConta, passar, pessoa } from './apoio.ts'

const DIA = 86400
const saldo = async (id: number) => (await d.conta(env, id))!.balance
const total = async () => d.totais(await d.contas(env))
const lanc = async (p: Awaited<ReturnType<typeof pessoa>>, x: Record<string, string | number>) => {
  const r = await p.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', pessoa: String(p.id), data: '2027-01-04', ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, String(v)])) })
  return { ...r, id: +(/salvo=(\d+)/.exec(r.para ?? '')?.[1] ?? 0) }
}

test('SA-01 e SA-02: saldo e data inicial', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '1.000,00')
  await lanc(ana, { conta: c, valor: '150,25' })
  await lanc(ana, { conta: c, valor: '50', tipo: 'receita' })
  assert.equal(await saldo(c), 89975)
  const r = await lanc(ana, { conta: c, valor: '10', data: '2027-01-03' })
  assert.equal(r.status, 422)
  assert.match(r.texto, /começou em 04\/01\/2027/)
  assert.equal(await saldo(c), 89975)
})
test('SA-03 e SA-04: livre, guardado e benefício; guardar não é gasto', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), bb = await novaConta(ana, 'BB', '1000')
  await novaConta(ana, 'Carteira', '100', 'dinheiro')
  await novaConta(ana, 'Poupança', '500', 'poupanca')
  const cx = await novaConta(ana, 'Emergência', '5000', 'caixinha')
  await novaConta(ana, 'Alelo', '600', 'beneficio')
  assert.deepEqual(await total(), { livre: 110000, guardado: 500000, beneficio: 60000, temBeneficio: true })
  await lanc(ana, { tipo: 'transferencia', conta: bb, destino: cx, valor: '300' })
  assert.deepEqual(await total(), { livre: 80000, guardado: 530000, beneficio: 60000, temBeneficio: true })
  assert.equal((await d.gastosDoMes(env, '2027-01')).total, 0)
  assert.match((await ana.get('/')).texto, /R\$\s800,00/)
})
test('SA-05: arquivar só com saldo zero', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'Velha', '0,01')
  assert.equal((await ana.post(`/contas/${c}/arquivar`)).status, 422)
  const { id } = await lanc(ana, { conta: c, valor: '0,01', descricao: 'Zerar' })
  assert.equal((await ana.post(`/contas/${c}/arquivar`)).para, '/contas?feito=arquivada')
  assert.doesNotMatch((await ana.get('/novo')).texto, /Velha/)
  assert.match((await ana.get('/lancamentos')).texto, /Zerar/)
  assert.equal((await ana.post(`/lancamentos/${id}/excluir`)).status, 404) // mudaria o saldo de uma conta arquivada
  assert.equal((await lanc(ana, { conta: c, valor: '5' })).status, 422)
  await ana.post(`/contas/${c}/reativar`)
  assert.equal((await lanc(ana, { conta: c, valor: '5' })).status, 303)
})
test('CO-01 a CO-03: conferir, ajustar e lançar o que faltou', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '899,75'), url = `/contas/${c}/conferir`
  assert.equal((await ana.post(url, { informado: '899,75' })).para, `/contas/${c}?feito=conferido`)
  const r = await ana.post(url, { informado: '880' })
  assert.match(r.texto, /−\sR\$\s19,75/)
  assert.equal(await saldo(c), 89975) // só mostrar não grava
  const client_id = /name="client_id" value="([^"]+)"/.exec(r.texto)![1]
  await ana.post(url, { informado: '880', resolucao: 'ajuste', client_id })
  await ana.post(url, { informado: '880', resolucao: 'ajuste', client_id })
  assert.equal(await saldo(c), 88000)
  assert.equal((await d.gastosDoMes(env, '2027-01')).total, 0)
  await lanc(ana, { conta: c, valor: '19,75' })
  assert.equal((await ana.post(url, { informado: '860,25' })).para, `/contas/${c}?feito=conferido`)
})
test('CO-04: rendimento da caixinha não muda o livre', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), bb = await novaConta(ana, 'BB', '10'), c = await novaConta(ana, 'Emergência', '5000', 'caixinha')
  await ana.post(`/contas/${c}/conferir`, { informado: '5.042,10', resolucao: 'rendimento', client_id: randomUUID() })
  const t = await total()
  assert.deepEqual([t.livre, t.guardado], [1000, 504210])
  const l = (await d.listar(env, { conta: String(c) }))[0]
  assert.deepEqual([l.kind, l.amount, l.categoria], ['receita', 4210, 'Rendimento'])
  assert.equal(await saldo(bb), 1000)
})
test('CO-05: lembrete após 15 dias; caixinha, após 1 mês', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana')
  await novaConta(ana, 'BB', '1'); await novaConta(ana, 'Cofre', '1', 'caixinha'); await novaConta(ana, 'Bolso', '1', 'dinheiro')
  const nomes = async () => d.semConferir(await d.contas(env)).map(a => a.name)
  passar(15 * DIA); assert.deepEqual(await nomes(), [])
  passar(DIA); assert.deepEqual(await nomes(), ['BB'])
  passar(16 * DIA); assert.deepEqual(await nomes(), ['BB', 'Cofre'])
})
test('LA-01, FI-01 a FI-04: fila do aparelho', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), c = await novaConta(ana, 'BB', '100')
  const item = (x: object = {}) => ({ client_id: randomUUID(), dono: String(ana.id), tipo: 'gasto', valor: '10', conta: String(c), pessoa: String(ana.id), data: '2027-01-04', descricao: 'x', ...x })
  const enviar = async (p: typeof ana, itens: unknown) => { const r = await p.json('/api/lancamentos', { itens }); return { ...r, resultados: r.status === 200 ? JSON.parse(r.texto).resultados : [] } }
  const a1 = item(), ids = []
  for (let i = 0; i < 3; i++) ids.push((await enviar(ana, [a1])).resultados[0].id)
  assert.equal(new Set(ids).size, 1)
  assert.equal(await saldo(c), 9000)
  const par = await Promise.all([enviar(ana, [item({ client_id: 'aaaaaaaa-0000-4000-8000-000000000001' })]), enviar(ana, [item({ client_id: 'aaaaaaaa-0000-4000-8000-000000000001' })])])
  assert.equal(par[0].resultados[0].id, par[1].resultados[0].id)
  assert.equal(await saldo(c), 8000)
  const misto = (await enviar(ana, [item(), item({ valor: 'abc' }), null, item()])).resultados
  assert.deepEqual(misto.map((x: { id?: number }) => !!x.id), [true, false, false, true])
  assert.match(misto[1].erro, /valor/)
  assert.match((await enviar(bruno, [item()])).resultados[0].erro, /outra pessoa/)
  assert.equal(await saldo(c), 6000)
  for (const x of [[], Array(21).fill(item()), 'x']) assert.equal((await enviar(ana, x)).status, 400)
  passar(31 * DIA)
  assert.equal((await enviar(ana, [item()])).para, '/entrar')
})
test('LA-02 e LA-03: 23h30 fica no dia; amanhã é previsto', async () => {
  await dizer('2027-01-04T23:30:00-04:00')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '100')
  assert.match((await ana.get('/novo')).texto, /name="data" type="date" value="2027-01-04"/)
  const { id } = await lanc(ana, { conta: c, valor: '30', data: '2027-01-05' })
  assert.equal(await saldo(c), 10000)
  assert.equal((await d.pendencias(env, '2027-01-11')).proximos[0].id, id)
  passar(DIA / 24)
  assert.equal((await d.pendencias(env, '2027-01-11')).aConfirmar[0].id, id)
  assert.equal(await saldo(c), 10000)
  await ana.post(`/lancamentos/${id}/confirmar`)
  assert.equal(await saldo(c), 7000)
})
test('LA-04: aviso de possível repetição', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), c = await novaConta(ana, 'BB', '100')
  const x = await lanc(ana, { conta: c, valor: '45,90' }), y = await lanc(bruno, { conta: c, valor: '45,90' })
  assert.doesNotMatch((await ana.get('/')).texto, /mesma compra/)
  assert.match((await bruno.get(y.para!)).texto, /Ana já lançou.*mesma compra/s)
  await bruno.post(`/lancamentos/${y.id}/excluir`)
  assert.equal(await saldo(c), 5410)
  assert.doesNotMatch((await ana.get(x.para!)).texto, /mesma compra/)
})
test('LA-05 e LA-07: edição ao mesmo tempo e autoria', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), c = await novaConta(ana, 'BB', '100')
  const { id } = await lanc(ana, { conta: c, valor: '10', descricao: 'Feira' })
  const x = { versao: '1', tipo: 'gasto', conta: String(c), pessoa: String(ana.id), data: '2027-01-04' }
  assert.equal((await bruno.post(`/lancamentos/${id}`, { ...x, valor: '20', descricao: 'Feira' })).status, 303)
  const r = await ana.post(`/lancamentos/${id}`, { ...x, valor: '30', descricao: 'Feira livre' })
  assert.equal(r.status, 409)
  assert.match(r.texto, /Bruno alterou enquanto você editava.*R\$\s20,00.*value="30"/s)
  assert.equal(await saldo(c), 8000)
  assert.equal((await ana.post(`/lancamentos/${id}`, { ...x, versao: '2', valor: '30', descricao: 'Feira livre' })).status, 303)
  await bruno.post(`/lancamentos/${id}/excluir`)
  assert.match((await ana.get('/excluidos')).texto, /Feira livre.*excluído por Bruno/s)
})
test('LA-06: excluir, desfazer e recuperar', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '100'), { id } = await lanc(ana, { conta: c, valor: '10' })
  const r = await ana.post(`/lancamentos/${id}/excluir`)
  assert.equal(await saldo(c), 10000)
  assert.match((await ana.get(r.para!)).texto, new RegExp(`/lancamentos/${id}/recuperar`))
  passar(60 * 60 * 24 * 20)
  await ana.post(`/lancamentos/${id}/recuperar`)
  assert.equal(await saldo(c), 9000)
})
test('CA-01 a CA-05: categoria automática', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '1000'), [mercado, lazer, casa] = await Promise.all(['Mercado', 'Lazer', 'Casa'].map(categoria))
  const cat = async (id: number) => { const l = (await d.lancamento(env, id))!; return [l.categoria, l.category_source] }
  const g = async (descricao: string, categoria_gasto = '') => (await lanc(ana, { conta: c, valor: '1', descricao, categoria_gasto })).id
  const antes = await g('Mercatu 0001')
  assert.deepEqual(await cat(antes), [null, null])
  const base = await g('Mercatu 0123', mercado), novo = await g('MERCATU 0456')
  assert.deepEqual(await cat(novo), ['Mercado', 'historico'])
  assert.equal((await d.semCategoria(env)).length, 1)
  // Corrigir oferece aplicar aos que ninguém escolheu, sem tocar nos escolhidos.
  const l = (await d.lancamento(env, novo))!, r = await ana.post(`/lancamentos/${novo}/categoria`, { categoria: casa })
  assert.match((await ana.get(r.para!)).texto, /1 outro lançamento/)
  await ana.post(`/lancamentos/${novo}/aplicar-categoria`)
  assert.deepEqual([await cat(antes), await cat(base)], [['Casa', 'manual'], ['Mercado', 'manual']])
  assert.equal(l.category_source, 'historico')
  const cinema = await g('Cinema', lazer)
  await ana.post(`/categorias/${lazer}`, { acao: 'arquivar' })
  assert.doesNotMatch((await ana.get('/novo')).texto, />Lazer</)
  assert.deepEqual(await cat(cinema), ['Lazer', 'manual'])
  assert.deepEqual(await cat(await g('Cinema')), [null, null]) // arquivada não é sugerida
  const x = { versao: '1', valor: '2', descricao: 'Cinema', conta: String(c), pessoa: String(ana.id), data: '2027-01-04', categoria_gasto: lazer }
  assert.equal((await ana.post(`/lancamentos/${cinema}`, x)).status, 303) // editar o antigo mantém a arquivada
  assert.equal((await lanc(ana, { conta: c, valor: '1', categoria_gasto: await categoria('Salário') })).status, 422)
})
test('GA-01 e GA-02: gastos até o mesmo dia do mês anterior', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '1000'), cx = await novaConta(ana, 'Cofre', '0', 'caixinha'), mercado = await categoria('Mercado')
  await dizer('2027-02-15')
  for (const [data, valor] of [['2027-01-10', '100'], ['2027-01-15', '10'], ['2027-01-16', '1'], ['2027-02-01', '200'], ['2027-02-15', '20'], ['2027-02-16', '2']]) await lanc(ana, { conta: c, data, valor, categoria_gasto: mercado })
  await lanc(ana, { conta: c, destino: cx, tipo: 'transferencia', valor: '50', data: '2027-02-10' })
  const { id } = await lanc(ana, { conta: c, valor: '7', data: '2027-02-10' })
  await ana.post(`/lancamentos/${id}/excluir`)
  const g = await d.gastosDoMes(env, '2027-02')
  assert.deepEqual([g.total, g.totalAnterior, g.ateAnterior], [22000, 11000, '2027-01-15'])
  assert.deepEqual((await d.gastosDoMes(env, '2027-01')).total, 11100)
  await dizer('2027-03-31')
  assert.equal((await d.gastosDoMes(env, '2027-03')).ateAnterior, '2027-02-28')
})
test('Ajuste ao mesmo tempo entra uma vez; reenviado depois de excluído, não finge que conferiu', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), c = await novaConta(ana, 'BB', '899,75'), url = `/contas/${c}/conferir`
  const x = () => ({ informado: '880', resolucao: 'ajuste', client_id: randomUUID() }), meu = x()
  await Promise.all([ana.post(url, meu), bruno.post(url, x())])
  assert.equal(await saldo(c), 88000)
  const l = (await d.listar(env, {}))
  assert.equal(l.length, 1)
  await ana.post(`/lancamentos/${l[0].id}/excluir`)
  const n = async () => (await env.DB.prepare("SELECT count(*) n FROM balance_checks WHERE resolution = 'ajuste'").first<{ n: number }>())!.n
  const antes = await n(), r = await ana.post(url, { ...x(), client_id: l[0].client_id })
  assert.equal(r.status, 409)
  assert.deepEqual([await n(), await saldo(c)], [antes, 89975])
})
test('Saldo negativo pela opção "Está negativo"', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana')
  await ana.post('/contas', { nome: 'BB', saldo: '350', negativo: '1', tipo_conta: 'corrente', livre: '1' })
  const a = (await d.contas(env))[0]
  assert.equal(a.balance, -35000)
  assert.match((await ana.post(`/contas/${a.id}/conferir`, { informado: '360', negativo: '1' })).texto, /−\sR\$\s10,00/)
  assert.equal((await ana.post(`/contas/${a.id}/conferir`, { informado: '350', negativo: '1' })).para, `/contas/${a.id}?feito=conferido`)
})
test('Busca longa ou com símbolos funciona', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '100'), descricao = 'Manutenção do portão eletrônico da garagem, 50% de entrada_ok'
  await lanc(ana, { conta: c, valor: '1', descricao })
  for (const q of [descricao, 'MANUTENCAO', '50%', 'a_ok']) assert.match((await ana.get(`/lancamentos?q=${encodeURIComponent(q)}`)).texto, /class="item"/, q)
  assert.match((await ana.get('/lancamentos?q=5%25k')).texto, /Nada encontrado/)
})
test('Trocar só o nome refaz a sugestão, sem ensinar errado', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '100'), mercado = await categoria('Mercado')
  await lanc(ana, { conta: c, valor: '1', descricao: 'Mercatu', categoria_gasto: mercado })
  const { id } = await lanc(ana, { conta: c, valor: '2', descricao: 'Mercatu' })
  await ana.post(`/lancamentos/${id}`, { versao: '1', valor: '2', descricao: 'Posto Avenida', conta: String(c), pessoa: String(ana.id), data: '2027-01-04', categoria_gasto: mercado })
  assert.equal((await d.lancamento(env, id))!.category_id, null)
})
test('Categoria: quem salva por último é avisado', async () => {
  const ana = await pessoa('Ana')
  await ana.post('/categorias', { nome: 'Pets', cor: '#112233', tipo: 'gasto' })
  const id = await categoria('Pets')
  assert.equal((await ana.post(`/categorias/${id}`, { nome: 'Bichos', cor: '#112233', versao: '1' })).status, 303)
  const r = await ana.post(`/categorias/${id}`, { nome: 'Pets', cor: '#445566', versao: '1' })
  assert.match(r.texto, /alterou Bichos/)
  assert.equal(await categoria('Bichos'), id)
})
test('Fila: vários de uma vez, com aviso de repetição', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), c = await novaConta(ana, 'BB', '100')
  await lanc(ana, { conta: c, valor: '45,90' })
  const item = (valor: string) => ({ client_id: randomUUID(), dono: String(bruno.id), tipo: 'gasto', valor, conta: String(c), pessoa: String(bruno.id), data: '2027-01-04' })
  const { resultados } = JSON.parse((await bruno.json('/api/lancamentos', { itens: [item('45,90'), item('7')] })).texto)
  assert.deepEqual(resultados.map((x: { parecido: boolean }) => x.parecido), [true, false])
  assert.match((await bruno.get(`/?salvo=${resultados.map((x: { id: number }) => x.id)}`)).texto, /2 lançamentos enviados.*mesma compra/s)
})
