import { agora, type Sessao } from './auth.ts'
import { categorias, comCategoria, contas, identificador, inserir, lancamentosPorId, linhas, MAX_PARCELAS, mudar, novaCompra, parcelas, pessoas, recorrencias, ativa, calendarios, type Bruto, type Lancamento } from './dados.ts'
import { limparNome } from './domain/categorize.ts'
import { calcularFaturas, datasDaFatura, debitaEm, dividir, mesDaCompra, mesmoDia, type Calculada, type Chave, type Entrada } from './domain/cards.ts'
import { dataValida, diferenca, hoje, somarMeses } from './domain/dates.ts'
import { centavos, saldo } from './domain/dinheiro.ts'

type Erro = { erro: string }
export type Cartao = { id: number; name: string; bank: string; credit_limit: number; closing_day: number; due_day: number; account_id: number; archived_at: number | null; version: number }
export type LinhaFatura = { id: number; card_id: number; month: string; closing_date: string; due_date: string; account_id: number | null; informed_total: number | null; checked_at: number | null; version: number }
/** `mudou`: conferida, mas uma fatura anterior mudou depois e o total já não é o que o banco mostrou. */
export type Fatura = LinhaFatura & Calculada & { cartao: Cartao; debita: string; paga_por: number; mudou: boolean }

export const cartoes = (env: Env, todos = false) => linhas<Cartao>(env.DB.prepare(`SELECT * FROM cards ${todos ? '' : 'WHERE archived_at IS NULL'} ORDER BY name COLLATE NOCASE`))
export const titulares = (env: Env, card: number) => linhas<{ user_id: number; last4: string }>(env.DB.prepare('SELECT user_id, last4 FROM card_holders WHERE card_id = ?').bind(card))
const linhasFatura = (env: Env, card: number) => linhas<LinhaFatura>(env.DB.prepare('SELECT * FROM invoices WHERE card_id = ? ORDER BY month').bind(card))

