import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as k from '../src/cartoes.ts'
import * as d from '../src/dados.ts'
import app from '../src/index.ts'
import * as m from '../src/importacao.ts'
import { combina, limparNome } from '../src/domain/categorize.ts'
import { categoria, dizer, env, novaConta, ORIGEM, pessoa } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
type Item = [data: string, valor: number, desc: string, id?: string]
const ofx = (itens: Item[], total?: number, fecha = '2027-02-03', cartao = true) => {
  const c = cartao ? 'CREDITCARD' : 'BANK'
  return `OFXHEADER:100\n\n<OFX><${c}MSGSRSV1><BANKTRANLIST>${itens.map(([dt, v, x, id], i) => `<STMTTRN><TRNTYPE>${v < 0 ? 'DEBIT' : 'CREDIT'}</TRNTYPE><DTPOSTED>${dt.replaceAll('-', '')}</DTPOSTED><TRNAMT>${v.toFixed(2)}</TRNAMT><FITID>${id ?? `${dt}${v}${x}${i}`}</FITID><MEMO>${x}</MEMO></STMTTRN>`).join('')}</BANKTRANLIST>${total === undefined ? '' : `<LEDGERBAL><BALAMT>${(cartao ? -total : total).toFixed(2)}</BALAMT><DTASOF>${fecha.replaceAll('-', '')}</DTASOF></LEDGERBAL>`}</${c}MSGSRSV1></OFX>`
}
async function mandar(p: P, onde: string, x: string) {
  const f = new FormData(); f.set('arquivo', new File([x], 'a'))
  const r = await app.request(`${ORIGEM}${onde}/importar`, { method: 'POST', body: f, headers: { cookie: p.cookie(), origin: ORIGEM } }, env), id = +(/importacoes\/(\d+)/.exec(r.headers.get('location') ?? '')?.[1] ?? 0)
  assert.ok(id, await r.text())
  return id
}
const ver = async (id: number) => m.situacao(env, (await m.importacao(env, id))!)
const agir = (p: P, id: number, o: string, x: Record<string, string> = {}) => p.post(`/importacoes/${id}/${o}`, x)
const ok = async (r: ReturnType<typeof agir>) => { const x = await r; assert.equal(x.status, 303, /<main>[^]*/.exec(x.texto)?.[0].slice(0, 900)); return x }
const novas = async (p: P, id: number) => ok(agir(p, id, 'novas', { vistos: String((await ver(id)).novas.length) }))
const tudo = async () => (await d.listar(env, {})).sort((a, b) => a.id - b.id)
const resumo = async () => (await tudo()).map(l => [l.description, l.date, l.amount])
const fat = async (card: number, mes: string) => (await k.fatura(env, card, mes))!.f
const lancar = async (p: P, conta: number | string, data: string, valor: string, descricao: string, x: Record<string, string> = {}) => { const r = await p.post('/lancamentos', { client_id: crypto.randomUUID(), tipo: 'gasto', conta: String(conta), pessoa: String(p.id), data, valor, descricao, ...x }); assert.equal(r.status, 303, r.texto); return +/\d+/.exec(r.para!)![0] }
/** Cartão fecha no dia 3 e vence no dia 10. Hoje é 28/01, com a fatura de fevereiro ainda aberta. */
async function preparar(dia = '2027-01-28') {
  await dizer('2026-12-01')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), bb = await novaConta(ana, 'BB', '1000'), nu = await novaConta(ana, 'Nu', '5000')
  const card = +/\d+/.exec((await ana.post('/cartoes', { nome: 'Visa', fechamento: '3', vencimento: '10', conta: String(bb) })).para!)![0]
  await dizer(dia)
  return { ana, bruno, bb, nu, card, f: `/faturas/${card}/2027-02` }
}
/** Envia com a fatura aberta, lança tudo e conclui; depois a fatura fecha. */
async function aberta(p: P, f: string, itens: Item[]) {
  const id = await mandar(p, f, ofx(itens)); await novas(p, id); await ok(agir(p, id, 'concluir', { acao: 'sem' })); await dizer('2027-02-04')
  return id
}
const A: Item = ['2027-01-24', -10, 'Nuvem Azul', 'a'], B: Item = ['2027-01-20', -50, 'Mercado Lua', 'b']

