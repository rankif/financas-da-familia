import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as k from '../src/cartoes.ts'
import * as d from '../src/dados.ts'
import app from '../src/index.ts'
import * as m from '../src/importacao.ts'
import { categoria, dizer, env, ia, novaConta, ORIGEM, pessoa } from './apoio.ts'
import { extratoFalso, faturaFalsa } from './pdf-falso.ts'

type P = Awaited<ReturnType<typeof pessoa>>
type Item = [data: string, valor: number, desc: string, id?: string]
const ofx = (itens: Item[], o: { cartao?: boolean; total?: string; fecha?: string } = {}) => {
  const c = o.cartao ? 'CREDITCARD' : 'BANK'
  return `OFXHEADER:100\n\n<OFX><${c}MSGSRSV1><BANKTRANLIST>${itens.map(([dt, v, x, id], i) => `<STMTTRN><TRNTYPE>${v < 0 ? 'DEBIT' : 'CREDIT'}</TRNTYPE><DTPOSTED>${dt.replaceAll('-', '')}</DTPOSTED><TRNAMT>${v.toFixed(2)}</TRNAMT><FITID>${id ?? `${dt}${v}${x}${i}`}</FITID><MEMO>${x}</MEMO></STMTTRN>`).join('')}</BANKTRANLIST>${o.total ? `<LEDGERBAL><BALAMT>${o.total}</BALAMT><DTASOF>${(o.fecha ?? '2027-01-31').replaceAll('-', '')}</DTASOF></LEDGERBAL>` : ''}</${c}MSGSRSV1></OFX>`
}
/** Envia um arquivo ou texto; devolve o número da importação ou a página de recusa. */
async function mandar(p: P, onde: string, x: Uint8Array | string | Record<string, string>, comecar = false) {
  const f = new FormData()
  if (typeof x === 'string' || x instanceof Uint8Array) f.set('arquivo', new File([x as string], 'a')); else for (const [n, v] of Object.entries(x)) f.set(n, v)
  if (comecar) f.set('comecar', '1')
  const r = await app.request(`${ORIGEM}${onde}/importar`, { method: 'POST', body: f, headers: { cookie: p.cookie(), origin: ORIGEM } }, env), para = r.headers.get('location')
  return { status: r.status, texto: await r.text(), id: +(/importacoes\/(\d+)/.exec(para ?? '')?.[1] ?? 0) }
}
const ver = async (id: number) => m.situacao(env, (await m.importacao(env, id))!)
const agir = (p: P, id: number, o: string, x: Record<string, string> = {}) => p.post(`/importacoes/${id}/${o}`, x)
const ok = async (r: ReturnType<typeof agir>) => { const x = await r; assert.equal(x.status, 303, /<main>[^]*/.exec(x.texto)?.[0].slice(0, 900)); return x }
const novas = async (p: P, id: number) => ok(agir(p, id, 'novas', { vistos: String((await ver(id)).novas.length) }))
const pares = async (p: P, id: number) => ok(agir(p, id, 'pares', { vistos: String((await ver(id)).pares.length) }))
const linhaDe = async (id: number, t: string) => (await ver(id)).pendentes.find(l => l.description.includes(t))!
const decidir = async (p: P, id: number, t: string, x: Record<string, string>) => agir(p, id, `linhas/${(await linhaDe(id, t)).id}`, x)
const todos = async () => (await d.listar(env, {})).sort((a, b) => a.id - b.id)
/** Quantas linhas foram reconhecidas sozinhas no envio. */
const auto = async (id: number) => (await ver(id)).todas.filter(l => l.decision === 'ligada').length
const saldo = async (id: number) => (await d.conta(env, id))!.balance
const fat = async (card: number, mes: string) => (await k.fatura(env, card, mes))!.f
const lancar = async (p: P, conta: number | string, data: string, valor: string, descricao: string, x: Record<string, string> = {}) => { const r = await p.post('/lancamentos', { client_id: crypto.randomUUID(), tipo: 'gasto', conta: String(conta), pessoa: String(p.id), data, valor, descricao, ...x }); assert.equal(r.status, 303, r.texto); return +/\d+/.exec(r.para!)![0] }
/** Contas criadas em 01/12/2026; cartão fecha no dia 3 e vence no dia 10. */
async function preparar(dia = '2027-01-20') {
  await dizer('2026-12-01')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), bb = await novaConta(ana, 'BB', '1000'), nu = await novaConta(ana, 'Nu', '5000')
  const card = +/\d+/.exec((await ana.post('/cartoes', { nome: 'Visa', fechamento: '3', vencimento: '10', conta: String(bb) })).para!)![0]
  await dizer(dia)
  return { ana, bruno, bb, nu, card, conta: `/contas/${bb}`, fatura: (mes: string) => `/faturas/${card}/${mes}` }
}

