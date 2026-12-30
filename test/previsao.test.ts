import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { escondido, type Visto } from '../src/avisos.ts'
import * as d from '../src/dados.ts'
import { diferenca } from '../src/domain/dates.ts'
import { alertas, espalhar, faltaPorLugar } from '../src/domain/forecast.ts'
import { carregarPrevisao, medias, prever, type Simulacao } from '../src/previsao.ts'
import { categoria, dizer, env, novaConta, pessoa } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
const HOJE = '2027-01-07'
const ver = async (sim?: Simulacao) => { const p = prever(await carregarPrevisao(env), sim); return { ...p, em: (data: string, conta?: number, l: 'previsto' | 'confirmado' = 'previsto') => (conta ? p[l].get(conta)! : p.livre[l])[diferenca(data, p.dia)] } }
/** Cenário da spec: 1.540 no Banco do Brasil, 2.780 no Nubank, cartão BB com fatura de 2.340 vencendo em 10/01. */
async function preparar(fatura = '2340') {
  await dizer('2026-12-20')
  const ana = await pessoa('Ana'), bb = await novaConta(ana, 'Banco do Brasil', '1540'), nu = await novaConta(ana, 'Nubank', '2780')
  const card = +/\d+/.exec((await ana.post('/cartoes', { nome: 'BB', fechamento: '3', vencimento: '10', conta: String(bb) })).para!)![0]
  if (fatura) await lancar(ana, { conta: `k${card}`, valor: fatura, data: '2026-12-20' })
  await dizer(HOJE)
  return { ana, bb, nu, card }
}
const lancar = async (p: P, x: Record<string, string>) => { const r = await p.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', pessoa: String(p.id), data: HOJE, ...x }); assert.equal(r.status, 303, r.texto); return +/salvo=(\d+)/.exec(r.para!)![1] }
const repetir = async (p: P, x: Record<string, string>) => { const r = await p.post('/recorrencias', { tipo: 'gasto', pessoa: String(p.id), regra: 'dia_mes', nao_util: 'manter', calendario: 'bancos', inicio: HOJE, acao: 'salvar', ...x }); assert.equal(r.status, 303, r.texto) }
const estimar = async (p: P, cat: string, conta: string | number, valor: string) => { const r = await p.post('/estimativas', { client_id: randomUUID(), categoria: await categoria(cat), conta: String(conta), valor }); assert.equal(r.status, 303, r.texto) }

test('PV-01, PV-02 e ET-01: fatura no dia útil, contas, salário e gasto estimado', async () => {
  const { ana, bb, nu } = await preparar()
  let p = await ver()
  assert.deepEqual([p.em('2027-01-10', bb), p.em('2027-01-11', bb), p.em('2027-01-11')], [154000, -80000, 198000])
  await repetir(ana, { descricao: 'Internet', valor: '119,90', conta: String(nu), n: '12' })
  await repetir(ana, { descricao: 'Salário', tipo: 'receita', valor: '6400', conta: String(nu), regra: 'util_fim', n: '1', calendario: 'trabalho' })
  p = await ver()
  assert.deepEqual([p.em('2027-01-12'), p.em('2027-01-28'), p.em('2027-01-29')], [186010, 186010, 826010])
  await dizer('2027-01-07'); await lancar(ana, { conta: String(nu), valor: '60', categoria_gasto: await categoria('Combustível') })
  await env.DB.prepare('UPDATE accounts SET opening_balance = opening_balance + 6000 WHERE id = ?').bind(nu).run() // o saldo de hoje continua 2.780
  await estimar(ana, 'Combustível', nu, '310')
  p = await ver()
  assert.deepEqual([p.em('2027-01-28'), p.meses[0].menor, p.meses[0].menorDia], [164010, 164010, '2027-01-28'])
  assert.equal(p.em('2027-01-28', undefined, 'confirmado'), 186010)
  assert.match((await ana.get('/')).texto, /Menor saldo, 28\/01.*1\.640,10/s)
})
test('PV-03, PV-04 e PV-07: atrasado, fatura paga em parte e conta trocada', async () => {
  const { ana, bb, nu, card } = await preparar()
  await repetir(ana, { descricao: 'Clube', valor: '50', conta: String(nu), n: '5', inicio: '2027-01-01' })
  assert.equal((await ver()).em(HOJE, nu), 273000)
  await ana.post(`/ocorrencias/${(await d.recorrencias(env))[0].id}/2027-01`, { acao: 'pular' })
  assert.equal((await ver()).em(HOJE, nu), 278000)
  await ana.post(`/faturas/${card}/2027-01/pagar`, { valor: '1340', conta: String(nu), data: HOJE })
  assert.equal((await ver()).em('2027-01-11', bb), 54000)
  const v = (await env.DB.prepare('SELECT version v FROM invoices WHERE month = ?').bind('2027-01').first<{ v: number }>())!.v
  await ana.post(`/faturas/${card}/2027-01/datas`, { fechamento: '2027-01-03', vencimento: '2027-01-10', conta: String(nu), versao: String(v) })
  const p = await ver()
  assert.deepEqual([p.em('2027-01-11', bb), p.em('2027-01-11', nu)], [154000, 278000 - 134000 - 100000])
})
test('PV-05, PV-06 e PV-08: assinatura no cartão, guardar e agendar', async () => {
  const { ana, bb, nu, card } = await preparar(''), cx = await novaConta(ana, 'Cofre', '1000', 'caixinha')
  await repetir(ana, { descricao: 'Streaming', valor: '40', conta: `k${card}`, n: '15' })
  await repetir(ana, { descricao: 'Guardar', tipo: 'transferencia', valor: '300', conta: String(nu), destino: String(cx), n: '5' })
  assert.match((await ana.get(`/?salvo=${await lancar(ana, { conta: String(nu), valor: '500', data: '2027-01-20' })}`)).texto, /como previsto/)
  const p = await ver()
  assert.deepEqual([p.em('2027-01-15', bb), p.em('2027-02-09', bb), p.em('2027-02-10', bb)], [154000, 154000, 150000])
  assert.deepEqual([p.em('2027-01-19', nu), p.em('2027-01-20', nu), p.em('2027-02-05', nu), p.em('2027-02-05', cx)], [278000, 228000, 198000, 130000])
  assert.equal(p.meses[1].guardado, 130000)
})
test('PV-09: sem estimativa, uma linha só e nenhuma cobrança', async () => {
  const { ana } = await preparar(), p = await ver(), t = (await ana.get('/previsao')).texto
  assert.deepEqual(p.livre.previsto, p.livre.confirmado)
  assert.doesNotMatch(t, /tracejada/i)
  assert.match(t, /class="cheia"/)
})
test('ET-02 a ET-06: o que falta gastar, sem contar duas vezes', async () => {
  const { ana, bb, nu, card } = await preparar(''), fatura = async (mes: string) => 154000 - (await ver()).em(`${mes}-28`, bb)
  await dizer('2027-01-31'); await estimar(ana, 'Mercado', `k${card}`, '1000')
  const jan = Math.round(100000) // dia 31, sozinho, leva o mês inteiro de janeiro, na fatura de fevereiro
  assert.equal(await fatura('2027-02'), jan + 7143)
  assert.equal(await fatura('2027-03') - await fatura('2027-02'), 92857 + Math.round(200000 / 31))
  await env.DB.prepare('DELETE FROM estimates').run(); await dizer(HOJE)
  const casa = await categoria('Casa'), contas = await categoria('Contas da casa')
  const fim = async () => 278000 - (await ver()).em('2027-01-31', nu)
  await estimar(ana, 'Casa', nu, '500')
  await lancar(ana, { conta: `k${card}`, valor: '900', parcelas: '3', categoria_gasto: casa }) // parcela de 300 em janeiro
  assert.equal(await fim(), 20000)
  await repetir(ana, { descricao: 'Luz', valor: '180', conta: String(nu), n: '20', categoria_gasto: contas }); await estimar(ana, 'Contas da casa', nu, '400')
  assert.equal(await fim(), 20000 + 18000 + 22000)
  await lancar(ana, { conta: `k${card}`, valor: '450', categoria_gasto: casa }) // passou do estimado
  assert.equal(await fim(), 40000)
  const m = (o: Record<string, number>) => new Map(Object.entries(o)), r = (a: object, b: object) => Object.fromEntries(faltaPorLugar(m(a as never), m(b as never)))
  assert.deepEqual(r({ ben: 60000, k1: 100000 }, { din: 40000 }), { ben: 45000, k1: 75000 })
  assert.deepEqual(r({ ben: 60000, k1: 100000 }, { k1: 90000 }), { ben: 60000, k1: 10000 })
  assert.deepEqual(r({ ben: 60000, k1: 100000 }, { k1: 130000 }), { ben: 30000, k1: 0 })
  assert.deepEqual(r({ a: 100 }, { a: -50 }), { a: 150 }) // estorno devolve espaço
  assert.equal(espalhar(100000, 28).reduce((a, b) => a + b), 100000)
})
test('ET-07 e ET-08: média de três meses completos; benefício não mexe no livre', async () => {
  const { ana, nu } = await preparar(''), mercado = await categoria('Mercado')
  await env.DB.prepare("UPDATE accounts SET opening_date = '2026-09-01'").run()
  for (const [data, valor] of [['2026-10-05', '900'], ['2026-11-05', '1100'], ['2026-12-05', '1000'], ['2027-01-05', '7000']]) await lancar(ana, { conta: String(nu), data, valor, categoria_gasto: mercado })
  assert.deepEqual([...await medias(env)], [[+mercado, 100000]])
  assert.match((await ana.get('/estimativas')).texto, /Média dos últimos 3 meses.*Mercado.*1\.000,00/s)
  await env.DB.prepare("DELETE FROM transactions WHERE date < '2026-11-01'").run()
  assert.equal((await medias(env)).size, 0)
  const vale = await novaConta(ana, 'Alelo', '600', 'beneficio'), antes = (await ver()).em('2027-01-31')
  await estimar(ana, 'Restaurante', vale, '700')
  const p = await ver()
  assert.deepEqual([p.em('2027-01-31', vale), p.em('2027-01-31'), p.meses[0].beneficio], [-10000, antes, -10000])
})
test('AL-01 e AL-05: alerta por conta, e a transferência resolve', async () => {
  const { ana, bb, nu } = await preparar(), t = (await ana.get('/')).texto
  assert.match(t, /Banco do Brasil fica no negativo em 11\/01.*Faltam R\$\s800,00.*Transferir R\$\s800,00 de Nubank/s)
  const form = await ana.post('/novo', { tipo: 'transferencia', conta: String(nu), destino: String(bb), valor: '800,00' })
  assert.match(form.texto, /value="800,00"/)
  assert.equal((await d.listar(env, { mes: '2027-01' })).length, 0) // abrir não grava
  await lancar(ana, { tipo: 'transferencia', conta: String(nu), destino: String(bb), valor: '800' })
  const p = await ver()
  assert.deepEqual([p.alertas, p.em('2027-01-11', nu)], [[], 198000])
})
test('AL-06: esconder o alerta vale só para quem tocou, no Início', async () => {
  const { ana, bb } = await preparar(), bruno = await pessoa('Bruno'), VE = /Banco do Brasil fica no negativo/, h = (await ana.get('/')).texto
  const form = Object.fromEntries([...(/action="\/avisos\/visto">([\s\S]*?)<\/form>/.exec(h)![1]).matchAll(/name="(\w+)" value="([^"]*)"/g)].map(m => [m[1], m[2]]))
  assert.deepEqual(form, { conta: String(bb), data: '2027-01-11', falta: '80000' })
  for (const x of [{}, { ...form, conta: '999' }, { ...form, conta: "1'" }, { ...form, data: 'x' }, { ...form, data: '2099-01-01' }, { ...form, falta: '-1' }]) assert.equal((await ana.post('/avisos/visto', x as Record<string, string>)).para, '/')
  assert.match((await ana.get('/')).texto, VE)
  const r = await ana.post('/avisos/visto', form), depois = (await ana.get(r.para!)).texto
  assert.doesNotMatch(depois, VE)
  assert.match(depois, /Aviso escondido só para você.*\/avisos\/mostrar/s)
  const previsao = (await ana.get('/previsao')).texto
  assert.match(previsao, VE)
  assert.doesNotMatch(previsao, /Ok, já vi/)
  assert.match((await bruno.get('/')).texto, VE)
  // A falta cresce: volta. A IA, que usa a mesma tabela, não é afetada.
  await lancar(ana, { conta: String(bb), valor: '300', data: HOJE })
  assert.match((await ana.get('/')).texto, VE)
  await env.DB.prepare('DELETE FROM transactions WHERE amount = 30000').run()
  assert.doesNotMatch((await ana.get('/')).texto, VE)
  await ana.post('/avisos/mostrar', { conta: String(bb) })
  assert.match((await ana.get('/')).texto, VE)
})
test('AL-07: quando o alerta escondido volta', () => {
  const v = { data: '2027-01-11', falta: 80000, em: '2027-01-07' }, e = (dia: number, falta: number, hoje = '2027-01-07', x: Visto | undefined = v) => escondido({ dia, falta }, x, hoje)
  assert.deepEqual([e(4, 80000), e(4, 85000), e(4, 90000), e(4, 100)], [true, true, false, true])
  assert.deepEqual([e(3, 80000), e(11, 80000), e(12, 80000)], [false, true, false]) // antes; até 7 dias depois; outra falta
  assert.deepEqual([e(1, 80000, '2027-01-10'), e(0, 80000, '2027-01-11'), e(0, 80000, '2027-01-07', undefined)], [true, false, false])
  const ja = { data: '2027-01-11', falta: 80000, em: '2027-01-11' }
  assert.deepEqual([e(0, 80000, '2027-01-11', ja), e(0, 80000, '2027-01-17', ja), e(0, 80000, '2027-01-18', ja), e(5, 80000, '2027-01-12', ja)], [true, true, false, false])
})
test('AL-02 a AL-04: várias contas, guardado disponível e margem', () => {
  const c = (id: number, margem = 0) => ({ id, livre: true, margem }), s = (o: Record<number, number[]>) => new Map(Object.entries(o).map(([k, v]) => [+k, v])), cofre = (desde: string | null) => [{ saldo: 620000, desde }]
  assert.deepEqual(alertas([c(1), c(2)], s({ 1: [154000, -80000], 2: [50000, 50000] }), cofre(null), HOJE, 30), [{ conta: 1, dia: 1, pior: -80000, falta: 80000, doadoras: [{ id: 2, cede: 50000, hoje: true }], guardado: 620000 }])
  assert.equal(alertas([c(1)], s({ 1: [0, -1] }), cofre('2027-03-01'), HOJE, 30)[0].guardado, 0)
  assert.deepEqual(alertas([c(1, 20000)], s({ 1: [30000, 15000] }), [], HOJE, 30).map(a => [a.dia, a.falta]), [[1, 5000]])
  assert.deepEqual(alertas([c(1)], s({ 1: [100, 100] }), [], HOJE, 30), [])
  // Doadora não pode ficar negativa depois, e a menor que resolve é a escolhida.
  assert.deepEqual(alertas([c(1), c(2), c(3), c(4)], s({ 1: [-100, -100], 2: [90000, 50], 3: [900, 900], 4: [90000, 90000] }), [], HOJE, 30)[0].doadoras, [{ id: 3, cede: 100, hoje: true }])
  // Uma falta de cada vez: até a entrada do dia 3. A outra conta só tem o dinheiro a partir do dia 1.
  assert.deepEqual(alertas([c(1), c(2)], s({ 1: [500, -80000, -80000, -80000, -270000], 2: [0, 90000, 90000, 700000, 700000] }), [], HOJE, 30, [3]), [{ conta: 1, dia: 1, pior: -80000, falta: 80000, doadoras: [{ id: 2, cede: 80000, hoje: false }], guardado: 0 }])
})
test('AL-08: várias contas com falta viram um aviso só, sem prometer o mesmo dinheiro duas vezes', async () => {
  const c = (id: number) => ({ id, livre: true, margem: 0 }), s = (o: Record<number, number[]>) => new Map(Object.entries(o).map(([k, v]) => [+k, v])), cede = (o: Record<number, number[]>) => alertas(Object.keys(o).map(k => c(+k)), s(o), [], HOJE, 30).map(a => [a.conta, a.doadoras.map(x => [x.id, x.cede])])
  assert.deepEqual(cede({ 1: [0, -90000], 2: [0, -20000], 3: [4100, 4100] }), [[2, [[3, 4100]]], [1, []]])
  assert.deepEqual(cede({ 1: [0, -5000, -5000], 2: [0, 0, -3000], 3: [7000, 7000, 7000] }), [[1, [[3, 5000]]], [2, [[3, 2000]]]]) // a que vem antes, e a outra fica com o resto
  await dizer(HOJE)
  const ana = await pessoa('Ana'), contas = [await novaConta(ana, 'Bradesco', '100'), await novaConta(ana, 'Nubank', '100'), await novaConta(ana, 'Inter', '100')]
  await novaConta(ana, 'Banco do Brasil', '41')
  await novaConta(ana, 'Reserva', '5000', 'caixinha')
  for (const [i, valor] of ['900', '700', '366'].entries()) await lancar(ana, { conta: String(contas[i]), valor, data: '2027-01-11', descricao: 'Conta' })
  for (const [tela, botoes] of [['/previsao', 0], ['/', 3]] as const) {
    const t = (await ana.get(tela)).texto, n = (r: RegExp) => [...t.matchAll(r)].length
    assert.deepEqual([n(/role="alert"/g), n(/>Transferir R\$\s41,00 de Banco do Brasil para Inter</g), n(/>Transferir R\$/g), n(/Nas caixinhas, há/g), n(/>Ok, já vi</g)], [1, 1, 1, 1, botoes], tela)
    assert.match(t, /3 contas ficam no negativo.*Faltam R\$\s1\.666,00 no total.*Inter<\/strong>, em 11\/01: faltam R\$\s266,00/s)
  }
})
test('SI-01 a SI-06: simular não grava e é igual a lançar', async () => {
  const { ana, bb, card } = await preparar(), conta = `k${card}`
  await repetir(ana, { descricao: 'Salário', tipo: 'receita', valor: '100', conta: String(bb), n: '28' })
  const foto = async () => JSON.stringify(await Promise.all(['transactions', 'purchases', 'invoices', 'accounts', 'estimates'].map(async t => (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results)))
  const antes = await foto(), p = await ver(), sim = await ver({ valor: 300000, parcelas: 10, conta })
  assert.deepEqual(sim.meses.map((m, i) => p.meses[i].fim - m.fim), [0, 30000, 60000, 90000, 120000, 150000, 180000, 210000, 240000, 270000, 300000, 300000])
  const r = await ana.post('/previsao/simular', { valor: '3000', parcelas: '10', conta })
  assert.match(r.texto, /Falta dinheiro em novembro: −\sR\$\s20,00/)
  assert.match(r.texto, /10 parcelas de R\$\s300,00/)
  assert.equal(await foto(), antes)
  assert.equal(p.em(HOJE) - (await ver({ valor: 5000, parcelas: 1, conta: String(bb) })).em(HOJE), 5000)
  await lancar(ana, { conta, valor: '3000', parcelas: '10' })
  assert.deepEqual((await ver()).meses, sim.meses)
  assert.match((await ana.post('/previsao/simular', { valor: '1', parcelas: '1', conta })).texto, /Já faltava dinheiro em novembro, mesmo sem esta compra/)
  for (const x of [{ valor: 'x' }, { parcelas: '0' }, { parcelas: '99' }, { conta: 'k99' }, { conta: String(bb), parcelas: '2' }]) assert.equal((await ana.post('/previsao/simular', { valor: '100', parcelas: '1', conta, ...x })).status, 422, JSON.stringify(x))
})
test('ME-01 a ME-05: 12 meses iguais a um cálculo feito por outro caminho', async () => {
  const { ana, bb, nu, card } = await preparar(), cx = await novaConta(ana, 'Cofre', '0', 'caixinha')
  await repetir(ana, { descricao: 'Salário', tipo: 'receita', valor: '6400', conta: String(nu), n: '28' })
  await repetir(ana, { descricao: 'Aluguel', valor: '1900', conta: String(bb), n: '15' })
  await repetir(ana, { descricao: 'Guardar', tipo: 'transferencia', valor: '300', conta: String(nu), destino: String(cx), n: '1' })
  await repetir(ana, { descricao: 'Levar', tipo: 'transferencia', valor: '4500', conta: String(nu), destino: String(bb), n: '2' })
  await repetir(ana, { descricao: '13º', tipo: 'receita', valor: '3200', conta: String(nu), regra: 'anual', n: '30', mes: '11' })
  await repetir(ana, { descricao: 'Streaming', valor: '40', conta: `k${card}`, n: '20' })
  await lancar(ana, { conta: `k${card}`, valor: '3000', parcelas: '10' })
  await estimar(ana, 'Mercado', `k${card}`, '1000'); await estimar(ana, 'Combustível', nu, '310')
  // Por outro caminho: um dia de cada vez, com datas nativas e uma "gaveta" por fatura.
  const iso = (x: Date) => x.toISOString().slice(0, 10), ultimo = (a: number, m: number) => new Date(Date.UTC(a, m, 0)).getUTCDate()
  const feriado = new Set(['2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-04-21', '2027-05-01', '2027-05-27', '2027-09-07', '2027-10-12', '2027-11-02', '2027-11-15', '2027-11-20', '2027-12-25'])
  let b = 154000, n = 278000, c = 0
  const gaveta = new Map<string, number>([['2027-01', 234000]]), meses: { menor: number; fim: number; guardado: number }[] = []
  const guardar = (dia: Date, v: number) => { const m = dia.getUTCDate() < 3 ? dia : new Date(Date.UTC(dia.getUTCFullYear(), dia.getUTCMonth() + 1, 1)), k = iso(m).slice(0, 7); gaveta.set(k, (gaveta.get(k) ?? 0) + v) }
  for (let i = 0; i < 10; i++) { const k = iso(new Date(Date.UTC(2027, 1 + i, 1))).slice(0, 7); gaveta.set(k, (gaveta.get(k) ?? 0) + 30000) }
  const paga = new Map<string, string>()
  for (let m = 0; m < 12; m++) { let x = new Date(Date.UTC(2027, m, 10)); while ([0, 6].includes(x.getUTCDay()) || feriado.has(iso(x))) x = new Date(+x + 864e5); paga.set(iso(x), iso(new Date(Date.UTC(2027, m, 1))).slice(0, 7)) }
  for (let x = new Date(HOJE + 'T00:00:00Z'); iso(x) <= '2027-12-31'; x = new Date(+x + 864e5)) {
    const dia = x.getUTCDate(), a = x.getUTCFullYear(), m = x.getUTCMonth() + 1, primeiro = m === 1 ? 7 : 1, dias = ultimo(a, m) - primeiro + 1, k = dia - primeiro
    const parte = (total: number) => Math.round((total * (k + 1)) / dias) - Math.round((total * k) / dias)
    if (dia === 28) n += 640000
    if (dia === 15) b -= 190000
    if (dia === 1) { n -= 30000; c += 30000 }
    if (dia === 2) { n -= 450000; b += 450000 }
    if (m === 11 && dia === 30) n += 320000
    if (dia === 20) guardar(x, 4000)
    guardar(x, parte(100000)); n -= parte(31000)
    if (paga.has(iso(x))) b -= gaveta.get(paga.get(iso(x))!)!
    if (dia === primeiro) meses.push({ menor: Infinity, fim: 0, guardado: 0 })
    const u = meses.at(-1)!; u.menor = Math.min(u.menor, b + n); u.fim = b + n; u.guardado = c
  }
  const p = await ver()
  assert.deepEqual(p.meses.map(x => ({ menor: x.menor, fim: x.fim, guardado: x.guardado })), meses)
  assert.deepEqual([p.em('2027-12-31', bb), p.em('2027-12-31', nu)], [b, n])
  p.meses.forEach((x, i) => { assert.equal(x.comeca + x.grupos.reduce((t, g) => t + g[1], 0), x.fim); if (i) assert.equal(x.comeca, p.meses[i - 1].fim) })
  assert.equal(p.meses[0].menor, Math.min(...p.livre.previsto.slice(0, 25)))
  assert.match((await ana.get('/previsao')).texto, /12 meses/)
})
test('ME-06 a ME-09: escolher o mês do gráfico', async () => {
  const { ana, bb, nu, card } = await preparar(), p = await ver(), abre = async (q = '') => (await ana.get(`/previsao${q}`)).texto
  await repetir(ana, { descricao: 'Internet', valor: '100', conta: String(nu), n: '12' })
  const dias = (t: string) => JSON.parse(/data-dias="([^"]+)"/.exec(t)![1].replaceAll('&quot;', '"')) as [string, string][], titulo = (t: string) => /<div class="mes">.*?<strong>(.*?)<\/strong>/s.exec(t)![1]
  const pontas = (t: string) => [...t.matchAll(/<strong class="medio">(.*?)<\/strong>/g)].map(m => m[1])
  const jan = await abre(), fev = await abre(`?conta=${nu}&mes=2027-02`), dez = await abre('?mes=2027-12')
  assert.deepEqual([titulo(jan), dias(jan).length, dias(jan)[0][0], dias(jan).at(-1)![0]], ['janeiro de 2027', 25, 'Hoje', 'domingo, 31/01'])
  assert.doesNotMatch(jan, /Mês anterior/); assert.match(jan, /mes=2027-02#grafico"[^>]*aria-label="Próximo mês: fevereiro de 2027"/)
  assert.deepEqual([titulo(fev), dias(fev).length, dias(fev)[0][0], dias(fev).at(-1)![0]], ['fevereiro de 2027', 28, 'segunda, 01/02', 'domingo, 28/02'])
  assert.match(fev, new RegExp(`conta=${nu}&(amp;)?mes=2027-03#grafico`)); assert.match(fev, /name="mes" value="2027-02"/)
  assert.equal(pontas(fev)[0], pontas(await abre(`?conta=${nu}`))[1]); assert.match(pontas(fev)[0], /2\.680,00/); assert.match(pontas(fev)[1], /2\.580,00/)
  assert.equal(titulo(dez), 'dezembro de 2027'); assert.doesNotMatch(dez, /Próximo mês/); assert.match(dez, /Mês anterior: novembro/)
  for (const m of ['2026-12', '2028-01', 'x', '2027-13', '%3Cb%3E']) assert.equal(titulo(await abre(`?mes=${m}`)), 'janeiro de 2027', m)
  const sim = { valor: '1000', parcelas: '1', conta: `k${card}`, mes: '2027-01' }, r = (await ana.post('/previsao/simular', sim)).texto
  assert.equal(titulo(r), 'fevereiro de 2027'); assert.match(r, /name="ir" value="2027-03"/)
  const volta = (await ana.post('/previsao/simular', { ...sim, ir: '2027-01' })).texto
  assert.equal(titulo(volta), 'janeiro de 2027'); assert.match(volta, /inclui a compra simulada/)
  assert.equal(titulo((await ana.post('/previsao/simular', { ...sim, conta: String(bb), mes: '2027-05' })).texto), 'maio de 2027')
  assert.equal(p.meses.length, 12)
  await dizer('2027-01-31'); const um = await abre()
  assert.equal(dias(um).length, 1); assert.doesNotMatch(um, /NaN|Infinity/)
})
test('GE-01 e estimativas: barra, limites, repetição e versão', async () => {
  const { ana, bruno, nu } = { ...await preparar(''), bruno: await pessoa('Bruno') }, mercado = await categoria('Mercado')
  await estimar(ana, 'Mercado', nu, '1600'); await lancar(ana, { conta: String(nu), valor: '412', categoria_gasto: mercado })
  assert.match((await ana.get('/gastos')).texto, /26% de R\$\s1\.600,00/)
  assert.match((await ana.post('/estimativas', { categoria: mercado, conta: String(nu), valor: '5' })).texto, /Já existe/)
  const id = (await env.DB.prepare('SELECT id FROM estimates').first<{ id: number }>())!.id
  await ana.post(`/estimativas/${id}`, { valor: '362', versao: '1' })
  assert.match((await ana.get('/gastos')).texto, /R\$\s50,00 acima do estimado/)
  assert.equal((await bruno.post(`/estimativas/${id}`, { valor: '1', versao: '1' })).status, 409)
  await ana.post(`/estimativas/${id}/excluir`)
  assert.equal((await env.DB.prepare('SELECT count(*) n FROM estimates').first<{ n: number }>())!.n, 0)
})
test('Dois anos de lançamentos: previsão em menos de 1 segundo', async () => {
  const { ana, nu, card } = await preparar('')
  await env.DB.batch(Array.from({ length: 24 }, (_, i) => env.DB.prepare("INSERT OR IGNORE INTO invoices (card_id, month, closing_date, due_date) SELECT ?1, strftime('%Y-%m', '2025-02-01', ?2), strftime('%Y-%m-03', '2025-02-01', ?2), strftime('%Y-%m-10', '2025-02-01', ?2)").bind(card, `+${i} months`)))
  await env.DB.prepare(`WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 5000) INSERT INTO transactions (client_id, kind, status, date, amount, account_id, invoice_id, user_id, description, name_key, category_id, created_by, created_at)
    SELECT 'g' || i, 'gasto', 'confirmado', date('2025-01-10', '+' || (i % 720) || ' days'), 1000 + i, iif(i % 2, ?1, NULL), iif(i % 2, NULL, (SELECT id FROM invoices WHERE month = strftime('%Y-%m', date('2025-01-10', '+' || (i % 720) || ' days'), '+1 months'))), ?2, 'x', 'x', 1 + i % 14, ?2, 0 FROM s WHERE i % 2 = 1 OR EXISTS (SELECT 1 FROM invoices WHERE month = strftime('%Y-%m', date('2025-01-10', '+' || (i % 720) || ' days'), '+1 months'))`).bind(nu, ana.id).run()
  for (let i = 1; i <= 20; i++) await repetir(ana, { descricao: `R${i}`, valor: '10', conta: String(nu), n: String(i) })
  for (const c of ['Mercado', 'Saúde', 'Lazer', 'Restaurante']) await estimar(ana, c, `k${card}`, '9000')
  assert.ok((await env.DB.prepare('SELECT count(*) n FROM transactions').first<{ n: number }>())!.n > 4000)
  const t = performance.now(); assert.equal((await ana.get('/previsao?mes=2027-06')).status, 200)
  const ms = performance.now() - t; console.log(`previsão: ${Math.round(ms)} ms`)
  assert.ok(ms < 1000, `${ms} ms`)
})
test('Estimativa em dois lugares: o gasto abate primeiro a do lugar em que foi feito', async () => {
  const { ana, bb, card } = await preparar(''), vale = await novaConta(ana, 'Alelo', '1000', 'beneficio'), mercado = await categoria('Mercado')
  await estimar(ana, 'Mercado', vale, '600'); await estimar(ana, 'Mercado', `k${card}`, '1000')
  await lancar(ana, { conta: String(vale), valor: '400', categoria_gasto: mercado })
  const p = await ver()
  assert.equal(p.em('2027-01-31', vale), 60000 - 20000)
  assert.equal(p.em('2027-02-10', bb), 154000 - 100000 - 7143) // janeiro inteiro e 2 dias de fevereiro no cartão
})
test('Item de cartão atrasado pesa na fatura em que vai cair ao ser confirmado', async () => {
  const { ana, bb, card } = await preparar(), antes = await ver()
  await repetir(ana, { descricao: 'Clube', valor: '500', conta: `k${card}`, n: '2', inicio: '2027-01-01' })
  const p = await ver(), id = (await d.recorrencias(env))[0].id
  assert.equal(antes.em('2027-01-11', bb) - p.em('2027-01-11', bb), 50000)
  await ana.post(`/ocorrencias/${id}/2027-01`, { acao: 'confirmar' })
  assert.deepEqual((await ver()).meses, p.meses)
})
test('Simular em conta fora do Livre olha para ela', async () => {
  const { ana } = await preparar(''), vale = await novaConta(ana, 'Alelo', '600', 'beneficio')
  assert.match((await ana.post('/previsao/simular', { valor: '3000', conta: String(vale) })).texto, /Falta dinheiro em Alelo em janeiro: −\sR\$\s2\.400,00/)
  assert.match((await ana.post('/previsao/simular', { valor: '100', conta: String(vale) })).texto, /Cabe nos 12 meses/)
})
test('Conta com fatura a pagar não é arquivada; se já estiver, a fatura pesa na conta do cartão', async () => {
  const { ana, bb, nu, card } = await preparar(), v = (await env.DB.prepare('SELECT version v FROM invoices').first<{ v: number }>())!.v
  await ana.post(`/faturas/${card}/2027-01/datas`, { fechamento: '2027-01-03', vencimento: '2027-01-10', conta: String(nu), versao: String(v) })
  await lancar(ana, { tipo: 'transferencia', conta: String(nu), destino: String(bb), valor: '2780' })
  assert.match((await ana.post(`/contas/${nu}/arquivar`)).texto, /fatura a pagar por esta conta: BB/)
  await env.DB.prepare('UPDATE accounts SET archived_at = 1 WHERE id = ?').bind(nu).run()
  assert.equal((await ver()).em('2027-01-11', bb), 154000 + 278000 - 234000)
})
test('Recorrência com categoria automática não pesa também na estimativa', async () => {
  const { ana, nu } = await preparar(''), contas = await categoria('Contas da casa')
  await lancar(ana, { conta: String(nu), valor: '1', descricao: 'Conta de luz', categoria_gasto: contas })
  await repetir(ana, { descricao: 'Conta de luz', valor: '180', conta: String(nu), n: '20' }); await estimar(ana, 'Contas da casa', nu, '400')
  const p = await ver()
  assert.equal(p.meses[0].fim - p.meses[1].fim, 40000)
})
test('Mês no vermelho diz o primeiro dia; data provável aparece', async () => {
  const { ana, nu, bb } = await preparar('')
  await dizer('2027-12-20')
  await repetir(ana, { descricao: 'Aluguel', valor: '3000', conta: String(bb), n: '11', inicio: '2027-12-20' }); await repetir(ana, { descricao: 'Escola', valor: '3000', conta: String(nu), n: '25', inicio: '2027-12-20' })
  await repetir(ana, { descricao: 'Salário', tipo: 'receita', valor: '1', conta: String(nu), regra: 'util_fim', n: '1', calendario: 'trabalho', inicio: '2027-12-20' })
  const p = await ver(), m = p.meses[1]
  assert.deepEqual([m.faltaDia, m.menorDia, m.provavel], ['2028-01-11', '2028-01-30', true].map((x, i) => (i === 1 ? m.menorDia : x)))
  const t = (await ana.get('/previsao?mes=2028-01')).texto
  assert.match(t, /Falta dinheiro desde 11\/01/)
  assert.match(t, /Salário \(data provável\)/)
})
test('Mês pela metade não entra na média', async () => {
  const { ana, nu } = await preparar(''), mercado = await categoria('Mercado') // contas abertas em 20/12/2026
  await env.DB.batch([['2026-12-26', 20000], ['2027-01-10', 100000], ['2027-02-10', 100000], ['2027-03-10', 100000]].map(([data, v], i) => env.DB.prepare("INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, category_id, created_by, created_at) VALUES (?, 'gasto', 'confirmado', ?, ?, ?, ?, '', '', ?, ?, 0)").bind(`m${i}`, data, v, nu, ana.id, +mercado, ana.id)))
  await dizer('2027-03-15'); assert.equal((await medias(env)).size, 0)
  await dizer('2027-04-02'); assert.deepEqual([...(await medias(env)).values()], [100000])
})
test('LG-01 a LG-05: Livre + guardado', async () => {
  await dizer(HOJE)
  const ana = await pessoa('Ana'), bb = await novaConta(ana, 'Bradesco', '1000'), pou = await novaConta(ana, 'Poupança', '500', 'poupanca'), cx = await novaConta(ana, 'Viagem', '5000', 'caixinha'), vale = await novaConta(ana, 'Alelo', '600', 'beneficio')
  const fecha = (m: { comeca: number; fim: number; grupos: [string, number][] }[]) => m.forEach((x, i) => { assert.equal(x.comeca + x.grupos.reduce((t, g) => t + g[1], 0), x.fim, `mês ${i}`); if (i) assert.equal(x.comeca, m[i - 1].fim) })
  const em = (v: { previsto: number[] }, data: string) => v.previsto[diferenca(data, HOJE)]
  let p = await ver()
  assert.deepEqual([p.visao('').previsto[0], p.visao('tudo').previsto[0], p.visao(String(vale)).previsto[0]], [100000, 650000, 60000])
  assert.deepEqual(p.visao('').meses, p.meses)
  // LG-02 e LG-04
  await repetir(ana, { descricao: 'Guardar', tipo: 'transferencia', valor: '300', conta: String(bb), destino: String(cx), n: '20' })
  await repetir(ana, { descricao: 'Auxílio', tipo: 'receita', valor: '900', conta: String(bb), n: '25' })
  p = await ver()
  assert.deepEqual([em(p.visao(''), '2027-01-20'), em(p.visao('tudo'), '2027-01-20'), em(p.visao(''), '2027-01-25'), em(p.visao('tudo'), '2027-01-25')], [70000, 650000, 160000, 740000])
  for (const q of ['', 'tudo', String(cx)]) fecha(p.visao(q).meses)
  const texto = async (q: string) => (await ana.get(`/previsao?conta=${q}`)).texto, grafico = (t: string) => t.slice(t.indexOf('id="grafico"'), t.indexOf('id="simular"'))
  const tela = await texto('tudo'), livre = await texto('')
  assert.match(tela, /<option value="tudo" selected>Livre \+ guardado/); assert.match(tela, /12 meses <small>Livre \+ guardado/); assert.match(tela, /Só o Livre/); assert.match(tela, /conta=tudo&(amp;)?mes=2027-02/)
  assert.doesNotMatch(grafico(tela), /Guardar:/); assert.match(grafico(tela), /Auxílio: \+/); assert.match(grafico(livre), /Guardar: −/)
  assert.match(livre, /12 meses <small>Dinheiro livre/); assert.match(await texto(String(pou)), /12 meses <small>Poupança/); assert.match(await texto('999'), /12 meses <small>Dinheiro livre/)
  // LG-03
  await env.DB.prepare("UPDATE accounts SET available_from = '2027-03-15' WHERE id = ?").bind(cx).run()
  p = await ver(); const t = p.visao('tudo')
  assert.deepEqual([t.previsto[0], em(t, '2027-01-20'), em(t, '2027-03-14'), em(t, '2027-03-15')], [150000, 120000, 270000, 830000])
  fecha(t.meses); assert.ok(t.meses[2].grupos.some(g => g[0] === 'Resgate liberado' && g[1] === 560000)); assert.deepEqual(p.visao('').meses, p.meses)
  assert.match(await texto('tudo'), /Viagem só entra em 15\/03\/2027/)
  await env.DB.prepare("UPDATE accounts SET available_from = '2030-01-01' WHERE id = ?").bind(cx).run(); fecha((await ver()).visao('tudo').meses)
  await env.DB.prepare('UPDATE accounts SET available_from = NULL WHERE id = ?').bind(cx).run()
  // LG-05
  const simular = async (valor: string) => (await ana.post('/previsao/simular', { valor, parcelas: '1', conta: String(bb), visao: 'tudo' })).texto
  const cobre = await simular('2000')
  assert.match(cobre, /Falta dinheiro em janeiro.*O menor saldo do Livre.*O guardado cobre essa falta/s); assert.match(cobre, /12 meses <small>Livre \+ guardado/); assert.match(cobre, /name="visao" value="tudo"/)
  assert.match(await simular('90000'), /Nem o guardado cobre/); assert.doesNotMatch(await simular('10'), /guardado cobre/)
  await repetir(ana, { descricao: 'Obra', valor: '3000', conta: String(bb), n: '10' })
  assert.match(await simular('1500'), /cobre só por um tempo: mesmo com ele, falta em (fevereiro|março|abril|maio)/)
})