/** Fatura em que cai uma compra, pulando as que já foram conferidas. */
export async function mesLivre(env: Env, c: Cartao, data: string) {
  const fs = await linhasFatura(env, c.id), travadas = new Set(fs.filter(f => f.checked_at).map(f => f.month))
  let mes = mesDaCompra(c, data, new Map(fs.map(f => [f.month, f.closing_date])))
  while (travadas.has(mes)) mes = somarMeses(mes, 1)
  return mes
}
/** `n` faturas seguidas a partir de `mes`, pulando as conferidas. */
export async function mesesLivres(env: Env, c: Cartao, mes: string, n: number) {
  const travadas = new Set((await linhasFatura(env, c.id)).filter(f => f.checked_at).map(f => f.month))
  return seguidos(mes, n, travadas)
}
const seguidos = (mes: string, n: number, travadas: Set<string>) => { const l: string[] = []; for (; l.length < n; mes = somarMeses(mes, 1)) if (!travadas.has(mes)) l.push(mes); return l }
export const garantirFatura = (env: Env, c: Cartao, mes: string) => { const d = datasDaFatura(c, mes); return env.DB.prepare('INSERT INTO invoices (card_id, month, closing_date, due_date) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(c.id, mes, d.closing_date, d.due_date) }

const SINAL = "iif(kind = 'estorno', -amount, amount)"
type Item = { f: number; kind: string; c: number | null; v: number }
/** Uma leitura só do banco; `montarFaturas` pode ser chamada várias vezes sobre ela. */
export async function carregarFaturas(env: Env) {
  const [cs, fs, itens, pags, cal] = await Promise.all([
    cartoes(env, true), linhas<LinhaFatura>(env.DB.prepare('SELECT * FROM invoices')),
    linhas<Item>(env.DB.prepare(`SELECT invoice_id f, kind, category_id c, sum(${SINAL}) v FROM transactions WHERE invoice_id IS NOT NULL AND kind <> 'pagamento' AND status = 'confirmado' AND deleted_at IS NULL GROUP BY 1, 2, 3`)),
    linhas<{ f: number; data: string; valor: number }>(env.DB.prepare("SELECT invoice_id f, date data, amount valor FROM transactions WHERE kind = 'pagamento' AND deleted_at IS NULL ORDER BY date, id")),
    calendarios(env),
  ])
  return { cs, fs, itens, pags, cal }
}
/** O que ainda não foi lançado, mas vai cair em uma fatura: recorrência, agendado, estimativa ou simulação. */
export type Extra = { card: number; month: string; valor: number }
/** Todas as faturas de todos os cartões, com totais e situação, e o que cada pagamento quitou. Com `extras`, cria em memória as faturas que faltam. */
export function montarFaturas({ cs, fs, itens, pags, cal }: Awaited<ReturnType<typeof carregarFaturas>>, dia: string, extras: Extra[] = []) {
  const porFatura = <T extends { f: number }>(l: T[]) => { const m = new Map<number, T[]>(); for (const x of l) { const g = m.get(x.f); if (g) g.push(x); else m.set(x.f, [x]) } return m }
  const i = porFatura(itens), p = porFatura(pags)
  return new Map(cs.map(cartao => {
    const deles = extras.filter(e => e.card === cartao.id), linhasDele = fs.filter(f => f.card_id === cartao.id), meses = new Set(linhasDele.map(f => f.month))
    // A fatura seguinte à última também entra, para receber saldo ou crédito que passe adiante.
    const novas = [...new Set(deles.flatMap(e => [e.month, somarMeses(e.month, 1)]))].filter(m => !meses.has(m)).map((month): LinhaFatura => ({ id: 0, card_id: cartao.id, month, ...datasDaFatura(cartao, month), account_id: null, informed_total: null, checked_at: null, version: 0 }))
    const minhas = [...linhasDele, ...novas].map(f => ({ ...f, debita: debitaEm(f.due_date, d => cal.util(d, 'bancos')) })), soma = new Map<string, number>()
    for (const e of deles) soma.set(e.month, (soma.get(e.month) ?? 0) + e.valor)
    const r = calcularFaturas(minhas.map((f): Entrada => ({
      month: f.month, closing_date: f.closing_date, debita: f.debita, pagamentos: (f.id && p.get(f.id)) || [],
      itens: [...((f.id && i.get(f.id)) || []).map(x => ({ valor: x.v, chave: (x.kind === 'ajuste' || x.kind === 'antes' ? x.kind : x.c ?? 'sem') as Chave })), ...(soma.has(f.month) ? [{ valor: soma.get(f.month)!, chave: 'sem' as Chave }] : [])],
    })), dia)
    const porMes = new Map(minhas.map(f => [f.month, f]))
    const faturas = r.faturas.map((x): Fatura => { const f = porMes.get(x.month)!; return { ...f, ...x, cartao, paga_por: f.account_id ?? cartao.account_id, mudou: !!f.checked_at && f.informed_total !== x.total } })
    return [cartao.id, { cartao, faturas, pagos: r.pagos, usado: faturas.reduce((t, f) => t + f.falta, 0) }]
  }))
}
export const calcularTudo = async (env: Env, dia = hoje()) => montarFaturas(await carregarFaturas(env), dia)
/** Mês da fatura que está recebendo compras hoje. */
export const mesAberto = (faturas: LinhaFatura[], c: Cartao, dia = hoje()) => mesDaCompra(c, dia, new Map(faturas.map(f => [f.month, f.closing_date])))
export async function fatura(env: Env, card: number, mes: string): Promise<{ cartao: Cartao; f: Fatura; todas: Fatura[] } | undefined> {
  const x = (await calcularTudo(env)).get(card)
  if (!x || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(mes)) return
  // Fatura ainda sem nada: mostra vazia, sem gravar.
  const d = datasDaFatura(x.cartao, mes), f = x.faturas.find(y => y.month === mes) ?? { id: 0, card_id: card, month: mes, ...d, account_id: null, informed_total: null, checked_at: null, version: 0, compras: 0, anterior: 0, total: 0, pago: 0, falta: 0, passou: false, situacao: hoje() < d.closing_date ? 'aberta' as const : 'vazia' as const, cartao: x.cartao, debita: d.due_date, paga_por: x.cartao.account_id, mudou: false }
  return { cartao: x.cartao, f, todas: x.faturas }
}
/** Faturas com algo a fazer: a conferir (já fecharam) e a pagar (vencem até `ate`). */
export const pendenciasDeFatura = async (env: Env, ate: string, dia = hoje()) => separarFaturas(await calcularTudo(env, dia), ate, dia)
export function separarFaturas(tudo: ReturnType<typeof montarFaturas>, ate: string, dia: string) {
  const todas = [...tudo.values()].filter(x => !x.cartao.archived_at).flatMap(x => x.faturas)
  const pagar = todas.filter(f => f.falta > 0 && f.debita <= ate).sort((a, b) => (a.debita < b.debita ? -1 : 1))
  return { conferir: todas.filter(f => f.mudou || (!f.checked_at && f.closing_date <= dia && f.compras !== 0)), pagar: pagar.filter(f => f.debita <= dia), proximas: pagar.filter(f => f.debita > dia), abertas: todas.filter(f => f.falta > 0 && dia < f.closing_date && f.month === mesAberto(todas.filter(x => x.card_id === f.card_id), f.cartao, dia)) }
}
export type Repetido = { a: Lancamento }
export const repetidos = async (env: Env) => { const ids = await linhas<{ id: number }>(env.DB.prepare('SELECT id FROM transactions WHERE repeated = 1 AND deleted_at IS NULL ORDER BY id LIMIT 50')); return lancamentosPorId(env, ids.map(x => x.id)) }
export const manterRepetido = (env: Env, id: number) => env.DB.prepare('UPDATE transactions SET repeated = 0 WHERE id = ?').bind(id).run()

// ---------- cartão ----------
async function lerCartao(env: Env, b: Bruto) {
  const name = b('nome').replace(/\s+/g, ' '), limite = centavos(b('limite') || '0'), dia = (c: string) => (/^\d{1,2}$/.test(b(c)) && +b(c) >= 1 && +b(c) <= 31 ? +b(c) : 0), closing_day = dia('fechamento'), due_day = dia('vencimento')
  if (!name || [...name].length > 40) return { erro: 'Dê um nome de até 40 caracteres.' }
  if (limite === undefined) return { erro: 'Informe o limite, como 5.000,00.' }
  if (!closing_day || !due_day) return { erro: 'O fechamento e o vencimento devem ser dias de 1 a 31.' }
  if (closing_day === due_day) return { erro: 'O fechamento e o vencimento não podem ser no mesmo dia.' }
  const conta = (await contas(env)).find(a => String(a.id) === b('conta') && a.kind !== 'beneficio' && a.kind !== 'caixinha')
  if (!conta) return { erro: 'Escolha a conta que paga a fatura.' }
  const finais: { user_id: number; last4: string }[] = []
  for (const p of await pessoas(env)) {
    const x = b(`final_${p.id}`)
    if (x && !/^\d{4}$/.test(x)) return { erro: `Informe só os 4 últimos dígitos do cartão de ${p.name}.` }
    if (x) finais.push({ user_id: p.id, last4: x })
  }
  return { name, bank: b('banco').slice(0, 40), credit_limit: limite, closing_day, due_day, account_id: conta.id, finais }
}
const gravarFinais = (env: Env, card: string | number, finais: { user_id: number; last4: string }[]) => {
  const qual = typeof card === 'number' ? '?' : '(SELECT id FROM cards WHERE client_id = ?)'
  return [env.DB.prepare(`DELETE FROM card_holders WHERE card_id = ${qual}`).bind(card), ...finais.map(f => env.DB.prepare(`INSERT INTO card_holders (card_id, user_id, last4) VALUES (${qual}, ?, ?)`).bind(card, f.user_id, f.last4))]
}
export async function criarCartao(env: Env, s: Sessao, b: Bruto): Promise<Erro | { id: number }> {
  const d = await lerCartao(env, b), client_id = identificador(b('client_id'))
  if (d.erro !== undefined) return { erro: d.erro }
  await env.DB.batch([
    env.DB.prepare('INSERT INTO cards (client_id, name, bank, credit_limit, closing_day, due_day, account_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(client_id, d.name, d.bank, d.credit_limit, d.closing_day, d.due_day, d.account_id, s.user_id, agora()),
    ...gravarFinais(env, client_id, d.finais),
  ])
  return (await env.DB.prepare('SELECT id FROM cards WHERE client_id = ?').bind(client_id).first<{ id: number }>())!
}
export async function editarCartao(env: Env, c: Cartao, b: Bruto): Promise<Erro | 'conflito' | undefined> {
  const d = await lerCartao(env, b), dia = hoje()
  if (d.erro !== undefined) return { erro: d.erro }
  const r = await env.DB.prepare('UPDATE cards SET name = ?, bank = ?, credit_limit = ?, closing_day = ?, due_day = ?, account_id = ?, version = version + 1 WHERE id = ? AND version = ?')
    .bind(d.name, d.bank, d.credit_limit, d.closing_day, d.due_day, d.account_id, c.id, +b('versao')).run()
  if (!r.meta.changes) return 'conflito'
  await env.DB.batch(gravarFinais(env, c.id, d.finais))
  if (d.closing_day !== c.closing_day || d.due_day !== c.due_day) {
    // As faturas que ainda não fecharam seguem os dias novos.
    const novo = { ...c, ...d }, abertas = (await linhasFatura(env, c.id)).filter(f => !f.checked_at && f.closing_date > dia)
    if (abertas.length) await env.DB.batch(abertas.map(f => { const x = datasDaFatura(novo, f.month); return env.DB.prepare('UPDATE invoices SET closing_date = ?, due_date = ?, version = version + 1 WHERE id = ?').bind(x.closing_date, x.due_date, f.id) }))
    await realocar(env, novo)
  }
}
export async function arquivarCartao(env: Env, c: Cartao): Promise<Erro | undefined> {
  const x = (await calcularTudo(env)).get(c.id)!
  if (x.usado) return { erro: 'Há fatura a pagar ou parcela futura neste cartão.' }
  const usos = (await recorrencias(env)).filter(r => ativa(r) && r.card_id === c.id).map(r => r.description)
  if (usos.length) return { erro: `Encerre antes: ${usos.join(', ')}.` }
  if (await env.DB.prepare("SELECT 1 FROM imports WHERE card_id = ? AND status = 'aberta'").bind(c.id).first()) return { erro: 'Há uma importação pela metade neste cartão. Termine ou desfaça antes.' }
  if (await env.DB.prepare("SELECT 1 FROM transactions t JOIN invoices i ON i.id = t.invoice_id WHERE i.card_id = ? AND t.status = 'previsto' AND t.deleted_at IS NULL").bind(c.id).first()) return { erro: 'Há lançamentos deste cartão esperando confirmação.' }
  await env.DB.prepare('UPDATE cards SET archived_at = ?, version = version + 1 WHERE id = ?').bind(agora(), c.id).run()
}
export const reativarCartao = (env: Env, id: number) => env.DB.prepare('UPDATE cards SET archived_at = NULL, version = version + 1 WHERE id = ?').bind(id).run()

/**
 * Depois de mudar um fechamento, põe cada compra na fatura certa. A parcelada anda inteira, uma parcela por fatura.
 * Não toca no que foi movido à mão nem em compra com parcela já conferida.
 */
async function realocar(env: Env, c: Cartao) {
  const fs = await linhasFatura(env, c.id), corrigidos = new Map(fs.map(f => [f.month, f.closing_date])), travadas = new Set(fs.filter(f => f.checked_at).map(f => f.month))
  const itens = await linhas<{ id: number; mes: string; base: string; compra: number | null; moved: number }>(env.DB.prepare(`SELECT t.id, i.month mes, coalesce(p.date, t.date) base, t.purchase_id compra, t.moved FROM transactions t JOIN invoices i ON i.id = t.invoice_id LEFT JOIN purchases p ON p.id = t.purchase_id
    WHERE i.card_id = ? AND t.kind IN ('gasto', 'estorno') ORDER BY t.installment`).bind(c.id))
  const grupos = Map.groupBy(itens, t => t.compra ? `c${t.compra}` : `t${t.id}`)
  const mudam = [...grupos.values()].filter(g => !g.some(t => t.moved || travadas.has(t.mes))).flatMap(g => {
    const meses = seguidos(mesDaCompra(c, g[0].base, corrigidos), g.length, travadas)
    return g.map((t, i) => ({ ...t, novo: meses[i] })).filter(t => t.novo !== t.mes)
  })
  if (mudam.length) await env.DB.batch(mudam.flatMap(t => [garantirFatura(env, c, t.novo), env.DB.prepare('UPDATE transactions SET invoice_id = (SELECT id FROM invoices WHERE card_id = ? AND month = ?), checked = 0, version = version + 1 WHERE id = ?').bind(c.id, t.novo, t.id)]))
}
export async function corrigirDatas(env: Env, c: Cartao, f: Fatura, b: Bruto): Promise<Erro | 'conflito' | undefined> {
  if (+b('versao') !== f.version) return 'conflito'
  const fecha = b('fechamento'), vence = b('vencimento'), conta = (await contas(env)).find(a => String(a.id) === b('conta'))
  if (f.checked_at) return { erro: 'Esta fatura já foi conferida. Reabra a conferência para mudar as datas.' }
  if (!dataValida(fecha) || !dataValida(vence) || vence < fecha || diferenca(vence, fecha) > 45) return { erro: 'Confira as datas: o vencimento vem depois do fechamento.' }
  const padrao = datasDaFatura(c, f.month)
  if (Math.abs(diferenca(fecha, padrao.closing_date)) > 15 || Math.abs(diferenca(vence, padrao.due_date)) > 15) return { erro: 'A mudança passa de 15 dias. Para mudar o ciclo todo, edite o cartão.' }
  if (!conta) return { erro: 'Escolha a conta que paga a fatura.' }
  // Fatura que só existia na tela (versão 0) é criada agora, com a versão 1.
  const r = await env.DB.batch([garantirFatura(env, c, f.month), env.DB.prepare(`UPDATE invoices SET closing_date = ?, due_date = ?, account_id = ?, ${VERSAO} WHERE card_id = ? AND month = ?`).bind(fecha, vence, conta.id === c.account_id ? null : conta.id, f.version || 1, c.id, f.month)]).catch(conflito)
  if (r === 'conflito') return r
  await realocar(env, c)
}

// ---------- itens da fatura ----------
export const itensDaFatura = async (env: Env, invoice: number) => lancamentosPorId(env, (await linhas<{ id: number }>(env.DB.prepare("SELECT id FROM transactions WHERE invoice_id = ? AND deleted_at IS NULL AND status <> 'pulado' ORDER BY kind = 'pagamento', date, id").bind(invoice))).map(x => x.id))
export async function mover(env: Env, s: Sessao, l: Lancamento, sentido: 1 | -1, de: string): Promise<string | undefined> {
  const c = (await cartoes(env)).find(k => k.id === l.card_id)
  if (!c || !l.fatura || !['gasto', 'estorno'].includes(l.kind)) return
  // Toque repetido: já saiu da fatura que a pessoa via.
  if (l.fatura !== de) return l.fatura
  const mes = somarMeses(l.fatura, sentido)
  await garantirFatura(env, c, mes).run()
  return await mudar(env, s, l.id, 'invoice_id = (SELECT id FROM invoices WHERE card_id = ? AND month = ?), moved = 1, checked = 0', `deleted_at IS NULL AND invoice_id = ${Number(l.invoice_id)}`, c.id, mes) ? mes : undefined
}
/** Valor da fatura informado de uma vez, sem as compras: conta para pagar, não aparece em "Por compra". */
export async function informarAntes(env: Env, s: Sessao, c: Cartao, mes: string, b: Bruto): Promise<Erro | undefined> {
  const amount = centavos(b('valor'))
  if (!amount) return { erro: 'Informe o total da fatura até agora, como 900,00.' }
  if (await env.DB.prepare("SELECT 1 FROM transactions t JOIN invoices i ON i.id = t.invoice_id WHERE i.card_id = ? AND i.month = ? AND t.kind = 'antes' AND t.deleted_at IS NULL").bind(c.id, mes).first()) return { erro: 'O total anterior desta fatura já foi informado. Para corrigir, exclua o item "Antes do app".' }
  await env.DB.batch([garantirFatura(env, c, mes), inserir(env, s, { client_id: identificador(b('client_id')), kind: 'antes', status: 'confirmado', date: hoje(), amount, account_id: null, to_account_id: null, user_id: s.user_id, description: 'Antes do app', name_key: '', category_id: null, category_source: null, fatura: { card_id: c.id, month: mes }, moved: 1 })])
}

// ---------- compra parcelada ----------
export type Compra = { id: number; client_id: string; card_id: number; date: string; total: number; installments: number; first_installment: number; version: number }
export async function compra(env: Env, id: number) {
  const p = await env.DB.prepare('SELECT * FROM purchases WHERE id = ?').bind(id).first<Compra>()
  if (!p) return
  const ids = await linhas<{ id: number }>(env.DB.prepare('SELECT id FROM transactions WHERE purchase_id = ? ORDER BY installment').bind(id)), itens = await lancamentosPorId(env, ids.map(x => x.id))
  const presas = await env.DB.prepare(PRESA).bind(id).first()
  return itens.length ? { p, itens, presa: !!presas } : undefined
}
const PRESA = `SELECT 1 FROM transactions t JOIN invoices i ON i.id = t.invoice_id WHERE t.purchase_id = ? AND t.deleted_at IS NULL AND (i.checked_at IS NOT NULL OR EXISTS (SELECT 1 FROM transactions g WHERE g.invoice_id = i.id AND g.kind = 'pagamento' AND g.deleted_at IS NULL))`
const TRAVADA = { erro: 'Alguma parcela está em fatura já conferida ou paga. Para corrigir, lance um estorno ou um novo gasto na fatura atual.' }
/** Compra iniciada antes do app: cria só da parcela atual em diante. */
export async function emAndamento(env: Env, s: Sessao, b: Bruto): Promise<Erro | { id: number }> {
  const c = (await cartoes(env)).find(k => `k${k.id}` === b('conta')), valor = centavos(b('valor')), inteiro = (x: string) => (/^\d{1,2}$/.test(b(x)) ? +b(x) : 0), k = inteiro('atual'), n = inteiro('parcelas'), mes = b('fatura')
  if (!c) return { erro: 'Escolha o cartão.' }
  if (!valor) return { erro: 'Informe o valor de uma parcela, como 250,00.' }
  if (n < 2 || n > 99 || k < 1 || k > n || n - k + 1 > MAX_PARCELAS) return { erro: 'Confira as parcelas: por exemplo, 4 de 10.' }
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(mes) || Math.abs(diferenca(`${mes}-01`, hoje())) > 100) return { erro: 'Escolha em qual fatura está a parcela atual.' }
  const description = b('descricao').replace(/\s+/g, ' '), pessoa = (await pessoas(env)).find(p => String(p.id) === b('pessoa')), cat = b('categoria_gasto') ? (await categorias(env)).find(x => String(x.id) === b('categoria_gasto') && x.kind === 'gasto') : null
  if (!description || [...description].length > 80 || !pessoa || cat === undefined) return { erro: 'Informe a descrição (até 80 letras), quem comprou e uma categoria válida.' }
  const client_id = identificador(b('client_id')), date = mesmoDia(hoje(), 1 - k), base = { kind: 'gasto' as const, user_id: pessoa.id, description, name_key: limparNome(description) }
  await env.DB.batch([
    novaCompra(env, s, { client_id, card_id: c.id, date, total: valor * (n - k + 1), installments: n, first: k }),
    ...parcelas(env, s, c, { client_id, date, valores: Array(n - k + 1).fill(valor), primeira: k, meses: await mesesLivres(env, c, mes, n - k + 1), moved: 1 }, { ...base, ...await comCategoria(env, { ...base, category_id: cat?.id ?? null }) }),
  ]).catch(e => { if (!/UNIQUE constraint failed: purchases/.test(String(e))) throw e })
  return (await env.DB.prepare('SELECT id FROM purchases WHERE client_id = ?').bind(client_id).first<{ id: number }>())!
}
/** O lançamento vai ser trocado por outro: a linha importada passa a apontar para o novo, marcada como alterada por alguém. */
const religarImportacao = (env: Env, velhos: string, client_id: string, ...v: (string | number)[]) => env.DB.prepare(`UPDATE import_lines SET tx_version = 0, transaction_id = (SELECT n.id FROM transactions n JOIN purchases p ON p.id = n.purchase_id WHERE p.client_id = ? AND n.client_id NOT LIKE 'velho:%' ORDER BY n.installment = import_lines.installment DESC, n.installment LIMIT 1)
  WHERE transaction_id IN (SELECT id FROM transactions WHERE ${velhos})`).bind(client_id, ...v)
/** Refazer as parcelas não transforma uma sugestão da IA em escolha: a marca vai para as novas. */
const manterSugestao = (env: Env, client_id: string, p: number | null) => env.DB.prepare('UPDATE transactions SET ai_probability = ? WHERE purchase_id = (SELECT id FROM purchases WHERE client_id = ?)').bind(p, client_id)
/** Se a versão não for mais a mesma, a coluna obrigatória recebe NULL e o lote inteiro é desfeito. */
const VERSAO = 'version = iif(version = ?, version + 1, NULL)'
const conflito = (e: unknown) => { if (/NOT NULL constraint failed: (purchases|transactions|invoices)\.version/.test(String(e))) return 'conflito' as const; throw e }
export async function editarCompra(env: Env, s: Sessao, x: NonNullable<Awaited<ReturnType<typeof compra>>>, b: Bruto): Promise<Erro | 'conflito' | undefined> {
  const { p, itens } = x, c = (await cartoes(env)).find(k => k.id === p.card_id), total = centavos(b('valor')), n = /^\d{1,2}$/.test(b('parcelas')) ? +b('parcelas') : 0, faltam = n - p.first_installment + 1
  if (!c) return { erro: 'O cartão está arquivado. Reative para alterar esta compra.' }
  if (!total || faltam < 1 || n < 2 || n > 99 || faltam > MAX_PARCELAS || total < faltam) return { erro: 'Confira o valor e o número de parcelas.' }
  const description = b('descricao').replace(/\s+/g, ' '), pessoa = (await pessoas(env)).find(y => String(y.id) === b('pessoa')), atual = itens[0]
  const cat = b('categoria_gasto') ? (await categorias(env, true)).find(y => String(y.id) === b('categoria_gasto') && y.kind === 'gasto' && (!y.archived_at || y.id === atual.category_id)) : null
  if ([...description].length > 80 || !pessoa || cat === undefined) return { erro: 'Confira a descrição (até 80 letras), quem comprou e a categoria.' }
  const name_key = limparNome(description), escolhida = cat?.id ?? null
  // Deixar a sugestão do histórico como estava não é escolha de alguém; se o nome mudou, ela é refeita.
  const sugerida = (atual.category_source === 'historico' || atual.ai_probability !== null) && escolhida === atual.category_id
  const k = sugerida && name_key === atual.name_key ? { category_id: atual.category_id, category_source: atual.category_source } : await comCategoria(env, { kind: 'gasto', category_id: sugerida ? null : escolhida, name_key }), igual = sugerida && name_key === atual.name_key, refaz = total !== p.total || n !== p.installments
  if (refaz && x.presa) return TRAVADA
  const abre = env.DB.prepare(`UPDATE purchases SET total = ?, installments = ?, ${VERSAO} WHERE id = ?`).bind(total, n, +b('versao'), p.id)
  const r = await env.DB.batch(refaz
    ? [abre, env.DB.prepare("UPDATE transactions SET client_id = 'velho:' || id WHERE purchase_id = ?").bind(p.id), ...parcelas(env, s, c, { client_id: p.client_id, date: p.date, valores: dividir(total, faltam), primeira: p.first_installment, meses: await mesesLivres(env, c, atual.fatura!, faltam), moved: atual.moved }, { kind: 'gasto', user_id: pessoa.id, description, name_key, ...k }), manterSugestao(env, p.client_id, igual ? atual.ai_probability : null),
      religarImportacao(env, "purchase_id = ? AND client_id LIKE 'velho:%'", p.client_id, p.id), env.DB.prepare("DELETE FROM transactions WHERE purchase_id = ? AND client_id LIKE 'velho:%'").bind(p.id)]
    : [abre, env.DB.prepare('UPDATE transactions SET description = ?, name_key = ?, category_id = ?, category_source = ?, ai_probability = iif(?, ai_probability, NULL), user_id = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE purchase_id = ? AND deleted_at IS NULL').bind(description, name_key, k.category_id, k.category_source, igual ? 1 : 0, pessoa.id, s.user_id, agora(), p.id)]).catch(conflito)
  return r === 'conflito' ? r : undefined
}
export async function excluirCompra(env: Env, s: Sessao, id: number, volta: boolean): Promise<Erro | undefined> {
  const x = await compra(env, id)
  if (!x || !!x.itens[0].deleted_at !== volta || x.itens[0].travado) return { erro: 'Esta compra já foi alterada, ou o cartão está arquivado.' }
  if (x.presa) return TRAVADA
  await env.DB.prepare(`UPDATE transactions SET deleted_at = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE purchase_id = ? AND deleted_at IS ${volta ? 'NOT ' : ''}NULL`).bind(volta ? null : agora(), s.user_id, agora(), id).run()
}
/** Transforma uma compra à vista em parcelada, a partir da mesma fatura. */
export async function parcelar(env: Env, s: Sessao, l: Lancamento, b: Bruto, total = l.amount): Promise<Erro | 'conflito' | { id: number }> {
  const c = (await cartoes(env)).find(k => k.id === l.card_id), n = /^\d{1,2}$/.test(b('parcelas')) ? +b('parcelas') : 0
  if (!c || l.kind !== 'gasto' || l.purchase_id || l.recurrence_id || l.status !== 'confirmado' || l.deleted_at) return { erro: 'Só uma compra no cartão, já confirmada, pode ser parcelada.' }
  if (l.conferida || l.paga) return TRAVADA
  if (n < 2 || n > MAX_PARCELAS || total < n) return { erro: `Use de 2 a ${MAX_PARCELAS} parcelas.` }
  const r = await env.DB.batch([
    env.DB.prepare(`UPDATE transactions SET ${VERSAO} WHERE id = ?`).bind(+b('versao'), l.id),
    novaCompra(env, s, { client_id: l.client_id, card_id: c.id, date: l.date, total, installments: n, first: 1 }),
    ...parcelas(env, s, c, { client_id: l.client_id, date: l.date, valores: dividir(total, n), primeira: 1, meses: await mesesLivres(env, c, l.fatura!, n), moved: l.moved }, { kind: 'gasto', user_id: l.user_id, description: l.description, name_key: l.name_key, category_id: l.category_id, category_source: l.category_source }),
    manterSugestao(env, l.client_id, l.ai_probability),
    religarImportacao(env, 'id = ?', l.client_id, l.id), env.DB.prepare('DELETE FROM transactions WHERE id = ?').bind(l.id),
  ]).catch(conflito)
  return r === 'conflito' ? r : (await env.DB.prepare('SELECT id FROM purchases WHERE client_id = ?').bind(l.client_id).first<{ id: number }>())!
}

/** O contrário de `parcelar`: a primeira parcela volta a ser a compra à vista, por `valor`. */
export const desparcelar = (env: Env, compra: number, valor: number) => [
  env.DB.prepare('UPDATE transactions SET amount = ?1, client_id = (SELECT client_id FROM purchases WHERE id = ?2), purchase_id = NULL, installment = NULL, version = version + 1 WHERE purchase_id = ?2 AND installment = 1').bind(valor, compra),
  env.DB.prepare('DELETE FROM transactions WHERE purchase_id = ?').bind(compra), env.DB.prepare('DELETE FROM purchases WHERE id = ?').bind(compra),
]

// ---------- pagamento ----------
export async function pagar(env: Env, s: Sessao, f: Fatura, b: Bruto): Promise<Erro | 'mudou' | { id: number }> {
  const amount = centavos(b('valor')), a = (await contas(env)).find(x => String(x.id) === b('conta') && x.kind !== 'beneficio' && x.kind !== 'caixinha'), date = b('data'), client_id = identificador(b('client_id'))
  const achar = () => env.DB.prepare('SELECT id FROM transactions WHERE client_id = ?').bind(client_id).first<{ id: number }>()
  const ja = await achar()
  if (ja) return ja
  if (!amount) return { erro: 'Informe o valor pago, como 1.234,56.' }
  if (!a) return { erro: 'Escolha a conta de onde saiu o dinheiro.' }
  if (!dataValida(date) || date > hoje()) return { erro: 'Informe a data em que foi pago: hoje ou antes.' }
  if (date < a.opening_date) return { erro: `${a.name} começou depois desta data. O saldo inicial já inclui o que aconteceu antes.` }
  if (!f.falta || !f.id) return 'mudou'
  // Só grava se o que já foi pago ainda for o que a pessoa viu: dois pagando juntos não pagam em dobro.
  await env.DB.batch([
    garantirFatura(env, f.cartao, somarMeses(f.month, 1)),
    env.DB.prepare(`INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, created_by, created_at, invoice_id)
      SELECT ?1, 'pagamento', 'confirmado', ?2, ?3, ?4, ?5, ?6, '', ?5, ?7, ?8 WHERE coalesce((SELECT sum(amount) FROM transactions WHERE invoice_id = ?8 AND kind = 'pagamento' AND deleted_at IS NULL), 0) = ?9 ON CONFLICT DO NOTHING`)
      .bind(client_id, date, amount, a.id, s.user_id, `Fatura ${f.cartao.name}`, agora(), f.id, b('pago') === '' ? f.pago : +b('pago')),
  ])
  return await achar() ?? 'mudou'
}

// ---------- conferência ----------
/** Guarda o total do banco e as marcas; dá para sair e continuar em outro aparelho. */
export async function marcar(env: Env, f: Fatura, b: Bruto, ids: number[], todos: boolean): Promise<Erro | 'conflito' | undefined> {
  const total = b('total') ? saldo(b('total'), b('negativo') === '1') : null
  if (total === undefined) return { erro: 'Informe o total que o banco mostra, como 2.340,00.' }
  if (f.checked_at) return { erro: 'Esta fatura já foi conferida.' }
  // A versão da tela impede que uma página antiga desmarque o que a outra pessoa marcou.
  const r = await env.DB.batch([
    env.DB.prepare(`UPDATE invoices SET informed_total = ?, ${VERSAO} WHERE id = ?`).bind(total, +b('versao'), f.id),
    env.DB.prepare(`UPDATE transactions SET checked = iif(?1 OR id IN (SELECT value FROM json_each(?2)), 1, 0) WHERE invoice_id = ?3 AND kind <> 'pagamento' AND status = 'confirmado' AND deleted_at IS NULL`).bind(todos ? 1 : 0, JSON.stringify(ids), f.id),
  ]).catch(conflito)
  return r === 'conflito' ? r : undefined
}
/** Tudo o que veio antes desta fatura no cartão: se mudar, o saldo anterior também muda. */
const PASSADO = `(SELECT coalesce(sum(iif(t.kind = 'pagamento', -7919 * t.amount, iif(t.kind = 'estorno', -t.amount, t.amount))), 0) FROM transactions t JOIN invoices i ON i.id = t.invoice_id WHERE i.card_id = ? AND i.month < ? AND t.status = 'confirmado' AND t.deleted_at IS NULL)`
export async function concluir(env: Env, s: Sessao, vista: Fatura, ajustar: boolean, visto: number): Promise<Erro | 'conflito' | undefined> {
  const passado = (await env.DB.prepare(`SELECT ${PASSADO} v`).bind(vista.card_id, vista.month).first<{ v: number }>())!.v
  const f = (await fatura(env, vista.card_id, vista.month))!.f
  if (f.version !== vista.version) return 'conflito'
  const itens = (await itensDaFatura(env, f.id)).filter(i => i.kind !== 'pagamento' && i.status === 'confirmado'), faltam = itens.filter(i => !i.checked).length
  if (f.checked_at) return 'conflito'
  if (hoje() < f.closing_date) return { erro: 'Esta fatura ainda está aberta. Confira depois que ela fechar.' }
  if (f.informed_total === null) return { erro: 'Informe o total que o banco mostra.' }
  if (faltam) return { erro: `${faltam === 1 ? 'Falta 1 decisão' : `Faltam ${faltam} decisões`}: marque, mova para a próxima fatura ou exclua.` }
  const diferencaTotal = f.informed_total - f.total
  if (diferencaTotal && (!ajustar || visto !== diferencaTotal)) return { erro: 'A diferença ainda não é zero.' }
  const [seguinte] = await mesesLivres(env, f.cartao, somarMeses(f.month, 1), 1)
  const r = await env.DB.batch([
    // O que ainda não foi confirmado não está nesta fatura: segue para a próxima, onde poderá ser confirmado.
    garantirFatura(env, f.cartao, seguinte),
    env.DB.prepare("UPDATE transactions SET invoice_id = (SELECT id FROM invoices WHERE card_id = ? AND month = ?), moved = 1, version = version + 1 WHERE invoice_id = ? AND status <> 'confirmado' AND deleted_at IS NULL").bind(f.card_id, seguinte, f.id),
    ...(diferencaTotal ? [inserir(env, s, { client_id: crypto.randomUUID(), kind: 'ajuste', status: 'confirmado', date: hoje(), amount: diferencaTotal, account_id: null, to_account_id: null, user_id: s.user_id, description: 'Ajuste da conferência', name_key: '', category_id: null, category_source: null, fatura: { card_id: f.card_id, month: f.month }, moved: 1 })] : []),
    env.DB.prepare("UPDATE transactions SET checked = 1 WHERE invoice_id = ? AND kind = 'ajuste' AND deleted_at IS NULL").bind(f.id),
    // Se alguém mexeu na fatura nesse meio-tempo, a soma ou as marcas não batem e nada é gravado.
    env.DB.prepare(`UPDATE invoices SET checked_at = ?1, checked_by = ?2, version = iif(version = ?3 AND checked_at IS NULL AND ${PASSADO.replace('card_id = ?', 'card_id = ?6').replace('month < ?', 'month < ?7')} = ?8
      AND NOT EXISTS (SELECT 1 FROM transactions WHERE invoice_id = ?4 AND kind <> 'pagamento' AND status = 'confirmado' AND deleted_at IS NULL AND checked = 0)
      AND (SELECT coalesce(sum(${SINAL}), 0) FROM transactions WHERE invoice_id = ?4 AND kind <> 'pagamento' AND status = 'confirmado' AND deleted_at IS NULL) = ?5, version + 1, NULL) WHERE id = ?4`)
      .bind(agora(), s.user_id, f.version, f.id, f.informed_total - f.anterior, f.card_id, f.month, passado),
  ]).catch(conflito)
  return r === 'conflito' ? r : undefined
}
/** Destrava a fatura; o ajuste sai, porque será refeito se ainda for preciso. */
export const reabrirFatura = (env: Env, s: Sessao, id: number) => env.DB.batch([
  env.DB.prepare('UPDATE invoices SET checked_at = NULL, checked_by = NULL, version = version + 1 WHERE id = ? AND checked_at IS NOT NULL').bind(id),
  env.DB.prepare("UPDATE transactions SET deleted_at = ?1, updated_by = ?2, updated_at = ?1, version = version + 1 WHERE invoice_id = ?3 AND kind = 'ajuste' AND deleted_at IS NULL").bind(agora(), s.user_id, id),
])
