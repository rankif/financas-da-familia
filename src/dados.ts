import { agora, type Sessao } from './auth.ts'
import { calcularTudo, cartoes, garantirFatura, mesesLivres, mesLivre, type Cartao } from './cartoes.ts'
import { dividir, mesmoDia } from './domain/cards.ts'
import { categoriaPeloHistorico, generico, limparNome, type Exemplo } from './domain/categorize.ts'
import { HORIZONTE, Calendarios, dataValida, diferenca, fimDoMes, grupo, hoje, inicioDoPeriodo, ocorrencias, REGRAS, somarDias, somarMeses, type Feriado, type Ocorrencia, type Regra } from './domain/dates.ts'
import { centavos, saldo } from './domain/dinheiro.ts'
import type { Filtro } from './situacao.ts'

export type TipoConta = 'corrente' | 'poupanca' | 'dinheiro' | 'beneficio' | 'caixinha'
export type Tipo = 'gasto' | 'receita' | 'transferencia' | 'ajuste' | 'estorno' | 'pagamento' | 'antes'
export type Conta = { id: number; name: string; kind: TipoConta; bank: string; opening_balance: number; opening_date: string; is_free: number; parent_id: number | null; available_from: string | null; archived_at: number | null; version: number; safety_margin: number; balance: number; last_check: string | null }
export type Categoria = { id: number; name: string; kind: 'gasto' | 'receita'; color: string; hint: string; archived_at: number | null; version: number }
export type Pessoa = { id: number; name: string }
export type Lancamento = {
  id: number; client_id: string; kind: Tipo; status: 'previsto' | 'confirmado' | 'pulado'; date: string; amount: number; account_id: number | null; to_account_id: number | null; user_id: number
  description: string; name_key: string; category_id: number | null; category_source: string | null; recurrence_id: number | null; period: string | null; version: number
  created_by: number; updated_by: number | null; updated_at: number | null; deleted_at: number | null
  conta: string; destino: string | null; categoria: string | null; cor: string | null; pessoa: string; autor: string; editor: string | null; travado: number
  invoice_id: number | null; card_id: number | null; fatura: string | null; conferida: number; purchase_id: number | null; installment: number | null; parcelas: number | null; repeated: number; moved: number; checked: number; to_checked: number; no_banco: number; falta_banco: number; paga: number; ai_probability: number | null
}
export type Recorrencia = Regra & { id: number; client_id: string; created_at: number; kind: 'gasto' | 'receita' | 'transferencia'; description: string; amount: number; account_id: number | null; card_id: number | null; to_account_id: number | null; category_id: number | null; user_id: number; version: number; conta: string; destino: string | null; categoria_arquivada: number | null }

export const linhas = async <T>(q: D1PreparedStatement) => (await q.all<T>()).results

// ---------- leitura ----------
/** Saldo da conta `a`: o inicial mais o confirmado desde que ela começou. Uma transferência de antes conta só na outra conta: aqui, o saldo inicial já a inclui. */
const SALDO = `(a.opening_balance
    + coalesce((SELECT sum(CASE WHEN t.kind IN ('gasto', 'transferencia', 'pagamento') THEN -t.amount ELSE t.amount END) FROM transactions t WHERE t.account_id = a.id AND t.date >= a.opening_date AND t.status = 'confirmado' AND t.deleted_at IS NULL), 0)
    + coalesce((SELECT sum(t.amount) FROM transactions t WHERE t.to_account_id = a.id AND t.date >= a.opening_date AND t.status = 'confirmado' AND t.deleted_at IS NULL), 0))`
/** Dentro de um lote, desfaz tudo se o saldo não for mais o que a pessoa viu. */
export const saldoIntacto = (env: Env, a: Conta) => env.DB.prepare(`UPDATE accounts AS a SET version = iif(${SALDO} = ?, version, NULL) WHERE id = ?`).bind(a.balance, a.id)
export const contas = (env: Env, arquivadas = false) => linhas<Conta>(env.DB.prepare(`SELECT a.*, ${SALDO} AS balance,
  (SELECT max(b.date) FROM balance_checks b WHERE b.account_id = a.id) AS last_check
  FROM accounts a WHERE a.archived_at IS ${arquivadas ? 'NOT ' : ''}NULL
  ORDER BY CASE a.kind WHEN 'corrente' THEN 1 WHEN 'dinheiro' THEN 2 WHEN 'poupanca' THEN 3 WHEN 'beneficio' THEN 4 ELSE 5 END, a.name COLLATE NOCASE`))
export const conta = async (env: Env, id: number) => [...await contas(env), ...await contas(env, true)].find(a => a.id === id)
export const totais = (cs: Conta[]) => {
  const soma = (f: (a: Conta) => boolean) => cs.filter(f).reduce((t, a) => t + a.balance, 0)
  return { livre: soma(a => !!a.is_free), guardado: soma(a => a.kind === 'caixinha'), beneficio: soma(a => a.kind === 'beneficio'), temBeneficio: cs.some(a => a.kind === 'beneficio') }
}
export const categorias = (env: Env, todas = false) => linhas<Categoria>(env.DB.prepare(`SELECT * FROM categories ${todas ? '' : 'WHERE archived_at IS NULL'} ORDER BY kind, name = 'Outros', name = 'Outras receitas', name`))
export const pessoas = (env: Env) => linhas<Pessoa>(env.DB.prepare('SELECT id, name FROM users ORDER BY name'))
export const feriados = (env: Env) => linhas<Feriado & { id: number; name: string }>(env.DB.prepare('SELECT * FROM holidays ORDER BY date'))
export const anosCompletos = async (env: Env) => (await linhas<{ year: number }>(env.DB.prepare('SELECT year FROM work_calendars'))).map(x => x.year)
export const calendarios = async (env: Env) => new Calendarios(...await Promise.all([feriados(env), anosCompletos(env)]))
export const recorrencias = (env: Env) => linhas<Recorrencia>(env.DB.prepare(`SELECT r.*, coalesce(a.name, k.name) AS conta, d.name AS destino, c.archived_at AS categoria_arquivada,
  EXISTS (SELECT 1 FROM recurrences x WHERE x.previous_id = r.id) AS dividida FROM recurrences r
  LEFT JOIN accounts a ON a.id = r.account_id LEFT JOIN cards k ON k.id = r.card_id LEFT JOIN accounts d ON d.id = r.to_account_id LEFT JOIN categories c ON c.id = r.category_id ORDER BY r.id`))