test('LE-05: as colunas do CSV são perguntadas só na primeira vez', async () => {
  const { ana, conta } = await preparar(), csv = (l: string) => `Data;Historico;Valor\n${l}`
  const r = await mandar(ana, conta, csv('13/01/2027;Loja <b>A</b>;-10,00'))
  assert.match(r.texto, /Colunas do arquivo.*Loja &lt;b&gt;A/s)
  const escolha = { texto: csv('13/01/2027;Loja A;-10,00'), separador: ';', c_data: '0', c_valor: '2', c_descricao: '1', c_id: '-1', ordem: 'dma', inverter: '0' }
  assert.match((await mandar(ana, conta, { ...escolha, c_valor: '1' })).texto, /coluna escolhida para o valor/)
  assert.match((await mandar(ana, conta, { ...escolha, ordem: '' })).texto, /Escolha a ordem da data/)
  const { id } = await mandar(ana, conta, escolha)
  await novas(ana, id); await ok(agir(ana, id, 'concluir', { acao: 'sem' }))
  const outra = await mandar(ana, conta, csv('14/01/2027;Loja B;-20,00'))
  assert.ok(outra.id, outra.texto)
  assert.equal((await ver(outra.id)).novas[0].amount, -2000)
})
test('LE-07: arquivo recusado não grava nada', async () => {
  const { ana, conta, fatura } = await preparar()
  for (const x of ['', '<OFX>', 'x'.repeat(1_100_000), 'PK\u0003\u0004\u0000']) assert.ok([422, 413].includes((await mandar(ana, conta, x)).status))
  assert.match((await mandar(ana, fatura('2027-01'), ofx([['2027-01-10', -1, 'a']]))).texto, /é de uma conta/)
  assert.equal((await m.importacoes(env)).length, 0)
})
test('RP-01 a RP-04: importar de novo ou com sobreposição não duplica', async () => {
  const { ana, bb, conta } = await preparar('2027-02-20'), cafe: Item[] = [['2027-01-10', -8, 'Cafe', 'x'], ['2027-01-10', -8, 'Cafe', 'x'], ['2027-01-10', -9, 'Bolo', 'x']]
  const usar = async (l: Item[]) => { const { id, texto } = await mandar(ana, conta, ofx(l)); assert.ok(id, texto); if ((await ver(id)).novas.length) await novas(ana, id); const n = (await ver(id)).todas.length; await ok(agir(ana, id, 'concluir', { acao: 'sem' })); return n }
  assert.equal(await usar(cafe), 3)
  assert.equal(await saldo(bb), 100000 - 2500)
  const { id } = await mandar(ana, conta, ofx(cafe))
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /2 linhas já estão certas|3 linhas já estão certas.*Tudo já está no app/s)
  await ok(agir(ana, id, 'concluir', { acao: 'sem' }))
  assert.equal(await usar([...cafe, ['2027-02-15', -30, 'Loja', 'y']]), 1)
  assert.equal((await todos()).length, 4)
})
test('MA-01, MA-02 e MA-07: par exato, dois candidatos e linha de antes da conta', async () => {
  const { ana, conta } = await preparar()
  await lancar(ana, (await d.contas(env))[0].id, '2027-01-10', '45,90', 'Mercado da esquina')
  const { id } = await mandar(ana, conta, ofx([['2027-01-12', -45.9, 'MERCADO X'], ['2026-11-30', -5, 'Antiga'], ['2027-01-13', -50, 'Outra loja']]))
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /1 linha ficou de fora, por ser de antes do início da conta/)
  assert.deepEqual([await auto(id), (await ver(id)).novas.length], [1, 1])
  await ok(agir(ana, id, 'desfazer'))
  const tarde = (await mandar(ana, conta, ofx([['2027-01-16', -45.9, 'MERCADO X']]))).id, x = await ver(tarde)
  assert.deepEqual([x.pares.length, x.decidir.length, x.candidatos.size], [0, 1, 1])
  await ok(agir(ana, tarde, 'desfazer'))
  await lancar(ana, x.m.account_id!, '2027-01-10', '50', 'Farmácia'); await lancar(ana, x.m.account_id!, '2027-01-11', '50', 'Papelaria')
  const dois = (await mandar(ana, conta, ofx([['2027-01-11', -50, 'LOJA QUALQUER']]))).id, y = await ver(dois)
  assert.deepEqual([y.pares.length, [...y.candidatos.values()][0].length], [0, 2])
  assert.match((await ana.get(`/importacoes/${dois}`)).texto, /Já está no app\?.*Papelaria.*Farmácia/s)
})
test('MA-03: conta que varia confirma o previsto com o valor do banco', async () => {
  const { ana, bb, conta } = await preparar()
  await dizer('2027-01-02')
  await ana.post('/recorrencias', { tipo: 'gasto', valor: '180', descricao: 'Conta de luz', conta: String(bb), pessoa: String(ana.id), categoria_gasto: await categoria('Contas da casa'), regra: 'dia_mes', n: '15', acao: 'salvar', client_id: crypto.randomUUID() })
  await dizer('2027-01-20')
  const { id } = await mandar(ana, conta, ofx([['2027-01-16', -192.4, 'ENERGIA SUL']])), [c] = [...(await ver(id)).candidatos.values()][0]
  await ok(decidir(ana, id, 'ENERGIA SUL', { acao: 'ligar', alvo: c.chave }))
  assert.deepEqual((await todos()).map(l => [l.amount, l.description, l.categoria, l.period, l.status]), [[19240, 'Conta de luz', 'Contas da casa', '2027-01', 'confirmado']])
  const p = await d.pendencias(env, '2027-02-28')
  assert.deepEqual([...p.aConfirmar, ...p.proximos].map(x => [x.data, x.amount]), [['2027-02-15', 18000]])
  await ok(agir(ana, id, 'desfazer')) // volta a esperar confirmação
  assert.equal((await d.pendencias(env, '2027-01-20')).aConfirmar.length, 1)
})
test('MA-04 e MA-05: criar todas de uma vez; o que só está no app trava a conclusão', async () => {
  const { ana, bb, conta } = await preparar(), mercado = await categoria('Mercado')
  await lancar(ana, bb, '2026-12-20', '1', 'Loja aaa', { categoria_gasto: mercado })
  const so = await lancar(ana, bb, '2027-01-05', '77', 'Feira')
  const { id } = await mandar(ana, conta, ofx(Array.from({ length: 40 }, (_, i): Item => [`2027-01-${String(i % 15 + 1).padStart(2, '0')}`, -80.25, i ? `Loja ${'bcdefghijk'[i % 10].repeat(3)}${'lmno'[i % 4].repeat(3)}` : 'LOJA AAA'])))
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /Novas \(40\).*Salvar respostas/s)
  assert.equal((await agir(ana, id, 'novas', { vistos: '39' })).status, 409)
  await novas(ana, id)
  assert.equal((await todos()).length, 42)
  assert.deepEqual((await todos()).filter(l => l.description === 'LOJA AAA').map(l => [l.categoria, l.category_source]), [['Mercado', 'historico']])
  assert.match((await agir(ana, id, 'concluir', { acao: 'sem' })).texto, /Falta 1 decisão/)
  await ok(agir(ana, id, `so-app/${so}`, { acao: 'manter' }))
  await ok(agir(ana, id, 'concluir', { acao: 'sem' }))
})
test('MA-06: duas pessoas na mesma linha; vale a primeira', async () => {
  const { ana, bruno, conta } = await preparar(), { id } = await mandar(ana, conta, ofx([['2027-01-10', -10, 'Loja']])), l = (await linhaDe(id, 'Loja')).id
  const r = await Promise.all([ana, bruno].map(p => agir(p, id, `linhas/${l}`, { acao: 'criar' })))
  assert.deepEqual(r.map(x => x.status).sort(), [303, 409])
  assert.equal((await todos()).length, 1)
})
test('TR-01 e EX-06: o pagamento no extrato quita a fatura, sem virar gasto', async () => {
  const { ana, nu, card, fatura } = await preparar()
  await lancar(ana, `k${card}`, '2026-12-20', '2340', 'Geladeira')
  const { id } = await mandar(ana, `/contas/${nu}`, ofx([['2027-01-11', -2340, 'GASTOS CARTAO DE CREDITO']]))
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /Parece o pagamento de uma fatura.*Visa, 01\/2027: R\$\u00a02\.340,00/s)
  await ok(decidir(ana, id, 'GASTOS', { acao: 'pagar', fatura: `k${card}|2027-01` }))
  assert.deepEqual([(await fat(card, '2027-01')).situacao, await saldo(nu)], ['paga', 266000])
  assert.equal((await d.gastosDoMes(env, '2027-01')).total, 0)
  // Na fatura seguinte, o mesmo pagamento não entra de novo.
  const f = (await mandar(ana, fatura('2027-02'), ofx([['2027-01-11', 2340, 'Pagamento recebido'], ['2027-01-12', -10, 'Loja']], { cartao: true, total: '-10.00', fecha: '2027-02-03' }))).id
  assert.deepEqual((await ver(f)).novas.map(l => l.amount), [-1000])
  await novas(ana, f)
  assert.equal((await fat(card, '2027-02')).total, 1000)
})
test('Pagamento de fatura de antes do app: quita sem aparecer como gasto, e desfaz inteiro', async () => {
  const { ana, nu, card } = await preparar(), { id } = await mandar(ana, `/contas/${nu}`, ofx([['2026-12-10', -700, 'GASTOS CARTAO DE CREDITO']]))
  await ok(decidir(ana, id, 'GASTOS', { acao: 'pagar', fatura: `antes|k${card}` }))
  assert.deepEqual([(await fat(card, '2026-12')).situacao, (await d.gastosDoMes(env, '2026-12')).total, await saldo(nu)], ['paga', 0, 430000])
  await ok(agir(ana, id, 'desfazer'))
  assert.deepEqual([(await fat(card, '2026-12')).total, await saldo(nu), (await todos()).length], [0, 500000, 0])
})
test('TR-02 e EX-04: a mesma transferência nos dois extratos é uma só', async () => {
  const { ana, bruno, bb, nu, conta } = await preparar()
  const a = (await mandar(ana, `/contas/${nu}`, ofx([['2027-01-10', -800, 'PIX ENVIADO: Ana Souza da Sil'], ['2027-01-11', -30, 'PIX ENVIADO: Bruno Souza da S']]))).id
  const t = (await ana.get(`/importacoes/${a}`)).texto
  assert.match(t, /Está no nome de Ana\. Para qual conta\?/); assert.match(t, /Foi para Bruno: é transferência entre contas de vocês, ou gasto\?/)
  await ok(decidir(ana, a, 'Ana', { acao: 'transferir', conta: String(bb) })); await ok(decidir(bruno, a, 'Bruno', { acao: 'criar' }))
  assert.deepEqual([await saldo(nu), await saldo(bb)], [417000, 180000])
  const b = (await mandar(ana, conta, ofx([['2027-01-11', 800, 'PIX RECEBIDO: Ana Souza']]))).id
  await pares(ana, b)
  assert.deepEqual([(await todos()).length, await saldo(bb)], [2, 180000])
  await ok(agir(ana, a, 'desfazer')) // a outra conta também usa a transferência: ela fica
  assert.deepEqual((await todos()).map(l => l.kind), ['transferencia'])
})
test('TR-03: caixinha pergunta qual e não é gasto', async () => {
  const { ana, bb, conta } = await preparar(); await dizer('2026-12-01'); const [, viagem] = [await novaConta(ana, 'Reforma', '0', 'caixinha'), await novaConta(ana, 'Viagem', '0', 'caixinha')]; await dizer('2027-01-20')
  const { id } = await mandar(ana, conta, ofx([['2027-01-10', -300, 'APLICACAO RDB']]))
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /Parece caixinha\. Qual delas\?/)
  await ok(decidir(ana, id, 'RDB', { acao: 'transferir', conta: String(viagem) }))
  assert.deepEqual([await saldo(bb), await saldo(viagem), (await d.gastosDoMes(env, '2027-01')).total], [70000, 30000, 0])
})
test('EX-03 e EX-05: Pix sem nome vai para decisão; salário trazido de outro banco é receita', async () => {
  const { ana, conta } = await preparar(), { id } = await mandar(ana, conta, ofx([['2027-01-10', -10, 'PIX ENVIADO'], ['2027-01-11', -20, 'PIX ENVIADO'], ['2027-01-12', 5000, 'TED C SAL P/ C CORRENTE: ANA SOUZA'], ['2027-01-13', -65, 'TARIFA BANCARIA']]))
  assert.deepEqual([(await ver(id)).decidir.length, (await ver(id)).novas.length], [2, 2])
  await novas(ana, id)
  assert.deepEqual((await todos()).map(l => [l.kind, l.categoria]), [['receita', 'Salário'], ['gasto', 'Impostos e tarifas']])
  await ok(decidir(ana, id, 'PIX', { acao: 'criar', categoria: await categoria('Casa') })); await ok(decidir(ana, id, 'PIX', { acao: 'criar' }))
  assert.deepEqual((await todos()).slice(2).map(l => l.categoria), ['Casa', null])
  const l = (await todos())[2]
  assert.equal(await d.irmaos(env, l), 0)
})
const MOVS: Parameters<typeof extratoFalso>[0]['movs'] = [['10/01/2027', 'PIX ENVIADO', 'DES: Oficina do Ze 10/01', '0100001', '', '300,00', '700,00'], ['11/01/2027', 'CONTA DE LUZ', '', '0100004', '', '50,00', '650,00']]
test('EX-01: CSV e depois PDF não duplica e completa os nomes', async () => {
  const { ana, conta } = await preparar(), a = (await mandar(ana, conta, `Extrato;;;;;\nData;Histórico;Docto.;Crédito (R$);Débito (R$);Saldo (R$)\n${MOVS.map(x => [x[0], x[1], +x[3], ' ', x[5], x[6]].join(';')).join('\n')}`)).id
  await novas(ana, a); await ok(decidir(ana, a, 'PIX', { acao: 'criar' })); await ok(agir(ana, a, 'concluir', { acao: 'concluir' }))
  const b = await mandar(ana, conta, extratoFalso({ nome: 'ANA SOUZA', movs: MOVS, totais: ['0,00', '350,00', '650,00'] }))
  assert.equal((await ver(b.id)).todas.length, 0)
  assert.deepEqual((await todos()).map(l => l.description).sort(), ['CONTA DE LUZ', 'PIX ENVIADO: Oficina do Ze'])
})
test('EX-02 e PD-02: leitura que não fecha não cria em lote, só uma a uma', async () => {
  const { ana, conta } = await preparar(), { id } = await mandar(ana, conta, extratoFalso({ nome: 'ANA', movs: [MOVS[0], [...MOVS[1].slice(0, 6), '651,00'] as never], totais: ['0,00', '350,00', '651,00'] }))
  const t = (await ana.get(`/importacoes/${id}`)).texto
  assert.match(t, /saldo não fecha na linha de 11\/01\/2027/); assert.doesNotMatch(t, /somando/)
  assert.equal((await agir(ana, id, 'novas', { vistos: '2' })).status, 422)
  await ok(decidir(ana, id, 'LUZ', { acao: 'criar' }))
})
const parcela = (v: number, x: string, id = 'p'): Item => ['2027-01-03', -v, x, id]
test('TR-05: parcela sem compra lançada cria as que faltam, nas faturas certas', async () => {
  const { ana, card, fatura } = await preparar(), { id } = await mandar(ana, fatura('2027-02'), ofx([parcela(120, 'LOJA - Parcela 3/10')], { cartao: true }))
  await novas(ana, id)
  const l = await todos()
  assert.deepEqual([l.length, l[0].installment, l[0].fatura, l.at(-1)!.installment, l.at(-1)!.fatura, l[0].parcelas, l[0].date], [8, 3, '2027-02', 10, '2027-09', 10, '2027-01-03'])
  assert.equal((await fat(card, '2027-02')).total, 12000)
  await ok(agir(ana, id, 'concluir', { acao: 'sem' }))
  // Na fatura seguinte, a parcela 4 já está lá.
  await dizer('2027-02-20')
  const b = (await mandar(ana, fatura('2027-03'), ofx([['2027-02-03', -120, 'LOJA - Parcela 4/10', 'p']], { cartao: true }))).id
  assert.equal(await auto(b), 1)
  assert.equal((await todos()).length, 8)
})
test('TR-06: centavo de diferença na parcela vale o do banco, e o total da compra não muda', async () => {
  const { ana, card, fatura } = await preparar()
  await lancar(ana, `k${card}`, '2027-01-02', '100', 'Tenis', { parcelas: '3' }) // 33,33 + 33,33 + 33,34, a primeira em janeiro
  const { id } = await mandar(ana, fatura('2027-01'), ofx([['2027-01-02', -33.34, 'TENIS SA - Parcela 1/3']], { cartao: true }))
  await pares(ana, id)
  const valores = async () => (await todos()).map(l => l.amount)
  assert.deepEqual(await valores(), [3334, 3333, 3333])
  await ok(agir(ana, id, 'desfazer'))
  assert.deepEqual(await valores(), [3333, 3333, 3334])
})
test('CC-01, NB-05 e CC-05: 60 linhas, 55 já lançadas; a diferença só some com ajuste', async () => {
  const { ana, card, fatura } = await preparar(), nome = (i: number) => `Loja ${'abcdefghij'[i % 10].repeat(3)}${'klmnop'[Math.floor(i / 10)].repeat(3)}`, l: Item[] = Array.from({ length: 60 }, (_, i) => ['2026-12-20', -(10 + i), nome(i)])
  for (const x of l.slice(0, 55)) await lancar(ana, `k${card}`, x[0], String(-x[1]), x[2])
  const total = l.reduce((t, x) => t + x[1], 0), { id } = await mandar(ana, fatura('2027-01'), ofx(l, { cartao: true, total: (total - 0.01).toFixed(2), fecha: '2027-01-03' }))
  assert.deepEqual([await auto(id), (await ver(id)).novas.length], [55, 5])
  await pares(ana, id); await novas(ana, id)
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /São centavos do próprio banco.*Concluir e conferir a fatura/s)
  assert.equal((await agir(ana, id, 'concluir', { acao: 'concluir' })).status, 422)
  await ok(agir(ana, id, 'concluir', { acao: 'ajustar', visto: '1' }))
  assert.deepEqual([!!(await fat(card, '2027-01')).checked_at, (await todos()).length], [true, 61])
  const linhas = (await env.DB.prepare("SELECT count(*) n, sum(description <> '') x FROM import_lines").first<{ n: number; x: number }>())!
  assert.deepEqual(linhas, { n: 60, x: 0 })
  assert.match((await agir(ana, id, 'desfazer')).texto, /Reabra a conferência/)
  await ana.post(`${fatura('2027-01')}/reabrir`); await ok(agir(ana, id, 'desfazer'))
  assert.equal((await todos()).length, 55)
})
test('CC-02 e CC-04: confere o saldo no dia do arquivo; desfazer volta tudo', async () => {
  const { ana, bb, conta } = await preparar()
  await lancar(ana, bb, '2027-01-18', '40', 'Depois do extrato')
  const antes = await saldo(bb), { id } = await mandar(ana, conta, ofx([['2027-01-10', -100, 'Loja'], ['2027-01-12', 50, 'Venda']], { total: '945.00', fecha: '2027-01-12' }))
  await novas(ana, id)
  assert.equal((await ver(id)).diferenca, -500)
  await ok(agir(ana, id, 'concluir', { acao: 'ajustar', visto: '-500' }))
  assert.equal(await saldo(bb), 94500 - 4000)
  assert.equal((await env.DB.prepare('SELECT count(*) n FROM balance_checks').first<{ n: number }>())!.n, 1)
  await ok(agir(ana, id, 'desfazer'))
  assert.deepEqual([await saldo(bb), (await env.DB.prepare('SELECT count(*) n FROM balance_checks').first<{ n: number }>())!.n], [antes, 0])
  assert.equal((await agir(ana, id, 'desfazer')).status, 409)
})
test('CC-03: sair no meio e continuar em outro aparelho; só uma importação aberta por vez', async () => {
  const { ana, bruno, conta } = await preparar(), { id } = await mandar(ana, conta, ofx([['2027-01-10', -10, 'PIX'], ['2027-01-11', -11, 'PIX'], ['2027-01-12', -12, 'PIX']]))
  assert.match((await bruno.get(conta)).texto, /Continuar a importação/)
  assert.match((await bruno.get(`${conta}/importar`)).texto, new RegExp(`/importacoes/${id}"`))
  assert.match((await mandar(bruno, conta, ofx([['2027-01-10', -1, 'x']]))).texto, /pela metade/)
  await ok(decidir(bruno, id, 'PIX', { acao: 'ignorar', motivo: 'teste' }))
  assert.match((await agir(bruno, id, `linhas/${(await linhaDe(id, 'PIX')).id}`, { acao: 'ignorar' })).texto, /Diga por que/)
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /Faltam 2 decisões/)
})
test('CC-04: o que alguém alterou depois é mantido, listado e não entra em dobro', async () => {
  const { ana, conta } = await preparar(), arq = ofx([['2027-01-10', -10, 'Loja aaa'], ['2027-01-11', -20, 'Loja bbb']]), { id } = await mandar(ana, conta, arq)
  await novas(ana, id)
  const [l] = await todos()
  await ana.post(`/lancamentos/${l.id}/categoria`, { categoria: await categoria('Lazer') })
  await ok(agir(ana, id, 'desfazer'))
  assert.deepEqual((await todos()).map(x => x.id), [l.id])
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /1 lançamento foi alterado depois de importar e continua no app/)
  assert.deepEqual((await ver((await mandar(ana, conta, arq)).id)).pendentes.map(x => x.amount), [-2000])
})
const pdf = () => faturaFalsa({ vence: '10/01/2027', cartoes: [{ nome: 'ANA', final: '1111', subtotal: '30,00', compras: [['20/12', 'LOJA A', 'CAMPO', '10,00'], ['21/12', 'LOJA B', '', '20,00']] }, { nome: 'BRUNO', final: '2222', subtotal: '5,00', compras: [['22/12', 'LOJA C', '', '5,00']] }], total: '35,00' })
test('PD-01: pergunta de quem é cada final, põe no nome certo e lembra', async () => {
  const { ana, bruno, card, fatura } = await preparar(), { id, texto } = await mandar(ana, fatura('2027-01'), pdf())
  assert.ok(id, texto)
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /De quem é cada cartão\?.*Final 1111.*Final 2222/s)
  assert.equal((await agir(ana, id, 'novas', { vistos: '3' })).status, 422)
  assert.equal((await agir(ana, id, 'finais', { final_1111: String(ana.id) })).status, 422)
  await ok(agir(ana, id, 'finais', { final_1111: String(ana.id), final_2222: String(bruno.id) }))
  await novas(ana, id)
  assert.deepEqual((await todos()).map(l => [l.pessoa, l.amount, l.fatura]), [['Ana', 1000, '2027-01'], ['Ana', 2000, '2027-01'], ['Bruno', 500, '2027-01']])
  await ok(agir(ana, id, 'concluir', { acao: 'concluir' }))
  assert.ok((await fat(card, '2027-01')).checked_at)
  assert.match((await mandar(ana, fatura('2027-01'), pdf())).texto, /já foi conferida/)
  assert.match((await mandar(ana, fatura('2027-02'), pdf())).texto, /vence em 10\/01\/2027/)
})
test('NB-01 e NB-04: mesmo identificador em compra e IOF; fatura aberta só atualiza', async () => {
  const { ana, card, fatura } = await preparar(), l: Item[] = [['2027-01-10', -34.06, 'Paypal *Loja', 'z'], ['2027-01-10', -1.19, 'IOF de compra internacional', 'z']], o = { cartao: true, fecha: '2027-02-03' }
  const a = (await mandar(ana, fatura('2027-02'), ofx(l, { ...o, total: '-35.25' }))).id
  await novas(ana, a)
  assert.deepEqual((await todos()).map(x => x.categoria), [null, 'Impostos e tarifas'])
  assert.match((await ana.get(`/importacoes/${a}`)).texto, /ainda está aberta/)
  await ok(agir(ana, a, 'concluir', { acao: 'sem' }))
  assert.equal((await fat(card, '2027-02')).checked_at, null)
  await dizer('2027-02-04')
  const b = (await mandar(ana, fatura('2027-02'), ofx([...l, ['2027-02-01', -10, 'Loja', 'w']], { ...o, total: '-45.25' }))).id
  assert.equal((await ver(b)).todas.length, 1)
  await novas(ana, b); await ok(agir(ana, b, 'concluir', { acao: 'concluir' }))
  assert.ok((await fat(card, '2027-02')).checked_at)
})
test('NB-07: estorno fica na categoria da compra', async () => {
  const { ana, card, fatura } = await preparar()
  await lancar(ana, `k${card}`, '2027-01-05', '50', 'Loja A boa', { categoria_gasto: await categoria('Lazer') })
  const { id } = await mandar(ana, fatura('2027-02'), ofx([['2027-01-12', 23.22, 'Crédito de "Loja A boa" (Loja A boa)']], { cartao: true }))
  await novas(ana, id)
  assert.deepEqual((await todos()).slice(1).map(l => [l.kind, l.amount, l.categoria]), [['estorno', 2322, 'Lazer']])
})
test('A IA sugere para o que foi importado sem categoria', async () => {
  const { ana, conta } = await preparar(), casa = await categoria('Casa')
  ia.responde = () => [`c${casa}`, 0.9]
  await ana.post('/ia', { ligar: '1' })
  const { id } = await mandar(ana, conta, ofx([['2027-01-10', -10, 'Tok Movel']]))
  await novas(ana, id)
  assert.equal((await d.sugestoes(env)).length, 1)
})
test('Segurança: envio grande sem entrar recusa igual em qualquer endereço; nomes do banco são escapados', async () => {
  const { ana, conta } = await preparar(), grande = 'x'.repeat(100_000), sem = async (u: string, corpo: string) => { const r = await app.request(ORIGEM + u, { method: 'POST', body: corpo, headers: { origin: ORIGEM, 'content-length': String(corpo.length), 'content-type': 'text/plain' } }, env); return [r.status, r.headers.get('location'), await r.text()] }
  for (const corpo of [grande, 'x']) assert.deepEqual(await sem(`${conta}/importar`, corpo), await sem('/nao-existe', corpo))
  assert.equal((await sem(`${conta}/importar`, grande))[0], 413)
  const { id } = await mandar(ana, conta, ofx([['2027-01-10', -10, '&lt;script&gt;alert(1)&lt;/script&gt;']])), t = (await ana.get(`/importacoes/${id}`)).texto
  assert.match(t, /&lt;script&gt;alert/); assert.doesNotMatch(t, /<script>alert/)
  assert.equal((await ana.get('/importacoes/999999')).status, 404)
})
test('5.000 linhas em menos de 3 segundos por passo', async () => {
  const { ana, conta } = await preparar(), l = Array.from({ length: 5000 }, (_, i): Item => [`2027-01-${String(i % 19 + 1).padStart(2, '0')}`, -(1 + i / 100), `Loja ${[...String(i).padStart(4, '0')].map(x => 'bcdfghjkmn'[+x].repeat(2)).join('')}`, `i${i}`])
  const medir = async <T>(nome: string, f: () => Promise<T>) => { const t = performance.now(), r = await f(), ms = performance.now() - t; assert.ok(ms < 3000, `${nome}: ${Math.round(ms)} ms`); return r }
  const { id } = await medir('enviar', () => mandar(ana, conta, ofx(l)))
  await medir('abrir', () => ana.get(`/importacoes/${id}`))
  await medir('criar', () => ok(agir(ana, id, 'novas', { vistos: '5000' })))
  assert.equal((await env.DB.prepare("SELECT count(*) n FROM transactions").first<{ n: number }>())!.n, 5000)
  // O mesmo extrato de novo, com o banco tendo trocado o número de todas: reconhecer também cabe no tempo.
  await ok(agir(ana, id, 'concluir', { acao: 'sem' }))
  const b = (await medir('reenviar', () => mandar(ana, conta, ofx(l.map(([dt, v, x, i]): Item => [dt, v, x, `n${i}`]))))).id
  assert.deepEqual([(await ver(b)).pendentes.length, (await env.DB.prepare('SELECT count(*) n FROM transactions').first<{ n: number }>())!.n], [0, 5000])
  await medir('desfazer o reenvio', () => ok(agir(ana, b, 'desfazer')))
  await medir('desfazer', () => ok(agir(ana, id, 'desfazer')))
})

