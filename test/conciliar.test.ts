import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as k from '../src/conciliar.ts'
import * as d from '../src/dados.ts'
import app from '../src/index.ts'
import { aparelho, categoria, dizer, env, novaConta, ORIGEM, pessoa } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
const HOJE = '2026-12-27', MES = '/lancamentos?mes=2026-12'
const saldo = async (id: number) => (await d.conta(env, id))!.balance
const ver = async (id: number) => (await d.lancamento(env, id))!
const marcas = async (...ids: number[]) => Promise.all(ids.map(async id => { const l = await ver(id); return [l.checked, l.to_checked] }))
const lancar = async (p: P, x: Record<string, string | number>) => {
  const r = await p.post('/lancamentos', { client_id: crypto.randomUUID(), tipo: 'gasto', pessoa: String(p.id), data: HOJE, valor: '10', ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, String(v)])) })
  assert.equal(r.status, 303, r.texto); return +/\d+/.exec(r.para!)![0]
}
const repetir = async (p: P, x: Record<string, string>) => { assert.equal((await p.post('/recorrencias', { tipo: 'gasto', pessoa: String(p.id), regra: 'dia_mes', nao_util: 'manter', calendario: 'bancos', acao: 'salvar', ...x })).status, 303); return (await env.DB.prepare('SELECT max(id) id FROM recurrences').first<{ id: number }>())!.id }
/** Contas desde 01/10; cartão fecha no dia 3 e vence no dia 10. */
async function preparar() {
  await dizer('2026-10-01')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), bb = await novaConta(ana, 'BB', '1000'), nu = await novaConta(ana, 'Nubank', '1000')
  const card = +/\d+/.exec((await ana.post('/cartoes', { nome: 'Visa', fechamento: '3', vencimento: '10', conta: String(bb) })).para!)![0]
  await dizer(HOJE)
  return { ana, bruno, bb, nu, card }
}
const lista = async (p: P, url: string) => { const { texto, status } = await p.get(url); assert.equal(status, 200); return texto.slice(texto.indexOf('<main>')).replace(/<details class="cartao"[^]*?<\/details>/, '') }
/** Nomes na ordem em que aparecem. */
const nomes = async (p: P, url: string, ...quais: string[]) => { const t = await lista(p, url); return quais.filter(n => t.includes(n)).sort((a, b) => t.indexOf(a) - t.indexOf(b)) }
const linha = async (p: P, url: string, nome: string) => (await lista(p, url)).split('<li>').find(x => x.includes(nome))!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const quadro = async (p: P, url: string, nome: string) => new RegExp(`<span>${nome}</span><strong[^>]*>R\\$\\s([\\d.,]+)`).exec(await lista(p, url))?.[1]
const total = (t: string) => ({ vistos: /name="vistos" value="([^"]*)"/.exec(t)![1], saldo: /name="saldo" value="([^"]*)"/.exec(t)![1] })

