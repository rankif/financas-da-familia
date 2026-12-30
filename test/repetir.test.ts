import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import * as d from '../src/dados.ts'
import { categoria, dizer, env, novaConta, pessoa } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
const HOJE = '2026-12-26'
const saldo = async (id: number) => (await d.conta(env, id))!.balance
const recs = () => d.recorrencias(env)
const lancar = async (p: P, x: Record<string, string>) => { const r = await p.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', pessoa: String(p.id), descricao: 'Internet', valor: '119,90', data: '2026-12-15', ...x }); assert.equal(r.status, 303, r.texto); return +/salvo=(\d+)/.exec(r.para!)![1] }
/** Os campos como o formulário os mostra, para enviar o que a pessoa enviaria. */
const abrir = async (p: P, id: number) => {
  const r = await p.get(`/lancamentos/${id}/repetir`), f = r.texto.slice(r.texto.indexOf('class="lancar recorrencia"')), campos: Record<string, string> = {}
  for (const m of f.matchAll(/<input[^>]*name="([^"]+)"[^>]*?(?:value="([^"]*)")?[^>]*>/g)) campos[m[1]] = /value="([^"]*)"/.exec(m[0])?.[1] ?? ''
  for (const m of f.matchAll(/<select[^>]*name="([^"]+)"[^>]*>(.*?)<\/select>/gs)) campos[m[1]] = /value="([^"]*)" selected/.exec(m[2])?.[1] ?? /value="([^"]*)"/.exec(m[2])?.[1] ?? ''
  return { status: r.status, texto: r.texto, campos }
}
const salvar = async (p: P, id: number, x: Record<string, string> = {}) => p.post(`/lancamentos/${id}/repetir`, { ...(await abrir(p, id)).campos, acao: 'salvar', ...x })
const datas = async (id: number, ate = '2027-04-30') => { const x = await d.pendencias(env, ate); return [...x.aConfirmar, ...x.proximos].filter(p => p.rec?.id === id).map(p => p.data) }
async function preparar() {
  await dizer('2026-08-01')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'Nubank', '5000'), card = +/\d+/.exec((await ana.post('/cartoes', { nome: 'Visa', fechamento: '3', vencimento: '10', conta: String(c) })).para!)![0]
  await dizer(HOJE)
  return { ana, c, card }
}
const ultima = async () => (await recs()).at(-1)!