test('CV-17: a compra que o banco mudou é atualizada, e não lançada de novo', async () => {
  for (const [n, nova] of [[1, ['2027-01-24', -10, 'Nuvem Azul', 'x']], [2, ['2027-01-25', -10, 'Nuvem Azul', 'a']], [3, ['2027-01-25', -10.01, 'Nuvem Azul', 'a']]] as [number, Item][]) {
    const { ana, card } = await preparar(), f = `/faturas/${card}/2027-02`
    await aberta(ana, f, [A, B])
    await ana.post(`/lancamentos/${(await tudo())[1].id}/categoria`, { categoria: await categoria('Casa') })
    const id = await mandar(ana, f, ofx([nova, B], 50 - nova[1])), x = await ver(id), l = (await resumo()).find(y => y[0] === 'Nuvem Azul')
    assert.deepEqual([(await tudo()).length, x.pendentes.length, x.soApp.length, l], [2, 0, 0, ['Nuvem Azul', nova[0], Math.round(-nova[1] * 100)]], `caso ${n}`)
    assert.match((await ana.get(`/importacoes/${id}`)).texto, n === 1 ? /O banco mudou.*Só o número/s : /O banco mudou.*Antes: 24\/01, R\$\s10,00/s)
    await ok(agir(ana, id, 'desfazer'))
    assert.deepEqual((await resumo()).find(y => y[0] === 'Nuvem Azul'), ['Nuvem Azul', '2027-01-24', 1000])
    await env.DB.batch(['DELETE FROM import_lines', 'DELETE FROM imports', 'DELETE FROM transactions', 'DELETE FROM invoices', 'DELETE FROM cards', 'DELETE FROM accounts', 'DELETE FROM sessions'].map(q => env.DB.prepare(q)))
    await env.DB.prepare("UPDATE users SET login = login || id || 'x'").run()
  }
})
test('CV-17: diferença maior pergunta; ao aceitar, fica um lançamento só, com os dados do banco', async () => {
  const { ana, f } = await preparar()
  await aberta(ana, f, [A, B])
  const id = await mandar(ana, f, ofx([['2027-01-25', -10.4, 'Nuvem Azul', 'a'], B], 60.4)), x = await ver(id), [l] = x.decidir
  assert.deepEqual([x.novas.length, x.decidir.length, (await tudo()).length], [0, 1, 2])
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /O banco mudou esta compra\?.*É a mesma: atualizar <strong>Nuvem Azul<\/strong><small>24\/01, R\$\s10,00/s)
  await ok(agir(ana, id, `linhas/${l.id}`, { acao: 'ligar', alvo: x.candidatos.get(l.id)![0].chave }))
  assert.deepEqual((await resumo())[0].concat((await resumo())[1]).filter(y => y === 1040 || y === '2027-01-25').length, 2)
  assert.equal((await ver(id)).diferenca, 0)
  await ok(agir(ana, id, 'concluir', { acao: 'concluir' }))
})
test('CV-18: a antiga também veio no arquivo novo: são duas compras', async () => {
  const { ana, f } = await preparar()
  await aberta(ana, f, [A])
  const x = await ver(await mandar(ana, f, ofx([A, ['2027-01-25', -10, 'Nuvem Azul', 'n']], 20)))
  assert.deepEqual([x.novas.length, x.decidir.length, x.soApp.length], [1, 0, 0])
})
test('"São duas compras" separa, devolve a antiga e não junta de novo', async () => {
  const { ana, f } = await preparar()
  await aberta(ana, f, [A, B])
  const id = await mandar(ana, f, ofx([['2027-01-25', -10.01, 'Nuvem Azul', 'a'], B], 60.01)), l = (await ver(id)).todas[0]
  await ok(agir(ana, id, `linhas/${l.id}`, { acao: 'separar' }))
  const x = await ver(id)
  assert.deepEqual([x.novas.length, x.mudadas.length, x.soApp.map(t => [t.description, t.date, t.amount])], [1, 0, [['Nuvem Azul', '2027-01-24', 1000]]])
  assert.equal((await agir(ana, id, `linhas/${l.id}`, { acao: 'separar' })).status, 409)
  await novas(ana, id)
  assert.equal((await tudo()).length, 3)
})
test('CV-19: o que veio antes e sumiu do arquivo aparece; no extrato, só dentro do período dele', async () => {
  const { ana, f, bb } = await preparar()
  await aberta(ana, f, [A, B])
  const id = await mandar(ana, f, ofx([B], 50))
  assert.deepEqual((await ver(id)).soApp.map(t => t.description), ['Nuvem Azul'])
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /Veio em um arquivo anterior e não está neste/)
  const c = `/contas/${bb}`, extrato = (l: Item[]) => mandar(ana, c, ofx(l, undefined, undefined, false))
  const a = await extrato([['2027-01-10', -20, 'Uber Trip', 'u'], ['2027-01-12', -7, 'Padaria Sol', 'p']])
  await novas(ana, a); await ok(agir(ana, a, 'concluir', { acao: 'sem' }))
  // O período seguinte não traz as linhas antigas, e uma compra igual dias depois é outra compra.
  const b = await ver(await extrato([['2027-01-13', -20, 'Uber Trip', 'v'], ['2027-01-20', -1, 'Outra', 'w']]))
  assert.deepEqual([b.novas.length, b.soApp.length, b.mudadas.length], [2, 0, 0])
})
test('Desfazer o reenvio de um extrato mantém a marca "No banco" da compra que o banco mudou', async () => {
  const { ana, bb } = await preparar(), c = `/contas/${bb}`, extrato = (l: Item[]) => mandar(ana, c, ofx(l, undefined, undefined, false)), marcas = async () => (await tudo()).map(l => [l.amount, l.checked])
  const a = await extrato([['2027-01-10', -20, 'Uber Trip', 'u'], ['2027-01-09', -7, 'Padaria Sol', 'p']])
  await novas(ana, a); await ok(agir(ana, a, 'concluir', { acao: 'sem' }))
  const b = await extrato([['2027-01-11', -20.1, 'Uber Trip', 'u'], ['2027-01-09', -7, 'Padaria Sol', 'p']])
  assert.deepEqual((await tudo()).map(l => l.amount), [700, 2010])
  await ok(agir(ana, b, 'concluir', { acao: 'sem' }))
  assert.deepEqual(await marcas(), [[700, 1], [2010, 1]])
  await ok(agir(ana, b, 'desfazer'))
  assert.deepEqual(await marcas(), [[700, 1], [2000, 1]])
})
test('CV-20 e CV-21: a diferença é explicada, o ajuste não é o botão principal e o centavo é do banco', async () => {
  const { ana, f, card, bb } = await preparar()
  await aberta(ana, f, [A, B])
  // Conta: a compra lançada à mão com outro valor foi mantida, e sobra.
  const e = await mandar(ana, `/contas/${bb}`, ofx([['2027-01-10', -20, 'Padaria Sol']], 980, '2027-01-28', false))
  await novas(ana, e)
  await lancar(ana, bb, '2027-01-10', '20,50', 'Padaria Sol')
  await ok(agir(ana, e, `so-app/${(await ver(e)).soApp[0].id}`, { acao: 'manter' }))
  const x = await ver(e), c = (await ana.get(`/importacoes/${e}`)).texto
  assert.deepEqual([x.diferenca, x.aMais.length, !!x.aMais[0].gemeo], [2050, 1, true])
  assert.match(c, /parece repetido: há também.*Concluir sem conferir o saldo.*Não achei o motivo.*Criar ajuste/s)
  assert.doesNotMatch(c, /class="botao" >Criar ajuste/)
  // Fatura: as linhas somam 2 centavos a menos que o total do próprio arquivo.
  const id = await mandar(ana, f, ofx([A, B], 60.02))
  assert.deepEqual([(await ver(id)).m.rounding, (await ver(id)).falta], [2, 0])
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /São centavos do próprio banco/)
  await ok(agir(ana, id, 'concluir', { acao: 'ajustar', visto: '2' }))
  assert.ok((await fat(card, '2027-02')).checked_at)
})
test('A diferença aponta o que veio no arquivo e foi excluído do app ou está em outra fatura', async () => {
  const { ana, f } = await preparar()
  await aberta(ana, f, [A, B])
  const [a, b] = (await tudo()).map(l => l.id)
  await ana.post(`/lancamentos/${a}/excluir`)
  await k.mover(env, { user_id: ana.id } as never, (await d.lancamento(env, b))!, 1, '2027-02')
  const id = await mandar(ana, f, ofx([A, B], 60)), t = (await ana.get(`/importacoes/${id}`)).texto
  assert.match(t, /está no arquivo, mas foi excluído do app/)
  assert.match(t, /está no arquivo, mas está na fatura de março/)
})
test('CV-22: compra da véspera do fechamento sugere a próxima fatura', async () => {
  const { ana, f, card } = await preparar()
  await aberta(ana, f, [A])
  await lancar(ana, `k${card}`, '2027-02-02', '30', 'Loja Tarde')
  const id = await mandar(ana, f, ofx([A], 10))
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /Feita perto do fechamento.*value="proxima" data-efeito="-3000" checked/s)
  await ok(agir(ana, id, `so-app/${(await ver(id)).soApp[0].id}`, { acao: 'proxima' }))
  await ok(agir(ana, id, 'concluir', { acao: 'concluir' }))
})