/** Cada lado precisa ter sido visto no banco dele. Dinheiro em espécie não tem banco, e o que é de antes da conta começar já está no saldo inicial. */
const LADO = (a: string, marca: string) => `(${a}.id IS NULL OR ${a}.kind = 'dinheiro' OR t.date < ${a}.opening_date OR t.${marca} = 1)`
const VISTO = `(${LADO('a', 'checked')} AND ${LADO('d', 'to_checked')})`, NA_CONTA = "t.account_id IS NOT NULL AND t.status = 'confirmado'"
const FALTA_BANCO = `(${NA_CONTA} AND NOT ${VISTO})`
const LANCAMENTO = `SELECT t.*, ${FALTA_BANCO} AS falta_banco, (${NA_CONTA} AND ${VISTO} AND (t.checked = 1 AND a.kind <> 'dinheiro' OR t.to_checked = 1 AND d.kind <> 'dinheiro')) AS no_banco, coalesce(a.name, k.name) AS conta, iif(t.kind = 'pagamento', 'fatura ' || k.name, d.name) AS destino,
  i.card_id, i.month AS fatura, (i.checked_at IS NOT NULL) AS conferida, pu.installments AS parcelas,
  EXISTS (SELECT 1 FROM transactions g WHERE g.invoice_id = i.id AND g.kind = 'pagamento' AND g.deleted_at IS NULL) AS paga, c.name AS categoria, c.color AS cor, p.name AS pessoa, u.name AS autor, e.name AS editor,
  (a.archived_at IS NOT NULL OR d.archived_at IS NOT NULL OR k.archived_at IS NOT NULL) AS travado
  FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id LEFT JOIN invoices i ON i.id = t.invoice_id LEFT JOIN cards k ON k.id = i.card_id LEFT JOIN purchases pu ON pu.id = t.purchase_id LEFT JOIN accounts d ON d.id = t.to_account_id LEFT JOIN categories c ON c.id = t.category_id
  JOIN users p ON p.id = t.user_id JOIN users u ON u.id = t.created_by LEFT JOIN users e ON e.id = t.updated_by`
export const previstosAte = (env: Env, ate: string) => linhas<Lancamento>(env.DB.prepare(`${LANCAMENTO} WHERE t.status = 'previsto' AND t.deleted_at IS NULL AND t.date <= ?`).bind(ate))
/** `onde` é sempre texto fixo do código; valores vão em `v`. */
export const lancamentosOnde = (env: Env, onde: string, ...v: (string | number)[]) => linhas<Lancamento>(env.DB.prepare(`${LANCAMENTO} WHERE ${onde} ORDER BY t.date, t.id`).bind(...v))
export const lancamento = (env: Env, id: number) => env.DB.prepare(`${LANCAMENTO} WHERE t.id = ?`).bind(id).first<Lancamento>()