test('CB-01 a CB-03: vencido e não pago; pagar com um toque, desfazer e pagar adiantado', async () => {
  const { ana, bb } = await preparar(), id = await lancar(ana, { conta: bb, valor: 180, data: '2026-12-20', descricao: 'Boleto', falta: 1 })
  assert.equal(await saldo(bb), 100000)
  assert.match(await linha(ana, MES, 'Boleto'), /A pagar · atrasado/); assert.match((await ana.get('/resolver')).texto, /Boleto[^]*atrasado[^]*Paguei/)
  const t = await lista(ana, MES), volta = /name="volta" value="([^"]+)"/.exec(t)![1].replaceAll('&amp;', '&')
  const r = await ana.post(`/lancamentos/${id}/confirmar`, { volta }); assert.match(r.para!, /^\/lancamentos\?mes=2026-12&feito=quitado_gasto&reabrir=/)
  assert.equal(await saldo(bb), 82000); assert.match(await linha(ana, r.para!, 'Boleto'), /✓ Pago/)
  assert.match((await ana.get(r.para!)).texto, /Marcado como pago[^]*Desfazer/)
  await ana.post(`/lancamentos/${id}/reabrir`, { volta }); assert.equal(await saldo(bb), 100000); assert.equal((await ver(id)).date, '2026-12-20')
  const outro = await lancar(ana, { conta: bb, valor: 50, data: '2026-12-30', descricao: 'Luz' }), pago = await ana.post(`/lancamentos/${outro}/confirmar`, { volta })
  assert.equal((await ver(outro)).date, HOJE); assert.match(pago.para!, /era=2026-12-30/)
  assert.match((await ana.get(pago.para!)).texto, /name="era" value="2026-12-30"/)
  await ana.post(`/lancamentos/${outro}/reabrir`, { volta, era: '2026-12-30' }); assert.deepEqual([(await ver(outro)).date, (await ver(outro)).status], ['2026-12-30', 'previsto'])
  // `volta` é relida: nunca leva para fora da lista.
  assert.match((await ana.post(`/lancamentos/${outro}/confirmar`, { volta: 'https://mau.test/?mes=2026-12&situacao=x' })).para!, /^\/lancamentos\?mes=/)
})
test('CB-04: recorrência paga pela lista, uma vez só', async () => {
  const { ana, bruno, bb } = await preparar(), rec = await repetir(ana, { descricao: 'Internet', valor: '120', conta: String(bb), n: '28' }), url = `/ocorrencias/${rec}/2026-12`
  assert.match(await lista(ana, MES), new RegExp(`action="${url}" class="quitar`))
  const rs = await Promise.all([ana, bruno].map(p => p.post(url, { acao: 'confirmar', volta: 'mes=2026-12' })))
  assert.ok(rs.every(r => r.para!.startsWith('/lancamentos?mes=2026-12&'))); assert.equal(await saldo(bb), 88000)
  const id = +/desfazer=(\d+)/.exec(rs.map(r => r.para).join())![1]
  assert.match((await ana.post(`/lancamentos/${id}/excluir`, { volta: 'mes=2026-12' })).para!, /^\/lancamentos\?mes=2026-12&feito=aberto/); assert.equal(await saldo(bb), 100000)
  assert.match(await linha(ana, MES, 'Internet'), /A pagar/)
})
test('CB-05 e CB-14: editar não paga sozinho; mudar o que o banco mostra tira a marca', async () => {
  const { ana, bb, nu } = await preparar(), id = await lancar(ana, { conta: bb, valor: 180, data: '2026-12-20', descricao: 'Boleto', falta: 1 })
  assert.match((await ana.get(`/lancamentos/${id}`)).texto, /name="falta" value="1" checked/)
  const salvar = async (x: Record<string, string>) => ana.post(`/lancamentos/${id}`, { versao: String((await ver(id)).version), tipo: 'gasto', valor: '190', descricao: 'Boleto', conta: String(bb), pessoa: String(ana.id), data: '2026-12-20', ...x })
  await salvar({ falta: '1' }); assert.deepEqual([(await ver(id)).status, (await ver(id)).amount], ['previsto', 19000])
  await salvar({}); assert.equal((await ver(id)).status, 'confirmado')
  await ana.post(`/contas/${bb}/conferir`, { informado: '810' }); assert.deepEqual(await marcas(id), [[1, 0]])
  assert.match((await salvar({ categoria_gasto: await categoria('Casa'), descricao: 'Boleto da casa' })).para!, /editado/); assert.deepEqual(await marcas(id), [[1, 0]])
  for (const muda of [{ valor: '191' }, { data: '2026-12-21' }, { conta: String(nu) }, { falta: '1' }] as Record<string, string>[]) {
    await env.DB.prepare('UPDATE transactions SET checked = 1, status = ?').bind('confirmado').run()
    const r = await salvar(muda); assert.match(r.para!, /semmarca/); assert.deepEqual(await marcas(id), [[0, 0]]); await salvar({})
  }
})
test('CB-06: a compra no cartão segue a fatura', async () => {
  const { ana, bb, card } = await preparar(), a = await lancar(ana, { conta: `k${card}`, valor: 500, data: '2026-11-20', descricao: 'Mercado' })
  const pagar = (valor: string) => ana.post(`/faturas/${card}/2026-12/pagar`, { client_id: crypto.randomUUID(), valor, conta: String(bb), data: '2026-12-10' }), url = '/lancamentos?mes=2026-11'
  assert.match(await linha(ana, url, 'Mercado'), /Na fatura/); assert.doesNotMatch(await lista(ana, url), /class="quitar/)
  await dizer('2026-12-10'); assert.equal((await pagar('200')).status, 303); assert.match(await linha(ana, url, 'Mercado'), /paga em parte/); assert.match((await ana.get(`/lancamentos/${a}`)).texto, /Fatura paga em parte/)
  assert.deepEqual(await nomes(ana, `${url}&situacao=fatura`, 'Mercado'), ['Mercado'])
  await pagar('300'); assert.match(await linha(ana, url, 'Mercado'), /Fatura paga/); assert.deepEqual(await nomes(ana, `${url}&situacao=fatura`, 'Mercado'), [])
  assert.deepEqual(await nomes(ana, `${url}&situacao=quitados`, 'Mercado'), ['Mercado']); assert.equal(await quadro(ana, `${url}&situacao=quitados`, 'Gastos'), '500,00')
})
test('O que faltou de uma fatura e foi pago na seguinte está pago', async () => {
  const { ana, bb, card } = await preparar(); await lancar(ana, { conta: `k${card}`, valor: 500, data: '2026-11-20', descricao: 'Mercado' }); await dizer('2026-12-10')
  const pagar = (mes: string, valor: string, data: string) => ana.post(`/faturas/${card}/${mes}/pagar`, { client_id: crypto.randomUUID(), valor, conta: String(bb), data }), url = '/lancamentos?mes=2026-11'
  await pagar('2026-12', '200', '2026-12-10'); await dizer(HOJE); await lancar(ana, { conta: `k${card}`, valor: 40, data: HOJE })
  assert.match(await linha(ana, url, 'Mercado'), /paga em parte/)
  await dizer('2027-01-11'); assert.equal((await pagar('2027-01', '340', '2027-01-11')).status, 303); assert.match(await linha(ana, url, 'Mercado'), /Fatura paga /)
})
test('CB-07, CB-08, CB-18 a CB-21: total do mês e filtros', async () => {
  const { ana, bb, nu, card } = await preparar()
  await lancar(ana, { conta: bb, valor: 180, data: '2026-12-28', descricao: 'Luz' }); await lancar(ana, { conta: `k${card}`, valor: 500, data: '2026-11-20', descricao: 'Geladeira' }); await lancar(ana, { conta: `k${card}`, valor: 90, data: '2026-12-20', descricao: 'Mercado' })
  assert.equal(await quadro(ana, MES, 'A pagar'), '680,00')
  await lancar(ana, { conta: nu, valor: 180, data: '2026-11-15', descricao: 'Agua', falta: 1 }); await lancar(ana, { conta: nu, valor: 70, descricao: 'Internet' }); await lancar(ana, { tipo: 'receita', conta: bb, valor: 3000, data: '2026-12-30', descricao: 'Salario' }); await lancar(ana, { tipo: 'transferencia', conta: bb, destino: nu, valor: 25, data: '2026-12-29' })
  assert.equal(await quadro(ana, MES, 'A pagar'), '860,00'); assert.match(await lista(ana, MES), /inclui R\$\s180,00 de meses anteriores/)
  assert.equal(await quadro(ana, '/lancamentos?mes=2027-01', 'A pagar'), '90,00')
  const T = ['Luz', 'Agua', 'Internet', 'Salario', 'Mercado', 'BB para Nubank', '>Visa'], em = (s: string) => nomes(ana, `${MES}&situacao=${s}`, ...T)
  assert.deepEqual(await em('pagar'), ['Agua', '>Visa', 'Luz']); assert.equal(await quadro(ana, `${MES}&situacao=pagar`, 'A pagar'), '860,00')
  assert.deepEqual([await em('receber'), await em('quitados'), await em('transferir'), await em('fatura'), await em('banco')], [['Salario'], ['Internet'], ['BB para Nubank'], ['Mercado'], ['Internet']])
  assert.deepEqual(new Set(await nomes(ana, MES, ...T)), new Set(['Luz', 'Internet', 'Salario', 'Mercado', 'BB para Nubank']))
  // CB-19: os filtros continuam ao trocar de mês.
  assert.match(await lista(ana, `${MES}&situacao=pagar&conta=${nu}`), new RegExp(`href="/lancamentos\\?mes=2027-01&(amp;)?situacao=pagar&(amp;)?conta=${nu}"`))
  assert.deepEqual(await nomes(ana, `${MES}&situacao=pagar&conta=${nu}`, ...T), ['Agua'])
  // CB-20: de qualquer mês, a mais antiga primeiro, sem setas de mês.
  const rec = await repetir(ana, { descricao: 'Escola', valor: '300', conta: String(bb), n: '5', inicio: '2026-12-01' }); await env.DB.prepare("UPDATE recurrences SET start_date = '2026-10-01' WHERE id = ?").bind(rec).run()
  assert.deepEqual(await nomes(ana, '/lancamentos?situacao=atrasados', 'Agua', 'Escola', '>Visa', 'Luz'), ['Escola', 'Agua', '>Visa'])
  assert.doesNotMatch(await lista(ana, '/lancamentos?situacao=atrasados'), /Próximo mês/)
  // CB-21: fatura não tem categoria nem pessoa.
  const cat = await categoria('Mercado'); assert.match(await lista(ana, `${MES}&situacao=pagar&categoria=${cat}`), /Nada a pagar em dezembro de 2026 com estes filtros/)
  assert.deepEqual(await nomes(ana, `${MES}&situacao=pagar&pessoa=${ana.id}`, '>Visa', 'Luz'), ['Luz'])
  // Sem mês: o agendado aparece; a recorrência, só até hoje.
  assert.equal((await lista(ana, '/lancamentos?mes=&situacao=pagar')).split('>Escola').length - 1, 3)
})
test('CB-22 a CB-24: pagar no filtro, muitos lançamentos e situação inventada', async () => {
  const { ana, bb } = await preparar(), id = await lancar(ana, { conta: bb, valor: 180, data: '2026-12-01', descricao: 'Luz', falta: 1 }); await lancar(ana, { conta: bb, valor: 20, data: '2026-12-02', descricao: 'Agua', falta: 1 })
  await env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 320) INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, created_by, created_at) SELECT 'x' || i, 'gasto', 'confirmado', '2026-12-10', 1, ?1, ?2, 'Varios', 'varios', ?2, 0 FROM n`).bind(bb, ana.id).run()
  const url = `${MES}&situacao=pagar`, volta = 'mes=2026-12&situacao=pagar'
  assert.deepEqual([await nomes(ana, url, 'Luz', 'Agua'), await quadro(ana, url, 'A pagar')], [['Luz', 'Agua'], '200,00'])
  const r = await ana.post(`/lancamentos/${id}/confirmar`, { volta }); assert.ok(r.para!.startsWith(url))
  assert.deepEqual([await nomes(ana, url, 'Luz', 'Agua'), await quadro(ana, r.para!, 'A pagar')], [['Agua'], '20,00'])
  assert.match((await ana.post(`/lancamentos/${id}/reabrir`, { volta })).para!, /situacao=pagar&feito=aberto/); assert.deepEqual(await nomes(ana, url, 'Luz'), ['Luz'])
  for (const s of ['x', 'constructor', '__proto__', '%27']) assert.match(await lista(ana, `${MES}&situacao=${s}`), /aria-current="true">Todos/)
})

const ofx = (itens: [string, number, string][]) => `OFXHEADER:100\n\n<OFX><BANKMSGSRSV1><BANKTRANLIST>${itens.map(([dt, v, x], i) => `<STMTTRN><TRNTYPE>OTHER</TRNTYPE><DTPOSTED>${dt.replaceAll('-', '')}</DTPOSTED><TRNAMT>${v.toFixed(2)}</TRNAMT><FITID>${dt}${i}${x}</FITID><MEMO>${x}</MEMO></STMTTRN>`).join('')}</BANKTRANLIST></BANKMSGSRSV1></OFX>`
async function importar(p: P, conta: number, itens: [string, number, string][]) {
  const f = new FormData(); f.set('arquivo', new File([ofx(itens)], 'a'))
  const r = await app.request(`${ORIGEM}/contas/${conta}/importar`, { method: 'POST', body: f, headers: { cookie: p.cookie(), origin: ORIGEM } }, env), id = +/importacoes\/(\d+)/.exec(r.headers.get('location')!)![1], m = await import('../src/importacao.ts'), x = async () => m.situacao(env, (await m.importacao(env, id))!)
  const agir = (o: string, c: Record<string, string> = {}) => p.post(`/importacoes/${id}/${o}`, c)
  if ((await x()).pares.length) await agir('pares', { vistos: String((await x()).pares.length) })
  if ((await x()).novas.length) await agir('novas', { vistos: String((await x()).novas.length) })
  return { id, agir, x }
}
test('CB-09: importar marca o que está no extrato; desfazer tira', async () => {
  const { ana, bb, nu } = await preparar(), ids = [await lancar(ana, { conta: bb, valor: 11, data: '2026-12-10', descricao: 'Padaria' }), await lancar(ana, { conta: bb, valor: 12, data: '2026-12-11', descricao: 'Farmacia' }), await lancar(ana, { tipo: 'transferencia', conta: bb, destino: nu, valor: 13, data: '2026-12-12' })]
  const i = await importar(ana, bb, [['2026-12-10', -11, 'Padaria'], ['2026-12-11', -12, 'Farmacia'], ['2026-12-12', -13, 'Transf Nubank'], ...Array.from({ length: 7 }, (_, k): [string, number, string] => [`2026-12-${13 + k}`, -100 - k, `Loja ${'abcdefg'[k]}`])])
  assert.deepEqual(await marcas(...ids), [[0, 0], [0, 0], [0, 0]])
  assert.equal((await i.agir('concluir', { acao: 'sem' })).status, 303)
  assert.deepEqual(await marcas(...ids), [[1, 0], [1, 0], [1, 0]]); assert.equal((await env.DB.prepare('SELECT count(*) n FROM transactions WHERE checked = 1').first<{ n: number }>())!.n, 10)
  // CB-13: a transferência só está no banco quando os dois lados foram vistos.
  assert.deepEqual([(await ver(ids[2])).no_banco, (await ver(ids[2])).falta_banco, (await ver(ids[0])).no_banco], [0, 1, 1])
  assert.match((await ana.get(`/lancamentos/${ids[2]}`)).texto, /Vista no banco só em BB/)
  assert.match((await ana.post(`/contas/${nu}/conferir/itens`, { total: '1' })).texto, /BB para Nubank/); assert.doesNotMatch((await ana.post(`/contas/${bb}/conferir/itens`, { total: '1' })).texto, /BB para Nubank/)
  // Marcar do outro lado não impede desfazer, e a marca do outro banco fica.
  await ana.post(`/contas/${nu}/conferir`, { informado: '1013' }); assert.equal((await ver(ids[2])).no_banco, 1)
  await i.agir('desfazer'); assert.deepEqual(await marcas(...ids), [[0, 0], [0, 0], [0, 1]]); assert.equal(await saldo(bb), 96400)
})
test('Virar transferência leva a marca para o lado certo', async () => {
  const { ana, bb, nu } = await preparar(), entra = await lancar(ana, { tipo: 'receita', conta: nu, valor: 30, descricao: 'Pix' })
  await ana.post(`/contas/${nu}/conferir`, { informado: '1030' }); assert.deepEqual(await marcas(entra), [[1, 0]])
  const r = await ana.post('/transferencias', { de: 'lancamento', vistos: `${entra}-${(await ver(entra)).version}`, item: String(entra), conta: String(bb) })
  const l = await ver(entra); assert.equal(r.status, 303, r.texto); assert.deepEqual([l.kind, l.account_id, l.checked, l.to_account_id, l.to_checked], ['transferencia', bb, 0, nu, 1])
})
test('CB-10: saldo igual marca tudo o que foi pago, menos dinheiro e o que está a pagar', async () => {
  const { ana, bb } = await preparar(), pago = await lancar(ana, { conta: bb, valor: 100, descricao: 'Pago' }), aberto = await lancar(ana, { conta: bb, valor: 50, falta: 1 })
  await ana.post(`/contas/${bb}/conferir`, { informado: '900' }); assert.deepEqual(await marcas(pago, aberto), [[1, 0], [0, 0]]); assert.match(await linha(ana, MES, 'Pago'), /No banco/)
  // Não volta para a pagar sem antes tirar a conferência.
  assert.match((await ana.post(`/lancamentos/${pago}/reabrir`, { de: 'lancamento' })).para!, /naoabre/); assert.equal((await ver(pago)).status, 'confirmado')
  assert.match((await ana.post(`/lancamentos/${pago}/desconferir`)).para!, /desconferido/); await ana.post(`/lancamentos/${pago}/reabrir`, { de: 'lancamento' }); assert.equal((await ver(pago)).status, 'previsto')
  const cx = await novaConta(ana, 'Carteira', '100', 'dinheiro'), nota = await lancar(ana, { conta: cx, valor: 5 }); assert.deepEqual([(await ver(nota)).falta_banco, (await ver(nota)).no_banco], [0, 0]); assert.equal((await ana.post(`/contas/${cx}/conferir/itens`, { total: '1' })).status, 404)
})
test('CB-11, CB-12, CB-15 e CB-16: conferir um por um', async () => {
  const { ana, bruno, bb, nu, card } = await preparar(), url = `/contas/${bb}/conferir/itens`
  const luz = await lancar(ana, { conta: bb, valor: 180, descricao: 'Luz' }), feira = await lancar(ana, { conta: bb, valor: 20, descricao: 'Feira' }), alheio = await lancar(ana, { conta: nu, valor: 5 }), compra = await lancar(ana, { conta: `k${card}`, valor: 9 }), aberto = await lancar(ana, { conta: bb, valor: 7, falta: 1 })
  assert.match((await ana.post(`/contas/${bb}/conferir`, { informado: '980' })).texto, /Conferir um por um/)
  const enviar = async (p: P, itens: number[], x: Record<string, string>, visto?: { vistos: string; saldo: string }) => {
    const v = visto ?? total((await p.post(url, { total: '980' })).texto), corpo = new URLSearchParams({ total: '980', ...v, ...x }); for (const i of itens) corpo.append('item', String(i))
    return p.post(url, corpo.toString() as never, { 'content-type': 'application/x-www-form-urlencoded' })
  }
  assert.match((await enviar(ana, [], { acao: 'concluir' })).texto, /Ainda não bate/)
  // CB-16
  for (const id of [alheio, compra, aberto, 999]) assert.equal((await enviar(ana, [id], { acao: 'salvar' })).status, 404)
  // CB-15: alguém mexe no meio, mesmo sem mudar o saldo.
  const visto = total((await ana.post(url, { total: '980' })).texto); await bruno.post(`/lancamentos/${feira}/categoria`, { categoria: await categoria('Mercado') })
  assert.equal((await enviar(ana, [feira], { acao: 'concluir' }, visto)).status, 409); assert.deepEqual(await marcas(feira, luz), [[0, 0], [0, 0]])
  // CB-12: ainda não apareceu.
  assert.equal((await enviar(ana, [feira], { acao: 'concluir', [`destino_${luz}`]: 'fica' })).para, `/contas/${bb}?feito=conferido`)
  assert.deepEqual([await saldo(bb), await marcas(feira, luz), (await ver(luz)).status], [80000, [[1, 0], [0, 0]], 'confirmado']); assert.deepEqual(await nomes(ana, `${MES}&situacao=banco&conta=${bb}`, 'Luz', 'Feira'), ['Luz'])
  // CB-11: volta para a pagar.
  assert.equal((await enviar(ana, [], { acao: 'concluir', [`destino_${luz}`]: 'voltar' })).status, 303)
  assert.deepEqual([await saldo(bb), (await ver(luz)).status], [98000, 'previsto']); assert.deepEqual((await env.DB.prepare('SELECT informed, difference FROM balance_checks ORDER BY id').all()).results, [{ informed: 98000, difference: 18000 }, { informed: 98000, difference: 0 }])
  // Guardar e continuar depois não registra conferência; excluir tira do saldo.
  const a = await lancar(ana, { conta: bb, valor: 1, descricao: 'A' }), b = await lancar(ana, { conta: bb, valor: 2, descricao: 'B' })
  await enviar(ana, [a], { acao: 'salvar' }); assert.deepEqual(await marcas(a, b), [[1, 0], [0, 0]]); assert.equal((await env.DB.prepare('SELECT count(*) n FROM balance_checks').first<{ n: number }>())!.n, 2)
  await enviar(ana, [], { acao: 'concluir', total: '979', [`destino_${b}`]: 'excluir' }); assert.ok((await ver(b)).deleted_at); assert.equal(await saldo(bb), 97900)
  // Já vista no outro banco: não volta nem é excluída por aqui.
  const t = await lancar(ana, { tipo: 'transferencia', conta: nu, destino: bb, valor: 40 }); await ana.post(`/contas/${nu}/conferir`, { informado: '955' })
  assert.equal((await enviar(ana, [], { acao: 'concluir', total: '979', [`destino_${t}`]: 'voltar' })).status, 422); assert.equal((await ver(t)).status, 'confirmado')
})
test('CB-17: a migração só marca o que veio de importação concluída e o ajuste', async () => {
  const { ana, bb } = await preparar(), solto = await lancar(ana, { conta: bb, valor: 11, data: '2026-12-10', descricao: 'Solto' }), i = await importar(ana, bb, [['2026-12-11', -12, 'Farmacia']])
  await i.agir('concluir', { acao: 'sem' }); await ana.post(`/contas/${bb}/conferir`, { informado: '900', resolucao: 'ajuste', client_id: crypto.randomUUID() })
  const aberta = await importar(ana, bb, [['2026-12-12', -13, 'Pela metade']]), foto = async () => (await env.DB.prepare('SELECT id, amount, date, status, version FROM transactions ORDER BY id').all()).results, antes = await foto(), v = await saldo(bb)
  await env.DB.prepare('UPDATE transactions SET checked = 0, to_checked = 0').run()
  for (const q of readFileSync('migrations/0007_conciliacao.sql', 'utf8').replace(/^\s*--.*$/gm, '').split(/;\s*\n/).filter(x => /UPDATE/.test(x))) await env.DB.prepare(q).run()
  assert.deepEqual([await foto(), await saldo(bb)], [antes, v]); assert.deepEqual(await marcas(solto), [[0, 0]])
  assert.deepEqual((await env.DB.prepare('SELECT description d FROM transactions WHERE checked = 1 ORDER BY id').all<{ d: string }>()).results.map(x => x.d), ['Farmacia', 'Ajuste de saldo']); assert.ok(aberta.id)
})
test('Revisão: atrasados de qualquer mês, estorno na conta e pagar adiantado pela tela do item', async () => {
  const { ana, bb } = await preparar(); await lancar(ana, { conta: bb, valor: 9, data: '2026-11-15', descricao: 'Velho', falta: 1 })
  assert.deepEqual(await nomes(ana, '/lancamentos?mes=2026-10&situacao=atrasados', 'Velho'), ['Velho'])
  const e = await lancar(ana, { conta: bb, valor: 50, data: '2026-12-30', descricao: 'Devolucao', estorno: 1 }), url = `/lancamentos/${e}`
  assert.deepEqual([await nomes(ana, `${MES}&situacao=receber`, 'Devolucao'), await quadro(ana, MES, 'A receber')], [['Devolucao'], '50,00']); assert.match(await linha(ana, MES, 'Devolucao'), /A receber/); assert.doesNotMatch(await lista(ana, MES), /undefined/)
  assert.match((await ana.get(url)).texto, /Marcar como recebido/)
  const r = await ana.post(`${url}/confirmar`, { de: 'lancamento' }), t = (await ana.get(r.para!)).texto; assert.match(t, /Marcado como recebido[^]*Desfazer/); assert.equal(await saldo(bb), 105000); assert.equal(t.split('name="era" value="2026-12-30"').length - 1, 2)
  assert.equal(await quadro(ana, `${MES}&situacao=quitados`, 'Recebido'), '50,00')
  assert.match((await ana.post(`${url}/reabrir`, { de: 'lancamento', era: '2026-12-30' })).para!, new RegExp(`^${url}\\?feito=aberto`)); assert.deepEqual([(await ver(e)).date, await saldo(bb)], ['2026-12-30', 100000])
})
test('Revisão: dinheiro não fica "No banco"', async () => {
  const { ana, bb } = await preparar(), cx = await novaConta(ana, 'Carteira', '100', 'dinheiro'), a = await lancar(ana, { conta: cx, valor: 5, descricao: 'Pao' }), saque = await lancar(ana, { tipo: 'transferencia', conta: bb, destino: cx, valor: 10 })
  await ana.post(`/contas/${cx}/conferir`, { informado: '105' }); await ana.post(`/contas/${cx}/conferir`, { informado: '100', resolucao: 'ajuste', client_id: crypto.randomUUID() })
  assert.match(await linha(ana, MES, 'Pao'), /✓ Pago/); assert.equal((await env.DB.prepare('SELECT count(*) n FROM transactions WHERE checked OR to_checked').first<{ n: number }>())!.n, 0)
  await ana.post(`/contas/${bb}/conferir`, { informado: '990' }); assert.deepEqual([(await ver(saque)).no_banco, (await ver(a)).no_banco], [1, 0])
})
test('Revisão: desfazer tira só a marca que a ação pôs', async () => {
  const { ana, bb, nu } = await preparar(), velho = await lancar(ana, { conta: bb, valor: 11, data: '2026-12-10', descricao: 'Padaria' }); await ana.post(`/contas/${bb}/conferir`, { informado: '989' })
  const i = await importar(ana, bb, [['2026-12-10', -11, 'Padaria']]); await i.agir('concluir', { acao: 'sem' }); await i.agir('desfazer'); assert.deepEqual(await marcas(velho), [[1, 0]])
  // Juntar com uma transferência que já existe, e desfazer.
  const g = await lancar(ana, { conta: bb, valor: 30, descricao: 'Pix' }); await ana.post(`/contas/${bb}/conferir`, { informado: '959' }); const tr = await lancar(ana, { tipo: 'transferencia', conta: bb, destino: nu, valor: 30 })
  const r = await ana.post('/transferencias', { de: 'lancamento', vistos: `${g}-${(await ver(g)).version}`, item: String(g), conta: String(nu), perguntada: String(nu), [`par_${g}`]: String(tr) })
  assert.equal(r.status, 303, r.texto); assert.deepEqual(await marcas(tr), [[1, 0]]); const q = new URLSearchParams(r.para!.split('?')[1])
  await ana.post('/transferencias/desfazer', { em: q.get('transf')!, outra: String(nu), tipo: 'gasto', juntos: q.get('juntos')!, era: String(g) })
  assert.equal((await ver(g)).deleted_at, null); assert.deepEqual(await marcas(g, tr), [[1, 0], [0, 0]])
})
test('Revisão: marca do outro banco no meio do caminho impede voltar; lista longa cabe no envio', async () => {
  const { ana, bb, nu } = await preparar(), tr = await lancar(ana, { tipo: 'transferencia', conta: bb, destino: nu, valor: 30 }), a = (await d.conta(env, nu))!, ls = await k.porConferir(env, a), s = { user_id: ana.id } as Parameters<typeof k.gravar>[1]
  await ana.post(`/contas/${bb}/conferir`, { informado: '970' })
  assert.equal(await k.gravar(env, s, a, ls, new Set(), { informado: 100000, destino: () => 'voltar' }), 'conflito'); assert.equal((await ver(tr)).status, 'confirmado')
  await env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500) INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, created_by, created_at) SELECT 'x' || i, 'gasto', 'confirmado', '2026-12-10', 1, ?1, ?2, 'Varios', 'varios', ?2, 0 FROM n`).bind(bb, ana.id).run()
  const url = `/contas/${bb}/conferir/itens`, v = total((await ana.post(url, { total: '955' })).texto), corpo = new URLSearchParams({ total: '955', acao: 'concluir', ...v })
  for (const l of await k.porConferir(env, (await d.conta(env, bb))!)) { corpo.append('item', String(l.id)); corpo.append(`destino_${l.id}`, 'fica') }
  assert.ok(String(corpo).length > 40000); assert.equal((await ana.post(url, String(corpo) as never, { 'content-type': 'application/x-www-form-urlencoded' })).status, 303)
  assert.equal((await k.porConferir(env, (await d.conta(env, bb))!)).length, 0)
  assert.equal((await aparelho().post(url, 'x'.repeat(40000) as never)).status, (await aparelho().post('/nada-disso', 'x'.repeat(40000) as never)).status)
})
test('As rotas novas não existem para quem não entrou', async () => {
  const { bb } = await preparar(), fora = aparelho()
  for (const u of [`/contas/${bb}/conferir/itens`, '/lancamentos/1/desconferir']) { const [r, x] = [await fora.post(u), await fora.post('/nada-disso')]; assert.deepEqual([r.status, r.para, r.texto], [x.status, x.para, x.texto]) }
})