// ---------- parte 2: reconhecer e responder tudo de uma vez ----------
const cand = (chave: string, data: string, valor: number, nome: string): m.Candidato => ({ chave, data, valor, nome, key: limparNome(nome), previsto: false, k: null, n: null })
const lin = (id: number, date: string, amount: number, nome: string) => ({ id, date, amount, installment: null, installments: null, name_key: limparNome(nome) })
const casou = (r: ReturnType<typeof m.casar>) => r.pares.map(p => `${p.l.id}${p.c.chave}${p.certo ? '' : '?'}`).sort()
test('CV-01 a CV-04: o nome desempata; sem ele, é só provável; compras iguais seguem a data', () => {
  assert.deepEqual(casou(m.casar([lin(1, '2026-12-10', -5000, 'UBER TRIP'), lin(2, '2026-12-11', -5000, 'PADARIA SOL')], [cand('u', '2026-12-09', -5000, 'Uber'), cand('p', '2026-12-10', -5000, 'Padaria Sol')])), ['1u', '2p'])
  assert.deepEqual(casou(m.casar([lin(1, '2026-12-10', -5000, 'FARMACIA LUA')], [cand('g', '2026-12-07', -5000, 'Posto Azul')])), ['1g?'])
  const cafe = [cand('a', '2026-12-09', -800, 'Café'), cand('b', '2026-12-12', -800, 'Café')]
  assert.deepEqual(casou(m.casar([lin(1, '2026-12-10', -800, 'CAFE'), lin(2, '2026-12-13', -800, 'CAFE')], cafe)), ['1a', '2b'])
  const tres = m.casar([lin(1, '2026-12-10', -800, 'CAFE'), lin(2, '2026-12-11', -800, 'CAFE'), lin(3, '2026-12-13', -800, 'CAFE')], cafe)
  assert.deepEqual([casou(tres), tres.candidatos.size], [[], 3])
  // Sobrenome ou uma palavra em duas não basta para ligar sozinho.
  assert.deepEqual([combina('pix enviado ana souza', 'pix enviado bruno souza'), combina('padaria sol', 'padaria lua'), combina('padaria', 'padaria sol'), combina('pix enviado', 'pix enviado')], [false, false, true, false])
})
const salvar = async (p: P, id: number, x: Record<string, string> = {}) => agir(p, id, 'salvar', { versao: String((await m.importacao(env, id))!.version), ...x })
const linhaDe = async (id: number, t: string) => (await ver(id)).pendentes.find(l => l.description.includes(t))!
const opcao = async (id: number, l: number, tipo?: string) => (await ver(id)).candidatos.get(l)!.find(c => c.tipo === tipo)!
test('CV-02: o provável vem marcado, mas só liga ao salvar', async () => {
  const { ana, f, card } = await preparar(); await lancar(ana, `k${card}`, '2027-01-20', '50', 'Posto Azul')
  const id = await mandar(ana, f, ofx([['2027-01-22', -50, 'FARMACIA LUA']])), l = await linhaDe(id, 'LUA')
  assert.match((await ana.get(`/importacoes/${id}`)).texto, new RegExp(`name="l${l.id}" value="=t\\d+" data-efeito="0" checked`))
  assert.equal((await ver(id)).todas[0].decision, 'pendente')
  assert.equal((await salvar(ana, id, { [`l${l.id}`]: '=t999' })).status, 409) // só o que o servidor ofereceu
  await ok(salvar(ana, id, { [`l${l.id}`]: `=${(await ver(id)).pares[0].c.chave}` }))
  assert.equal((await tudo()).length, 1)
})
test('CV-05, CV-06 e CV-14: à vista no app e parcelada no banco; desfazer volta a ser à vista', async () => {
  for (const [valor, antes] of [['305', 30500], ['152,50', 15250]] as const) {
    const { ana, f, card } = await preparar(); await lancar(ana, `k${card}`, '2027-01-20', valor, 'Loja Azul', { categoria_gasto: await categoria('Casa') })
    const id = await mandar(ana, f, ofx([['2027-01-20', -152.5, 'LOJA AZUL - Parcela 1/2', 'p']])), l = await linhaDe(id, 'AZUL'), c = await opcao(id, l.id, 'avista')
    assert.match((await ana.get(`/importacoes/${id}`)).texto, /É a mesma: passar para 2x de R\$\s152,50/)
    await ok(salvar(ana, id, { [`l${l.id}`]: `=${c.chave}` }))
    assert.deepEqual((await tudo()).map(x => [x.amount, x.installment, x.fatura, x.categoria]), [[15250, 1, '2027-02', 'Casa'], [15250, 2, '2027-03', 'Casa']])
    await ok(agir(ana, id, 'desfazer'))
    assert.deepEqual((await tudo()).map(x => [x.amount, x.purchase_id, x.fatura]), [[antes, null, '2027-02']])
    assert.deepEqual((await env.DB.prepare('PRAGMA foreign_key_check').all()).results, [])
    await env.DB.batch(['DELETE FROM import_lines', 'DELETE FROM imports', 'DELETE FROM transactions', 'DELETE FROM invoices', 'DELETE FROM cards', 'DELETE FROM accounts', 'DELETE FROM sessions'].map(q => env.DB.prepare(q)))
    await env.DB.prepare("UPDATE users SET login = login || id || 'x'").run()
  }
})
test('CV-07: parcelada no app, sem número no banco: oferece a parcela', async () => {
  const { ana, f, card } = await preparar(); await lancar(ana, `k${card}`, '2027-01-20', '305', 'Loja Azul', { parcelas: '2' })
  const id = await mandar(ana, f, ofx([['2027-01-20', -152.5, 'LOJA AZUL']])), l = await linhaDe(id, 'AZUL')
  await ok(salvar(ana, id, { [`l${l.id}`]: `=${(await opcao(id, l.id)).chave}` }))
  assert.equal((await tudo()).length, 2)
})
test('CV-08 e CV-14: lançada em outro lugar; oferece trazer, e desfazer devolve', async () => {
  const { ana, f, card, bb } = await preparar(), t = await lancar(ana, bb, '2027-01-20', '45,90', 'Padaria Sol'), arq = ofx([['2027-01-21', -45.9, 'PADARIA SOL']])
  let id = await mandar(ana, f, arq), l = await linhaDe(id, 'SOL')
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /Está em BB\. É a mesma: trazer para cá/)
  await ok(salvar(ana, id, { [`l${l.id}`]: `=l${t}` }))
  assert.deepEqual((await tudo()).map(x => [x.id, x.account_id, x.card_id, x.fatura]), [[t, null, card, '2027-02']])
  assert.equal((await d.conta(env, bb))!.balance, 100000)
  await ok(agir(ana, id, 'desfazer'))
  assert.deepEqual((await tudo()).map(x => [x.id, x.account_id, x.fatura]), [[t, bb, null]])
  // Já vista no banco de lá: não é oferecida.
  await env.DB.prepare('UPDATE transactions SET checked = 1 WHERE id = ?').bind(t).run()
  id = await mandar(ana, f, arq)
  assert.deepEqual([(await ver(id)).novas.length, (await ver(id)).candidatos.size], [1, 0])
  await ok(agir(ana, id, 'desfazer'))
  // Do cartão para a conta.
  const k2 = await lancar(ana, `k${card}`, '2027-01-20', '33', 'Mercado Lua'), e = await mandar(ana, `/contas/${bb}`, ofx([['2027-01-20', -33, 'MERCADO LUA']], undefined, undefined, false)); l = await linhaDe(e, 'LUA')
  await ok(salvar(ana, e, { [`l${l.id}`]: `=l${k2}` }))
  assert.deepEqual((await tudo()).filter(x => x.id === k2).map(x => [x.account_id, x.fatura]), [[bb, null]])
})
test('CV-09 e CV-14: Apple Pay em espera é lançado uma vez; desfazer devolve à espera', async () => {
  const { ana, f } = await preparar(), espera = async () => (await env.DB.prepare('SELECT count(*) n FROM wallet_inbox WHERE resolved_at IS NULL').first<{ n: number }>())!.n
  await env.DB.prepare("INSERT INTO wallet_inbox (client_id, user_id, amount_text, merchant, wallet_name, date, reason, created_at) VALUES ('w', ?, 'R$ 45,90', 'Padaria', 'Visa', '2027-01-20', 'Cartão novo', 1)").bind(ana.id).run()
  const id = await mandar(ana, f, ofx([['2027-01-21', -45.9, 'PAD SOL LTDA']])), l = await linhaDe(id, 'SOL')
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /É a compra do Apple Pay que está esperando/)
  await ok(salvar(ana, id, { [`l${l.id}`]: `=${(await opcao(id, l.id, 'apple')).chave}` }))
  assert.deepEqual([(await resumo()), await espera()], [[['Padaria', '2027-01-21', 4590]], 0])
  await ok(agir(ana, id, 'desfazer'))
  assert.deepEqual([(await tudo()).length, await espera()], [0, 1])
})
test('CV-10 e CV-11: reconhecido sozinho, inclusive o que estava a pagar; "Não é o mesmo" separa de vez', async () => {
  const { ana, bb } = await preparar('2027-01-02'), c = `/contas/${bb}`
  await ana.post('/recorrencias', { tipo: 'gasto', valor: '180', descricao: 'Energia Boa', conta: String(bb), pessoa: String(ana.id), categoria_gasto: await categoria('Contas da casa'), regra: 'dia_mes', n: '15', acao: 'salvar', client_id: crypto.randomUUID() })
  await dizer('2027-01-20'); await lancar(ana, bb, '2027-01-10', '50', 'Padaria Sol')
  const id = await mandar(ana, c, ofx([['2027-01-16', -180, 'ENERGIA BOA SA'], ['2027-01-10', -50, 'PADARIA SOL']], undefined, undefined, false))
  assert.deepEqual([(await ver(id)).pendentes.length, (await tudo()).map(l => [l.description, l.date, l.status, l.categoria])], [0, [['Padaria Sol', '2027-01-10', 'confirmado', null], ['Energia Boa', '2027-01-16', 'confirmado', 'Contas da casa']]])
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /Reconhecidas agora \(2\)/)
  for (const l of (await ver(id)).todas) await ok(agir(ana, id, `linhas/${l.id}`, { acao: 'separar' }))
  for (let i = 0; i < 2; i++) { const x = await ver(id); assert.deepEqual([x.novas.length, x.pares.length, x.candidatos.size, x.soApp.map(t => t.description)], [2, 0, 0, ['Padaria Sol']]) }
  assert.equal((await d.pendencias(env, '2027-01-20')).aConfirmar.length, 1) // a conta de luz volta a esperar
  await novas(ana, id)
  assert.equal((await tudo()).length, 3)
})
test('CV-12: lança as marcadas, com a categoria escolhida; a desmarcada continua pendente', async () => {
  const { ana, f, card } = await preparar(), casa = await categoria('Casa'), lazer = await categoria('Lazer')
  await lancar(ana, `k${card}`, '2026-12-05', '1', 'Loja aaa', { categoria_gasto: casa })
  const id = await mandar(ana, f, ofx(['aaa', 'bbb', 'ccc', 'ddd', 'eee'].map((x, i): Item => [`2027-01-1${i}`, -10 - i, `Loja ${x}`]))), t = (await ana.get(`/importacoes/${id}`)).texto, ls = (await ver(id)).novas
  assert.match(t, new RegExp(`name="c${ls[0].id}"[^]*?<option value="${casa}" selected`))
  assert.equal((await salvar(ana, id, { [`l${ls[0].id}`]: 'novo', [`c${ls[0].id}`]: await categoria('Salário') })).status, 422)
  assert.equal((await tudo()).filter(l => l.fatura === '2027-02').length, 0)
  await ok(salvar(ana, id, Object.fromEntries(ls.slice(0, 4).flatMap((l, i) => [[`l${l.id}`, 'novo'], [`c${l.id}`, [casa, lazer, '', ''][i]]]))))
  assert.deepEqual((await tudo()).filter(l => l.fatura === '2027-02').map(l => [l.categoria, l.category_source]), [['Casa', 'historico'], ['Lazer', 'manual'], [null, null], [null, null]])
  assert.deepEqual((await ver(id)).pendentes.map(l => l.description), ['Loja eee'])
})
test('CV-13: arquivo com problema não reconhece nem lança em lote', async () => {
  const { ana, f, card } = await preparar(); await lancar(ana, `k${card}`, '2027-01-20', '50', 'Mercado Lua')
  const id = await mandar(ana, f, ofx([B, A]))
  await env.DB.batch([env.DB.prepare("UPDATE imports SET problem = 'Não fechou.' WHERE id = ?").bind(id), env.DB.prepare("UPDATE import_lines SET decision = 'pendente', transaction_id = NULL, before = NULL, tx_version = NULL")])
  await m.reconhecer(env, { user_id: ana.id } as never, id)
  const x = await ver(id)
  assert.equal(x.pendentes.length, 2)
  assert.equal((await salvar(ana, id, Object.fromEntries(x.pendentes.map(l => [`l${l.id}`, 'novo'])))).status, 422)
  assert.equal((await tudo()).length, 1)
})
test('CV-15 e CV-16: vale a primeira pessoa; o mesmo arquivo de novo não traz nada', async () => {
  const { ana, bruno, f } = await preparar(), arq = ofx([A, B]), id = await mandar(ana, f, arq), x = await ver(id), corpo = { versao: String(x.m.version), ...Object.fromEntries(x.novas.map(l => [`l${l.id}`, 'novo'])) }
  await ok(agir(ana, id, 'salvar', corpo))
  assert.equal((await agir(bruno, id, 'salvar', corpo)).status, 409)
  assert.equal((await tudo()).length, 2)
  const b = await mandar(ana, f, arq)
  assert.match((await ana.get(`/importacoes/${b}`)).texto, /2 linhas já estão certas.*Tudo já está no app/s)
})
test('CV-23: compra mudada, IOF novo e compra da véspera: concluída com um toque', async () => {
  const { ana, f, card } = await preparar()
  await aberta(ana, f, [A, B]); await lancar(ana, `k${card}`, '2027-02-02', '30', 'Loja Tarde')
  const id = await mandar(ana, f, ofx([['2027-01-25', -10.01, 'Nuvem Azul', 'a'], ['2027-01-25', -0.35, 'IOF de "Nuvem Azul"', 'a'], B], 60.38)), t = (await ana.get(`/importacoes/${id}`)).texto
  assert.match(t, /data-diferenca>Confere<.*Salvar e concluir/s)
  assert.match(t, new RegExp(`value="${await categoria('Impostos e tarifas')}" selected`))
  // Exatamente o que a tela traz marcado.
  const corpo = Object.fromEntries([...t.matchAll(/<input type="(?:radio|checkbox)" form="salvar" name="(\w+)" value="([^"]*)" data-efeito="-?\d+" checked/g)].map(x => [x[1], x[2]]))
  assert.equal(Object.keys(corpo).length, 2)
  assert.equal((await ok(salvar(ana, id, corpo))).para, `/importacoes/${id}?feito=importada`)
  const v = await fat(card, '2027-02')
  assert.deepEqual([!!v.checked_at, v.total, (await tudo()).filter(l => l.kind === 'gasto').length], [true, 6038, 4])
})
test('Conferir com o banco: mostra contas e cartões, e continua a que está pela metade', async () => {
  const { ana, f, bb } = await preparar(), id = await mandar(ana, f, ofx([A])), t = (await ana.get('/conferir')).texto
  assert.match(t, new RegExp(`Visa.*Nunca conferido.*/importacoes/${id}">Continuar.*/contas/${bb}/importar`, 's'))
  assert.match((await ana.get('/menu')).texto, /href="\/conferir"/)
})

// ---------- encontrados na revisão ----------
test('Outro formato com a mesma compra e outra parecida no dia seguinte: a antiga serve a uma linha só', async () => {
  const { ana, bb } = await preparar(), c = `/contas/${bb}`, f = new FormData(); f.set('colado', '10/01 PADARIA SOL 10,00 D\n12/01 OUTRA LOJA 5,00 D')
  const r = await app.request(`${ORIGEM}${c}/importar`, { method: 'POST', body: f, headers: { cookie: ana.cookie(), origin: ORIGEM } }, env), a = +/(\d+)/.exec(r.headers.get('location')!)![1]
  await novas(ana, a); await ok(agir(ana, a, 'concluir', { acao: 'sem' }))
  const x = await ver(await mandar(ana, c, ofx([['2027-01-10', -10, 'PADARIA SOL'], ['2027-01-11', -10, 'PADARIA SOL'], ['2027-01-12', -5, 'OUTRA LOJA']], undefined, undefined, false)))
  assert.deepEqual([x.todas.filter(l => l.decision === 'ligada').map(l => l.date), x.novas.map(l => l.date)], [['2027-01-10', '2027-01-12'], ['2027-01-11']])
})
test('Compra com o nome trocado por alguém: se o banco a muda, pergunta em vez de lançar', async () => {
  const { ana, f } = await preparar(); await aberta(ana, f, [A, B])
  await env.DB.prepare("UPDATE transactions SET description = 'Domínio do site', name_key = 'dominio site', version = version + 1 WHERE amount = 1000").run()
  const id = await mandar(ana, f, ofx([['2027-01-25', -10.01, 'Nuvem Azul', 'x'], B], 60.01)), x = await ver(id)
  assert.deepEqual([x.novas.length, x.decidir.length, x.mudadas.length], [0, 1, 0])
  await ok(salvar(ana, id, { [`l${x.decidir[0].id}`]: `=${x.candidatos.get(x.decidir[0].id)![0].chave}` }))
  assert.deepEqual((await resumo()).find(l => l[0] === 'Domínio do site'), ['Domínio do site', '2027-01-25', 1001])
})
test('"Não é: lançar como nova" usa a categoria do histórico', async () => {
  const { ana, f, card } = await preparar(), casa = await categoria('Casa')
  await lancar(ana, `k${card}`, '2026-12-05', '1', 'Mercado Lua', { categoria_gasto: casa }); await lancar(ana, `k${card}`, '2027-01-20', '50', 'Posto Azul')
  const id = await mandar(ana, f, ofx([['2027-01-21', -50, 'MERCADO LUA']])), l = await linhaDe(id, 'LUA')
  await ok(salvar(ana, id, { [`l${l.id}`]: 'novo' }))
  assert.equal((await tudo()).at(-1)!.categoria, 'Casa')
})
test('Parcela perto do fechamento não vem com "Próxima fatura" marcada; fatura paga não oferece parcelar', async () => {
  const { ana, f, card, bb } = await preparar(); await lancar(ana, `k${card}`, '2027-01-02', '300', 'Loja Azul', { parcelas: '3' }); await dizer('2027-02-04')
  const id = await mandar(ana, f, ofx([B])), t = (await ana.get(`/importacoes/${id}`)).texto
  assert.equal((await ver(id)).soApp[0].installment, 2)
  assert.doesNotMatch(t, /value="proxima" data-efeito="-?\d+" checked/)
  await ok(agir(ana, id, 'desfazer'))
  await lancar(ana, `k${card}`, '2027-01-20', '305', 'Movel Bom')
  await env.DB.prepare("INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, created_by, created_at, invoice_id) SELECT 'pg', 'pagamento', 'confirmado', '2027-02-04', 40500, ?, ?, 'Fatura', '', ?2, 1, id FROM invoices WHERE month = '2027-02'").bind(bb, ana.id).run()
  const b = await mandar(ana, f, ofx([['2027-01-20', -152.5, 'MOVEL BOM - Parcela 1/2', 'p']]))
  assert.equal([...(await ver(b)).candidatos.values()].flat().filter(c => c.tipo === 'avista').length, 0)
})
test('"São duas compras" depois de corrigir a categoria: separa e mantém a correção', async () => {
  const { ana, f } = await preparar(); await aberta(ana, f, [A, B])
  const id = await mandar(ana, f, ofx([['2027-01-25', -10.01, 'Nuvem Azul', 'a'], B], 60.01)), l = (await ver(id)).todas[0]
  await ana.post(`/lancamentos/${l.transaction_id}/categoria`, { categoria: await categoria('Lazer') })
  await ok(agir(ana, id, `linhas/${l.id}`, { acao: 'separar' }))
  assert.deepEqual([(await d.lancamento(env, l.transaction_id!))!.categoria, (await ver(id)).novas.length], ['Lazer', 1])
})