test('RP-01, RP-11 e RP-15: da conta, sem contar dezembro duas vezes', async () => {
  const { ana, c } = await preparar(), casa = await categoria('Contas da casa'), id = await lancar(ana, { conta: String(c), categoria_gasto: casa }), antes = await saldo(c)
  assert.match((await ana.get(`/lancamentos/${id}`)).texto, /Repetir este lançamento/)
  const f = await abrir(ana, id)
  assert.deepEqual([f.campos.tipo, f.campos.descricao, f.campos.valor, f.campos.conta, f.campos.categoria_gasto, f.campos.regra, f.campos.n, f.campos.inicio], ['gasto', 'Internet', '119,90', String(c), casa, 'dia_mes', '15', ''])
  assert.match(f.texto, /Próximas datas.*?15\/01\/2027.*?15\/02\/2027/s); assert.doesNotMatch(f.texto, /name="tipo" value="receita"/)
  const r = await salvar(ana, id, { valor: '129,90' }); assert.equal(r.para, `/lancamentos/${id}?repetido=1`)
  const rec = await ultima(), l = (await d.lancamento(env, id))!
  assert.deepEqual([rec.amount, l.amount, l.recurrence_id, l.period, l.date, await saldo(c)], [12990, 11990, rec.id, '2026-12', '2026-12-15', antes])
  assert.deepEqual(await datas(rec.id), ['2027-01-15', '2027-02-15', '2027-03-15', '2027-04-15'])
  const t = (await ana.get(r.para!)).texto
  assert.match(t, /Recorrência criada\. Próxima: 15\/01\/2027/); assert.match(t, /Desfazer/); assert.match(t, new RegExp(`Faz parte de: <a href="/recorrencias/${rec.id}">Internet</a>, todo dia 15`)); assert.doesNotMatch(t, /Repetir este/)
  assert.equal((await ana.get('/lancamentos?mes=2026-12')).texto.split('>Internet').length - 1, 1)
  await ana.post(`/lancamentos/${id}/excluir`)
  assert.deepEqual(await datas(rec.id, '2027-01-31'), ['2027-01-15'])
})
test('RP-02 e RP-03: do cartão, com a fatura já conferida', async () => {
  const { ana, card } = await preparar(), id = await lancar(ana, { conta: `k${card}`, descricao: 'Streaming', valor: '55,90', data: '2026-11-28' })
  await env.DB.prepare('UPDATE invoices SET checked_at = 1, informed_total = 5590').run()
  const fatura = () => env.DB.prepare('SELECT i.*, (SELECT sum(amount) FROM transactions WHERE invoice_id = i.id) total FROM invoices i').first(), antes = await fatura()
  assert.equal((await salvar(ana, id)).status, 303)
  const rec = await ultima()
  assert.deepEqual([rec.card_id, rec.account_id], [card, null]); assert.deepEqual(await fatura(), antes)
  assert.deepEqual((await datas(rec.id)).slice(0, 2), ['2026-12-28', '2027-01-28'])
  assert.match((await ana.get('/previsao?mes=2027-01')).texto, /Fatura Visa: −\sR\$\s55,90/)
})
test('RP-04 a RP-09: de onde começa', async () => {
  const { ana, c } = await preparar(), conta = String(c)
  const de = async (x: Record<string, string>, y: Record<string, string> = {}) => { const id = await lancar(ana, { conta, ...x }), r = await salvar(ana, id, y); assert.equal(r.status, 303, r.texto); return { id, l: (await d.lancamento(env, id))!, l3: (await datas((await ultima()).id, '2028-12-31')).slice(0, 3) } }
  assert.deepEqual((await de({ descricao: 'Água', data: '2026-09-15' })).l3, ['2027-01-15', '2027-02-15', '2027-03-15'])
  assert.deepEqual((await de({ descricao: 'Escola', data: '2026-11-28' })).l3, ['2026-12-28', '2027-01-28', '2027-02-28'])
  await lancar(ana, { conta, data: '2027-01-15' })
  const nov = await lancar(ana, { conta, data: '2026-11-15' }), aviso = await abrir(ana, nov)
  assert.match(aviso.texto, /também foi lançado em 15\/01\/2027/); await salvar(ana, nov); assert.equal((await datas((await ultima()).id))[0], '2027-02-15')
  assert.deepEqual((await de({ descricao: 'Aluguel', data: '2026-10-31' })).l3, ['2026-12-31', '2027-01-31', '2027-02-28'])
  const semana = await de({ descricao: 'Feira', data: '2026-12-15' }, { regra: 'semanal' }); assert.deepEqual([semana.l.period, ...semana.l3], ['2026-12-15', '2026-12-29', '2027-01-05', '2027-01-12'])
  assert.deepEqual((await de({ descricao: 'Seguro', data: '2026-12-15' }, { regra: 'anual' })).l3, ['2027-12-15', '2028-12-15'])
  // Trocar o dia não pula janeiro; antecipar para antes do mês não traz a vez anterior.
  assert.equal((await de({ descricao: 'Luz', data: '2026-12-15' }, { n: '10' })).l3[0], '2027-01-10')
  assert.deepEqual((await de({ descricao: 'Clube', data: '2026-12-02' }, { n: '1', nao_util: 'antecipar' })).l3.slice(0, 2), ['2026-12-31', '2027-02-01'])
  assert.deepEqual((await de({ descricao: 'Curso', data: '2026-12-15' }, { inicio: '2027-02-20' })).l3[0], '2027-03-15')
  const ag = await de({ descricao: 'IPVA', data: '2027-01-10' }); assert.deepEqual([ag.l.status, ag.l.period, ag.l3[0]], ['previsto', '2027-01', '2027-02-10'])
})
test('Lançamento de sábado ou domingo: as telas descrevem a regra', async () => {
  const { ana, c } = await preparar(), id = await lancar(ana, { conta: String(c), data: HOJE }) // sábado, dia 26
  const r = await ana.get((await salvar(ana, id)).para!); assert.equal(r.status, 200); assert.match(r.texto, /todo dia 26/)
  for (const u of ['/recorrencias', `/recorrencias/${(await ultima()).id}`, '/lancamentos?mes=2027-01', '/previsao', '/']) assert.equal((await ana.get(u)).status, 200, u)
  await salvar(ana, await lancar(ana, { conta: String(c), descricao: 'Feira', data: '2026-12-20' }), { regra: 'semana_mes' })
  assert.match((await ana.get('/recorrencias')).texto, /no terceiro domingo do mês/)
})
test('RP-17 e RP-18: a vez que cai no mês vizinho, e feriado cadastrado depois', async () => {
  const { ana, c } = await preparar(), conta = String(c)
  const de = async (descricao: string, data: string, y: Record<string, string>) => { const id = await lancar(ana, { conta, descricao, data }); const r = await salvar(ana, id, y); assert.equal(r.status, 303, r.texto); const rec = await ultima(); return { rec, periodo: (await d.lancamento(env, id))!.period, l: (await datas(rec.id)).slice(0, 2) } }
  const adiar = await de('Clube', '2027-02-01', { n: '31', nao_util: 'adiar' }); assert.deepEqual([adiar.periodo, ...adiar.l], ['2027-01', '2027-03-01', '2027-03-31'])
  await dizer('2026-12-31')
  const antes = await de('Aluguel', '2026-12-31', { n: '1', nao_util: 'antecipar' }); assert.deepEqual([antes.periodo, ...antes.l], ['2027-01', '2027-02-01', '2027-03-01'])
  await env.DB.prepare("INSERT INTO holidays (date, name, calendar) VALUES ('2027-02-01', 'Novo', 'ambos')").run()
  assert.deepEqual((await datas(antes.rec.id)).slice(0, 2), ['2027-01-29', '2027-03-01'])
})
test('RP-19 e RP-20: parcelas e outra caixinha com o mesmo nome não atrasam o começo', async () => {
  const { ana, c, card } = await preparar(), a = await novaConta(ana, 'Viagem', '0', 'caixinha'), b = await novaConta(ana, 'Reserva', '0', 'caixinha')
  await ana.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', pessoa: String(ana.id), descricao: 'Loja', valor: '1000', conta: `k${card}`, data: '2026-12-16', parcelas: '10' })
  assert.ok((await env.DB.prepare("SELECT count(*) n FROM transactions WHERE purchase_id IS NOT NULL").first<{ n: number }>())!.n === 10)
  await salvar(ana, await lancar(ana, { conta: `k${card}`, descricao: 'Loja' })); assert.equal((await datas((await ultima()).id))[0], '2027-01-15')
  const guardar = (destino: number, data: string) => lancar(ana, { tipo: 'transferencia', conta: String(c), destino: String(destino), descricao: 'Guardar', data })
  await guardar(b, '2027-01-27'); const f = await guardar(a, HOJE); assert.doesNotMatch((await abrir(ana, f)).texto, /também foi lançado/)
  await salvar(ana, f); assert.equal((await datas((await ultima()).id))[0], '2027-01-26')
  assert.doesNotMatch((await abrir(ana, await guardar(b, HOJE))).texto, /Já existe/)
})
test('RP-21: anual a partir de um agendado: mostra a próxima e dá para mudar', async () => {
  const { ana, c } = await preparar(), id = await lancar(ana, { conta: String(c), descricao: 'IPVA', data: '2027-02-10' }); await salvar(ana, id, { regra: 'anual' }); const r = await ultima()
  assert.match((await ana.get('/recorrencias')).texto, /10\/02\/2028/); assert.match((await ana.get(`/recorrencias/${r.id}`)).texto, /<option value="2028"/)
  assert.equal((await ana.get(`/ocorrencias/${r.id}/2028`)).status, 200)
})
test('RP-10: transferência e receita', async () => {
  const { ana, c } = await preparar(), cx = await novaConta(ana, 'Reserva', '0', 'caixinha')
  await salvar(ana, await lancar(ana, { tipo: 'transferencia', conta: String(c), destino: String(cx), descricao: 'Guardar', data: HOJE }))
  let r = await ultima(); assert.deepEqual([r.kind, r.account_id, r.to_account_id], ['transferencia', c, cx])
  await salvar(ana, await lancar(ana, { tipo: 'receita', conta: String(c), descricao: 'Aula', data: HOJE })); r = await ultima(); assert.deepEqual([r.kind, r.start_date], ['receita', '2027-01-01'])
})
test('RP-12: o que não se repete, e envio malformado', async () => {
  const { ana, c, card } = await preparar(), conta = String(c), sem = async (id: number) => {
    assert.doesNotMatch((await ana.get(`/lancamentos/${id}`)).texto, /Repetir este/); assert.equal((await ana.get(`/lancamentos/${id}/repetir`)).status, 404)
    assert.equal((await ana.post(`/lancamentos/${id}/repetir`, { versao: '1', descricao: 'x', valor: '1', conta, pessoa: String(ana.id), regra: 'dia_mes', n: '1', acao: 'salvar' })).status, 404)
  }
  await lancar(ana, { conta: `k${card}`, parcelas: '3', descricao: 'TV' }).catch(() => 0)
  const parcela = await env.DB.prepare('SELECT id FROM transactions WHERE purchase_id IS NOT NULL LIMIT 1').first<{ id: number }>(); assert.ok(parcela); await sem(parcela.id)
  await sem(await lancar(ana, { conta: `k${card}`, estorno: '1' }))
  const fora = await lancar(ana, { conta }); await ana.post(`/lancamentos/${fora}/excluir`); await sem(fora)
  const ja = await lancar(ana, { conta, descricao: 'Gás' }); await salvar(ana, ja); await sem(ja)
  const id = await lancar(ana, { conta, descricao: 'Jornal' }), n = (await recs()).length
  for (const x of [{ inicio: '2026-12-15' }, { inicio: '2026-12-01' }, { inicio: 'x' }, { valor: '0' }, { regra: 'x' }, { conta: '999' }, { descricao: '' }, { fim: '2027-01-10' }] as Record<string, string>[]) assert.equal((await salvar(ana, id, x)).status, 422, JSON.stringify(x))
  assert.equal((await salvar(ana, id, { tipo: 'receita' })).status, 303); assert.equal((await ultima()).kind, 'gasto'); assert.equal((await recs()).length, n + 1)
  const velha = await novaConta(ana, 'Velha', '0'), arq = await lancar(ana, { conta: String(velha), descricao: 'Tarifa' }).catch(() => 0)
  if (arq) { await env.DB.prepare('UPDATE accounts SET archived_at = 1 WHERE id = ?').bind(velha).run(); await sem(arq) }
})
test('RP-13: desfazer, só enquanto nada mudou', async () => {
  const { ana, c } = await preparar(), id = await lancar(ana, { conta: String(c) }), desfazer = () => ana.post(`/lancamentos/${id}/repetir/desfazer`)
  await salvar(ana, id); assert.equal((await desfazer()).para, `/lancamentos/${id}?feito=avulso`)
  let l = (await d.lancamento(env, id))!; assert.deepEqual([(await recs()).length, l.recurrence_id, l.period, l.deleted_at], [0, null, null, null]); assert.match((await ana.get(`/lancamentos/${id}`)).texto, /Repetir este/)
  assert.equal((await desfazer()).para, `/lancamentos/${id}?feito=jarepete`)
  await salvar(ana, id); const rec = await ultima()
  assert.equal((await ana.post(`/ocorrencias/${rec.id}/2027-01`, { acao: 'salvar', data: '2027-01-15', valor: '100' })).status, 303)
  assert.equal((await desfazer()).para, `/lancamentos/${id}?feito=jarepete`); l = (await d.lancamento(env, id))!; assert.equal(l.recurrence_id, rec.id); assert.equal((await recs()).length, 1)
  assert.match((await ana.get(`/lancamentos/${id}?feito=jarepete`)).texto, /Encerrar recorrência/)
  // Recorrência comum, confirmada uma vez: a rota de desfazer não a apaga.
  await ana.post('/recorrencias', { tipo: 'gasto', descricao: 'Faxina', valor: '10', conta: String(c), pessoa: String(ana.id), regra: 'dia_mes', n: '20', inicio: '2026-12-20', acao: 'salvar' }); const f = await ultima()
  await dizer('2026-12-27'); await ana.post(`/ocorrencias/${f.id}/2026-12`, { acao: 'confirmar' })
  const conf = (await env.DB.prepare('SELECT id FROM transactions WHERE recurrence_id = ?').bind(f.id).first<{ id: number }>())!.id
  await ana.post(`/lancamentos/${conf}/repetir/desfazer`); assert.equal((await recs()).length, 2)
})
test('RP-14: tela antiga e dois toques', async () => {
  const { ana, c } = await preparar(), id = await lancar(ana, { conta: String(c) }), f = (await abrir(ana, id)).campos
  await env.DB.prepare('UPDATE transactions SET version = version + 1 WHERE id = ?').bind(id).run()
  const r = await ana.post(`/lancamentos/${id}/repetir`, { ...f, acao: 'salvar' }); assert.equal(r.status, 409); assert.match(r.texto, /nada foi gravado/); assert.equal((await recs()).length, 0)
  const g = (await abrir(ana, id)).campos, dois = await Promise.all([1, 2].map(() => ana.post(`/lancamentos/${id}/repetir`, { ...g, acao: 'salvar' })))
  assert.deepEqual(dois.map(x => x.para), Array(2).fill(`/lancamentos/${id}?repetido=1`)); assert.equal((await recs()).length, 1)
})
test('RP-16: avisa que já existe uma igual; mudar "esta e as próximas" leva o link à nova', async () => {
  const { ana, c } = await preparar(), conta = String(c), a = await lancar(ana, { conta }); await salvar(ana, a)
  const outro = await novaConta(ana, 'Outra', '0'), rec = await ultima()
  await env.DB.prepare("UPDATE accounts SET opening_date = '2026-08-01'").run()
  assert.match((await abrir(ana, await lancar(ana, { conta, data: '2026-11-15' }))).texto, /Já existe uma recorrência parecida/); assert.doesNotMatch((await abrir(ana, await lancar(ana, { conta: String(outro) }))).texto, /Já existe/)
  const e = await ana.post(`/recorrencias/${rec.id}`, { versao: '1', tipo: 'gasto', descricao: 'Internet nova', valor: '150', conta, pessoa: String(ana.id), regra: 'dia_mes', n: '15', periodo: '2027-02', acao: 'salvar' }); assert.equal(e.status, 303, e.texto)
  assert.match((await ana.get(`/lancamentos/${a}`)).texto, new RegExp(`/recorrencias/${(await ultima()).id}">Internet nova`))
})
