import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { beforeEach, test } from 'node:test'
import * as d from '../src/dados.ts'
import app from '../src/index.ts'
import { categoria, dizer, env, ia, novaConta, ORIGEM, passar, pessoa, type Aparelho } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
beforeEach(() => { ia.chamadas.length = 0; ia.falha = false; ia.responde = () => ['nao_sei', 0.9] })
async function preparar() {
  await dizer('2027-01-20')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), bb = await novaConta(ana, 'Conta', '5000')
  return { ana, bruno, bb, comer: +await categoria('Restaurante'), casa: +await categoria('Casa') }
}
async function lancar(p: P, conta: number | string, descricao: string, x: Record<string, string> = {}) {
  const r = await p.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', conta: String(conta), pessoa: String(p.id), data: '2027-01-20', valor: '10', descricao, ...x })
  assert.equal(r.status, 303, r.texto)
  return +/salvo=(\d+)/.exec(r.para!)![1]
}
const ler = async (id: number) => (await d.lancamento(env, id))!
const cat = async (...ids: number[]) => Promise.all(ids.map(async i => (await ler(i)).category_id))
const cartao = async (p: Aparelho, conta: number) => +/\d+/.exec((await p.post('/cartoes', { nome: 'Nu', fechamento: '25', vencimento: '1', conta: String(conta) })).para!)![0]
/** Como o navegador envia: `item` se repete. */
async function enviar(p: Aparelho, u: string, itens: (number | string)[], x: Record<string, string | number> = {}) {
  const b = new URLSearchParams(itens.map(i => ['item', String(i)]))
  for (const [k, v] of Object.entries(x)) b.set(k, String(v))
  return p.post(u, b.toString() as never, { 'content-type': 'application/x-www-form-urlencoded' })
}
const marcar = (p: Aparelho, itens: (number | string)[], categoria: number, x = {}) => enviar(p, '/classificar', itens, { tipo: 'gasto', categoria, ...x })
/** Linhas da lista sem categoria: valor de cada caixa principal. */
const linhasDe = (h: string) => [...(/id="classificar"[\s\S]*?<\/form>/.exec(h)?.[0] ?? '').matchAll(/<li class="pendente[^>]*><label[^>]*><input type="checkbox" name="(?:item|loja)" value="([\d,]+)"/g)].map(m => m[1])
const desfazer = (p: Aparelho, h: string) => p.post('/classificar/desfazer', Object.fromEntries([...(/action="\/classificar\/desfazer">([\s\S]*?)<\/form>/.exec(h)![1]).matchAll(/name="(\w+)" value="([^"]*)"/g)].map(m => [m[1], m[2]])))

test('CL-01 e CL-02: agrupa por loja, classifica várias e ensina o histórico', async () => {
  const { ana, bb, comer } = await preparar(), posto = await lancar(ana, bb, 'Posto Lua', { valor: '500' }), p = [await lancar(ana, bb, 'Padaria Sol'), await lancar(ana, bb, 'PADARIA SOL 0123'), await lancar(ana, bb, 'Padaria Sol')]
  const l = linhasDe((await ana.get('/classificar')).texto)
  assert.equal(l.length, 2)
  assert.deepEqual(l[0].split(',').map(Number).sort(), [...p].sort())
  assert.equal(l[1], String(posto))
  const r = await marcar(ana, l, comer)
  assert.equal(r.status, 303)
  assert.deepEqual(await cat(posto, ...p), [comer, comer, comer, comer])
  const h = (await ana.get(r.para!)).texto
  assert.match(h, /4 lançamentos em Restaurante\./)
  assert.match(h, /Tudo tem categoria/)
  assert.equal((await ler(await lancar(ana, bb, 'Padaria Sol'))).category_id, comer)
})
test('CL-03: marcar só uma compra da loja', async () => {
  const { ana, bb, comer } = await preparar(), p = [await lancar(ana, bb, 'Padaria Sol'), await lancar(ana, bb, 'Padaria Sol'), await lancar(ana, bb, 'Padaria Sol')]
  await marcar(ana, [p[1]], comer)
  assert.deepEqual(await cat(...p), [null, comer, null])
  assert.equal(linhasDe((await ana.get('/classificar')).texto)[0].split(',').length, 2)
})
test('CL-04: a parcelada é uma linha, e a categoria vale para todas', async () => {
  const { ana, bb, casa } = await preparar(), l = await lancar(ana, `k${await cartao(ana, bb)}`, 'Tok Movel', { valor: '1000', parcelas: '10' })
  assert.deepEqual(linhasDe((await ana.get('/classificar')).texto), [String(l)])
  const r = await marcar(ana, [l], casa), q = () => env.DB.prepare('SELECT count(*) n, sum(category_id = ?) c FROM transactions WHERE purchase_id IS NOT NULL').bind(casa).first()
  assert.deepEqual(await q(), { n: 10, c: 10 })
  const h = (await ana.get(r.para!)).texto
  assert.match(h, /1 lançamento em Casa/)
  await desfazer(ana, h)
  assert.deepEqual(await q(), { n: 10, c: null })
})
test('CL-05: Pix só junta com nome igual, e o genérico fica sozinho', async () => {
  const { ana, bb } = await preparar()
  for (const x of ['Pix Maria', 'Pix Maria', 'Pix João']) await lancar(ana, bb, x)
  assert.equal(linhasDe((await ana.get('/classificar')).texto).length, 2)
  for (const x of ['PIX ENVIADO', 'PIX ENVIADO', '', '']) await lancar(ana, bb, x)
  assert.equal(linhasDe((await ana.get('/classificar')).texto).length, 6)
})
test('CL-06: a escolha de quem classificou antes fica', async () => {
  const { ana, bruno, bb, comer, casa } = await preparar(), a = await lancar(ana, bb, 'Loja Azul'), b = await lancar(ana, bb, 'Loja Verde')
  await marcar(bruno, [a], casa)
  const r = await marcar(ana, [a, b], comer)
  assert.deepEqual(await cat(a, b), [casa, comer])
  assert.match((await ana.get(r.para!)).texto, /1 lançamento em Restaurante\. 1 já tinha sido resolvido e ficou como estava/)
  passar(1)
  const so = await marcar(ana, [a], comer)
  assert.match((await ana.get(so.para!)).texto, /Nada mudou\. 1 já tinha/)
})
test('CL-07: desfazer volta tudo, menos o que alguém mudou depois', async () => {
  const { ana, bruno, bb, comer, casa } = await preparar(), l = [await lancar(ana, bb, 'Um Bar'), await lancar(ana, bb, 'Dois Bares'), await lancar(ana, bb, 'Outro Lugar')]
  const h = (await ana.get((await marcar(ana, l, comer)).para!)).texto
  passar(5)
  await bruno.post(`/lancamentos/${l[1]}/categoria`, { categoria: String(casa) })
  await bruno.post(`/lancamentos/${l[2]}/categoria`, { categoria: String(comer) })
  await desfazer(ana, h)
  assert.deepEqual(await cat(...l), [null, casa, comer])
  assert.equal((await desfazer(ana, h)).para, '/classificar?tipo=gasto&feito=ja')
})
test('CL-08: filtros por conta, cartão e tipo', async () => {
  const { ana, bb, comer } = await preparar(), k = await cartao(ana, bb), a = await lancar(ana, bb, 'Na Conta'), b = await lancar(ana, `k${k}`, 'No Cartão'), r = await lancar(ana, bb, 'Venda', { tipo: 'receita' })
  assert.deepEqual(linhasDe((await ana.get(`/classificar?onde=k${k}`)).texto), [String(b)])
  assert.deepEqual(linhasDe((await ana.get(`/classificar?onde=${bb}`)).texto), [String(a)])
  assert.deepEqual(linhasDe((await ana.get('/classificar?tipo=receita')).texto), [String(r)])
  await marcar(ana, [r], comer)
  await marcar(ana, [r], comer, { tipo: 'receita' })
  assert.deepEqual(await cat(r), [null])
  const outra = +await categoria('Outras receitas')
  assert.equal((await marcar(ana, [r], outra, { tipo: 'receita', onde: bb })).para!.startsWith(`/classificar?onde=${bb}&tipo=receita&cat=`), true)
  assert.deepEqual(await cat(r), [outra])
  assert.match((await ana.get(`/contas/${bb}`)).texto, new RegExp(`/classificar\\?onde=${bb}"`))
  assert.match((await ana.get(`/faturas/${k}/2027-02`)).texto, new RegExp(`/classificar\\?onde=k${k}"`))
})
test('CL-09: fatura conferida continua conferida', async () => {
  const { ana, bb, comer } = await preparar(), k = await cartao(ana, bb), l = await lancar(ana, `k${k}`, 'Cantina')
  await env.DB.prepare('UPDATE invoices SET checked_at = 1, checked_by = ? WHERE id = (SELECT invoice_id FROM transactions WHERE id = ?)').bind(ana.id, l).run()
  await marcar(ana, [l], comer)
  const x = await ler(l)
  assert.deepEqual([x.category_id, x.conferida], [comer, 1])
})
test('CL-10: confirma as sugestões marcadas e recusa as desmarcadas', async () => {
  const { ana, bb, comer } = await preparar()
  await ana.post('/ia', { ligar: '1' })
  ia.responde = () => [`c${comer}`, 0.9]
  const a = await lancar(ana, bb, 'Cantina Sol'), b = await lancar(ana, bb, 'Oficina Lua'), h = (await ana.get('/classificar')).texto
  assert.match(h, /Restaurante\?[\s\S]*Confirmar Restaurante/)
  assert.deepEqual(linhasDe(h), [])
  const r = await enviar(ana, '/classificar/sugestoes', [a], { tipo: 'gasto', categoria: comer, vistos: `${a},${b}` })
  assert.deepEqual([(await ler(a)).category_source, (await ler(a)).ai_probability, (await ler(b)).category_id, (await ler(b)).ai_probability], ['manual', null, null, null])
  const depois = (await ana.get(r.para!)).texto
  assert.match(depois, /1 lançamento em Restaurante/)
  assert.deepEqual(linhasDe(depois), [String(b)])
  // Pedir de novo volta para esta tela, no mesmo filtro.
  assert.equal((await ana.post('/ia/sugerir', { volta: 'classificar', onde: String(bb) })).para, `/classificar?onde=${bb}&feito=sugeridas`)
  // A tela mostrava outra categoria: não confirma nem recusa.
  await enviar(ana, '/classificar/sugestoes', [], { tipo: 'gasto', categoria: await categoria('Casa'), vistos: String(b) })
  assert.equal((await ler(b)).category_id, comer)
})
test('CL-11: nada marcado, categoria inválida ou envio malformado não muda nada', async () => {
  const { ana, bb, comer, casa } = await preparar(), l = await lancar(ana, bb, 'Loja'), foto = async () => JSON.stringify(await ler(l)), antes = await foto()
  assert.match((await marcar(ana, [], comer)).para!, /feito=marque/)
  // Enter sem JavaScript usa o primeiro botão, que não tem categoria.
  assert.match((await ana.get('/classificar')).texto, /id="classificar">(<input[^>]*>)*<button class="oculto"[^>]*>/)
  assert.match((await enviar(ana, '/classificar', [l], { tipo: 'gasto' })).para!, /feito=semcategoria/)
  await env.DB.prepare('UPDATE categories SET archived_at = 1 WHERE id = ?').bind(casa).run()
  assert.match((await marcar(ana, [l], casa)).para!, /feito=semcategoria/)
  for (const x of ['1) OR 1=1', '-1', '9'.repeat(30), '999999']) assert.equal((await marcar(ana, [x], comer)).status, 303)
  for (const u of ['?onde=%27&tipo=x', '?onde=k999&cat=1&em=x', `?cat=${comer}&em=5&fora=2`, '?cat=999&em=1']) assert.equal((await ana.get(`/classificar${u}`)).status, 200, u)
  await ana.post('/classificar/desfazer', { cat: 'x', em: '' })
  await enviar(ana, '/classificar/sugestoes', [l], { categoria: comer, vistos: l })
  assert.equal(await foto(), antes)
  // Quem não entrou não descobre a tela.
  const fora = async (u: string) => { const r = await app.request(ORIGEM + u, {}, env); return [r.status, r.headers.get('location')] }
  assert.deepEqual(await fora('/classificar'), await fora('/nao-existe'))
})
test('CL-12: 300 lojas de uma vez, e nomes estranhos aparecem escapados', async () => {
  const { ana, bb, comer } = await preparar(), nome = (i: number) => `loja ${[...String(i).padStart(3, '0')].map(x => 'abcdefghij'[+x]).join('')}`
  await env.DB.batch(Array.from({ length: 300 }, (_, i) => env.DB.prepare("INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, created_by, created_at) VALUES (?1, 'gasto', 'confirmado', '2027-01-10', 100, ?2, ?3, ?1, ?1, ?3, 0)").bind(nome(i), bb, ana.id)))
  assert.match((await ana.get('/resolver')).texto, /href="\/classificar">Classificar/)
  const l = linhasDe((await ana.get('/classificar')).texto)
  assert.equal(l.length, 300)
  assert.match((await ana.get((await marcar(ana, l, comer)).para!)).texto, /300 lançamentos em Restaurante/)
  await lancar(ana, bb, '<b>x</b>')
  assert.doesNotMatch((await ana.get('/classificar')).texto, /<b>x|undefined|NaN|\[object/)
})

test('CL-13: a caixa da loja vale por todas, a menos que venham compras dela uma a uma', async () => {
  const { ana, bb, comer } = await preparar(), p = [await lancar(ana, bb, 'Padaria Sol'), await lancar(ana, bb, 'Padaria Sol'), await lancar(ana, bb, 'Padaria Sol')]
  const loja = p.join(',')
  await marcar(ana, [p[0]], comer, { loja })
  assert.deepEqual(await cat(...p), [comer, null, null])
  await marcar(ana, [], comer, { loja })
  assert.deepEqual(await cat(...p), [comer, comer, comer])
})
test('CL-14: parcela movida não divide a compra ao desfazer', async () => {
  const { ana, bruno, bb, casa, comer } = await preparar(), l = await lancar(ana, `k${await cartao(ana, bb)}`, 'Tok Movel', { valor: '400', parcelas: '4' })
  const q = async () => (await env.DB.prepare('SELECT DISTINCT category_id c FROM transactions WHERE purchase_id IS NOT NULL').all()).results.map(x => x.c), mexer = (x: string) => env.DB.prepare(`UPDATE transactions SET ${x}, updated_by = ?, updated_at = updated_at + 9 WHERE installment = 3`).bind(bruno.id).run()
  let h = (await ana.get((await marcar(ana, [l], casa)).para!)).texto
  await mexer('moved = 1')
  await desfazer(ana, h)
  assert.deepEqual(await q(), [null])
  passar(5)
  h = (await ana.get((await marcar(ana, [l], casa)).para!)).texto
  passar(5)
  await bruno.post(`/lancamentos/${l}/categoria`, { categoria: String(comer) })
  await desfazer(ana, h)
  assert.deepEqual(await q(), [comer])
})
test('CL-15: recusar a sugestão avisa quem está com a compra aberta', async () => {
  const { ana, bb, comer } = await preparar()
  await ana.post('/ia', { ligar: '1' })
  ia.responde = () => [`c${comer}`, 0.9]
  const l = await lancar(ana, `k${await cartao(ana, bb)}`, 'Tok Movel', { valor: '400', parcelas: '4' }), v = async () => (await env.DB.prepare('SELECT version v FROM purchases').first<{ v: number }>())!.v, antes = await v()
  await enviar(ana, '/classificar/sugestoes', [], { tipo: 'gasto', categoria: comer, vistos: l })
  assert.deepEqual([await v(), await cat(l)], [antes + 1, [null]])
})
test('CL-16: previsto com sugestão aparece; conta antiga aparece mesmo com mais de mil na frente', async () => {
  const { ana, bb, comer } = await preparar(), outra = await novaConta(ana, 'Antiga', '0')
  const por = (n: number, conta: number, data: string, resto = "'confirmado', NULL, NULL") => env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) INSERT INTO transactions (client_id, kind, date, amount, account_id, user_id, description, name_key, created_by, created_at, status, category_id, ai_probability) SELECT ?3 || i, 'gasto', ?3, 100, ?2, ?4, 'Loja', 'loja', ?4, 0, ${resto} FROM n`).bind(n, conta, data, ana.id).run()
  await por(1005, bb, '2027-01-15')
  await por(2, outra, '2026-12-01')
  // Mais de 300 já resolvidos e mais novos não escondem o botão.
  await por(310, outra, '2027-01-14', `'confirmado', ${comer}, NULL`)
  const h = (await ana.get(`/classificar?onde=${outra}`)).texto
  assert.equal(linhasDe(h)[0].split(',').length, 2)
  assert.match((await ana.get('/classificar')).texto, new RegExp(`onde=${outra}[^>]*>Antiga[\\s\\S]*1\\.000 mais recentes`))
  assert.match((await ana.get(`/contas/${outra}`)).texto, /\/classificar\?onde=/)
  await por(1, outra, '2027-02-01', `'previsto', ${comer}, 0.9`)
  assert.match((await ana.get(`/classificar?onde=${outra}`)).texto, /Confirmar Restaurante/)
})