// ---------- encontrados na revisão ----------
const colar = (l: string) => ({ colado: l })
test('RP-05: o mesmo período em outro formato é reconhecido; outra compra igual no mesmo dia, não', async () => {
  const { ana, bb, conta } = await preparar(), a = (await mandar(ana, conta, ofx([['2027-01-10', -10, 'Padaria Sol'], ['2027-01-10', -20, 'Mercado Lua']]))).id
  await novas(ana, a); await ok(agir(ana, a, 'concluir', { acao: 'sem' }))
  // Outro formato e outro nome: a pessoa decide.
  const e = await ver((await mandar(ana, conta, colar('10/01 LOTERICA 20,00 D'))).id)
  assert.deepEqual([e.repetidas.length, e.novas.length, e.decidir.length], [0, 0, 1])
  await ok(agir(ana, e.m.id, 'desfazer'))
  const b = (await mandar(ana, conta, colar('10/01 PADARIA SOL 10,00 D\n10/01 MERCADO LUA 20,00 D\n11/01 Outra 5,00 D'))).id, x = await ver(b)
  assert.deepEqual([await auto(b), x.novas.length], [2, 1])
  await novas(ana, b); await ok(agir(ana, b, 'concluir', { acao: 'sem' }))
  assert.deepEqual([(await todos()).length, await saldo(bb)], [3, 100000 - 3500])
  // Mesmo formato, dia e valor, e a antiga também veio: é outra compra.
  const c = await ver((await mandar(ana, conta, ofx([['2027-01-10', -10, 'Padaria Sol'], ['2027-01-10', -20, 'Mercado Lua'], ['2027-01-10', -10, 'Padaria Sol', 'novo']]))).id)
  assert.deepEqual([c.repetidas.length, c.novas.length], [0, 1])
  await ok(agir(ana, c.m.id, 'desfazer'))
})
test('TR-07: parcelas adiantadas na mesma fatura não multiplicam a compra', async () => {
  const { ana, card, fatura } = await preparar(), em = Math.floor(Date.parse('2026-06-05T12:00:00-04:00') / 1000).toString(16) + '-aaaa'
  const { id } = await mandar(ana, fatura('2027-02'), ofx([['2027-01-03', -100, 'LOJA - Parcela 8/10', em], ['2027-01-03', -100, 'LOJA - Parcela 9/10', em], ['2027-01-03', -100, 'LOJA - Parcela 10/10', em]], { cartao: true }))
  for (let i = 0; i < 6; i++) { const x = await ver(id); if (x.novas.length) await novas(ana, id); else if (x.pares.length) await pares(ana, id); else { const l = x.pendentes[0]; if (l) await ok(agir(ana, id, `linhas/${l.id}`, { acao: 'ligar', alvo: x.candidatos.get(l.id)![0].chave })) } }
  assert.deepEqual([(await ver(id)).pendentes.length, (await todos()).length, (await fat(card, '2027-02')).total], [0, 3, 30000])
})
test('CC-06: o ajuste de uma importação não é pedido de novo na seguinte', async () => {
  const { ana, bb, conta } = await preparar(), a = (await mandar(ana, conta, ofx([['2027-01-10', -100, 'Loja']], { total: '895.00', fecha: '2027-01-10' }))).id
  await novas(ana, a); await ok(agir(ana, a, 'concluir', { acao: 'ajustar', visto: '-500' }))
  await dizer('2027-01-21')
  const b = (await mandar(ana, conta, ofx([['2027-01-18', -10, 'Outra']], { total: '885.00', fecha: '2027-01-18' }))).id
  await novas(ana, b)
  assert.deepEqual([(await ver(b)).diferenca, await saldo(bb)], [0, 88500])
})
test('CC-07: o saldo é comparado no dia em que o banco o informou', async () => {
  const { ana, bb, conta } = await preparar()
  await lancar(ana, bb, '2027-01-15', '200', 'Manual')
  const { id } = await mandar(ana, conta, ofx([['2027-01-10', -100, 'Loja']], { total: '700.00', fecha: '2027-01-20' }))
  await novas(ana, id)
  assert.equal((await ver(id)).diferenca, 0)
})
test('CC-08: extrato só de antes da conta não oferece ajuste', async () => {
  const { ana, bb, conta } = await preparar(), { id } = await mandar(ana, conta, ofx([['2026-11-10', -100, 'Loja']], { total: '300.00', fecha: '2026-11-30' }))
  assert.doesNotMatch((await ana.get(`/importacoes/${id}`)).texto, /ajuste/)
  assert.equal((await agir(ana, id, 'concluir', { acao: 'ajustar', visto: '-70000' })).status, 303)
  assert.equal(await saldo(bb), 100000)
})
test('Compra importada pode ser corrigida e parcelada; desfazer a mantém', async () => {
  const { ana, card, fatura } = await preparar(), { id } = await mandar(ana, fatura('2027-02'), ofx([['2027-01-10', -120, 'LOJA A boa - Parcela 3/10', 'p'], ['2027-01-11', -90, 'AVISTA', 'q'], ['2027-01-12', -7, 'Outra', 'r']], { cartao: true }))
  await novas(ana, id); await ok(agir(ana, id, 'concluir', { acao: 'sem' }))
  const avista = (await todos()).find(l => l.description === 'AVISTA')!, compra = (await todos()).find(l => l.purchase_id)!
  assert.equal((await ana.post(`/compras/${compra.purchase_id}`, { versao: '1', valor: '800', parcelas: '10', descricao: 'LOJA A boa', pessoa: String(ana.id), categoria_gasto: '' })).status, 303)
  assert.equal((await ana.post(`/lancamentos/${avista.id}/parcelar`, { versao: '1', parcelas: '3' })).status, 303)
  assert.equal((await fat(card, '2027-02')).total, 10000 + 3000 + 700)
  assert.deepEqual((await env.DB.prepare('PRAGMA foreign_key_check').all()).results, [])
  await ok(agir(ana, id, 'desfazer'))
  assert.deepEqual((await todos()).map(l => l.amount).sort((a, b) => a - b), [...Array(3).fill(3000), ...Array(8).fill(10000)])
})
test('Parcela com valor bem diferente não mexe nas outras', async () => {
  const { ana, card, fatura } = await preparar()
  await lancar(ana, `k${card}`, '2027-01-02', '200', 'Tenis', { parcelas: '2' })
  const { id } = await mandar(ana, fatura('2027-01'), ofx([['2027-01-02', -150, 'TENIS SA - Parcela 1/2']], { cartao: true })), l = (await ver(id)).pendentes[0]
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /mas o valor é outro\..*Corrija a compra/s)
  const r = await agir(ana, id, `linhas/${l.id}`, { acao: 'ligar', alvo: (await ver(id)).candidatos.get(l.id)![0].chave })
  assert.equal(r.status, 422)
  assert.deepEqual((await todos()).map(x => x.amount), [10000, 10000])
})
test('Duas pessoas em linhas diferentes não ligam as duas ao mesmo lançamento, nem pagam a fatura duas vezes', async () => {
  const { ana, bruno, bb, nu, card, conta } = await preparar(), t = await lancar(ana, bb, '2027-01-10', '50', 'Farmácia'), { id } = await mandar(ana, conta, ofx([['2027-01-10', -50, 'Loja A'], ['2027-01-11', -50, 'Loja B']])), [a, b] = (await ver(id)).pendentes
  const r = await Promise.all([[ana, a], [bruno, b]].map(([p, l]) => agir(p as P, id, `linhas/${(l as typeof a).id}`, { acao: 'ligar', alvo: `t${t}` })))
  assert.deepEqual(r.map(x => x.status).sort(), [303, 409])
  await lancar(ana, `k${card}`, '2026-12-20', '300', 'Geladeira')
  const f = (await mandar(ana, `/contas/${nu}`, ofx([['2027-01-11', -300, 'GASTOS CARTAO DE CREDITO']]))).id, l = (await ver(f)).pendentes[0]
  await Promise.all([agir(ana, f, `linhas/${l.id}`, { acao: 'pagar', fatura: `k${card}|2027-01` }), bruno.post(`/faturas/${card}/2027-01/pagar`, { valor: '300', conta: String(nu), data: '2027-01-11', pago: '0', client_id: crypto.randomUUID() })])
  assert.equal((await fat(card, '2027-01')).pago, 30000)
})
test('LE-09: o sinal é sugerido pelo conteúdo, e desfazer faz o app perguntar as colunas de novo', async () => {
  const { ana, fatura } = await preparar(), csv = 'Data;Historico;Valor\n13/01/2027;Loja A;45.90\n14/01/2027;Loja B;10.00\n15/01/2027;Loja C;-3.00'
  assert.match((await mandar(ana, fatura('2027-02'), csv)).texto, /<option value="1" selected>Valor positivo/)
  const escolha = { texto: csv, separador: ';', c_data: '0', c_valor: '2', c_descricao: '1', c_id: '-1', ordem: 'dma', inverter: '1' }, { id } = await mandar(ana, fatura('2027-02'), escolha)
  assert.match((await ana.get(`/importacoes/${id}`)).texto, /2 compras, R\$\u00a055,90, e 1 crédito, R\$\u00a03,00/)
  await ok(agir(ana, id, 'desfazer'))
  assert.match((await mandar(ana, fatura('2027-02'), csv)).texto, /Colunas do arquivo/)
})
test('PD-08: o dono de um final pode ser corrigido', async () => {
  const { ana, bruno, fatura } = await preparar(), { id } = await mandar(ana, fatura('2027-01'), pdf())
  await ok(agir(ana, id, 'finais', { final_1111: String(ana.id), final_2222: String(ana.id) }))
  await ok(agir(ana, id, 'finais', { final_2222: String(bruno.id) }))
  await novas(ana, id)
  assert.deepEqual((await todos()).map(l => l.pessoa), ['Ana', 'Ana', 'Bruno'])
})
test('Texto sem sinal: encontra a receita já lançada, e a transferência pode ser entrada', async () => {
  const { ana, bb, nu, conta } = await preparar()
  await lancar(ana, bb, '2027-01-10', '500', 'Venda', { tipo: 'receita' })
  const { id } = await mandar(ana, conta, colar('10/01 Venda 500,00\n12/01 Resgate 80,00'))
  await pares(ana, id)
  await ok(decidir(ana, id, 'Resgate', { acao: 'transferir', conta: String(nu), tipo: 'receita' }))
  assert.deepEqual([(await todos()).length, await saldo(bb), await saldo(nu)], [2, 100000 + 50000 + 8000, 500000 - 8000])
})
test('Estorno que cita a parcela encontra o estorno já lançado', async () => {
  const { ana, card, fatura } = await preparar()
  await lancar(ana, `k${card}`, '2027-01-12', '50', 'Loja', { estorno: '1' })
  assert.equal((await ver((await mandar(ana, fatura('2027-02'), ofx([['2027-01-12', 50, 'Crédito de "Loja - Parcela 3/10" (Loja)']], { cartao: true }))).id)).todas[0].decision, 'ligada')
})
test('Conta com importação aberta não é arquivada; alvo arquivado não recebe lançamento', async () => {
  const { ana } = await preparar(); await dizer('2026-12-01'); const zero = await novaConta(ana, 'Zero', '0'); await dizer('2027-01-20')
  const { id } = await mandar(ana, `/contas/${zero}`, ofx([['2027-01-10', -10, 'Loja']]))
  assert.match((await ana.post(`/contas/${zero}/arquivar`)).texto, /importação pela metade/)
  await env.DB.prepare('UPDATE accounts SET archived_at = 1 WHERE id = ?').bind(zero).run()
  assert.equal((await agir(ana, id, 'novas', { vistos: '1' })).status, 422)
  assert.equal((await todos()).length, 0)
})
test('Conclusão interrompida no meio pode ser repetida e desfeita', async () => {
  const { ana, bb, conta } = await preparar(), { id } = await mandar(ana, conta, ofx([['2027-01-10', -100, 'Loja']], { total: '895.00', fecha: '2027-01-10' }))
  await novas(ana, id); await ok(agir(ana, id, 'concluir', { acao: 'ajustar', visto: '-500' }))
  await env.DB.prepare("UPDATE imports SET status = 'aberta', check_id = NULL WHERE id = ?").bind(id).run()
  await ok(agir(ana, id, 'concluir', { acao: 'concluir' })); await ok(agir(ana, id, 'desfazer'))
  assert.deepEqual([await saldo(bb), (await env.DB.prepare('SELECT count(*) n FROM balance_checks').first<{ n: number }>())!.n], [100000, 0])
})
test('Linhas não reconhecidas: o total é o verdadeiro, e a data futura aparece primeiro', async () => {
  const { ana, conta } = await preparar(), { id } = await mandar(ana, conta, colar(`${Array.from({ length: 250 }, (_, i) => `frase ${i}`).join('\n')}\n10/01 Loja 5,00 D\n25/01 Aluguel futuro 900,00 D`)), t = (await ana.get(`/importacoes/${id}`)).texto
  assert.match(t, /não reconhecidas \(251\).*Data futura, 25\/01\/2027: Aluguel futuro.*E mais 51/s)
})