export type Filtros = { mes?: string; q?: string; categoria?: string; pessoa?: string; conta?: string; situacao?: Filtro }
export const LIMITE_LISTA = 300
/** `pagas`: faturas já quitadas, para os filtros que dependem delas. */
export function listar(env: Env, f: Filtros, pagas: number[] = []) {
  const onde = ["t.deleted_at IS NULL AND t.status <> 'pulado'"], v: (string | number)[] = []
  const filtro = (sql: string, ...x: (string | number)[]) => { onde.push(sql); v.push(...x) }
  if (f.mes) filtro('t.date BETWEEN ? AND ?', `${f.mes}-01`, fimDoMes(f.mes))
  if (f.q) filtro("(instr(lower(t.description), lower(?)) > 0 OR (? <> '' AND instr(t.name_key, ?) > 0))", f.q, limparNome(f.q), limparNome(f.q))
  if (f.categoria === 'sem') filtro("t.category_id IS NULL AND t.kind IN ('gasto', 'receita', 'estorno')")
  else if (f.categoria) filtro('t.category_id = ?', +f.categoria)
  if (f.pessoa) filtro('t.user_id = ?', +f.pessoa)
  if (f.conta?.startsWith('k')) filtro('i.card_id = ?', +f.conta.slice(1))
  else if (f.conta) filtro('? IN (t.account_id, t.to_account_id)', +f.conta)
  const daFatura = (sim: string) => `t.invoice_id ${sim}IN (SELECT value FROM json_each(?))`
  if (f.situacao === 'quitados') filtro(`t.status = 'confirmado' AND iif(t.account_id IS NULL, ${daFatura('')}, t.kind <> 'ajuste')`, JSON.stringify(pagas))
  if (f.situacao === 'fatura') filtro(`t.account_id IS NULL AND (t.status = 'previsto' OR ${daFatura('NOT ')})`, JSON.stringify(pagas))
  if (f.situacao === 'banco') filtro(FALTA_BANCO)
  return linhas<Lancamento>(env.DB.prepare(`${LANCAMENTO} WHERE ${onde.join(' AND ')} ORDER BY t.date DESC, t.id DESC LIMIT ${LIMITE_LISTA}`).bind(...v))
}
export const lancamentosPorId = async (env: Env, ids: number[]) => { const l = await linhas<Lancamento>(env.DB.prepare(`${LANCAMENTO} WHERE t.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))), m = new Map(l.map(x => [x.id, x])); return ids.flatMap(i => m.get(i) ?? []) }
export const excluidos = (env: Env) => linhas<Lancamento>(env.DB.prepare(`${LANCAMENTO} WHERE t.deleted_at IS NOT NULL AND t.status <> 'pulado' AND (t.purchase_id IS NULL OR t.installment = pu.first_installment) ORDER BY t.deleted_at DESC LIMIT ${LIMITE_LISTA}`))
export const semCategoria = (env: Env) => linhas<Lancamento>(env.DB.prepare(`${LANCAMENTO} WHERE t.deleted_at IS NULL AND t.status = 'confirmado' AND t.kind IN ('gasto', 'receita', 'estorno') AND (t.category_id IS NULL OR (t.ai_probability IS NOT NULL AND c.archived_at IS NOT NULL)) AND (t.purchase_id IS NULL OR t.installment = pu.first_installment) ORDER BY t.date DESC, t.id DESC LIMIT ${LIMITE_LISTA}`))
export const contaSemCategoria = async (env: Env, id: number) => !!await env.DB.prepare("SELECT 1 FROM transactions WHERE account_id = ? AND deleted_at IS NULL AND status = 'confirmado' AND kind IN ('gasto', 'receita', 'estorno') AND (category_id IS NULL OR ai_probability IS NOT NULL) LIMIT 1").bind(id).first()
export const faltaCategoria = (l: Lancamento) => ['gasto', 'receita', 'estorno'].includes(l.kind) && l.status === 'confirmado' && (l.category_id === null || l.ai_probability !== null)
/** Categorias que a IA sugeriu e ninguém confirmou. */
export const sugestoes = (env: Env) => linhas<Lancamento>(env.DB.prepare(`${LANCAMENTO} WHERE t.ai_probability IS NOT NULL AND t.deleted_at IS NULL AND t.status <> 'pulado' AND c.archived_at IS NULL AND (t.purchase_id IS NULL OR t.installment = pu.first_installment) ORDER BY t.date DESC, t.id DESC LIMIT ${LIMITE_LISTA}`))
export const parecidos = (env: Env, l: Lancamento) => linhas<Lancamento>(env.DB.prepare(`${LANCAMENTO} WHERE t.deleted_at IS NULL AND t.status <> 'pulado' AND t.id <> ? AND t.kind = ? AND t.amount = ? AND t.date = ? AND t.account_id IS ? AND t.to_account_id IS ? AND i.card_id IS ? AND (t.purchase_id IS NULL OR t.purchase_id IS NOT ?)`)
  .bind(l.id, l.kind, l.amount, l.date, l.account_id, l.to_account_id, l.card_id, l.purchase_id))

export type Gasto = { id: number | string | null; name: string | null; color: string | null; atual: number; anterior: number }
export type Visao = 'compra' | 'pagamento'
const LINHA: Record<string, string> = { ajuste: 'Ajustes de fatura', antes: 'Antes do app', a_mais: 'Pago a mais' }
/** No mês corrente, compara com o anterior até o mesmo dia. "Por pagamento" abre cada fatura paga nas suas categorias. */
export async function gastosDoMes(env: Env, mes: string, visao: Visao = 'compra', dia = hoje()) {
  const anterior = somarMeses(mes, -1), corrente = mes === dia.slice(0, 7), ate = corrente ? dia : fimDoMes(mes), fim = fimDoMes(anterior)
  const mesmoDia = `${anterior}-${dia.slice(8)}`, ateAnterior = corrente && mesmoDia < fim ? mesmoDia : fim, de = `${mes}-01`, deAnterior = `${anterior}-01`
  const estimativas = visao === 'compra' && mes >= dia.slice(0, 7) ? linhas<{ c: number; name: string; color: string; v: number }>(env.DB.prepare('SELECT c.id c, c.name, c.color, sum(e.amount) v FROM estimates e JOIN categories c ON c.id = e.category_id LEFT JOIN accounts a ON a.id = e.account_id LEFT JOIN cards k ON k.id = e.card_id WHERE c.archived_at IS NULL AND a.archived_at IS NULL AND k.archived_at IS NULL GROUP BY 1')) : []
  const gastos = linhas<Gasto>(env.DB.prepare(`SELECT c.id, c.name, c.color, sum(iif(t.date >= ?1, iif(t.kind = 'estorno', -t.amount, t.amount), 0)) AS atual, sum(iif(t.date < ?1, iif(t.kind = 'estorno', -t.amount, t.amount), 0)) AS anterior
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.kind IN ('gasto', 'estorno') AND t.status = 'confirmado' AND t.deleted_at IS NULL AND (t.date BETWEEN ?1 AND ?2 OR t.date BETWEEN ?3 AND ?4)
      ${visao === 'pagamento' ? 'AND t.invoice_id IS NULL' : ''} GROUP BY c.id`).bind(de, ate, deAnterior, ateAnterior))
  const [itens, est] = await Promise.all([gastos, estimativas])
  if (visao === 'pagamento') {
    const nomes = await categorias(env, true)
    for (const { pagos } of (await calcularTudo(env, dia)).values()) for (const p of pagos) {
      const agora = p.data >= de && p.data <= ate, antes = p.data >= deAnterior && p.data <= ateAnterior
      if (!agora && !antes) continue
      const id = p.chave === 'sem' ? null : p.chave
      let g = itens.find(x => x.id === id)
      if (!g) { const c = nomes.find(x => x.id === id); itens.push(g = { id, name: c?.name ?? LINHA[String(id)] ?? null, color: c?.color ?? null, atual: 0, anterior: 0 }) }
      if (agora) g.atual += p.valor
      else g.anterior += p.valor
    }
  }
  // Só "Por compra" se compara com o estimado; categoria estimada aparece mesmo sem gasto.
  const estimado = new Map<number, number>()
  for (const e of est) {
    estimado.set(e.c, e.v)
    if (!itens.some(x => x.id === e.c)) itens.push({ id: e.c, name: e.name, color: e.color, atual: 0, anterior: 0 })
  }
  itens.sort((a, b) => b.atual - a.atual || b.anterior - a.anterior)
  return { mes, visao, ate, ateAnterior, estimado, itens: itens.filter(g => g.atual || g.anterior || estimado.has(g.id as number)), total: itens.reduce((t, g) => t + g.atual, 0), totalAnterior: itens.reduce((t, g) => t + g.anterior, 0) }
}

// ---------- pendências ----------
export type Pendencia = { data: string; atrasado: boolean; provavel: boolean; kind: Tipo; description: string; amount: number; conta: string; destino: string | null } & ({ rec: Recorrencia; periodo: string; id?: undefined; lanc?: undefined } | { id: number; lanc: Lancamento; rec?: undefined })
/** O que já venceu e espera confirmação, e o que vence até `ate`; o agendado, até `agendados`. */
export async function pendencias(env: Env, ate: string, dia = hoje(), agendados = ate) {
  const [recs, cal, gravadas, previstos] = await Promise.all([
    recorrencias(env), calendarios(env),
    linhas<{ k: string }>(env.DB.prepare("SELECT recurrence_id || '|' || period AS k FROM transactions WHERE recurrence_id IS NOT NULL AND deleted_at IS NULL")),
    previstosAte(env, agendados),
  ])
  const feitas = new Set(gravadas.map(x => x.k)), lista: Pendencia[] = []
  for (const r of recs) for (const o of ocorrencias(r, cal, ate))
    if (!feitas.has(`${r.id}|${o.periodo}`)) lista.push({ ...o, atrasado: o.data < dia, kind: r.kind, description: r.description, amount: r.amount, conta: r.conta, destino: r.destino, rec: r })
  for (const t of previstos) lista.push({ id: t.id, lanc: t, data: t.date, atrasado: t.date < dia, provavel: false, kind: t.kind, description: t.description, amount: t.amount, conta: t.conta, destino: t.destino })
  lista.sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0))
  return { aConfirmar: lista.filter(p => p.data <= dia), proximos: lista.filter(p => p.data > dia), temRecorrencia: recs.length > 0 }
}
export type Recorrente = Extract<Pendencia, { rec: Recorrencia }>
/** Contas sem conferência há mais de 15 dias; caixinhas, há mais de 1 mês. */
export const semConferir = (cs: Conta[], dia = hoje()) => cs.filter(a => a.kind !== 'dinheiro' && diferenca(dia, a.last_check ?? a.opening_date) > (a.kind === 'caixinha' ? 31 : 15))
export async function faltaCalendario(env: Env, dia = hoje()) {
  if (dia.slice(5, 7) !== '12') return
  const ano = +dia.slice(0, 4) + 1, [usa, completos] = await Promise.all([env.DB.prepare("SELECT 1 FROM recurrences WHERE calendar = 'trabalho' AND (end_date IS NULL OR end_date > ?)").bind(dia).first(), anosCompletos(env)])
  return usa && !completos.includes(ano) ? ano : undefined
}

// ---------- entrada de lançamento ----------
export type Bruto = (campo: string) => string
type Erro = { erro: string }
const id = (s: string) => (/^\d{1,15}$/.test(s) ? +s : 0)

/**
 * Confere valor, conta ou cartão, categoria e pessoa. No campo `conta`, "k3" é o cartão 3.
 * `antes` permite manter uma categoria já arquivada.
 */
async function conferir(env: Env, tipo: string, b: Bruto, antes?: { category_id: number | null }) {
  const base = (['gasto', 'receita', 'transferencia', 'estorno'] as const).find(k => k === tipo), kind = base === 'gasto' && b('estorno') === '1' ? 'estorno' : base
  if (!kind) return { erro: 'Escolha gasto, receita ou transferência.' }
  const amount = centavos(b('valor'))
  if (!amount) return { erro: 'Informe um valor maior que zero, como 45,90.' }
  const ativas = await contas(env), noCartao = b('conta').startsWith('k')
  const origem = ativas.find(a => a.id === id(b('conta'))), cartao = noCartao ? (await cartoes(env)).find(k => k.id === id(b('conta').slice(1))) : undefined
  if (!origem && !cartao) return { erro: 'Escolha uma conta ou cartão ativo.' }
  if (cartao && kind !== 'gasto' && kind !== 'estorno') return { erro: 'No cartão entram gastos e estornos. Para pagar a fatura, use a tela dela.' }
  const destino = kind === 'transferencia' ? ativas.find(a => a.id === id(b('destino'))) : undefined
  if (kind === 'transferencia' && (!destino || destino.id === origem?.id)) return { erro: 'Escolha duas contas diferentes.' }
  const pessoa = (await pessoas(env)).find(p => p.id === id(b('pessoa')))
  if (!pessoa) return { erro: 'Escolha quem fez o lançamento.' }
  const grupoCat = kind === 'receita' ? 'receita' : 'gasto', escolhida = kind === 'transferencia' ? '' : b(`categoria_${grupoCat}`)
  const categoria = escolhida ? (await categorias(env, true)).find(x => x.id === id(escolhida)) : undefined
  if (escolhida && (!categoria || categoria.kind !== grupoCat || (categoria.archived_at && categoria.id !== antes?.category_id))) return { erro: 'Escolha uma categoria ativa.' }
  const description = b('descricao').replace(/\s+/g, ' ')
  if ([...description].length > 80) return { erro: 'Use até 80 caracteres na descrição.' }
  return { kind, amount, origem, destino, cartao, account_id: origem?.id ?? null, card_id: cartao?.id ?? null, to_account_id: destino?.id ?? null, user_id: pessoa.id, category_id: categoria?.id ?? null, description, name_key: limparNome(description) }
}
function problemaData(date: string, cs: (Conta | undefined)[], dia: string) {
  if (!dataValida(date)) return 'Informe uma data válida.'
  if (diferenca(date, dia) > 5 * 366) return 'A data está longe demais.'
  if (diferenca(dia, date) > 800) return 'A data é antiga demais.'
  const c = cs.find(a => a && date < a.opening_date)
  if (c) return `${c.name} começou em ${c.opening_date.split('-').reverse().join('/')}. O saldo inicial já inclui o que aconteceu antes.`
}
/** Nomes cuja categoria alguém escolheu, do mais recente ao mais antigo. */
export const historico = (env: Env, kind: Tipo) => linhas<Exemplo>(env.DB.prepare(`SELECT t.name_key, t.category_id FROM transactions t JOIN categories c ON c.id = t.category_id
    WHERE t.category_source = 'manual' AND t.deleted_at IS NULL AND t.name_key <> '' AND c.kind = ? AND c.archived_at IS NULL
    ORDER BY coalesce(t.updated_at, t.created_at) DESC, t.id DESC LIMIT 3000`).bind(kind === 'receita' ? 'receita' : 'gasto'))
async function categoriaAutomatica(env: Env, kind: Tipo, nome: string) {
  return !nome || (kind !== 'gasto' && kind !== 'receita' && kind !== 'estorno') ? null : categoriaPeloHistorico(nome, await historico(env, kind))
}
export const comCategoria = async (env: Env, d: { kind: Tipo; category_id: number | null; name_key: string }) => {
  const category_id = d.category_id ?? await categoriaAutomatica(env, d.kind, d.name_key)
  return { category_id, category_source: d.category_id ? 'manual' : category_id ? 'historico' : null }
}

type Novo = { client_id: string; kind: Tipo; status: string; date: string; amount: number; account_id: number | null; to_account_id: number | null; user_id: number; description: string; name_key: string; category_id: number | null; category_source: string | null; recurrence_id?: number | null; period?: string | null; fatura?: { card_id: number; month: string } | null; compra?: string; installment?: number; moved?: number; repeated?: number }
/** A fatura já deve existir (`garantirFatura` no mesmo lote). `compra` é o client_id da compra parcelada. */
export const inserir = (env: Env, s: { user_id: number }, n: Novo) => env.DB.prepare(`INSERT INTO transactions
  (client_id, kind, status, date, amount, account_id, to_account_id, user_id, description, name_key, category_id, category_source, recurrence_id, period, created_by, created_at, invoice_id, purchase_id, installment, moved, repeated)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT id FROM invoices WHERE card_id = ? AND month = ?), (SELECT id FROM purchases WHERE client_id = ?), ?, ?, ?) ON CONFLICT DO NOTHING`)
  .bind(n.client_id, n.kind, n.status, n.date, n.amount, n.account_id, n.to_account_id, n.user_id, n.description, n.name_key, n.category_id, n.category_source, n.recurrence_id ?? null, n.period ?? null, s.user_id, agora(),
    n.fatura?.card_id ?? null, n.fatura?.month ?? null, n.compra ?? null, n.installment ?? null, n.moved ?? 0, n.repeated ?? 0)

/** O do formulário, para que um toque repetido não crie dois; se vier estragado, um novo. */
export const identificador = (s: string) => (UUID.test(s) ? s : crypto.randomUUID())
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
/** Parcelas da `primeira` até a última, uma em cada fatura de `meses`. */
export function parcelas(env: Env, s: { user_id: number }, cartao: Cartao, x: { client_id: string; date: string; valores: number[]; primeira: number; meses: string[]; moved?: number }, base: Omit<Novo, 'client_id' | 'date' | 'amount' | 'status' | 'account_id' | 'to_account_id'>) {
  return x.valores.flatMap((amount, i) => {
    const month = x.meses[i], k = x.primeira + i
    return [garantirFatura(env, cartao, month), inserir(env, s, { ...base, client_id: `${x.client_id}:${k}`, amount, date: mesmoDia(x.date, k - 1), status: 'confirmado', account_id: null, to_account_id: null, fatura: { card_id: cartao.id, month }, compra: x.client_id, installment: k, moved: x.moved })]
  })
}
export const novaCompra = (env: Env, s: { user_id: number }, c: { client_id: string; card_id: number; date: string; total: number; installments: number; first: number }) => env.DB.prepare('INSERT INTO purchases (client_id, card_id, date, total, installments, first_installment, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  .bind(c.client_id, c.card_id, c.date, c.total, c.installments, c.first, s.user_id, agora())
export const MAX_PARCELAS = 48
const quantasParcelas = (b: Bruto) => (!b('parcelas') ? 1 : /^\d{1,2}$/.test(b('parcelas')) && +b('parcelas') >= 1 && +b('parcelas') <= MAX_PARCELAS ? +b('parcelas') : undefined)

/** Grava uma vez só: o mesmo `client_id` devolve sempre o mesmo lançamento. */
export async function lancar(env: Env, s: { user_id: number }, b: Bruto, repeated = 0): Promise<{ id: number } | Erro> {
  const client_id = b('client_id').toLowerCase()
  if (!UUID.test(client_id)) return { erro: 'Lançamento sem identificador. Recarregue a página.' }
  const achar = () => env.DB.prepare('SELECT id FROM transactions WHERE client_id = ?1 OR purchase_id = (SELECT id FROM purchases WHERE client_id = ?1) ORDER BY installment LIMIT 1').bind(client_id).first<{ id: number }>()
  const ja = await achar()
  if (ja) return ja
  const d = await conferir(env, b('tipo'), b), dia = hoje(), date = b('data')
  if (d.erro !== undefined) return { erro: d.erro }
  const problema = problemaData(date, [d.origem, d.destino], dia)
  if (problema) return { erro: b('falta') === '1' && dataValida(date) && date < dia ? `${problema} Se ainda vai ser pago ou recebido, use a data de hoje ou a que você espera.` : problema }
  const cat = await comCategoria(env, d), status = date > dia || (d.origem && b('falta') === '1') ? 'previsto' : 'confirmado'
  if (!d.cartao) await inserir(env, s, { ...d, ...cat, client_id, date, status, repeated }).run()
  else {
    const n = quantasParcelas(b), cartao = d.cartao, mes = await mesLivre(env, cartao, date)
    if (n === undefined) return { erro: `Use de 1 a ${MAX_PARCELAS} parcelas.` }
    if (n > 1 && (d.kind === 'estorno' || status === 'previsto')) return { erro: d.kind === 'estorno' ? 'Um estorno não é parcelado.' : 'Para parcelar, a data da compra deve ser hoje ou antes.' }
    if (d.amount < n) return { erro: 'O valor é pequeno demais para tantas parcelas.' }
    const meses = await mesesLivres(env, cartao, mes, n)
    await gravar(() => env.DB.batch(n === 1
      ? [garantirFatura(env, cartao, mes), inserir(env, s, { ...d, ...cat, client_id, date, status, repeated, account_id: null, fatura: { card_id: cartao.id, month: mes } })]
      : [novaCompra(env, s, { client_id, card_id: cartao.id, date, total: d.amount, installments: n, first: 1 }), ...parcelas(env, s, cartao, { client_id, date, valores: dividir(d.amount, n), primeira: 1, meses }, { ...d, ...cat })]))
  }
  return (await achar())!
}
/** Um toque repetido pode chegar aqui duas vezes: o lote inteiro da segunda é desfeito, e quem chamou acha o primeiro. */
const gravar = async (f: () => Promise<unknown>) => { try { await f() } catch (e) { if (!/UNIQUE constraint failed: purchases/.test(String(e))) throw e } }
/** Devolve 'conflito' se outra pessoa tiver alterado antes. */
export async function editar(env: Env, s: Sessao, l: Lancamento, versao: number, b: Bruto): Promise<Erro | 'conflito' | undefined> {
  if (l.kind === 'ajuste' || l.kind === 'pagamento' || l.kind === 'antes') return { erro: 'Este item não pode ser editado. Exclua e lance de novo.' }
  if (l.purchase_id) return { erro: 'Esta é uma parcela. Edite a compra inteira.' }
  if (l.travado) return { erro: 'A conta ou o cartão está arquivado. Reative para alterar este lançamento.' }
  const d = await conferir(env, l.kind, b, l), dia = hoje(), date = b('data')
  if (d.erro !== undefined) return { erro: d.erro }
  const problema = problemaData(date, [d.origem, d.destino].filter(a => date !== l.date || (a?.id !== l.account_id && a?.id !== l.to_account_id)), dia)
  if (problema) return { erro: problema }
  // Deixar a sugestão do histórico como estava não é escolha de alguém; se o nome mudou, ela é refeita.
  const sugerida = (l.category_source === 'historico' || l.ai_probability !== null) && d.category_id === l.category_id, mantem = sugerida && d.name_key === l.name_key
  const cat = sugerida && d.name_key === l.name_key ? { category_id: l.category_id, category_source: l.category_source } : await comCategoria(env, sugerida ? { ...d, category_id: null } : d)
  // Só muda de fatura se a data ou o cartão mudou; assim, o que foi movido à mão fica onde está.
  const fica = d.cartao && d.cartao.id === l.card_id && date === l.date, mes = d.cartao ? (fica ? l.fatura! : await mesLivre(env, d.cartao, date)) : null
  // Mudou o que o banco mostra: precisa ser conferido de novo.
  const FICA = "amount = ?1 AND (?13 OR (?11 IS NULL AND account_id = ?2 AND to_account_id IS ?3 AND date = ?9 AND ?10 = 'confirmado'))"
  const r = await env.DB.batch([
    ...(d.cartao ? [garantirFatura(env, d.cartao, mes!)] : []),
    env.DB.prepare(`UPDATE transactions SET amount = ?1, account_id = ?2, to_account_id = ?3, user_id = ?4, description = ?5, name_key = ?6, category_id = ?7, category_source = ?8, date = ?9, status = ?10,
      invoice_id = (SELECT id FROM invoices WHERE card_id = ?11 AND month = ?12), checked = iif(${FICA}, checked, 0), to_checked = iif(${FICA}, to_checked, 0), moved = iif(?13, moved, 0), ai_probability = iif(?18, ai_probability, NULL),
      version = version + 1, updated_by = ?14, updated_at = ?15 WHERE id = ?16 AND version = ?17 AND deleted_at IS NULL`)
      .bind(d.amount, d.account_id, d.to_account_id, d.user_id, d.description, d.name_key, cat.category_id, cat.category_source, date, date > dia || (d.origem && b('falta') === '1') ? 'previsto' : 'confirmado', d.card_id, mes, fica ? 1 : 0, s.user_id, agora(), l.id, versao, mantem ? 1 : 0),
  ])
  return r.at(-1)!.meta.changes ? undefined : 'conflito'
}
export const mudar = async (env: Env, s: Sessao, id: number, sql: string, onde: string, ...v: (string | number | null)[]) => (await env.DB.prepare(`UPDATE transactions SET ${sql}, version = version + 1, updated_by = ?, updated_at = ?
  WHERE id = ? AND ${onde} AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id IN (transactions.account_id, transactions.to_account_id) AND a.archived_at IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM invoices i JOIN cards k ON k.id = i.card_id WHERE i.id = transactions.invoice_id AND k.archived_at IS NOT NULL)`).bind(...v, s.user_id, agora(), id).run()).meta.changes > 0
export const excluir = (env: Env, s: Sessao, id: number) => mudar(env, s, id, 'deleted_at = ?', 'deleted_at IS NULL AND purchase_id IS NULL', agora())
export const recuperar = (env: Env, s: Sessao, id: number) => mudar(env, s, id, 'deleted_at = NULL', `deleted_at IS NOT NULL AND purchase_id IS NULL AND NOT EXISTS (SELECT 1 FROM transactions o WHERE o.recurrence_id = transactions.recurrence_id AND o.period = transactions.period AND o.deleted_at IS NULL)`)
/** Confirma um previsto: vale a data prevista ou hoje, se for antes. No cartão, a fatura acompanha a data. */
export async function confirmar(env: Env, s: Sessao, id: number) {
  const l = await lancamento(env, id), dia = hoje()
  if (!l || l.status !== 'previsto' || l.deleted_at) return false
  const cartao = l.card_id ? (await cartoes(env)).find(k => k.id === l.card_id) : undefined
  if (!cartao || l.date <= dia) return mudar(env, s, id, "status = 'confirmado', date = min(date, ?)", "status = 'previsto' AND deleted_at IS NULL", dia)
  const mes = await mesLivre(env, cartao, dia)
  await garantirFatura(env, cartao, mes).run()
  return mudar(env, s, id, "status = 'confirmado', date = ?, invoice_id = (SELECT id FROM invoices WHERE card_id = ? AND month = ?)", "status = 'previsto' AND deleted_at IS NULL", dia, cartao.id, mes)
}
export const pularPrevisto = (env: Env, s: Sessao, id: number) => mudar(env, s, id, "status = iif(recurrence_id IS NULL, status, 'pulado'), deleted_at = iif(recurrence_id IS NULL, ?, NULL)", "status = 'previsto' AND deleted_at IS NULL", agora())
/** Desfaz um "Confirmar" ou "Pular", ou volta para a pagar. `era`: data que o agendado tinha antes de ser pago adiantado. O que já foi visto no banco não volta. */
export const reabrir = (env: Env, s: Sessao, id: number, era = '') => mudar(env, s, id, "status = 'previsto', checked = 0, date = iif(account_id IS NOT NULL AND ?1 > date, ?1, date)",
  "status IN ('confirmado', 'pulado') AND deleted_at IS NULL AND kind IN ('gasto', 'receita', 'transferencia', 'estorno') AND purchase_id IS NULL AND (account_id IS NULL OR (checked = 0 AND to_checked = 0))", dataValida(era) && diferenca(era, hoje()) <= 5 * 366 ? era : '')
export async function categorizar(env: Env, s: Sessao, l: Lancamento, categoria: string) {
  const c = (await categorias(env)).find(x => x.id === id(categoria) && x.kind === (l.kind === 'estorno' ? 'gasto' : l.kind))
  if (!c) return false
  // A categoria é da compra: vale para todas as parcelas.
  if (l.purchase_id) return (await env.DB.batch([
    env.DB.prepare('UPDATE purchases SET version = version + 1 WHERE id = ?').bind(l.purchase_id),
    env.DB.prepare("UPDATE transactions SET category_id = ?, category_source = 'manual', ai_probability = NULL, version = version + 1, updated_by = ?, updated_at = ? WHERE purchase_id = ? AND deleted_at IS NULL").bind(c.id, s.user_id, agora(), l.purchase_id),
  ]))[1].meta.changes > 0
  return await mudar(env, s, l.id, "category_id = ?, category_source = 'manual', ai_probability = NULL", 'deleted_at IS NULL', c.id)
}
/** Lançamentos de mesmo nome cuja categoria ninguém escolheu. */
const IRMAOS = `name_key = ?1 AND name_key <> '' AND kind = ?2 AND id <> ?3 AND (purchase_id IS NULL OR purchase_id IS NOT (SELECT purchase_id FROM transactions WHERE id = ?3)) AND category_id IS NOT ?4 AND coalesce(category_source, '') <> 'manual' AND deleted_at IS NULL`
export const irmaos = async (env: Env, l: Lancamento) => l.category_source !== 'manual' || generico(l.name_key) ? 0 : (await env.DB.prepare(`SELECT count(*) n FROM transactions WHERE ${IRMAOS}`).bind(l.name_key, l.kind, l.id, l.category_id).first<{ n: number }>())!.n
export const aplicarAosIrmaos = (env: Env, s: Sessao, l: Lancamento) => env.DB.batch([
  env.DB.prepare(`UPDATE purchases SET version = version + 1 WHERE id IN (SELECT purchase_id FROM transactions WHERE ${IRMAOS})`).bind(l.name_key, l.kind, l.id, l.category_id),
  env.DB.prepare(`UPDATE transactions SET category_id = ?4, category_source = 'manual', ai_probability = NULL, version = version + 1, updated_by = ?5, updated_at = ?6 WHERE ${IRMAOS}`)
  .bind(l.name_key, l.kind, l.id, l.category_id, s.user_id, agora()),
])

// ---------- recorrências ----------
export async function lerRecorrencia(env: Env, b: Bruto, antes?: Recorrencia) {
  const d = await conferir(env, b('tipo'), b, antes)
  if (d.erro !== undefined) return { erro: d.erro }
  if (!d.description) return { erro: 'Dê um nome, como Salário ou Conta de luz.' }
  const rule = REGRAS.find(r => r === b('regra')), inteiro = (campo: string, min: number, max: number) => { const n = /^\d{1,3}$/.test(b(campo)) ? +b(campo) : NaN; return n >= min && n <= max ? n : undefined }
  if (!rule) return { erro: 'Escolha quando se repete.' }
  if (antes && grupo(rule) !== grupo(antes.rule)) return { erro: 'Para trocar entre semanal, mensal e anual, encerre esta recorrência e cadastre outra.' }
  const n = rule === 'semanal' ? 1 : rule === 'semana_mes' ? inteiro('ordem', 1, 5) : inteiro('n', 1, rule === 'dia_util' || rule === 'util_fim' ? 15 : 31)
  if (n === undefined) return { erro: rule === 'dia_util' || rule === 'util_fim' ? 'O dia útil deve ser de 1 a 15.' : 'O dia deve ser de 1 a 31.' }
  const desloca = inteiro('desloca', 0, 30) ?? (b('desloca') ? undefined : 0), dia = hoje(), start_date = b('inicio') || dia, end_date = b('fim') || null
  if (desloca === undefined) return { erro: 'O deslocamento deve ser de 0 a 30 dias.' }
  if (d.kind === 'estorno') return { erro: 'Um estorno não se repete.' }
  const problema = problemaData(start_date, [d.origem, d.destino], dia)
  if (problema) return { erro: problema }
  if (end_date && (!dataValida(end_date) || end_date < start_date)) return { erro: 'O fim deve ser depois do início.' }
  const de = <T extends string>(campo: string, padrao: T, ...outros: T[]) => outros.find(x => x === b(campo)) ?? padrao
  const { origem: _o, destino: _d, cartao: _c, name_key: _n, kind, ...resto } = d
  const regra: Regra = {
    rule, n, weekday: inteiro('semana', 0, 6) ?? 1, month: inteiro('mes', 1, 12) ?? 1, offset_days: b('sentido') === 'depois' ? desloca : 0 - desloca, offset_unit: de('unidade', 'uteis', 'corridos'),
    non_business: de('nao_util', 'manter', 'antecipar', 'adiar'), calendar: de('calendario', 'bancos', 'trabalho'), start_date, end_date,
  }
  return { ...resto, kind, ...regra }
}
export type NovaRecorrencia = Exclude<Awaited<ReturnType<typeof lerRecorrencia>>, Erro>
const COLUNAS = ['kind', 'description', 'amount', 'account_id', 'card_id', 'to_account_id', 'category_id', 'user_id', 'rule', 'n', 'weekday', 'month', 'offset_days', 'offset_unit', 'non_business', 'calendar', 'start_date', 'end_date'] as const
/** `onde` é sempre texto fixo do código; valores vão em `v`. */
export const inserirRecorrencia = (env: Env, s: Sessao, r: NovaRecorrencia, client_id: string, anterior: { id: number; version: number } | null, onde = anterior ? { sql: 'EXISTS (SELECT 1 FROM recurrences WHERE id = ? AND version = ?)', v: [anterior.id, anterior.version] } : { sql: '1', v: [] as number[] }, em = agora()) => env.DB.prepare(`INSERT INTO recurrences (${COLUNAS.join(', ')}, client_id, previous_id, created_by, created_at)
  SELECT ${COLUNAS.map(() => '?').join(', ')}, ?, ?, ?, ? WHERE ${onde.sql} ON CONFLICT DO NOTHING`)
  .bind(...COLUNAS.map(k => r[k]), client_id, anterior?.id ?? null, s.user_id, em, ...onde.v)
export const criarRecorrencia = (env: Env, s: Sessao, r: NovaRecorrencia, client_id: string) => inserirRecorrencia(env, s, r, identificador(client_id), null).run()

/** "Esta e as próximas": encerra a atual antes de `periodo` e cria outra dali em diante. */
export async function mudarRecorrencia(env: Env, s: Sessao, atual: Recorrencia, versao: number, periodo: string, nova: NovaRecorrencia) {
  const inicio = inicioDoPeriodo(periodo)
  const r = await env.DB.batch([
    inserirRecorrencia(env, s, { ...nova, start_date: inicio }, crypto.randomUUID(), { id: atual.id, version: versao }),
    // O que já foi confirmado, corrigido ou pulado adiante passa para a nova, para não voltar como pendente.
    env.DB.prepare(`UPDATE transactions SET recurrence_id = (SELECT max(id) FROM recurrences WHERE previous_id = ?1) WHERE recurrence_id = ?1 AND period >= ?2 AND EXISTS (SELECT 1 FROM recurrences WHERE id = ?1 AND version = ?3)`).bind(atual.id, periodo, versao),
    env.DB.prepare('UPDATE recurrences SET end_date = ?, version = version + 1 WHERE id = ? AND version = ?').bind(somarDias(inicio, -1), atual.id, versao),
  ])
  return r[2].meta.changes > 0
}
/** Falso se a outra pessoa mudou a recorrência antes. O que já venceu continua esperando confirmação. */
export const encerrarRecorrencia = async (env: Env, id: number, versao: number) => (await env.DB.prepare('UPDATE recurrences SET end_date = ?1, version = version + 1 WHERE id = ?2 AND version = ?3 AND (end_date IS NULL OR end_date > ?1)').bind(hoje(), id, versao).run()).meta.changes > 0
export const ativa = (r: Recorrencia, dia = hoje()) => !r.end_date || r.end_date > dia

export async function acharOcorrencia(env: Env, recId: number, periodo: string): Promise<{ rec: Recorrencia; o: Ocorrencia } | undefined> {
  const rec = (await recorrencias(env)).find(r => r.id === recId)
  const o = rec && ocorrencias(rec, await calendarios(env), somarDias(hoje(), HORIZONTE)).find(x => x.periodo === periodo)
  if (!rec || !o || await env.DB.prepare('SELECT 1 FROM transactions WHERE recurrence_id = ? AND period = ? AND deleted_at IS NULL').bind(recId, periodo).first()) return
  return { rec, o }
}
/** Confirma, corrige ou pula uma ocorrência. O índice único garante que só a primeira vale. */
export const jaResolvida = (env: Env, recId: number, periodo: string) => env.DB.prepare('SELECT id, status FROM transactions WHERE recurrence_id = ? AND period = ? AND deleted_at IS NULL').bind(recId, periodo).first<{ id: number; status: string }>()
export async function resolverOcorrencia(env: Env, s: Sessao, rec: Recorrencia, o: Ocorrencia, acao: 'confirmar' | 'salvar' | 'pular', valor?: string, data?: string): Promise<{ id: number } | 'resolvida' | Erro> {
  const dia = hoje(), amount = valor === undefined ? rec.amount : centavos(valor)
  const date = data ?? (acao === 'confirmar' && o.data > dia ? dia : o.data)
  if (!amount) return { erro: 'Informe um valor maior que zero, como 45,90.' }
  const cs = await contas(env), usadas = [rec.account_id, rec.to_account_id].filter(x => x !== null).map(x => cs.find(a => a.id === x)), cartao = rec.card_id ? (await cartoes(env, acao === 'pular')).find(k => k.id === rec.card_id) : undefined
  if (acao !== 'pular' && (usadas.includes(undefined) || (rec.card_id && !cartao))) return { erro: 'A conta ou o cartão desta recorrência está arquivado.' }
  const problema = acao === 'pular' ? undefined : problemaData(date, usadas, dia)
  if (problema) return { erro: problema }
  if (acao === 'confirmar' && date > dia) return { erro: 'Para confirmar, a data deve ser hoje ou antes. Para uma data futura, use "Salvar sem confirmar".' }
  const name_key = limparNome(rec.description), client_id = crypto.randomUUID(), fatura = cartao ? { card_id: cartao.id, month: await mesLivre(env, cartao, date) } : null
  await env.DB.batch([...(cartao ? [garantirFatura(env, cartao, fatura!.month)] : []), inserir(env, s, {
    fatura,
    ...rec, ...await comCategoria(env, { ...rec, name_key, category_id: rec.categoria_arquivada ? null : rec.category_id }), client_id, name_key, amount, date, recurrence_id: rec.id, period: o.periodo,
    status: acao === 'pular' ? 'pulado' : acao === 'confirmar' ? 'confirmado' : 'previsto',
  })])
  return (await env.DB.prepare('SELECT id FROM transactions WHERE client_id = ?').bind(client_id).first<{ id: number }>()) ?? 'resolvida'
}

// ---------- contas ----------
const TIPOS: TipoConta[] = ['corrente', 'poupanca', 'dinheiro', 'beneficio', 'caixinha']
async function lerConta(env: Env, b: Bruto, kind: TipoConta, propria = 0) {
  const name = b('nome').replace(/\s+/g, ' '), livre = kind !== 'beneficio' && kind !== 'caixinha' && b('livre') === '1'
  if (!name || [...name].length > 40) return { erro: 'Dê um nome de até 40 caracteres.' }
  const parent = kind === 'caixinha' && b('ligada') ? (await contas(env)).find(a => a.id === id(b('ligada')) && a.id !== propria && a.kind === 'corrente') : null
  if (parent === undefined) return { erro: 'Escolha uma conta corrente ativa para a caixinha.' }
  const resgate = kind === 'caixinha' ? b('resgate') : ''
  const margem = kind === 'beneficio' || kind === 'caixinha' ? 0 : centavos(b('margem') || '0')
  if (margem === undefined) return { erro: 'Informe a margem de segurança, como 200,00.' }
  if (resgate && !dataValida(resgate)) return { erro: 'Informe uma data de resgate válida.' }
  return { name, bank: b('banco').slice(0, 40), is_free: +livre, parent_id: parent?.id ?? null, available_from: resgate || null, safety_margin: margem }
}
export async function criarConta(env: Env, s: Sessao, b: Bruto): Promise<Erro | undefined> {
  const kind = TIPOS.find(t => t === b('tipo_conta')), inicial = saldo(b('saldo') || '0', b('negativo') === '1')
  if (!kind) return { erro: 'Escolha o tipo da conta.' }
  if (inicial === undefined) return { erro: 'Informe o saldo de agora, como 1.234,56.' }
  const d = await lerConta(env, b, kind)
  if (d.erro !== undefined) return { erro: d.erro }
  await env.DB.prepare('INSERT INTO accounts (client_id, name, kind, bank, opening_balance, opening_date, is_free, parent_id, available_from, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(identificador(b('client_id')), d.name, kind, d.bank, inicial, hoje(), d.is_free, d.parent_id, d.available_from, s.user_id, agora()).run()
}
export async function editarConta(env: Env, a: Conta, b: Bruto): Promise<Erro | 'conflito' | undefined> {
  const d = await lerConta(env, b, a.kind, a.id)
  if (d.erro !== undefined) return { erro: d.erro }
  const r = await env.DB.prepare('UPDATE accounts SET name = ?, bank = ?, is_free = ?, parent_id = ?, available_from = ?, safety_margin = ?, version = version + 1 WHERE id = ? AND version = ?')
    .bind(d.name, d.bank, d.is_free, d.parent_id, d.available_from, d.safety_margin, a.id, +b('versao')).run()
  return r.meta.changes ? undefined : 'conflito'
}
export async function arquivarConta(env: Env, a: Conta): Promise<Erro | undefined> {
  if (a.balance) return { erro: 'Só dá para arquivar com saldo zero. Transfira o que resta ou confira o saldo.' }
  const usos = (await recorrencias(env)).filter(r => ativa(r) && (r.account_id === a.id || r.to_account_id === a.id)).map(r => r.description)
  if (usos.length) return { erro: `Encerre antes: ${usos.join(', ')}.` }
  if (await env.DB.prepare("SELECT 1 FROM imports WHERE account_id = ? AND status = 'aberta'").bind(a.id).first()) return { erro: 'Há uma importação pela metade nesta conta. Termine ou desfaça antes.' }
  const pagos = (await cartoes(env)).filter(k => k.account_id === a.id).map(k => k.name)
  if (pagos.length) return { erro: `Esta conta paga: ${pagos.join(', ')}. Troque a conta do cartão antes.` }
  const faturas = [...(await calcularTudo(env)).values()].flatMap(x => x.faturas).filter(f => f.falta > 0 && f.paga_por === a.id).map(f => f.cartao.name)
  if (faturas.length) return { erro: `Há fatura a pagar por esta conta: ${[...new Set(faturas)].join(', ')}. Troque a conta da fatura antes.` }
  // A folga cobre o que já não se repete, mas ainda vai vencer.
  const p = await pendencias(env, somarDias(hoje(), 90)), espera = [...p.aConfirmar, ...p.proximos].some(p => p.rec && (p.rec.account_id === a.id || p.rec.to_account_id === a.id))
  if (espera || await env.DB.prepare("SELECT 1 FROM transactions WHERE status = 'previsto' AND deleted_at IS NULL AND ? IN (account_id, to_account_id)").bind(a.id).first())
    return { erro: 'Há lançamentos desta conta esperando confirmação.' }
  await env.DB.prepare('UPDATE accounts SET archived_at = ?, version = version + 1 WHERE id = ?').bind(agora(), a.id).run()
}
export const reativarConta = (env: Env, id: number) => env.DB.prepare('UPDATE accounts SET archived_at = NULL, version = version + 1 WHERE id = ?').bind(id).run()

export type Resolucao = 'ajuste' | 'rendimento' | 'imposto'
/**
 * Registra a conferência. Com diferença, só grava se vier uma resolução; senão, devolve a diferença.
 * 'mudou': o saldo não é mais o que a pessoa viu (alguém lançou ou ajustou), e nada foi gravado.
 * `data`: dia do saldo informado; na importação, é o do arquivo.
 */
export async function conferirSaldo(env: Env, s: Sessao, a: Conta, informado: number, client_id: string, resolucao?: Resolucao, data?: string): Promise<number | 'mudou' | undefined> {
  const diferencaSaldo = informado - a.balance, dia = data ?? hoje(), t = agora()
  if (diferencaSaldo && !resolucao) return diferencaSaldo
  if (!diferencaSaldo) {
    const check = env.DB.prepare("INSERT INTO balance_checks (account_id, date, informed, difference, resolution, created_by, created_at) VALUES (?, ?, ?, 0, 'nenhuma', ?, ?)").bind(a.id, dia, informado, s.user_id, t)
    // Na importação, só as linhas do extrato são marcadas, ao concluir.
    if (data) return void await check.run()
    // O saldo é o do banco: tudo o que está nele já apareceu lá.
    try {
      await env.DB.batch([saldoIntacto(env, a), check, ...(a.kind === 'dinheiro' ? [] : [env.DB.prepare("UPDATE transactions SET checked = iif(account_id = ?1, 1, checked), to_checked = iif(to_account_id = ?1, 1, to_checked) WHERE ?1 IN (account_id, to_account_id) AND status = 'confirmado' AND deleted_at IS NULL").bind(a.id)])])
    } catch (e) { if (/constraint failed/.test(String(e))) return 'mudou'; throw e }
    return
  }
  const res = a.kind === 'caixinha' && resolucao === (diferencaSaldo > 0 ? 'rendimento' : 'imposto') ? resolucao : 'ajuste'
  const cat = res === 'ajuste' ? null : (await categorias(env)).find(x => x.name === (res === 'rendimento' ? 'Rendimento' : 'Impostos e tarifas'))?.id ?? null
  const [novo] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO transactions (client_id, kind, status, date, amount, account_id, user_id, description, name_key, category_id, created_by, created_at, checked)
      SELECT ?1, ?2, 'confirmado', ?3, ?4, a.id, ?5, ?6, '', ?7, ?5, ?8, a.kind <> 'dinheiro' FROM accounts a WHERE a.id = ?9 AND ${SALDO} = ?10 ON CONFLICT DO NOTHING`)
      .bind(client_id, { ajuste: 'ajuste', rendimento: 'receita', imposto: 'gasto' }[res], dia, res === 'ajuste' ? diferencaSaldo : Math.abs(diferencaSaldo), s.user_id, { ajuste: 'Ajuste de saldo', rendimento: 'Rendimento', imposto: 'Imposto sobre rendimento' }[res], cat, t, a.id, a.balance),
    env.DB.prepare(`INSERT INTO balance_checks (account_id, date, informed, difference, resolution, transaction_id, created_by, created_at)
      SELECT ?1, ?2, ?3, ?4, ?5, id, ?6, ?7 FROM transactions WHERE client_id = ?8 AND deleted_at IS NULL AND changes() > 0`).bind(a.id, dia, informado, diferencaSaldo, res, s.user_id, t, client_id),
  ])
  return novo.meta.changes ? undefined : 'mudou'
}

