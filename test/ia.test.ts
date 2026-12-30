import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { beforeEach, test } from 'node:test'
import { esperando } from '../src/apple.ts'
import { ligar, nomeEnviavel, NOMES_POR_DIA, TEXTO_POR_DIA } from '../src/ai.ts'
import * as d from '../src/dados.ts'
import app from '../src/index.ts'
import { categoria, dizer, env, ia, novaConta, pessoa, type Aparelho } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
beforeEach(() => { ia.chamadas.length = 0; ia.falha = false; ia.tokens = 1000; ia.responde = () => ['nao_sei', 0.9] })
async function preparar(liga = true) {
  await dizer('2027-01-20')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), bb = await novaConta(ana, 'Conta', '5000')
  if (liga) await ana.post('/ia', { ligar: '1' })
  return { ana, bruno, bb }
}
/** A IA responde sempre com esta categoria. */
const diz = async (nome: string, p = 0.91) => { const id = await categoria(nome); ia.responde = () => [`c${id}`, p] }
async function gastar(p: P, conta: number | string, descricao: string, x: Record<string, string> = {}) {
  const r = await p.post('/lancamentos', { client_id: randomUUID(), tipo: 'gasto', conta: String(conta), pessoa: String(p.id), data: '2027-01-20', valor: '10', descricao, ...x })
  assert.equal(r.status, 303, r.texto)
  return ler(+/salvo=(\d+)/.exec(r.para!)![1])
}
const ler = async (id: number) => (await d.lancamento(env, id))!
const enviados = () => ia.chamadas.flatMap(c => Object.values(c.questions).map(q => q.instructions.estabelecimento))
const cartao = async (p: Aparelho, conta: number) => `k${/\d+/.exec((await p.post('/cartoes', { nome: 'Nu', fechamento: '25', vencimento: '1', conta: String(conta) })).para!)![0]}`
const semCat = async () => (await d.semCategoria(env)).map(l => l.id)