// ---------- início pelo extrato ----------
const contaDe = async (id: number) => { const a = (await d.conta(env, id))!; return [a.opening_date, a.opening_balance, a.balance] }
async function hojeCom(saldo: string) { await dizer('2027-01-20'); const ana = await pessoa('Ana'); return { ana, id: await novaConta(ana, 'Banco', saldo) } }
const EXTRATO: Item[] = [['2027-01-05', -100, 'Loja um'], ['2027-01-12', 500, 'TED C SAL'], ['2027-01-20', -50, 'Loja dois']]
test('CI-01 e CI-02: a conta começa na primeira data do extrato; desfazer devolve', async () => {
  const { ana, id } = await hojeCom('700')
  assert.match((await ana.get(`/contas/${id}/importar`)).texto, /name="comecar" value="1" checked/)
  const x = (await mandar(ana, `/contas/${id}`, ofx(EXTRATO, { total: '700.00', fecha: '2027-01-20' }), true)).id
  assert.deepEqual(await contaDe(id), ['2027-01-05', 35000, 35000])
  assert.match((await ana.get(`/importacoes/${x}`)).texto, /agora começa em 05\/01\/2027, com R\$\u00a0350,00/)
  assert.deepEqual([(await ver(x)).novas.length, (await ver(x)).decidir.length], [3, 0]) // nem as do dia em que a conta foi criada pedem decisão
  await novas(ana, x)
  assert.equal((await ver(x)).diferenca, 0)
  await ok(agir(ana, x, 'concluir', { acao: 'concluir' }))
  const [l] = await todos()
  await ana.post(`/lancamentos/${l.id}/categoria`, { categoria: await categoria('Casa') })
  await ok(agir(ana, x, 'desfazer'))
  assert.deepEqual(await contaDe(id), ['2027-01-20', 70000, 70000]) // a compra mantida é de antes do início: aparece, mas não entra no saldo
  await ana.post(`/lancamentos/${l.id}/excluir`)
})
test('CI-02: sem nada mantido, volta exatamente ao que era', async () => {
  const { ana, id } = await hojeCom('700'), x = (await mandar(ana, `/contas/${id}`, ofx(EXTRATO, { total: '700.00', fecha: '2027-01-20' }), true)).id
  await novas(ana, x); await ok(agir(ana, x, 'desfazer'))
  assert.deepEqual(await contaDe(id), ['2027-01-20', 70000, 70000])
})
test('CI-03: conta já conferida, sem marcar, sem saldo ou com leitura que não fechou: o início não muda', async () => {
  const { ana, id } = await hojeCom('700'), url = `/contas/${id}`, tentar = async (x: Parameters<typeof mandar>[2], c = true) => { const { id: i, texto } = await mandar(ana, url, x, c); assert.ok(i, texto); assert.deepEqual(await contaDe(id), ['2027-01-20', 70000, 70000]); await ok(agir(ana, i, 'desfazer')) }
  await tentar(ofx(EXTRATO, { total: '700.00', fecha: '2027-01-20' }), false)
  await tentar(ofx(EXTRATO)); await tentar(colar('05/01 Loja 10,00 D'))
  await tentar(extratoFalso({ nome: 'ANA', movs: [MOVS[0], [...MOVS[1].slice(0, 6), '651,00'] as never], totais: ['0,00', '350,00', '651,00'] }))
  await ana.post(`${url}/conferir`, { informado: '700' })
  assert.doesNotMatch((await ana.get(`${url}/importar`)).texto, /name="comecar"/)
  await tentar(ofx(EXTRATO, { total: '700.00', fecha: '2027-01-20' }))
})
test('CI-04: duas contas criadas hoje, com transferência entre elas no passado', async () => {
  const { ana, id: a } = await hojeCom('700'), b = await novaConta(ana, 'Outro', '300')
  const x = (await mandar(ana, `/contas/${a}`, ofx([['2027-01-05', -200, 'PIX ENVIADO: Ana Souza'], ['2027-01-06', -40, 'PIX ENVIADO: Ana Souza']], { total: '700.00', fecha: '2027-01-20' }), true)).id, l = (await ver(x)).pendentes
  const y = (await mandar(ana, `/contas/${b}`, ofx([['2027-01-05', 200, 'PIX RECEBIDO: Ana Souza']], { total: '300.00', fecha: '2027-01-20' }), true)).id
  await ok(agir(ana, x, `linhas/${l[0].id}`, { acao: 'transferir', conta: String(b) }))
  await ok(agir(ana, x, `linhas/${l[1].id}`, { acao: 'acertar' }))
  await pares(ana, y)
  assert.deepEqual([(await ver(x)).diferenca, (await ver(y)).diferenca, await saldo(a), await saldo(b)], [0, 0, 70000, 30000])
  assert.deepEqual([(await todos()).map(t => t.kind), (await d.gastosDoMes(env, '2027-01')).total], [['transferencia', 'ajuste'], 0])
})
test('Cartão novo mostra a última fatura fechada, para importar; depois dela ter algo, não', async () => {
  await dizer('2026-12-24')
  const ana = await pessoa('Ana'), a = await novaConta(ana, 'Banco', '0'), card = +/\d+/.exec((await ana.post('/cartoes', { nome: 'Elo', fechamento: '21', vencimento: '3', conta: String(a) })).para!)![0], lista = async () => (await ana.get('/cartoes')).texto
  assert.match(await lista(), new RegExp(`/faturas/${card}/2027-01".*janeiro de 2027.*Toque para importar.*fevereiro de 2027`, 's'))
  assert.match((await ana.get(`/faturas/${card}/2027-01`)).texto, /Importar fatura/)
  const { id } = await mandar(ana, `/faturas/${card}/2027-01`, ofx([['2026-12-10', -10, 'Loja']], { cartao: true }))
  await novas(ana, id)
  assert.doesNotMatch(await lista(), /Toque para importar/)
  assert.match(await lista(), /janeiro de 2027/)
})
// ---------- conta do Nubank ----------
const NU = `Data,Valor,Identificador,Descrição
04/01/2027,1000.00,aaaa1111-0000-4000-8000-000000000001,Transferência recebida pelo Pix - ANA SOUZA DA SILVA - •••.111.222-•• - BCO AZUL S.A. (0999) Agência: 1 Conta: 222-3
04/01/2027,-800.00,aaaa1111-0000-4000-8000-000000000002,Aplicação RDB
05/01/2027,-24.90,aaaa1111-0000-4000-8000-000000000003,Transferência enviada pelo Pix - LOJA BOA LTDA (Transferência enviada)
07/01/2027,-75.10,aaaa1111-0000-4000-8000-000000000004,Pagamento de boleto efetuado - ESCOLA FELIZ
08/01/2027,300.00,aaaa1111-0000-4000-8000-000000000005,Resgate RDB
`
test('NB-08: CSV da conta Nubank, sem perguntar colunas, com o saldo digitado; a caixinha criada hoje recebe o RDB antigo', async () => {
  const { ana, id } = await hojeCom('500'), azul = await novaConta(ana, 'Azul', '50'), url = `/contas/${id}`
  assert.match((await mandar(ana, url, { colado: '04/01 Loja 1,00 D', saldo_final: 'abc' })).texto, /Informe o saldo final do extrato/)
  const f = async () => { const d = new FormData(); d.set('arquivo', new File([NU], 'a.csv')); d.set('comecar', '1'); d.set('saldo_final', '500,00'); const r = await app.request(`${ORIGEM}${url}/importar`, { method: 'POST', body: d, headers: { cookie: ana.cookie(), origin: ORIGEM } }, env); return +/importacoes\/(\d+)/.exec(r.headers.get('location') ?? '')![1] }
  const x = await f(), v = await ver(x)
  assert.deepEqual(await contaDe(id), ['2027-01-04', 10000, 10000])
  assert.deepEqual(v.todas.map(l => l.description), ['Transferência recebida pelo Pix: ANA SOUZA DA SILVA', 'Aplicação RDB', 'Transferência enviada pelo Pix: LOJA BOA LTDA', 'Boleto: ESCOLA FELIZ', 'Resgate RDB'])
  assert.match((await ana.get(`/importacoes/${x}`)).texto, /Crie a caixinha em Contas/)
  const cofre = await novaConta(ana, 'Cofre', '2000', 'caixinha')
  await novas(ana, x)
  await ok(decidir(ana, x, 'Aplicação', { acao: 'transferir', conta: String(cofre) })); await ok(decidir(ana, x, 'Resgate', { acao: 'transferir', conta: String(cofre) })); await ok(decidir(ana, x, 'ANA', { acao: 'transferir', conta: String(azul) }))
  assert.deepEqual([(await ver(x)).diferenca, await saldo(cofre), await saldo(azul), await saldo(id)], [0, 200000, 5000, 50000])
  assert.deepEqual(await contaDe(cofre), ['2027-01-20', 200000, 200000])
  await ok(agir(ana, x, 'concluir', { acao: 'concluir' })); await ok(agir(ana, x, 'desfazer'))
  assert.deepEqual([await contaDe(cofre), await contaDe(azul), await contaDe(id)], [['2027-01-20', 200000, 200000], ['2027-01-20', 5000, 5000], ['2027-01-20', 50000, 50000]])
})
test('A escolha de começar pelo extrato e o saldo digitado passam pela tela de colunas', async () => {
  const { ana, id } = await hojeCom('90'), r = await mandar(ana, `/contas/${id}`, { texto: 'Data;Historico;Valor\n13/01/2027;Loja A;-10,00', separador: ';', c_data: '0', c_valor: '2', c_descricao: '1', c_id: '-1', ordem: '', inverter: '0', comecar: '1', saldo_final: '90,00' })
  assert.match(r.texto, /name="comecar" value="1".*name="saldo_final" value="90,00"/s)
  await mandar(ana, `/contas/${id}`, { texto: 'Data;Historico;Valor\n13/01/2027;Loja A;-10,00', separador: ';', c_data: '0', c_valor: '2', c_descricao: '1', c_id: '-1', ordem: 'dma', inverter: '0', comecar: '1', saldo_final: '90,00' })
  assert.deepEqual(await contaDe(id), ['2027-01-13', 10000, 10000])
})
test('Conta que recebeu transferência antiga ainda pode começar pelo próprio extrato', async () => {
  const { ana, id: a } = await hojeCom('700'), b = await novaConta(ana, 'Outro', '300')
  const x = (await mandar(ana, `/contas/${a}`, ofx([['2027-01-05', -200, 'PIX ENVIADO: Ana Souza']], { total: '700.00', fecha: '2027-01-20' }), true)).id
  await ok(decidir(ana, x, 'Ana', { acao: 'transferir', conta: String(b) }))
  assert.deepEqual(await contaDe(b), ['2027-01-20', 30000, 30000])
  const y = (await mandar(ana, `/contas/${b}`, ofx([['2027-01-05', 200, 'PIX RECEBIDO: Ana Souza'], ['2027-01-07', -60, 'Loja']], { total: '300.00', fecha: '2027-01-20' }), true)).id
  await pares(ana, y); await novas(ana, y)
  assert.deepEqual([(await ver(y)).diferenca, await saldo(b), await saldo(a)], [0, 30000, 70000])
})
test('Transferência de antes do extrato da outra conta não mexe no saldo dela', async () => {
  const { ana, id: a } = await hojeCom('700'), b = await novaConta(ana, 'Outro', '300')
  const y = (await mandar(ana, `/contas/${b}`, ofx([['2027-01-10', -60, 'Loja']], { total: '300.00', fecha: '2027-01-20' }), true)).id
  const x = (await mandar(ana, `/contas/${a}`, ofx([['2027-01-05', -200, 'PIX ENVIADO: Ana Souza']], { total: '700.00', fecha: '2027-01-20' }), true)).id
  await ok(decidir(ana, x, 'Ana', { acao: 'transferir', conta: String(b) })); await novas(ana, y)
  assert.deepEqual([(await ver(x)).diferenca, (await ver(y)).diferenca, await saldo(a), await saldo(b), (await ver(y)).soApp.length], [0, 0, 70000, 30000, 0])
  await ok(agir(ana, y, 'desfazer')); await ok(agir(ana, x, 'desfazer'))
  assert.deepEqual([await contaDe(a), await contaDe(b)], [['2027-01-20', 70000, 70000], ['2027-01-20', 30000, 30000]])
})