// ---------- categorias e feriados ----------
export async function salvarCategoria(env: Env, s: Sessao, b: Bruto, atual?: Categoria): Promise<Erro | undefined> {
  if (atual && atual.version !== +b('versao')) return { erro: `Outra pessoa alterou ${atual.name} enquanto você editava. Confira como está e salve de novo.` }
  const name = b('nome').replace(/\s+/g, ' '), color = b('cor').toLowerCase(), kind = atual?.kind ?? (b('tipo') === 'receita' ? 'receita' : 'gasto')
  if (!name || [...name].length > 30) return { erro: 'Dê um nome de até 30 caracteres.' }
  const hint = b('dica').replace(/\s+/g, ' ')
  if ([...hint].length > 120) return { erro: 'Use até 120 caracteres em "O que entra aqui".' }
  if (!/^#[0-9a-f]{6}$/.test(color)) return { erro: 'Escolha uma cor.' }
  const r = await (atual
    ? env.DB.prepare('UPDATE OR IGNORE categories SET name = ?, color = ?, hint = ?, version = version + 1 WHERE id = ? AND version = ?').bind(name, color, hint, atual.id, atual.version)
    : env.DB.prepare('INSERT INTO categories (name, color, hint, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(name, color, hint, kind, s.user_id, agora())).run()
  if (!r.meta.changes) return { erro: 'Já existe uma categoria com esse nome. Se estiver arquivada, reative.' }
}
export const arquivarCategoria = (env: Env, id: number, arquivar: boolean) => env.DB.prepare('UPDATE categories SET archived_at = ?, version = version + 1 WHERE id = ?').bind(arquivar ? agora() : null, id).run()

export async function criarFeriado(env: Env, s: Sessao, b: Bruto): Promise<Erro | undefined> {
  const de = b('de'), ate = b('ate') || de, name = b('nome').slice(0, 60), cal = (['bancos', 'trabalho', 'ambos'] as const).find(x => x === b('calendario'))
  if (!dataValida(de) || !dataValida(ate) || ate < de) return { erro: 'Informe datas válidas, com o fim igual ou depois do início.' }
  const dias = diferenca(ate, de) + 1
  if (dias > 60) return { erro: 'Cadastre no máximo 60 dias por vez.' }
  if (!name || !cal) return { erro: 'Informe o nome e onde vale.' }
  await env.DB.batch(Array.from({ length: dias }, (_, i) => env.DB.prepare('INSERT INTO holidays (date, name, calendar, created_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(somarDias(de, i), name, cal, s.user_id, agora())))
}
export const marcarAno = (env: Env, s: Sessao, ano: number, completo: boolean) => (completo
  ? env.DB.prepare('INSERT INTO work_calendars VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(ano, s.user_id, agora())
  : env.DB.prepare('DELETE FROM work_calendars WHERE year = ?').bind(ano)).run()
