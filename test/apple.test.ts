import assert from 'node:assert/strict'
import { test } from 'node:test'
import { esperando } from '../src/apple.ts'
import { fatura, repetidos } from '../src/cartoes.ts'
import * as d from '../src/dados.ts'
import app from '../src/index.ts'
import { dizer, env, novaConta, pessoa } from './apoio.ts'

const U = 'https://app.test/api/apple-pay'
async function preparar() {
  await dizer('2027-01-20')
  const ana = await pessoa('Ana'), bb = await novaConta(ana, 'Conta', '1000')
  const card = +/\d+/.exec((await ana.post('/cartoes', { nome: 'Nu', fechamento: '25', vencimento: '1', conta: String(bb) })).para!)![0]
  await env.DB.prepare('UPDATE sessions SET reauth_at = last_seen_at').run()
  const chave = /id="nova">(fin_[\w-]{43})</.exec((await ana.post('/seguranca/apple-pay', { aparelho: 'iPhone' })).texto)![1]
  const enviar = async (x: unknown, k = chave) => { const r = await app.request(U, { method: 'POST', headers: { authorization: `Bearer ${k}`, 'content-type': 'application/json' }, body: typeof x === 'string' ? x : JSON.stringify(x) }, env); return { status: r.status, texto: await r.text(), cab: [...r.headers] } }
  const compra = (x: object = {}) => ({ valor: 'R$ 18,50', estabelecimento: 'Padaria Sol', cartao: 'Nubank Mastercard', data: '2027-01-20T09:10:00-04:00', name: 'Padaria', ...x })
  const ligar = async (conta = `k${card}`) => { const [e] = await esperando(env); return ana.post(`/recebidos/${e.id}`, { valor: '18,50', conta, descricao: e.merchant }) }
  return { ana, bb, card, chave, enviar, compra, ligar }
}
const todos = () => d.listar(env, {})