test('IA-01 e IA-02: sugere com 70% ou mais; abaixo disso ou "não sei", vai para Revisar', async () => {
  const { ana, bb } = await preparar()
  await diz('Restaurante')
  const l = await gastar(ana, bb, 'Padaria Sol')
  assert.deepEqual([l.categoria, l.ai_probability, l.category_source], ['Restaurante', 0.91, null])
  assert.match((await ana.get('/resolver')).texto, /Sugestões para confirmar.*Padaria Sol.*É Restaurante/s)
  assert.match((await ana.get(`/lancamentos/${l.id}`)).texto, /sugerida pela IA \(91% de certeza\)/)
  assert.match((await ana.get('/')).texto, /sugestão de categoria/)
  await diz('Restaurante', 0.7)
  assert.equal((await gastar(ana, bb, 'Cantina Lua')).categoria, 'Restaurante')
  await diz('Restaurante', 0.55)
  const baixa = await gastar(ana, bb, 'Emporio Vento')
  ia.responde = () => ['nao_sei', 0.95]
  const nao = await gastar(ana, bb, 'Zyx Comercio')
  assert.deepEqual([baixa.category_id, nao.category_id], [null, null])
  assert.deepEqual((await semCat()).sort(), [baixa.id, nao.id].sort())
})
test('IA-03 e IA-04: o histórico vem antes; confirmar ensina e dispensa a IA', async () => {
  const { ana, bb } = await preparar()
  await gastar(ana, bb, 'Mercatu', { categoria_gasto: await categoria('Mercado') })
  assert.equal((await gastar(ana, bb, 'Mercatu 123')).categoria, 'Mercado')
  assert.equal(ia.chamadas.length, 0)
  await diz('Restaurante')
  const l = await gastar(ana, bb, 'Padaria Sol')
  assert.equal((await ana.post('/sugestoes/confirmar', { ids: `${l.id}-${l.category_id}` })).status, 303)
  assert.deepEqual([(await ler(l.id)).category_source, (await ler(l.id)).ai_probability], ['manual', null])
  const outro = await gastar(ana, bb, 'Padaria Sol')
  assert.deepEqual([outro.categoria, outro.category_source, outro.ai_probability], ['Restaurante', 'historico', null])
  assert.equal(ia.chamadas.length, 1)
})
test('IA-04: antes de confirmar, a sugestão não ensina o histórico', async () => {
  const { ana, bb } = await preparar()
  await diz('Restaurante')
  await gastar(ana, bb, 'Padaria Sol')
  await ana.post('/ia', { ligar: '0' })
  assert.equal((await gastar(ana, bb, 'Padaria Sol')).category_id, null)
})
test('IA-05: trocar vale mais que a sugestão, e é isso que o histórico aprende', async () => {
  const { ana, bb } = await preparar()
  await diz('Restaurante')
  const l = await gastar(ana, bb, 'Padaria Sol')
  await ana.post(`/lancamentos/${l.id}/categoria`, { categoria: await categoria('Mercado') })
  assert.deepEqual([(await ler(l.id)).categoria, (await ler(l.id)).ai_probability], ['Mercado', null])
  assert.equal((await gastar(ana, bb, 'Padaria Sol')).categoria, 'Mercado')
})
test('IA-06: a escolha feita antes de a resposta chegar fica', async () => {
  const { ana, bb } = await preparar()
  const mercado = await categoria('Mercado'), restaurante = await categoria('Restaurante'), real = env.AI
  // Entre a pergunta e a resposta, alguém escolhe.
  env.AI = { run: async (m: string, p: never) => { await env.DB.prepare("UPDATE transactions SET category_id = ?, category_source = 'manual'").bind(mercado).run(); return (real as unknown as { run(m: string, p: never): unknown }).run(m, p) } } as unknown as Ai
  ia.responde = () => [`c${restaurante}`, 0.99]
  try {
    const l = await gastar(ana, bb, 'Padaria Sol')
    assert.deepEqual([l.categoria, l.category_source, l.ai_probability], ['Mercado', 'manual', null])
  } finally { env.AI = real }
})
test('IA-07: fora do ar, lenta ou com resposta estranha, o gasto é salvo em Revisar', async t => {
  const { ana, bb } = await preparar(), real = env.AI, erros = t.mock.method(console, 'error', () => {}), orig = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', ((f: () => void, ms?: number, ...a: []) => orig(f, ms === 12_000 ? 5 : ms, ...a)) as typeof setTimeout)
  ia.falha = true
  assert.equal((await gastar(ana, bb, 'Loja Um')).category_id, null)
  ia.falha = false
  const p = { type: 'choice', choice: 'c999999', probabilities: { c999999: 0.99 } }, bom = `c${await categoria('Mercado')}`
  const respostas: unknown[] = [null, 'texto', {}, { answers: null }, { answers: { n0: null } }, { answers: { n0: p } }, { answers: { n0: { choice: bom, probabilities: { [bom]: 7 } } } }, { answers: { n0: { choice: bom } } }, { answers: { n0: { choice: bom, probabilities: { [bom]: '0.9' } } } }, new Promise(() => {})]
  try {
    for (const [i, r] of respostas.entries()) {
      env.AI = { run: () => r } as unknown as Ai
      assert.equal((await gastar(ana, bb, `Estranha ${'abcdefghij'[i].repeat(4)}`)).category_id, null)
    }
  } finally { env.AI = real }
  assert.equal((await semCat()).length, respostas.length + 1)
  assert.doesNotMatch(JSON.stringify(erros.mock.calls.map(c => c.arguments)), /loja|estranha/i) // sem nomes nos registros
})
test('IA-08: Pix, TED, transferência e receita nunca são enviados', async () => {
  const { ana, bb } = await preparar(), nu = await novaConta(ana, 'Nu', '0')
  for (const x of ['Pix Maria', 'PIX-QR Joana', 'TED João', 'DOC Pedro', 'Transferência Carla', 'Transf. Carla', 'TRANSFERENCIAS', 'PIX0312 Maria Silva', 'TED123 Joao Souza', 'PIXMaria', 'TEDJOAO', 'DOC45 Lia', 'QRPIX Lia']) await gastar(ana, bb, x)
  await gastar(ana, bb, 'Bico de sábado', { tipo: 'receita' })
  await gastar(ana, bb, 'Guardar', { tipo: 'transferencia', destino: String(nu) })
  await ana.post('/ia/sugerir')
  assert.equal(ia.chamadas.length, 0)
})
test('IA-09: só saem o nome limpo e as categorias', async () => {
  const { ana, bb } = await preparar()
  await gastar(ana, bb, 'Padaria São João 0423 Ana 03/10 AB12', { valor: '1234,56' })
  assert.deepEqual(enviados(), ['padaria sao joao'])
  const { state: _s, model: _m, questions } = ia.chamadas[0] as unknown as Record<string, unknown>
  assert.doesNotMatch(JSON.stringify(questions), /1234|123456|2027|0423|Conta"|Ana|Bruno/)
  assert.deepEqual(Object.keys(ia.chamadas[0]).sort(), ['model', 'questions', 'state'])
  assert.equal(nomeEnviavel('Ana', ['Ana']), '')
})
test('IA-10: o mesmo nome é enviado uma vez só; mudar a categoria renova a resposta', async () => {
  const { ana, bb } = await preparar()
  for (let i = 0; i < 3; i++) await gastar(ana, bb, 'Padaria Sol')
  assert.deepEqual(enviados(), ['padaria sol'])
  await env.DB.prepare("UPDATE categories SET hint = hint || ', pão' WHERE name = 'Mercado'").run()
  await gastar(ana, bb, 'Padaria Sol')
  assert.equal(enviados().length, 2)
  await env.DB.prepare("UPDATE categories SET hint = replace(hint, ', pão', '')").run()
})
test('IA-11: o 500º nome do dia vai, o 501º não; o limite de texto também vale', async () => {
  const { ana, bb } = await preparar(), dia = '2027-01-20'
  await env.DB.prepare('INSERT INTO ai_usage VALUES (?, ?, 0)').bind(dia, NOMES_POR_DIA - 1).run()
  await gastar(ana, bb, 'Loja Quinhentos')
  await gastar(ana, bb, 'Loja Excedente')
  assert.deepEqual(enviados(), ['loja quinhentos'])
  await env.DB.prepare('UPDATE ai_usage SET names = 0, tokens = ?').bind(TEXTO_POR_DIA).run()
  await gastar(ana, bb, 'Outra Pessoa Juridica')
  assert.equal(enviados().length, 1)
  await dizer('2027-01-21')
  await gastar(ana, bb, 'Dia Novo')
  assert.equal(enviados().length, 2)
})
test('IA-11: pedidos ao mesmo tempo não passam juntos do limite', async () => {
  const { ana, bb } = await preparar()
  await env.DB.prepare('INSERT INTO ai_usage VALUES (?, ?, 0)').bind('2027-01-20', NOMES_POR_DIA - 2).run()
  await Promise.all(['Alfa', 'Beta', 'Gama', 'Delta', 'Epsilon'].map(x => gastar(ana, bb, `Loja ${x}`)))
  assert.ok(enviados().length <= 2)
  assert.ok((await env.DB.prepare('SELECT names FROM ai_usage').first<{ names: number }>())!.names <= NOMES_POR_DIA)
})
test('IA-12: começa desligada; ao ligar, o que já existia só vai se pedirem', async () => {
  const { ana, bruno, bb } = await preparar(false)
  await diz('Restaurante')
  const l = await gastar(ana, bb, 'Padaria Sol')
  await ana.post('/ia/sugerir')
  assert.equal(ia.chamadas.length, 0)
  await bruno.post('/ia', { ligar: '1' })
  assert.match((await ana.get('/ia')).texto, /Ligada por Bruno/)
  assert.equal(ia.chamadas.length, 0)
  assert.match((await ana.post('/ia/sugerir')).texto, /1 lançamento recebeu categoria/)
  assert.equal((await ler(l.id)).categoria, 'Restaurante')
  await ana.post('/ia', { ligar: '0' })
  await gastar(ana, bb, 'Loja Nova')
  assert.equal(ia.chamadas.length, 1)
  assert.equal((await ler(l.id)).categoria, 'Restaurante') // a sugestão já feita continua
})
test('IA-13: na compra parcelada, sugestão e confirmação valem para todas', async () => {
  const { ana, bb } = await preparar(), k = await cartao(ana, bb)
  await diz('Casa')
  const l = await gastar(ana, k, 'Tok Movel', { valor: '1000', parcelas: '10' })
  const todas = () => env.DB.prepare('SELECT count(*) n, count(category_id) c, count(ai_probability) p, sum(category_source IS NOT NULL) m FROM transactions WHERE purchase_id = ?').bind(l.purchase_id).first()
  assert.deepEqual(await todas(), { n: 10, c: 10, p: 10, m: 0 })
  assert.equal((await d.sugestoes(env)).length, 1)
  await ana.post('/sugestoes/confirmar', { ids: `${l.id}-${l.category_id}` })
  assert.deepEqual(await todas(), { n: 10, c: 10, p: 0, m: 10 })
})
test('IA-14: confirmar todas', async () => {
  const { ana, bb } = await preparar()
  await diz('Lazer')
  for (const x of 'abcdefghijkl') await gastar(ana, bb, `Parque ${x.repeat(4)}`)
  const pagina = (await ana.get('/resolver')).texto
  assert.match(pagina, /Confirmar todas \(12\)/)
  await ana.post('/sugestoes/confirmar', { ids: /name="ids" value="([\d,-]+)"/.exec(pagina)![1] })
  assert.equal((await d.sugestoes(env)).length, 0)
  assert.equal((await env.DB.prepare("SELECT count(*) n FROM transactions WHERE category_source = 'manual'").first<{ n: number }>())!.n, 12)
  assert.equal((await ana.post('/sugestoes/confirmar', { ids: "1,x,-3,1); DROP TABLE users" })).status, 303)
})
test('IA-15: o teste mostra 85%, lista os erros e não muda nada', async () => {
  const { ana, bb } = await preparar(false), mercado = await categoria('Mercado'), lazer = await categoria('Lazer')
  const nomes = Array.from({ length: 40 }, (_, i) => `loja ${'abcdefghij'[i % 10].repeat(3)}${'klmn'[Math.floor(i / 10)].repeat(3)}`)
  for (const n of nomes) await gastar(ana, bb, n, { categoria_gasto: mercado })
  const foto = () => env.DB.prepare('SELECT group_concat(id || category_id || category_source || version) x FROM transactions').first()
  const antes = await foto()
  ia.responde = n => [`c${nomes.indexOf(n) < 6 ? lazer : mercado}`, 0.9]
  const { texto } = await ana.post('/ia/testar')
  assert.match(texto, /Acertou 34 de 40.*85%.*6 erros/s)
  assert.equal(texto.match(/Vocês: Mercado · IA: Lazer/g)!.length, 6)
  assert.doesNotMatch(texto, /poucas lojas/)
  assert.deepEqual(await foto(), antes)
  assert.doesNotMatch(JSON.stringify(ia.chamadas[0].questions).replace(/"criteria":\{.*?\}/g, ''), /Mercado/) // vai sem a resposta
})
test('IA-15: sem exemplos ou com poucos, avisa', async () => {
  const { ana, bb } = await preparar(false)
  assert.match((await ana.post('/ia/testar')).texto, /Classifiquem alguns gastos/)
  await gastar(ana, bb, 'Mercatu', { categoria_gasto: await categoria('Mercado') })
  assert.match((await ana.post('/ia/testar')).texto, /poucas lojas/)
})
test('IA-16: categoria arquivada antes de confirmar → volta para Revisar', async () => {
  const { ana, bb } = await preparar()
  await diz('Lazer')
  const l = await gastar(ana, bb, 'Parque Azul')
  await env.DB.prepare("UPDATE categories SET archived_at = 1 WHERE name = 'Lazer'").run()
  assert.deepEqual(await semCat(), [l.id])
  assert.equal((await d.sugestoes(env)).length, 0)
  await ana.post('/sugestoes/confirmar', { ids: `${l.id}-${l.category_id}` })
  assert.equal((await ler(l.id)).category_source, null)
})
test('IA-17: o Apple Pay recebe sugestão sem atrasar a resposta', async () => {
  const { ana, bb } = await preparar(), k = await cartao(ana, bb)
  await env.DB.prepare('UPDATE sessions SET reauth_at = last_seen_at').run()
  const chave = /id="nova">(fin_[\w-]{43})</.exec((await ana.post('/seguranca/apple-pay', { aparelho: 'iPhone' })).texto)![1]
  const espera: Promise<unknown>[] = [], ctx = { waitUntil: (p: Promise<unknown>) => { espera.push(p) }, passThroughOnException() {} } as unknown as ExecutionContext
  const enviar = (hora: string, loja: string) => app.request('https://app.test/api/apple-pay', { method: 'POST', headers: { authorization: `Bearer ${chave}`, 'content-type': 'application/json' }, body: JSON.stringify({ valor: 'R$ 18,50', estabelecimento: loja, cartao: 'Nubank', data: `2027-01-20T${hora}:00-04:00`, name: loja }) }, env, ctx)
  await enviar('09:10', 'Loja Antiga')
  const [e] = await esperando(env)
  await ana.post(`/recebidos/${e.id}`, { valor: '18,50', conta: k, descricao: e.merchant })
  await diz('Restaurante')
  let soltar = () => {}
  const real = env.AI, trava = new Promise<void>(r => { soltar = r })
  env.AI = { run: async (m: string, p: never) => { await trava; return (real as unknown as { run(m: string, p: never): unknown }).run(m, p) } } as unknown as Ai
  try {
    assert.equal((await enviar('10:10', 'Padaria Sol')).status, 200) // respondeu com a IA ainda parada
    assert.equal((await d.listar(env, {}))[0].category_id, null)
    soltar(); await Promise.all(espera)
  } finally { env.AI = real }
  assert.equal((await d.listar(env, {})).find(l => l.description === 'Padaria Sol')!.categoria, 'Restaurante')
})
test('Editar outra coisa mantém a sugestão; mudar o nome pede outra', async () => {
  const { ana, bb } = await preparar()
  await diz('Restaurante')
  const l = await gastar(ana, bb, 'Padaria Sol'), editar = async (x: Record<string, string>) => { const v = await ler(l.id); const r = await ana.post(`/lancamentos/${l.id}`, { versao: String(v.version), tipo: 'gasto', conta: String(bb), pessoa: String(ana.id), data: v.date, valor: '10', descricao: v.description, categoria_gasto: String(v.category_id ?? ''), ...x }); assert.equal(r.status, 303, r.texto); return ler(l.id) }
  assert.deepEqual([(await editar({ valor: '25' })).ai_probability, (await ler(l.id)).amount], [0.91, 2500])
  await diz('Mercado', 0.8)
  const novo = await editar({ descricao: 'Hortifruti Verde' })
  assert.deepEqual([novo.categoria, novo.ai_probability], ['Mercado', 0.8])
  const escolhida = await editar({ categoria_gasto: await categoria('Lazer') })
  assert.deepEqual([escolhida.categoria, escolhida.category_source, escolhida.ai_probability], ['Lazer', 'manual', null])
})
test('Doceria e Teatro não são confundidos com DOC e TED', () => {
  assert.deepEqual(['Doceria Lua', 'Doces da Vó', 'Teatro Glauce'].map(x => nomeEnviavel(x, ['Ana'])), ['doceria lua', 'doces', 'teatro glauce'])
})
test('Refazer ou parcelar a compra mantém a marca de sugestão', async () => {
  const { ana, bb } = await preparar(), k = await cartao(ana, bb), marcas = (id: number) => env.DB.prepare('SELECT count(*) n, count(ai_probability) p FROM transactions WHERE purchase_id = ?').bind(id).first()
  await diz('Casa')
  const l = await gastar(ana, k, 'Tok Movel', { valor: '90' })
  const id = +/\d+/.exec((await ana.post(`/lancamentos/${l.id}/parcelar`, { versao: String((await ler(l.id)).version), parcelas: '3' })).para!)![0]
  assert.deepEqual(await marcas(id), { n: 3, p: 3 })
  const casa = await categoria('Casa'), editar = (x: Record<string, string>) => ana.post(`/compras/${id}`, { versao: '1', valor: '120', parcelas: '4', descricao: 'Tok Movel', pessoa: String(ana.id), categoria_gasto: casa, ...x })
  assert.equal((await editar({})).status, 303)
  assert.deepEqual(await marcas(id), { n: 4, p: 4 })
  // Outro nome pede outra sugestão, também na compra.
  await diz('Lazer', 0.8)
  assert.equal((await editar({ versao: '2', descricao: 'Parque Azul' })).status, 303)
  assert.deepEqual((await d.sugestoes(env)).map(x => [x.categoria, x.ai_probability]), [['Lazer', 0.8]])
  assert.deepEqual(await marcas(id), { n: 4, p: 4 })
})
test('Resposta para o nome antigo não vai para o lançamento renomeado', async () => {
  const { ana, bb } = await preparar(), real = env.AI
  await diz('Restaurante')
  env.AI = { run: async (m: string, p: never) => { await env.DB.prepare("UPDATE transactions SET description = 'Posto Azul', name_key = 'posto azul'").run(); return (real as unknown as { run(m: string, p: never): unknown }).run(m, p) } } as unknown as Ai
  try { assert.equal((await gastar(ana, bb, 'Padaria Sol')).category_id, null) } finally { env.AI = real }
})
test('Pedir sugestões usa antes o que o histórico já sabe', async () => {
  const { ana, bb } = await preparar(false)
  const [a, b] = [await gastar(ana, bb, 'Padaria Sol'), await gastar(ana, bb, 'Padaria Sol')]
  await ana.post(`/lancamentos/${a.id}/categoria`, { categoria: await categoria('Mercado') })
  await ana.post('/ia', { ligar: '1' }); await ana.post('/ia/sugerir')
  assert.deepEqual([(await ler(b.id)).categoria, (await ler(b.id)).category_source, ia.chamadas.length], ['Mercado', 'historico', 0])
})
test('IA-17: Apple Pay completado à mão e compra em andamento também recebem sugestão', async () => {
  const { ana, bb } = await preparar(), k = await cartao(ana, bb)
  await diz('Restaurante')
  for (const loja of ['Padaria Sol', 'Cantina Lua']) await env.DB.prepare("INSERT INTO wallet_inbox (client_id, user_id, amount_text, merchant, wallet_name, date, reason, created_at) VALUES (?, ?, 'R$ 10,00', ?, 'Nubank', '2027-01-20', 'Cartão novo', 1)").bind(randomUUID(), ana.id, loja).run()
  const [e] = await esperando(env)
  const feito = await ana.post(`/recebidos/${e.id}`, { valor: '10', conta: k, descricao: e.merchant })
  assert.equal(feito.status, 303, /<main>[^]*/.exec(feito.texto)?.[0])
  assert.equal((await d.sugestoes(env)).length, 2)
  const r = await ana.post('/compras', { client_id: randomUUID(), conta: k, valor: '250', atual: '4', parcelas: '10', fatura: '2027-02', descricao: 'Tok Movel', pessoa: String(ana.id) })
  assert.equal(r.status, 303, r.texto)
  assert.equal((await d.sugestoes(env)).length, 3)
})
test('Só confirma a categoria que a pessoa viu, e avisa quando mudou', async () => {
  const { ana, bb } = await preparar()
  await diz('Restaurante')
  const l = await gastar(ana, bb, 'Padaria Sol')
  await env.DB.prepare('UPDATE transactions SET category_id = ?').bind(await categoria('Mercado')).run()
  assert.equal((await ana.post('/sugestoes/confirmar', { ids: `${l.id}-${l.category_id}` })).para, '/resolver?feito=sugestaomudou')
  assert.equal((await ler(l.id)).category_source, null)
  assert.match((await ana.get('/resolver?feito=sugestaomudou')).texto, /Nada foi confirmado/)
})
test('Confirmar uma compra parcelada avisa quem a estava editando', async () => {
  const { ana, bruno, bb } = await preparar(), k = await cartao(ana, bb)
  await diz('Casa')
  const l = await gastar(ana, k, 'Tok Movel', { valor: '100', parcelas: '10' }), { version } = (await env.DB.prepare('SELECT version FROM purchases').first<{ version: number }>())!
  await bruno.post('/sugestoes/confirmar', { ids: `${l.id}-${l.category_id}` })
  assert.equal((await ana.post(`/compras/${l.purchase_id}`, { versao: String(version), valor: '100', parcelas: '10', descricao: 'Tok Movel', pessoa: String(ana.id), categoria_gasto: await categoria('Lazer') })).status, 409)
  assert.equal((await ler(l.id)).categoria, 'Casa')
})
test('Lançamento pulado sai das sugestões', async () => {
  const { ana, bb } = await preparar()
  await diz('Casa')
  const l = await gastar(ana, bb, 'Tok Movel')
  await env.DB.prepare("UPDATE transactions SET status = 'pulado' WHERE id = ?").bind(l.id).run()
  assert.equal((await d.sugestoes(env)).length, 0)
})
test('Parada no meio: o que já chegou vale, e a tela diz o motivo', async t => {
  t.mock.method(console, 'error', () => {})
  const { ana, bruno, bb } = await preparar(false), real = env.AI, u = bb
  await env.DB.batch(Array.from({ length: 150 }, (_, i) => env.DB.prepare("INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, created_by, created_at) VALUES (?1, 'gasto', 'confirmado', '2027-01-20', 100, ?2, ?3, ?4, ?4, ?3, 1)").bind(`c${i}`, u, ana.id, `loja ${[...String(i).padStart(3, '0')].map(x => 'bcdfghjkmn'[+x].repeat(2)).join('')}`)))
  await ana.post('/ia', { ligar: '1' }); await diz('Casa')
  let n = 0
  const com = (antes: () => unknown) => { env.AI = { run: async (m: string, p: never) => { n++; await antes(); return (real as unknown as { run(m: string, p: never): unknown }).run(m, p) } } as unknown as Ai }
  try {
    com(() => { if (n === 2) throw new Error('fora') })
    assert.match((await ana.post('/ia/sugerir')).texto, /64 lançamentos receberam categoria.*parou de responder/s)
    n = 0; com(() => bruno.post('/ia', { ligar: '0' })) // desligada durante o primeiro lote
    assert.match((await ana.post('/ia/sugerir')).texto, /64 lançamentos.*está desligada/s)
    assert.equal(n, 1)
  } finally { env.AI = real }
  await ana.post('/ia', { ligar: '1' }); await env.DB.prepare('UPDATE ai_usage SET names = 490').run()
  assert.match((await ana.post('/ia/sugerir')).texto, /10 lançamentos.*limite de hoje acabou/s)
})
