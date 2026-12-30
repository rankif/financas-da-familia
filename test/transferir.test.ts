import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import * as d from '../src/dados.ts'
import app from '../src/index.ts'
import { categoria, dizer, env, novaConta, ORIGEM, passar, pessoa, type Aparelho } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
async function preparar() {
  await dizer('2027-01-10')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), a = await novaConta(ana, 'Minha', '1000'), b = await novaConta(ana, 'Dela', '500')
  await dizer('2027-01-20')
  return { ana, bruno, a, b }
}
async function lancar(p: P, conta: number | string, descricao: string, x: Record<string, string> = {}) {
  const r = await p.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', conta: String(conta), pessoa: String(p.id), data: '2027-01-18', valor: '280', descricao, ...x })
  assert.equal(r.status, 303, r.texto)
  return +/salvo=(\d+)/.exec(r.para!)![1]
}
const ler = async (id: number) => (await d.lancamento(env, id))!, saldo = async (id: number) => (await d.conta(env, id))!.balance
const vistos = async (...ids: number[]) => (await Promise.all(ids.map(ler))).map(l => `${l?.id}-${l?.version}`).join(',')
const virar = async (p: Aparelho, id: number, conta: number, x: Record<string, string> = {}) => p.post('/transferencias', { de: 'lancamento', item: String(id), conta: String(conta), perguntada: String(conta), vistos: await vistos(id), ...x })
const desfazer = (p: Aparelho, h: string) => p.post('/transferencias/desfazer', Object.fromEntries([...(/action="\/transferencias\/desfazer">([\s\S]*?)<\/form>/.exec(h)![1]).matchAll(/name="(\w+)" value="([^"]*)"/g)].map(m => [m[1], m[2]])))

test('TR-01 e TR-07: o gasto vira transferência no próprio lançamento, e dá para desfazer', async () => {
  const { ana, a, b } = await preparar(), casa = await categoria('Casa'), l = await lancar(ana, a, 'Pix enviado Bia', { categoria_gasto: casa })
  assert.equal((await ler(l)).category_id, +casa)
  const h = (await ana.get(`/lancamentos/${l}`)).texto
  assert.match(h, new RegExp(`name="vistos" value="${l}-\\d+"`))
  assert.match(h, /É uma transferência[\s\S]*Para qual conta foi[\s\S]*Dela/)
  const r = await virar(ana, l, b)
  assert.equal(r.status, 303, r.texto)
  const x = await ler(l)
  assert.deepEqual([x.kind, x.account_id, x.to_account_id, x.category_id], ['transferencia', a, b, null])
  assert.deepEqual([await saldo(a), await saldo(b)], [72000, 78000])
  assert.equal((await d.gastosDoMes(env, '2027-01')).total, 0)
  const depois = (await ana.get(r.para!)).texto
  assert.match(depois, /Agora é uma transferência/)
  assert.doesNotMatch(depois, /<summary>É uma transferência/)
  passar(2)
  assert.match((await ana.get((await desfazer(ana, depois)).para!)).texto, /voltou a ser como antes/)
  const y = await ler(l)
  assert.deepEqual([y.kind, y.account_id, y.to_account_id, y.category_id, y.category_source], ['gasto', a, null, +casa, 'manual'])
  assert.deepEqual([await saldo(a), await saldo(b)], [72000, 50000])
  assert.match((await desfazer(ana, depois)).para!, /feito=ja/)
})
test('TR-02: a outra conta começou depois', async () => {
  const { ana, a } = await preparar(), l = await lancar(ana, a, 'Pix enviado Bia'), nova = await novaConta(ana, 'Nova', '900')
  assert.equal((await virar(ana, l, nova)).status, 303)
  assert.deepEqual([await saldo(a), await saldo(nova)], [72000, 90000])
  const x = await ler(l), campos = { versao: String(x.version), tipo: 'transferencia', valor: '280', descricao: 'Mesada', conta: String(a), destino: String(nova), pessoa: String(ana.id) }
  assert.equal((await ana.post(`/lancamentos/${l}`, { ...campos, data: '2027-01-17' })).status, 422)
  assert.equal((await ana.post(`/lancamentos/${l}`, { ...campos, data: '2027-01-18' })).status, 303)
  assert.equal((await ler(l)).description, 'Mesada')
  assert.match((await ana.get(`/lancamentos/${l}`)).texto, /<div class=""><label for="descricao"/)
})
test('TR-03: a receita vem de outra conta', async () => {
  const { ana, a, b } = await preparar(), l = await lancar(ana, a, 'Pix recebido Bia', { tipo: 'receita' }), r = await virar(ana, l, b)
  assert.deepEqual([(await ler(l)).account_id, (await ler(l)).to_account_id, await saldo(a), await saldo(b)], [b, a, 128000, 22000])
  await desfazer(ana, (await ana.get(r.para!)).texto)
  assert.deepEqual([(await ler(l)).kind, (await ler(l)).account_id, await saldo(a), await saldo(b)], ['receita', a, 128000, 50000])
})
test('TR-04: o outro lado já estava lançado', async () => {
  const { ana, a, b } = await preparar(), l = await lancar(ana, a, 'Pix enviado Bia'), o = await lancar(ana, b, 'Pix recebido Ana', { tipo: 'receita', data: '2027-01-19' })
  const pergunta = await virar(ana, l, b)
  assert.equal(pergunta.status, 200)
  assert.match(pergunta.texto, /É o mesmo dinheiro[\s\S]*Pix recebido Ana/)
  assert.equal((await ler(l)).kind, 'gasto')
  assert.equal((await virar(ana, l, b, { [`par_${l}`]: '999' })).status, 409)
  const r = await virar(ana, l, b, { [`par_${l}`]: String(o) })
  assert.equal(r.status, 303)
  assert.deepEqual([await saldo(a), await saldo(b), !!(await ler(o)).deleted_at], [72000, 78000, true])
  assert.match((await desfazer(ana, (await ana.get(r.para!)).texto)).para!, /transfdesfeita/)
  assert.deepEqual([(await ler(l)).kind, (await ler(o)).deleted_at, await saldo(b)], ['gasto', null, 78000])
  passar(2)
  await virar(ana, l, b, { [`par_${l}`]: 'nao' })
  assert.deepEqual([await saldo(a), await saldo(b)], [72000, 106000])
})
test('TR-05: a transferência já existia', async () => {
  const { ana, a, b } = await preparar(), t = await lancar(ana, a, '', { tipo: 'transferencia', destino: String(b) }), l = await lancar(ana, a, 'Pix enviado Bia')
  assert.match((await virar(ana, l, b)).texto, /já é transferência/)
  const r = await virar(ana, l, b, { [`par_${l}`]: String(t) }), h = (await ana.get(r.para!)).texto
  assert.match(r.para!, new RegExp(`^/lancamentos/${t}\\?`))
  assert.match(h, /Agora é uma transferência/)
  assert.deepEqual([await saldo(a), await saldo(b), !!(await ler(l)).deleted_at], [72000, 78000, true])
  await desfazer(ana, h)
  assert.equal((await ler(l)).deleted_at, null)
})
test('TR-06: vários em Classificar, com compra no cartão de fora', async () => {
  const { ana, bruno, a, b } = await preparar(), k = /\d+/.exec((await ana.post('/cartoes', { nome: 'Nu', fechamento: '25', vencimento: '1', conta: String(a) })).para!)![0]
  const l = [await lancar(ana, a, 'Pix enviado Bia', { valor: '300' }), await lancar(ana, a, 'Pix enviado Bia')], c = await lancar(ana, `k${k}`, 'Loja')
  assert.match((await ana.get('/classificar')).texto, /formaction="\/transferencias"/)
  assert.doesNotMatch((await ana.get(`/classificar?onde=k${k}`)).texto, /formaction/)
  const x = { onde: String(a), tipo: 'gasto', loja: l.join(','), item: String(c) }, pagina = await ana.post('/transferencias', x)
  assert.equal(pagina.status, 200)
  assert.match(pagina.texto, /2 lançamentos<[\s\S]*1 ficou de fora/)
  const r = await ana.post('/transferencias', { ...x, conta: String(b), vistos: await vistos(...l) })
  assert.match(r.para!, new RegExp(`^/classificar\\?onde=${a}&tipo=gasto&transf=`))
  assert.deepEqual([(await ler(l[0])).kind, (await ler(l[1])).kind, (await ler(c)).kind, await saldo(a), await saldo(b)], ['transferencia', 'transferencia', 'gasto', 42000, 108000])
  const h = (await ana.get(r.para!)).texto
  assert.match(h, /2 agora são transferências/)
  // Um deles mudou depois: só o outro volta.
  passar(3)
  const y = await ler(l[0])
  await bruno.post(`/lancamentos/${l[0]}`, { versao: String(y.version), tipo: 'transferencia', valor: '300', descricao: 'Mesada', conta: String(a), destino: String(b), pessoa: String(ana.id), data: y.date })
  assert.match((await desfazer(ana, h)).para!, /^\/classificar\?onde=\d+&tipo=gasto&feito=transfdesfeita/)
  assert.deepEqual([(await ler(l[0])).kind, (await ler(l[1])).kind], ['transferencia', 'gasto'])
  assert.match((await ana.post('/transferencias', { tipo: 'gasto', item: String(c) })).para!, /feito=sotransf/)
})
test('TR-08: o que não pode não muda nada', async () => {
  const { ana, a, b } = await preparar(), l = await lancar(ana, a, '<b>Pix</b>'), previsto = await lancar(ana, a, 'Futuro', { data: '2027-02-10' }), velha = await novaConta(ana, 'Velha', '0')
  await ana.post(`/contas/${velha}/arquivar`)
  const foto = async () => JSON.stringify([await ler(l), await ler(previsto)]), antes = await foto()
  assert.match((await virar(ana, l, a)).texto, /não pode ser a mesma/)
  assert.equal((await virar(ana, l, velha)).status, 422)
  assert.equal((await virar(ana, previsto, b)).status, 404)
  for (const x of ['x', '999999', '1) OR 1=1', '']) assert.equal((await ana.post('/transferencias', { de: 'lancamento', item: x, conta: String(b) })).status, 404)
  for (const x of [{} as Record<string, string>, { em: '1', outra: '1' }, { em: 'x', outra: '-1', tipo: 'gasto', era: String(l) }]) assert.equal((await ana.post('/transferencias/desfazer', x)).status, 303)
  assert.doesNotMatch((await virar(ana, l, a)).texto, /<b>Pix|undefined|NaN|\[object/)
  assert.equal(await foto(), antes)
  const fora = async (u: string) => { const r = await app.request(ORIGEM + u, { method: 'POST', headers: { origin: ORIGEM } }, env); return [r.status, r.headers.get('location')] }
  assert.deepEqual(await fora('/transferencias'), await fora('/nao-existe'))
})

test('TR-09 e TR-10: resposta velha ou lançamento mudado não grava', async () => {
  const { ana, bruno, a, b } = await preparar(), c = await novaConta(ana, 'Terceira', '0'), l = await lancar(ana, a, 'Pix enviado Bia'), o = await lancar(ana, b, 'Pix recebido Ana', { tipo: 'receita' })
  const v = await vistos(l)
  await bruno.post(`/lancamentos/${o}/excluir`)
  assert.equal((await virar(ana, l, b, { [`par_${l}`]: String(o) })).status, 409)
  await bruno.post(`/lancamentos/${o}/recuperar`)
  const troca = await virar(ana, l, b, { [`par_${l}`]: 'nao', perguntada: String(c) })
  assert.equal(troca.status, 200)
  assert.match(troca.texto, /É o mesmo dinheiro/)
  const x = await ler(l)
  await bruno.post(`/lancamentos/${l}`, { versao: String(x.version), tipo: 'gasto', valor: '285', descricao: 'Outro', conta: String(a), pessoa: String(ana.id), data: x.date })
  const r = await virar(ana, l, c, { vistos: v })
  assert.equal(r.status, 409)
  assert.match(r.texto, /nada foi gravado[\s\S]*285,00/)
  assert.equal((await virar(ana, l, c, { vistos: '' })).status, 409)
  assert.equal((await ler(l)).kind, 'gasto')
})
test('TR-11: meio par não volta', async () => {
  const { ana, bruno, a, b } = await preparar(), l = await lancar(ana, a, 'Pix enviado Bia'), o = await lancar(ana, b, 'Pix recebido Ana', { tipo: 'receita' })
  const r = await virar(ana, l, b, { [`par_${l}`]: String(o) }), h = (await ana.get(r.para!)).texto, x = await ler(l)
  passar(3)
  await bruno.post(`/lancamentos/${l}`, { versao: String(x.version), tipo: 'transferencia', valor: '280', descricao: 'Mesada', conta: String(a), destino: String(b), pessoa: String(ana.id), data: x.date })
  assert.match((await desfazer(ana, h)).para!, /feito=ja/)
  assert.deepEqual([(await ler(l)).kind, !!(await ler(o)).deleted_at, await saldo(b)], ['transferencia', true, 78000])
  assert.doesNotMatch((await ana.get(r.para!)).texto, /transferencias\/desfazer/)
})
test('TR-12: recorrência continua resolvida, e a linha do extrato acompanha', async () => {
  const { ana, a, b } = await preparar(), l = await lancar(ana, a, 'Pix enviado Bia'), o = await lancar(ana, b, 'Pix recebido Ana', { tipo: 'receita' })
  await env.DB.batch([
    env.DB.prepare("INSERT INTO recurrences (id, client_id, kind, description, amount, account_id, user_id, rule, n, weekday, month, offset_days, offset_unit, non_business, calendar, start_date, created_by, created_at) VALUES (1, 'r', 'receita', 'Mesada', 28000, ?, ?, 'dia_mes', 18, 1, 1, 0, 'uteis', 'manter', 'bancos', '2027-01-01', ?, 0)").bind(b, ana.id, ana.id),
    env.DB.prepare("UPDATE transactions SET recurrence_id = 1, period = '2027-01' WHERE id = ?").bind(o),
    env.DB.prepare("INSERT INTO imports (id, client_id, target, account_id, source, status, owner_id, created_by, created_at) VALUES (1, 'i', ?1, ?2, 'ofx', 'concluida', ?3, ?3, 0)").bind(String(b), b, ana.id),
    env.DB.prepare("INSERT INTO import_lines (id, import_id, target, hash, date, amount, description, decision, transaction_id, tx_version) VALUES (1, 1, ?1, 'h', '2027-01-18', 28000, '', 'ligada', ?2, 1)").bind(String(b), o),
  ])
  const pendentes = async () => (await d.pendencias(env, '2027-01-20')).aConfirmar.length, linha = async () => (await env.DB.prepare('SELECT transaction_id t FROM import_lines').first<{ t: number }>())!.t
  assert.equal(await pendentes(), 0)
  const r = await virar(ana, l, b, { [`par_${l}`]: String(o) })
  assert.equal(r.status, 303, r.texto)
  assert.deepEqual([await pendentes(), await linha(), await saldo(b)], [0, l, 78000])
  assert.match((await desfazer(ana, (await ana.get(r.para!)).texto)).para!, /transfdesfeita/)
  assert.deepEqual([await pendentes(), await linha(), (await ler(o)).status, await saldo(b)], [0, o, 'confirmado', 78000])
})
test('TR-13: a outra conta começou entre as duas datas', async () => {
  const { ana, a } = await preparar(), nova = await novaConta(ana, 'Nova', '500'), l = await lancar(ana, a, 'Pix enviado Bia'), o = await lancar(ana, nova, 'Pix recebido Ana', { tipo: 'receita', data: '2027-01-20' })
  const r = await virar(ana, l, nova, { [`par_${l}`]: String(o) })
  assert.equal(r.status, 422)
  assert.match(r.texto, /Mude antes a data dele para 20\/01\/2027/)
  assert.deepEqual([(await ler(l)).kind, await saldo(nova)], ['gasto', 78000])
})
test('TR-14: desfazer respeita conta arquivada e devolve a categoria do histórico e da IA', async () => {
  const { ana, a, b } = await preparar(), casa = +await categoria('Casa'), l = await lancar(ana, a, 'Loja Um')
  for (const [fonte, prob] of [['historico', null], [null, 0.85]] as const) {
    await env.DB.prepare('UPDATE transactions SET category_id = ?, category_source = ?, ai_probability = ? WHERE id = ?').bind(casa, fonte, prob, l).run()
    passar(2)
    await desfazer(ana, (await ana.get((await virar(ana, l, b)).para!)).texto)
    const x = await ler(l)
    assert.deepEqual([x.kind, x.category_id, x.category_source, x.ai_probability], ['gasto', casa, fonte, prob])
  }
  passar(2)
  const h = (await ana.get((await virar(ana, l, b)).para!)).texto
  await env.DB.prepare('UPDATE accounts SET archived_at = 1 WHERE id = ?').bind(b).run()
  assert.match((await desfazer(ana, h)).para!, /feito=ja/)
  assert.equal((await ler(l)).kind, 'transferencia')
})