test('AP-01 e AP-04: cartão novo espera; depois, entra direto na fatura certa', async () => {
  const { ana, card, enviar, compra, ligar } = await preparar()
  assert.match((await enviar(compra())).texto, /Complete no app/)
  assert.equal((await todos()).length, 0)
  await enviar(compra({ data: '2027-01-20T10:00:00-04:00', valor: 'R$ 7,00' }))
  assert.match((await ana.get('/resolver')).texto, /Cartão novo.*Padaria Sol/s)
  await ligar()
  assert.equal((await esperando(env)).length, 0) // o outro, do mesmo cartão, foi junto
  assert.deepEqual((await todos()).map(l => [l.amount, l.fatura, l.pessoa, l.description]).sort(), [[1850, '2027-02', 'Ana', 'Padaria Sol'], [700, '2027-02', 'Ana', 'Padaria Sol']])
  const r = await enviar(compra({ data: '2027-01-20T11:00:00-04:00', valor: '30,00', estabelecimento: 'Posto' }))
  assert.deepEqual(JSON.parse(r.texto), { mensagem: 'R$\u00a030,00 em Posto' })
  assert.equal((await fatura(env, card, '2027-02'))!.f.total, 5550)
})
test('AP-02 e AP-03: repetido não duplica; igual em outro horário avisa', async () => {
  const { ana, enviar, compra, ligar } = await preparar()
  await enviar(compra()); await enviar(compra()); await ligar(); await enviar(compra())
  assert.equal((await todos()).length, 1)
  const x = compra({ data: '2027-01-20T15:00:00-04:00' })
  await Promise.all([enviar(x), enviar(x), enviar(x)])
  assert.equal((await todos()).length, 2)
  const [l] = await repetidos(env)
  assert.match((await ana.get('/resolver')).texto, /Pode ser repetido/)
  await ana.post(`/lancamentos/${l.id}/manter`)
  assert.equal((await repetidos(env)).length, 0)
  assert.equal((await todos()).length, 2)
})
test('AP-05: sem valor, outra moeda ou texto estranho espera, sem mudar nada', async () => {
  const { ana, card, enviar, compra, ligar } = await preparar()
  await enviar(compra()); await ligar()
  for (const valor of ['', 'US$ 10.00', '-5,00', '<script>alert(1)</script>']) await enviar(compra({ valor, data: `2027-01-20T1${valor.length % 10}:00:00-04:00` }))
  assert.equal((await todos()).length, 1)
  const e = await esperando(env)
  assert.equal(e.length, 4)
  assert.doesNotMatch((await ana.get('/resolver')).texto, /<script>alert/)
  await ana.post(`/recebidos/${e[0].id}/descartar`)
  assert.equal((await esperando(env)).length, 3)
  assert.equal((await ana.post(`/recebidos/${e[0].id}`, { valor: '1', conta: `k${card}` })).status, 404)
  assert.equal((await fatura(env, card, '2027-02'))!.f.total, 1850)
})
test('AP-07: data ilegível, futura ou de ontem à noite', async () => {
  const { enviar, compra, ligar } = await preparar()
  await enviar(compra()); await ligar()
  for (const [data, valor] of [['24 de dez. às 11:51', '1'], ['2030-01-01T10:00:00Z', '2'], ['2027-01-20T02:30:00Z', '3']]) await enviar(compra({ data, valor }))
  assert.deepEqual((await todos()).filter(l => l.amount < 1000).map(l => [l.amount, l.date]).sort(), [[100, '2027-01-20'], [200, '2027-01-20'], [300, '2027-01-19']])
})
test('AP-08: sem chave válida, responde como o que não existe', async () => {
  const { ana, chave, enviar, compra } = await preparar(), nada = async (k?: string) => { const r = await app.request('https://app.test/api/nao-existe', { method: 'POST', headers: k ? { authorization: `Bearer ${k}`, 'content-type': 'application/json' } : {}, body: '{}' }, env); return { status: r.status, texto: await r.text(), cab: [...r.headers] } }
  const errada = `fin_${'a'.repeat(43)}`
  assert.deepEqual(await enviar(compra(), errada), await nada(errada))
  assert.deepEqual(await enviar(compra(), ''), await nada())
  const outro = await pessoa('Bruno')
  const id = (await env.DB.prepare('SELECT id FROM api_keys').first<{ id: number }>())!.id
  await outro.post(`/seguranca/apple-pay/${id}/revogar`) // não é dele: nada muda
  assert.equal((await enviar(compra())).status, 200)
  await ana.post(`/seguranca/apple-pay/${id}/revogar`)
  assert.deepEqual(await enviar(compra()), await nada(chave))
})
test('AP-08: limite de 100 por dia, tamanho e corpo inválido', async () => {
  const { enviar, compra } = await preparar()
  for (const x of ['{', '[]', 'null', '"x"']) assert.equal((await enviar(x)).status, 400)
  assert.equal((await enviar(compra({ estabelecimento: 'x'.repeat(5000) }))).status, 413)
  await env.DB.prepare('UPDATE api_keys SET day_count = 99').run()
  assert.equal((await enviar(compra())).status, 200)
  assert.equal((await enviar(compra())).status, 429)
  await dizer('2027-01-21')
  assert.equal((await enviar(compra())).status, 200)
})
test('AP-09 e AP-10: a chave só serve para lançar, e nada aparece nos registros', async t => {
  const { chave, enviar, compra } = await preparar(), escrito: unknown[] = []
  for (const m of ['log', 'error', 'warn', 'info'] as const) t.mock.method(console, m, (...x: unknown[]) => { escrito.push(...x) })
  for (const u of ['/', '/contas', '/api/lancamentos', '/seguranca/apple-pay']) for (const method of ['GET', 'POST']) {
    const r = await app.request(`https://app.test${u}`, { method, headers: { authorization: `Bearer ${chave}` } }, env)
    assert.ok([303, 403].includes(r.status), `${method} ${u}`)
  }
  assert.ok((await app.request(U, { headers: { authorization: `Bearer ${chave}` } }, env)).status === 303) // só POST
  await enviar(compra())
  assert.deepEqual(escrito, [])
  const banco = JSON.stringify((await env.DB.prepare('SELECT * FROM api_keys').all()).results)
  assert.ok(!banco.includes(chave))
})
test('Mesmo nome na Carteira dos dois: cada um com o seu cartão', async () => {
  const { bb, enviar, compra, ligar } = await preparar(); await enviar(compra()); await ligar()
  const bruno = await pessoa('Bruno'), outro = +/\d+/.exec((await bruno.post('/cartoes', { nome: 'Nu do Bruno', fechamento: '25', vencimento: '1', conta: String(bb) })).para!)![0]
  await env.DB.prepare('UPDATE sessions SET reauth_at = last_seen_at').run()
  const chave = /id="nova">(fin_[\w-]{43})</.exec((await bruno.post('/seguranca/apple-pay', { aparelho: 'iPhone' })).texto)![1]
  await enviar(compra(), chave)
  const [e] = await esperando(env)
  assert.equal(e.reason, 'Cartão novo')
  await bruno.post(`/recebidos/${e.id}`, { valor: '18,50', conta: `k${outro}` })
  await enviar(compra({ data: '2027-01-20T18:00:00-04:00', valor: '9,00' }))
  assert.deepEqual((await todos()).map(l => [l.pessoa, l.conta]).sort(), [['Ana', 'Nu'], ['Ana', 'Nu'], ['Bruno', 'Nu do Bruno']])
})
