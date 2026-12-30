import { agora, hashToken, type Sessao } from './auth.ts'
import { esperando, type Espera } from './apple.ts'
import { calcularTudo, cartoes, concluir as concluirFatura, desparcelar, fatura, garantirFatura, marcar, mesesLivres, mover, parcelar, type Cartao, type Fatura } from './cartoes.ts'
import { categorias, conferirSaldo, conta, contas, excluir, historico, lancamentosOnde, lancamentosPorId, linhas, pendencias, pessoas, type Bruto, type Categoria, type Conta, type Lancamento, type Pessoa, type Recorrencia } from './dados.ts'
import { mesmoDia, valorDaCarteira } from './domain/cards.ts'
import { classificador, combina, generico, limparNome } from './domain/categorize.ts'
import { diferenca, hoje, somarDias, somarMeses } from './domain/dates.ts'
import { numero } from './domain/dinheiro.ts'
import type { Arquivo, Dica, Formato } from './domain/importar.ts'

type Erro = { erro: string }
export type Alvo = { conta: Conta; cartao?: undefined } | { conta?: undefined; cartao: Cartao; f: Fatura }
export const chaveDe = (a: Alvo) => (a.conta ? String(a.conta.id) : `k${a.cartao.id}`)
export type Importacao = {
  id: number; client_id: string; target: string; account_id: number | null; card_id: number | null; month: string | null; source: Arquivo['origem']; first_date: string | null; last_date: string | null; total: number | null; closing_date: string | null
  problem: string | null; note: string | null; unread: string | null; skipped: number; known: number; rounding: number; owner_id: number; check_id: number | null; opening: string | null; status: 'aberta' | 'concluida' | 'desfeita'; version: number; created_by: number; created_at: number; finished_at: number | null
  alvo: string; autor: string
}
export type Linha = { id: number; date: string; amount: number; installment: number | null; installments: number | null; base_date: string | null; approximate: number; last4: string | null; hint: Dica; description: string; decision: 'pendente' | 'criada' | 'ligada' | 'ignorada' | 'mantida'; transaction_id: number | null; before: string | null; reason: string; name_key: string; user_id: number; auto: number }
/** Como estava o lançamento ligado. `mudou`: veio de outra importação, e o banco trocou os dados dele. */
export type Antes = { v: number; s: string; d: string; i: number | null; m: number; r?: { ultima: number; soma: number }; mudou?: 1; c?: number; tc?: number
  /** Trazido de outra conta ou cartão: `a` é a conta de antes. */
  z?: 1; a?: number | null
  /** Era à vista, por `v`, e virou a compra parcelada `p`. */
  compra?: { p: number; v: number } }
const SEPARADA = 'separada'

const IMPORTACAO = 'SELECT m.*, coalesce(a.name, k.name) AS alvo, u.name AS autor FROM imports m LEFT JOIN accounts a ON a.id = m.account_id LEFT JOIN cards k ON k.id = m.card_id JOIN users u ON u.id = m.created_by'
export const importacao = (env: Env, id: number) => env.DB.prepare(`${IMPORTACAO} WHERE m.id = ?`).bind(id).first<Importacao>()
export const importacoes = (env: Env) => linhas<Importacao & { linhas: number }>(env.DB.prepare(`SELECT x.*, (SELECT count(*) FROM import_lines l WHERE l.import_id = x.id) AS linhas FROM (${IMPORTACAO} ORDER BY m.id DESC LIMIT 100) x ORDER BY x.id DESC`))
export const aberta = (env: Env, target: string) => env.DB.prepare("SELECT id, month FROM imports WHERE target = ? AND status = 'aberta'").bind(target).first<{ id: number; month: string | null }>()
export const abertas = async (env: Env) => new Map((await linhas<{ target: string; id: number }>(env.DB.prepare("SELECT target, id FROM imports WHERE status = 'aberta'"))).map(x => [x.target, x.id]))
/** Dia da última conferência de cada conta ("3") e cartão ("k3"). */
export const ultimasConferencias = async (env: Env) => new Map((await linhas<{ onde: string; quando: number }>(env.DB.prepare("SELECT account_id || '' onde, max(created_at) quando FROM balance_checks GROUP BY 1 UNION ALL SELECT 'k' || card_id, max(checked_at) FROM invoices WHERE checked_at IS NOT NULL GROUP BY 1"))).map(x => [x.onde, hoje(x.quando * 1000)]))
export const formatoDe = async (env: Env, target: string) => { const x = await env.DB.prepare('SELECT format FROM import_formats WHERE target = ?').bind(target).first<{ format: string }>(); return x ? JSON.parse(x.format) as Formato : undefined }
export const guardarFormato = (env: Env, s: Sessao, target: string, f: Formato) => env.DB.prepare('INSERT INTO import_formats VALUES (?1, ?2, ?3, ?4) ON CONFLICT (target) DO UPDATE SET format = ?2, updated_by = ?3, updated_at = ?4').bind(target, JSON.stringify(f), s.user_id, agora()).run()

/** Se alguém mexeu antes, uma coluna obrigatória recebe NULL ou uma regra da tabela falha, e o lote inteiro é desfeito. */
const conflito = (e: unknown) => { if (/constraint failed/.test(String(e)) && !/fatura_conferida/.test(String(e))) return 'conflito' as const; throw e }
/** Uma decisão por vez: só grava se a importação ainda for a que foi lida para decidir. */
const abertaAinda = (env: Env, m: Importacao) => env.DB.prepare("UPDATE imports SET version = iif(status = 'aberta' AND version = ?, version + 1, NULL) WHERE id = ?").bind(m.version, m.id)
const blocos = <T>(l: T[], n = 1000) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n))

// ---------- receber ----------
const primeiro = (nome: string) => limparNome(nome).split(' ')[0]
/** De quem é o nome que veio do banco, que costuma chegar cortado. */
const pessoaDe = (texto: string, ps: Pessoa[]) => { const t = limparNome(texto).split(' '); return ps.find(p => primeiro(p.name) && t.includes(primeiro(p.name))) }
function dicaDe(l: Arquivo['linhas'][number], alvo: Alvo, ps: Pessoa[]): Dica {
  if (l.tipo) return l.tipo
  const d = l.desc.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase(), taxa = /\b(TARIFA|IOF|JUROS|ANUIDADE|MULTA|ENCARGOS)\b/.test(d)
  if (alvo.cartao) return taxa ? 'taxa' : ''
  if (l.valor > 0 && /\bC SAL\b|SALARIO/.test(d)) return l.data === alvo.conta.opening_date ? 'abertura' : 'salario'
  if (l.valor < 0 && /CART(AO)? DE CRED|(PAG\w*|PGTO).*FATURA|FATURA.*CARTAO|PAGTO.*CARTAO/.test(d)) return 'fatura'
  if (/APLICACAO|RESGATE|CAIXINHA|COFRINHO|PORQUINHO|\bRDB\b/.test(d)) return 'caixinha'
  if (/\b(PIX|TED|DOC|TRANSF\w*)\b/.test(d) && pessoaDe(l.desc, ps)) return 'nome'
  if (!limparNome(l.desc) || generico(limparNome(l.desc))) return 'generico'
  // No dia em que a conta começou, o saldo inicial pode já incluir a linha.
  return l.data === alvo.conta.opening_date ? 'abertura' : taxa ? 'taxa' : ''
}
type Inicio = { data: string; saldo: number; antesData: string; antesSaldo: number }
export const inicioDe = (m: Importacao) => (m.opening ? JSON.parse(m.opening) as Inicio : undefined)
/** Só muda o início de uma conta que ainda não foi conferida nem importada: depois disso, o saldo já foi acertado com o banco. */
export const podeComecarAntes = async (env: Env, a: Conta) => !await env.DB.prepare("SELECT 1 FROM balance_checks WHERE account_id = ?1 UNION ALL SELECT 1 FROM imports WHERE account_id = ?1 AND status <> 'desfeita'").bind(a.id).first()
/** `comecar`: a conta passa a começar na primeira data do extrato, com o saldo que o banco tinha antes dela. */
export async function receber(env: Env, s: Sessao, alvo: Alvo, a: Arquivo, comecar = false): Promise<Erro | { id: number }> {
  const target = chaveDe(alvo), dia = hoje(), f = alvo.cartao ? alvo.f : undefined
  if (f?.checked_at) return { erro: 'Esta fatura já foi conferida. Para importar, reabra a conferência.' }
  if (f && a.vence && a.vence.slice(0, 7) !== f.month) return { erro: `Este arquivo é da fatura que vence em ${a.vence.split('-').reverse().join('/')}. Abra essa fatura e importe por lá.` }
  if (f && a.fecha && Math.abs(diferenca(a.fecha, f.closing_date)) > 15) return { erro: `Este arquivo é de uma fatura que fecha em ${a.fecha.split('-').reverse().join('/')}, e a que você abriu fecha em ${f.closing_date.split('-').reverse().join('/')}. Abra a fatura certa.` }
  const [ps, finais, ja] = await Promise.all([pessoas(env), f ? linhas<{ last4: string }>(env.DB.prepare('SELECT last4 FROM card_endings WHERE card_id = ?').bind(f.card_id)) : [], aberta(env, target)])
  if (ja) return { erro: 'Há uma importação pela metade aqui. Termine ou desfaça antes de enviar outro arquivo.' }
  const futuras = alvo.conta ? a.linhas.filter(l => l.data > dia) : [], passadas = a.linhas.filter(l => !futuras.includes(l)), primeira = passadas.map(l => l.data).sort()[0]
  const novo: Inicio | undefined = comecar && alvo.conta && a.total !== undefined && !a.problema && primeira <= alvo.conta.opening_date && await podeComecarAntes(env, alvo.conta)
    ? { data: primeira, saldo: a.total - passadas.reduce((t, l) => t + l.valor, 0), antesData: alvo.conta.opening_date, antesSaldo: alvo.conta.opening_balance } : undefined
  // Com o início pelo extrato, o saldo inicial é o de antes da primeira linha: nenhuma já está incluída nele.
  if (novo && alvo.conta) alvo = { conta: { ...alvo.conta, opening_date: '' } }
  const inicio = alvo.conta?.opening_date ?? '', valem = passadas.filter(l => l.data >= inicio), vezes = new Map<string, number>()
  const novas = valem.map(l => {
    // Um estorno não é parcelado, mesmo que o nome cite a parcela.
    const parcela = l.valor < 0 ? l.parcela : undefined, desc = [...l.desc].slice(0, 80).join(''), base = [target, l.id ? `id:${l.id}` : limparNome(l.desc) || l.desc.toLowerCase(), l.data, l.valor, l.parcela?.join('/') ?? '', l.final ?? ''].join('|'), n = (vezes.get(base) ?? 0) + 1
    vezes.set(base, n)
    const hint = dicaDe(l, alvo, ps)
    return { h: hashToken(`${base}|${n}`), d: l.data, v: l.valor, k: parcela?.[0] ?? null, n: parcela?.[1] ?? null, b: parcela ? l.base ?? null : null, a: parcela && l.aprox ? 1 : 0, f: l.final ?? null, t: hint, x: desc, s: hint === 'pagamento' ? 'ignorada' : 'pendente', r: hint === 'pagamento' ? 'Pagamento da fatura anterior' : '' }
  })
  // O próprio arquivo pode não somar o total por centavos: a diferença é do banco.
  const sobra = f && a.total !== undefined ? a.total + a.linhas.reduce((t, l) => t + (l.tipo === 'pagamento' ? 0 : l.valor), 0) : 0, arredonda = Math.abs(sobra) <= 5 ? sobra : 0
  const datas = valem.map(l => l.data).sort(), dono = (a.titular && pessoaDe(a.titular, ps)?.id) || s.user_id, client_id = crypto.randomUUID()
  const naoLidas = [...futuras.map(l => `Data futura, ${l.data.split('-').reverse().join('/')}: ${l.desc}, R$ ${numero(l.valor)}`), ...(a.naoLidas ?? [])]
  const r = await env.DB.batch([
    env.DB.prepare('INSERT INTO imports (client_id, target, account_id, card_id, month, source, first_date, last_date, total, closing_date, problem, note, unread, skipped, owner_id, created_by, created_at, opening, rounding) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(client_id, target, alvo.conta?.id ?? null, alvo.cartao?.id ?? null, f?.month ?? null, a.origem, datas[0] ?? null, datas.at(-1) ?? null, a.total ?? null, a.fecha ?? null, a.problema ?? null, a.nota ?? null, naoLidas.length ? JSON.stringify({ total: naoLidas.length, linhas: naoLidas.slice(0, 200) }) : null, a.linhas.length - valem.length - futuras.length, dono, s.user_id, agora(), novo ? JSON.stringify(novo) : null, arredonda),
    ...(novo ? [env.DB.prepare('UPDATE accounts SET opening_date = ?, opening_balance = ?, version = iif(version = ?, version + 1, NULL) WHERE id = ?').bind(novo.data, novo.saldo, alvo.conta!.version, alvo.conta!.id)] : []),
    // O mesmo período pode vir em CSV e depois em PDF: o PDF completa os nomes que faltavam.
    ...blocos(novas.filter(l => alvo.conta && l.x.includes(': '))).map(b => env.DB.prepare(`UPDATE transactions SET description = j.x, name_key = j.k FROM (SELECT l.transaction_id t, value->>'x' x, value->>'k' k, value->>'c' c FROM json_each(?1) JOIN import_lines l ON l.target = ?2 AND l.hash = value->>'h' AND l.decision = 'criada') j
      WHERE transactions.id = j.t AND transactions.description = j.c`).bind(JSON.stringify(b.map(l => ({ h: l.h, x: l.x, k: limparNome(l.x), c: l.x.slice(0, l.x.indexOf(': ')) }))), target)),
    ...blocos(novas).map(b => env.DB.prepare(`INSERT INTO import_lines (import_id, target, hash, date, amount, installment, installments, base_date, approximate, last4, hint, description, decision, reason)
      SELECT m.id, ?2, value->>'h', value->>'d', value->>'v', value->>'k', value->>'n', value->>'b', value->>'a', value->>'f', value->>'t', value->>'x', value->>'s', value->>'r' FROM json_each(?1), imports m WHERE m.client_id = ?3 ON CONFLICT (target, hash) DO NOTHING`).bind(JSON.stringify(b), target, client_id)),
    ...blocos(novas).map(b => env.DB.prepare('UPDATE import_lines SET last_import = (SELECT id FROM imports WHERE client_id = ?3) WHERE target = ?2 AND hash IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(b.map(l => l.h)), target, client_id)),
    env.DB.prepare('UPDATE imports SET known = ?1 - (SELECT count(*) FROM import_lines l WHERE l.import_id = imports.id) WHERE client_id = ?2').bind(novas.length, client_id),
    // Um só cartão no arquivo, ou finais já conhecidos por "Final do cartão de cada um".
    ...(f ? [env.DB.prepare('INSERT INTO card_endings (card_id, last4, user_id) SELECT card_id, last4, min(user_id) FROM card_holders WHERE card_id = ?1 AND last4 IN (SELECT value FROM json_each(?2)) GROUP BY last4 HAVING count(*) = 1 ON CONFLICT DO NOTHING').bind(f.card_id, JSON.stringify([...new Set(novas.flatMap(l => l.f ?? []))].filter(x => !finais.some(y => y.last4 === x))))] : []),
  ]).catch(conflito)
  if (r === 'conflito') return { erro: 'Outra importação começou aqui neste momento. Abra e continue por ela.' }
  return (await env.DB.prepare('SELECT id FROM imports WHERE client_id = ?').bind(client_id).first<{ id: number }>())!
}

// ---------- casar ----------
export type Candidato = { chave: string; valor: number; data: string; nome: string; key: string; previsto: boolean; k: number | null; n: number | null; tx?: Lancamento; rec?: Recorrencia; periodo?: string; importado?: boolean; mudou?: boolean
  /** `avista`: o banco parcelou o que aqui está à vista. `lugar`: está em outra conta ou cartão. `apple`: espera em A resolver. */
  tipo?: 'avista' | 'lugar' | 'apple'; espera?: Espera; compra?: Antes['compra'] }
type ParaCasar = Pick<Linha, 'id' | 'date' | 'amount' | 'installment' | 'installments' | 'name_key'> & Partial<Pick<Linha, 'hint' | 'base_date' | 'approximate'>>
const DIAS = 5, CENTAVOS = 2
const mesmoNome = (a: string, b: string) => { const p = new Set(a.split(' ').filter(Boolean)); return b.split(' ').some(x => p.has(x)) }
/**
 * Pares e, para o resto, os candidatos de cada linha. Primeiro os idênticos (mesmo dia, valor e nome), porque duas
 * compras iguais no mesmo dia são indistinguíveis; depois, os de nome que combina; por último, os que só têm um par
 * possível dos dois lados. `certo`: valor, data e nome combinam. Sem o nome, o par é só provável.
 */
export function casar<L extends ParaCasar>(ls: L[], cs: Candidato[]) {
  const pares: { l: L; c: Candidato; certo: boolean }[] = [], usadas = new Set<number>(), usados = new Set<string>()
  const unir = (l: L, c: Candidato, certo: boolean) => { pares.push({ l, c, certo: certo && c.valor === l.amount }); usadas.add(l.id); usados.add(c.chave) }
  const chave = (d: string, v: number, k: string, p: number | null) => `${d}|${v}|${k}|${p ?? ''}`
  const deLa = Map.groupBy(cs.filter(c => c.key && !c.previsto && !c.k), c => chave(c.data, c.valor, c.key, null))
  for (const [k, g] of Map.groupBy(ls.filter(l => l.name_key && !l.installment), l => chave(l.date, l.amount, l.name_key, null))) { const o = deLa.get(k); if (o?.length === g.length) g.forEach((l, i) => unir(l, o[i], true)) }
  const porValor = Map.groupBy(cs.filter(c => !usados.has(c.chave)), c => c.valor), perto = (l: L) => (l.installment ? [-2, -1, 0, 1, 2] : [0]).flatMap(d => [...(porValor.get(l.amount + d) ?? []), ...(l.hint === 'sem_sinal' ? porValor.get(-l.amount) ?? [] : [])])
  // Duas compras iguais na mesma loja só se distinguem pela data da compra.
  const mesmaCompra = (l: L, c: Candidato) => !l.base_date || (!l.approximate && Math.abs(diferenca(l.base_date, mesmoDia(c.data, 1 - c.k!))) <= DIAS) || (!!l.approximate && Math.abs(diferenca(l.base_date, mesmoDia(c.data, 1 - c.k!))) <= 35)
  const exato = (l: L, c: Candidato) => (l.installment ? c.k === l.installment && c.n === l.installments && mesmaCompra(l, c) : !c.k && Math.abs(diferenca(l.date, c.data)) <= DIAS)
  const exatos = new Map<number, Candidato[]>()
  for (const l of ls) if (!usadas.has(l.id)) exatos.set(l.id, perto(l).filter(c => exato(l, c)))
  /** Une quem só tem um par possível dos dois lados. */
  const unicos = (vale: (l: L, c: Candidato) => boolean, certo: boolean) => {
    const de = new Map<L, Candidato[]>(), doLado = new Map<string, L[]>()
    for (const l of ls) if (!usadas.has(l.id)) { const e = exatos.get(l.id)!.filter(c => !usados.has(c.chave) && vale(l, c)); de.set(l, e); for (const c of e) { const g = doLado.get(c.chave); if (g) g.push(l); else doLado.set(c.chave, [l]) } }
    for (const [l, e] of de) if (e.length === 1 && doLado.get(e[0].chave)!.length === 1) unir(l, e[0], certo)
    return { de, doLado }
  }
  const { de, doLado } = unicos((l, c) => combina(l.name_key, c.key), true)
  // Compras iguais na mesma loja, em dias próximos e na mesma quantidade: em ordem de data.
  for (const g of Map.groupBy(ls.filter(l => !usadas.has(l.id) && !l.installment && de.get(l)?.length), l => `${l.amount}|${l.name_key}`).values()) {
    const o = [...new Map(g.flatMap(l => de.get(l)!).map(c => [c.chave, c])).values()].sort((a, b) => (a.data < b.data ? -1 : 1)), ordem = [...g].sort((a, b) => (a.date < b.date ? -1 : 1)), meu = new Set(g)
    if (o.length === g.length && o.every((c, i) => !usados.has(c.chave) && doLado.get(c.chave)!.every(l => meu.has(l)) && exato(ordem[i], c))) ordem.forEach((l, i) => unir(l, o[i], true))
  }
  unicos(() => true, false)
  // O que sobrou: mesmo valor um pouco mais longe, ou parecido em nome e valor.
  const livres = cs.filter(c => !usados.has(c.chave)), porDia = Map.groupBy(livres, c => c.data), candidatos = new Map<number, Candidato[]>()
  for (const l of ls) {
    if (usadas.has(l.id)) continue
    const r = new Map((exatos.get(l.id) ?? []).filter(c => !usados.has(c.chave)).map(c => [c.chave, c]))
    if (l.installment) for (const c of livres) { if (c.n === l.installments && c.k === l.installment && c.valor < 0 === l.amount < 0 && mesmoNome(l.name_key, c.key)) r.set(c.chave, c) }
    else for (let i = -15; i <= 15; i++) for (const c of porDia.get(somarDias(l.date, i)) ?? []) {
      if (c.k || (c.valor < 0 !== l.amount < 0 && l.hint !== 'sem_sinal')) continue
      const parte = Math.abs(Math.abs(c.valor) - Math.abs(l.amount)) / Math.abs(c.valor), nome = mesmoNome(l.name_key, c.key), junto = Math.abs(i) <= DIAS
      if (parte === 0 || (junto && c.previsto && (nome || parte <= 0.25)) || (junto && nome && parte <= 0.2)) r.set(c.chave, c)
    }
    if (r.size) candidatos.set(l.id, [...r.values()].sort((a, b) => Math.abs(a.valor - l.amount) - Math.abs(b.valor - l.amount) || Math.abs(diferenca(a.data, l.date)) - Math.abs(diferenca(b.data, l.date))).slice(0, 6))
  }
  return { pares, candidatos }
}

/**
 * Linhas que outra importação já trouxe, em outro formato: o identificador muda, mas dia e valor são os mesmos.
 * Só quando o nome combina e há um lançamento para cada linha; na dúvida, viram candidatos.
 */
export function repetidasDe<L extends ParaCasar>(ls: L[], cs: Candidato[]) {
  const chave = (d: string, v: number, k: number | null, n: number | null) => (k ? `${k}/${n}|${v}` : `${d}|${v}`), la = Map.groupBy(cs, c => chave(c.data, c.valor, c.k, c.n)), certas: { l: L; c: Candidato }[] = [], duvidas = new Map<number, Candidato[]>()
  for (const [k, g] of Map.groupBy(ls, l => chave(l.date, l.amount, l.installment, l.installments))) {
    const o = la.get(k)
    if (!o) continue
    const livres = new Set(o), postos: { l: L; c: Candidato }[] = []
    for (const l of g) { const c = [...livres].find(c => c.key === l.name_key) ?? [...livres].find(c => mesmoNome(c.key, l.name_key)); if (c) { livres.delete(c); postos.push({ l, c }) } }
    if (postos.length === g.length) certas.push(...postos)
    else for (const l of g) duvidas.set(l.id, o.slice(0, 6))
  }
  return { certas, duvidas }
}

/**
 * Linhas que o banco mudou: já vieram em outra importação, com outro número, dia ou centavos, e a antiga não voltou neste arquivo.
 * `certas`: até 3 dias e 2%, com um só par possível dos dois lados. As outras, até 5 dias e 5%, viram pergunta.
 */
export function mudadasDe<L extends ParaCasar>(ls: L[], antigas: Candidato[]) {
  const certas: { l: L; c: Candidato }[] = [], usadas = new Set<number>(), usados = new Set<string>(), chave = (d: string, v: number, n: string, k: number | null, t: number | null) => `${d}|${v}|${n}|${k}|${t}`
  // Só o número do banco mudou: mesmo dia, valor e nome, na mesma quantidade.
  const iguais = Map.groupBy(antigas, c => chave(c.data, c.valor, c.key, c.k, c.n))
  for (const [k, g] of Map.groupBy(ls, l => chave(l.date, l.amount, l.name_key, l.installment, l.installments))) { const o = iguais.get(k); if (o?.length === g.length) g.forEach((l, i) => { certas.push({ l, c: o[i] }); usadas.add(l.id); usados.add(o[i].chave) }) }
  const valor = (l: L, c: Candidato, parte: number, cent: number) => c.valor < 0 === l.amount < 0 && Math.abs(c.valor - l.amount) <= (l.installment ? CENTAVOS : Math.max(cent, Math.abs(c.valor) * parte))
  const livres = antigas.filter(c => !usados.has(c.chave)), porDia = Map.groupBy(livres.filter(c => !c.k), c => c.data), porParcela = Map.groupBy(livres.filter(c => c.k), c => `${c.k}/${c.n}`)
  const de = new Map<number, Candidato[]>(), vezes = new Map<string, number>()
  for (const l of ls) {
    if (usadas.has(l.id)) continue
    const perto = l.installment ? porParcela.get(`${l.installment}/${l.installments}`) ?? [] : Array.from({ length: DIAS * 2 + 1 }, (_, i) => porDia.get(somarDias(l.date, i - DIAS)) ?? []).flat()
    // Quem lançou pode ter trocado o nome: sem ele, só pergunta, e só se dia e valor forem quase os mesmos.
    const x = perto.filter(c => valor(l, c, 0.05, 5) && (combina(l.name_key, c.key) || (valor(l, c, 0.02, CENTAVOS) && (l.installment || Math.abs(diferenca(l.date, c.data)) <= 3))))
    if (x.length) de.set(l.id, x)
    for (const c of x) vezes.set(c.chave, (vezes.get(c.chave) ?? 0) + 1)
  }
  for (const l of ls) { const x = de.get(l.id); if (x?.length === 1 && vezes.get(x[0].chave) === 1 && combina(l.name_key, x[0].key) && valor(l, x[0], 0.02, CENTAVOS) && (l.installment || Math.abs(diferenca(l.date, x[0].data)) <= 3)) certas.push({ l, c: x[0] }) }
  for (const { l, c } of certas) de.set(l.id, [c])
  return { certas, de }
}

/** Casos em que a compra já está no app, mas de outro jeito: à vista, em parcela sem número, em outro lugar ou esperando desde o Apple Pay. */
async function especiais(env: Env, m: Importacao, ls: Linha[], cs: Candidato[], de: string, ate: string) {
  const r = new Map<number, Candidato[]>(), junta = (l: Linha, c: Candidato) => { const g = r.get(l.id); if (g) g.push(c); else r.set(l.id, [c]) }, gastos = ls.filter(l => l.amount < 0)
  if (!gastos.length) return r
  const perto = (l: Linha, data: string) => Math.abs(diferenca(l.date, data)) <= DIAS || (!!l.base_date && Math.abs(diferenca(l.base_date, data)) <= DIAS)
  const [outros, esperam] = await Promise.all([
    linhas<{ id: number }>(env.DB.prepare(`SELECT t.id FROM transactions t LEFT JOIN invoices i ON i.id = t.invoice_id WHERE t.kind = 'gasto' AND t.status = 'confirmado' AND t.deleted_at IS NULL AND t.purchase_id IS NULL AND t.recurrence_id IS NULL AND t.checked = 0
      AND t.date BETWEEN ?1 AND ?2 AND t.amount IN (SELECT value FROM json_each(?3)) AND t.account_id IS NOT ?4 AND i.card_id IS NOT ?5 AND i.checked_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM transactions g WHERE g.invoice_id = t.invoice_id AND g.kind = 'pagamento' AND g.deleted_at IS NULL) AND NOT EXISTS (SELECT 1 FROM import_lines l WHERE l.transaction_id = t.id) LIMIT 500`)
      .bind(de, ate, JSON.stringify([...new Set(gastos.map(l => -l.amount))]), m.account_id ?? -1, m.card_id ?? -1)).then(x => (x.length ? lancamentosPorId(env, x.map(y => y.id)) : [])),
    esperando(env),
  ])
  const naFatura = m.card_id ? cs.filter(c => c.tx?.kind === 'gasto' && !c.previsto && c.tx.fatura === m.month) : [], fila = esperam.flatMap(w => { const v = valorDaCarteira(w.amount_text); return v ? [{ w, v }] : [] }), porValor = Map.groupBy(outros, t => t.amount)
  for (const l of gastos) {
    const v = -l.amount, n = l.installments ?? 0
    for (const c of naFatura) {
      const total = -c.valor
      if (l.installment === 1 && !c.k && !c.tx!.paga && !c.tx!.recurrence_id && perto(l, c.data) && (Math.abs(total - v * n) <= n || Math.abs(total - v) <= CENTAVOS) && combina(l.name_key, c.key)) junta(l, { ...c, tipo: 'avista' })
      if (!l.installment && c.k && Math.abs(total - v) <= CENTAVOS && combina(l.name_key, c.key)) junta(l, c)
    }
    if (l.installment) continue
    for (const t of porValor.get(v) ?? []) if (perto(l, t.date) && !t.travado && combina(l.name_key, t.name_key)) junta(l, { chave: `l${t.id}`, valor: -t.amount, data: t.date, nome: t.description || t.categoria || 'Sem descrição', key: t.name_key, previsto: false, k: null, n: null, tx: t, tipo: 'lugar' })
    for (const { w, v: valor } of fila) if (valor === v && perto(l, w.date)) junta(l, { chave: `w${w.id}`, valor: -v, data: w.date, nome: w.merchant || 'Apple Pay', key: limparNome(w.merchant), previsto: false, k: null, n: null, tipo: 'apple', espera: w })
  }
  return r
}

// ---------- situação ----------
export type Opcao = { fatura: string; texto: string; valor: number; exata: boolean }
export type Situacao = Awaited<ReturnType<typeof situacao>>
const PEDE = new Set<Dica>(['sem_sinal', 'fatura', 'caixinha', 'nome', 'generico', 'abertura'])
export async function situacao(env: Env, m: Importacao) {
  const cartao = m.card_id !== null, de = somarDias(m.first_date ?? hoje(), -15), ate = somarDias(m.last_date ?? hoje(), 15)
  const [todas, finais, ps, txs, ligadas, p, tudo, alvo] = await Promise.all([
    linhas<Linha>(env.DB.prepare(`SELECT id, date, amount, installment, installments, base_date, approximate, last4, hint, description, decision, transaction_id, before, reason, (decision = 'criada' AND EXISTS (SELECT 1 FROM transactions t WHERE t.id = transaction_id AND t.recurrence_id IS NOT NULL AND t.version = tx_version)) auto FROM import_lines WHERE import_id = ? ORDER BY date, id`).bind(m.id)),
    linhas<{ last4: string; user_id: number }>(env.DB.prepare('SELECT last4, user_id FROM card_endings WHERE card_id = ?').bind(m.card_id ?? 0)), pessoas(env),
    cartao ? lancamentosOnde(env, "t.deleted_at IS NULL AND t.status <> 'pulado' AND i.card_id = ? AND i.month >= ? AND (i.month <= ? OR t.purchase_id IS NOT NULL)", m.card_id!, somarMeses(m.month!, -1), somarMeses(m.month!, 1))
      : lancamentosOnde(env, "t.deleted_at IS NULL AND t.status <> 'pulado' AND ? IN (t.account_id, t.to_account_id) AND t.date BETWEEN ? AND ?", m.account_id!, de, ate),
    linhas<{ t: number; d: string; o: Importacao['source']; ultima: number; rastro: number | null; valor: number; data: string; nome: string; excluido: number | null; mes: string | null }>(env.DB.prepare("SELECT l.transaction_id t, l.decision d, o.source o, coalesce(l.last_import, l.import_id) ultima, l.last_import rastro, l.amount valor, l.date data, t.description nome, t.deleted_at excluido, i.month mes FROM import_lines l JOIN imports o ON o.id = l.import_id JOIN transactions t ON t.id = l.transaction_id LEFT JOIN invoices i ON i.id = t.invoice_id WHERE l.target = ? AND l.transaction_id IS NOT NULL").bind(m.target)),
    pendencias(env, ate), calcularTudo(env), cartao ? null : conta(env, m.account_id!),
  ])
  const dono = new Map(finais.map(f => [f.last4, f.user_id]))
  for (const l of todas) { l.name_key = limparNome(l.description); l.user_id = (l.last4 && dono.get(l.last4)) || m.owner_id }
  const semDono = [...new Set(todas.flatMap(l => (l.decision === 'pendente' && l.last4 && !dono.has(l.last4) ? [l.last4] : [])))]
  const pendentes = todas.filter(l => l.decision === 'pendente'), jaLigadas = new Set(ligadas.filter(x => x.d !== 'mantida').map(x => x.t)), mantidas = new Set(ligadas.filter(x => x.d === 'mantida').map(x => x.t))
  // No mesmo formato, a linha repetida já foi reconhecida pelo identificador: se sobrou, é outra compra.
  const formato = (o: Importacao['source']) => (o === 'extrato_csv' ? 'extrato_pdf' : o), mesmoFormato = new Set(ligadas.filter(x => formato(x.o) === formato(m.source)).map(x => x.t))
  // Texto colado pode ser só um trecho, e importação aberta antes desta versão não guardou o que voltou.
  const voltaram = new Set(ligadas.filter(x => x.ultima === m.id).map(x => x.t)), rastro = m.source !== 'texto' && (!m.known || ligadas.some(x => x.rastro === m.id))
  const naoVoltou = (t: Lancamento) => rastro && jaLigadas.has(t.id) && !voltaram.has(t.id) && (cartao ? t.fatura === m.month : !!m.first_date && t.date >= m.first_date && t.date <= m.last_date!)
  // O último dia do extrato pode ter vindo incompleto.
  const sumiu = (t: Lancamento) => naoVoltou(t) && (cartao || t.date < m.last_date!)
  const cs: Candidato[] = [], importados: Candidato[] = []
  for (const t of txs) {
    if ((cartao ? !['gasto', 'estorno'].includes(t.kind) || (t.conferida && t.fatura !== m.month) : t.kind === 'ajuste')) continue
    const entra = t.kind === 'receita' || t.kind === 'estorno' || (t.kind === 'transferencia' && t.to_account_id === m.account_id)
    ;(jaLigadas.has(t.id) ? importados : cs).push({ importado: jaLigadas.has(t.id), chave: `t${t.id}`, valor: entra ? t.amount : 0 - t.amount, data: t.date, nome: t.description || t.categoria || (t.destino ? `Para ${t.destino}` : 'Sem descrição'), key: t.name_key, previsto: t.status === 'previsto', k: t.installment, n: t.parcelas, tx: t })
  }
  for (const x of [...p.aConfirmar, ...p.proximos]) if (x.rec && (cartao ? x.rec.card_id === m.card_id : x.rec.account_id === m.account_id || x.rec.to_account_id === m.account_id)) {
    const entra = x.kind === 'receita' || x.rec.to_account_id === m.account_id
    if (x.data >= de) cs.push({ chave: `r${x.rec.id}|${x.periodo}`, valor: !cartao && entra ? x.amount : 0 - x.amount, data: x.data, nome: x.description, key: limparNome(x.description), previsto: true, k: null, n: null, rec: x.rec, periodo: x.periodo })
  }
  // O que alguém separou não é ligado de novo sozinho.
  const casados = casar(pendentes.filter(l => l.reason !== SEPARADA), cs), { candidatos } = casados, exato = new Set(casados.pares.filter(p => combina(p.l.name_key, p.c.key)).map(p => p.l.id))
  const antigas = importados.filter(c => naoVoltou(c.tx!) && ['gasto', 'receita', 'estorno'].includes(c.tx!.kind)), emOutroFormato = new Set(antigas.filter(c => !mesmoFormato.has(c.tx!.id)).map(c => `${c.data}|${c.valor}`))
  const mesmoDiaEValor = new Set(pendentes.map(l => `${l.date}|${l.amount}`))
  // A que volta igual em outro formato é repetida, não mudada: não pode servir a duas linhas.
  const { certas, de: talvez } = mudadasDe(pendentes.filter(l => l.reason !== SEPARADA && !exato.has(l.id) && !emOutroFormato.has(`${l.date}|${l.amount}`)), antigas.filter(c => mesmoFormato.has(c.tx!.id) || !mesmoDiaEValor.has(`${c.data}|${c.valor}`)))
  // Antes do par só por valor vem o que já tinha vindo com o mesmo nome.
  const pares = casados.pares.filter(p => !talvez.has(p.l.id)), comPar = new Set(pares.map(x => x.l.id)), mudadas = m.problem ? [] : certas, doPar = new Map(casados.pares.map(p => [p.l.id, p.c]))
  for (const [id, l] of talvez) candidatos.set(id, [...l.map(c => ({ ...c, mudou: true })), ...(candidatos.get(id) ?? []), ...(doPar.has(id) ? [doPar.get(id)!] : [])])
  // Na fatura, só vale o que foi importado nela mesma.
  const tomadas = new Set([...talvez.values()].flat().map(c => c.chave))
  const { certas: repetidas, duvidas } = repetidasDe(pendentes.filter(l => l.reason !== SEPARADA && !comPar.has(l.id) && !candidatos.has(l.id)), importados.filter(c => !mesmoFormato.has(c.tx!.id) && !tomadas.has(c.chave) && (!cartao || c.tx!.fatura === m.month)))
  for (const x of repetidas) comPar.add(x.l.id)
  for (const [id, c] of await especiais(env, m, pendentes.filter(l => l.reason !== SEPARADA && !comPar.has(l.id) && !talvez.has(l.id) && !candidatos.get(l.id)?.some(c => c.valor === l.amount && combina(l.name_key, c.key))), cs, de, ate)) candidatos.set(id, [...c, ...(candidatos.get(id) ?? [])])
  for (const [id, c] of duvidas) candidatos.set(id, c)
  // Parcelas adiantadas: várias da mesma compra na mesma fatura. A primeira cria a compra; as outras viram pares depois.
  const adiantadas = new Set<number>()
  for (const g of Map.groupBy(pendentes.filter(l => l.installment && !comPar.has(l.id) && !candidatos.has(l.id)), l => `${l.name_key}|${l.installments}|${l.amount}|${l.user_id}`).values()) {
    const l = [...g].sort((a, b) => a.installment! - b.installment!)
    for (const x of l.slice(1)) if (x.installment !== l[0].installment && (x.approximate || l[0].approximate || Math.abs(diferenca(x.base_date ?? '', l[0].base_date ?? '')) <= DIAS)) adiantadas.add(x.id)
  }
  const citados = new Set([...pares.map(x => x.c.chave), ...repetidas.map(x => x.c.chave), ...[...candidatos.values()].flat().map(c => c.chave)])
  const faturas = [...tudo.values()].filter(x => !x.cartao.archived_at)
  /** Faturas que esta saída da conta pode ter pago. A de antes do app entra só com o total. */
  const opcoesDeFatura = (l: Linha): Opcao[] => [
    ...faturas.flatMap(x => x.faturas).filter(f => f.falta > 0 && Math.abs(diferenca(f.due_date, l.date)) < 45).map(f => ({ fatura: `k${f.card_id}|${f.month}`, texto: `${f.cartao.name}, ${f.month.split('-').reverse().join('/')}`, valor: f.falta, exata: f.falta === -l.amount })),
    ...faturas.filter(x => { const f = x.faturas.find(f => f.month === l.date.slice(0, 7)); return !f || (!f.compras && !f.pago && !f.checked_at) }).map(x => ({ fatura: `antes|k${x.cartao.id}`, texto: `${x.cartao.name}, fatura de antes do app`, valor: -l.amount, exata: false })),
  ].sort((a, b) => +b.exata - +a.exata)
  const pede = (l: Linha) => candidatos.has(l.id) || PEDE.has(l.hint) || (!cartao && l.amount < 0 && opcoesDeFatura(l).some(o => o.exata))
  const restam = pendentes.filter(l => !comPar.has(l.id) && !adiantadas.has(l.id)), decidir = restam.filter(pede), novas = restam.filter(l => !pede(l))
  const f = cartao ? (await fatura(env, m.card_id!, m.month!))?.f : undefined, dia = hoje(), fechada = !f || (dia >= f.closing_date && (!m.closing_date || dia >= m.closing_date))
  const soApp = !fechada ? [] : txs.filter(t => t.status === 'confirmado' && (!jaLigadas.has(t.id) || sumiu(t)) && !mantidas.has(t.id) && !citados.has(`t${t.id}`) && t.kind !== 'ajuste' && t.kind !== 'pagamento'
    && (cartao ? t.fatura === m.month : !!m.first_date && t.date >= m.first_date && t.date <= m.last_date!))
  // Saldo que o app tinha no dia do saldo informado pelo arquivo.
  const corte = m.last_date && [m.last_date, m.closing_date && m.closing_date < dia ? m.closing_date : m.closing_date ? dia : m.last_date].sort().at(-1)!
  const depois = alvo && corte ? (await env.DB.prepare("SELECT coalesce(sum(iif(t.to_account_id = ?1 OR t.kind IN ('receita', 'ajuste', 'estorno'), t.amount, -t.amount)), 0) v FROM transactions t WHERE ?1 IN (t.account_id, t.to_account_id) AND t.status = 'confirmado' AND t.deleted_at IS NULL AND t.date > ?2").bind(alvo.id, corte).first<{ v: number }>())!.v : 0
  const noApp = f ? f.total : alvo ? alvo.balance - depois : 0
  const dif = m.total === null || (!f && !corte) ? null : m.total - noApp, falta = (dif ?? 0) - m.rounding
  /** O que pode explicar a diferença: um lançamento a mais no app, ou o que veio no arquivo e aqui foi excluído ou está em outra fatura. */
  const pesa = (t: Lancamento) => (cartao ? (t.kind === 'estorno' ? -t.amount : t.amount) : t.kind === 'ajuste' || t.kind === 'receita' || t.kind === 'estorno' || t.to_account_id === m.account_id ? t.amount : -t.amount)
  const daqui = !falta ? [] : txs.filter(t => t.status === 'confirmado' && !(cartao && t.kind === 'pagamento') && (cartao ? t.fatura === m.month : !!corte && t.date <= corte))
  const gemeo = (t: Lancamento) => daqui.find(o => o.id !== t.id && combina(o.name_key, t.name_key) && o.kind === t.kind && Math.abs(diferenca(o.date, t.date)) <= DIAS && Math.abs(o.amount - t.amount) <= Math.max(CENTAVOS, t.amount * 0.05))
  const aMais = daqui.filter(t => pesa(t) === -falta).map(t => ({ t, gemeo: gemeo(t) })).sort((a, b) => +!!b.gemeo - +!!a.gemeo).slice(0, 3)
  const fora = !falta ? [] : ligadas.filter(x => x.ultima === m.id && (x.excluido || (cartao && x.mes !== m.month))).slice(0, 5)
  /** Quanto cada resposta muda o total do app. */
  const sinal = cartao ? -1 : 1, efeitoNovo = (l: Linha) => sinal * l.amount, efeitoLigar = (l: Linha, c: Candidato) => efeitoNovo(l) - (c.tx && !c.tipo && c.tx.status === 'confirmado' && (!cartao || c.tx.fatura === m.month) || c.tipo === 'avista' ? sinal * c.valor : 0)
  return { pesa, efeitoNovo, efeitoLigar, mudadas, sumiu, aMais, fora, falta, faturas: faturas.flatMap(x => x.faturas), m, cartao, todas, pendentes, semDono, pares, novas, decidir, candidatos, opcoesDeFatura, soApp, f, conta: alvo ?? undefined, fechada, noApp, depois, corte, repetidas, adiantadas: adiantadas.size, finais, diferenca: dif, pessoas: ps, donoDoNome: (l: Linha) => pessoaDe(l.description, ps) }
}

// ---------- decidir ----------
/** Categoria que a linha receberia. "IOF de Loja A" é imposto, mesmo que a Loja A tenha outra categoria. */
export async function sugestoesDe(env: Env, cats?: Categoria[]) {
  const [gastos, receitas, todas] = await Promise.all([historico(env, 'gasto'), historico(env, 'receita'), cats ?? categorias(env)]), deGasto = classificador(gastos), deReceita = classificador(receitas), padrao = (nome: string) => todas.find(c => c.name === nome && !c.archived_at)?.id ?? null
  return (l: Pick<Linha, 'hint'>, kind: string, name_key: string) => (l.hint === 'taxa' && kind === 'gasto' ? padrao('Impostos e tarifas') : null) ?? (kind === 'receita' ? deReceita : deGasto)(name_key) ?? (l.hint === 'salario' && kind === 'receita' ? padrao('Salário') : null)
}
/** `category_id`: escolhida; null, sem categoria; ausente, a do histórico. */
type Criar = { l: Linha; kind: 'gasto' | 'receita' | 'estorno' | 'transferencia' | 'pagamento' | 'ajuste'; category_id?: number | null; description?: string; user_id?: number; outra?: number; fatura?: { card: Cartao; month: string }; rec?: { r: Recorrencia; periodo: string } }
/** Cria os lançamentos das linhas em poucas instruções, qualquer que seja a quantidade: o banco limita as consultas por pedido. */
async function criar(env: Env, s: Sessao, x: Situacao, itens: Criar[], extras: D1PreparedStatement[] = []) {
  if (!itens.length) return
  const { m } = x, cartao = x.f?.cartao, [sugerir, seguintes] = await Promise.all([sugestoesDe(env), cartao ? mesesLivres(env, cartao, somarMeses(m.month!, 1), 98) : []])
  const compras: object[] = [], txs: object[] = [], meses = new Set<string>()
  for (const { l, kind, category_id, description = l.description, user_id = l.user_id, outra, fatura: paga, rec } of itens) {
    const c = `imp:${l.id}`, name_key = limparNome(description), valor = kind === 'ajuste' ? l.amount : Math.abs(l.amount), semCat = kind === 'transferencia' || kind === 'pagamento' || kind === 'ajuste'
    const sugerida = semCat || category_id || category_id === null ? null : sugerir(l, kind, name_key)
    const base = { kind, u: user_id, d: description, k: name_key, g: semCat ? null : category_id || sugerida, o: semCat ? null : category_id ? 'manual' : sugerida ? 'historico' : null, r: rec?.r.id ?? null, p: rec?.periodo ?? null }
    if (cartao && l.installment && kind === 'gasto') {
      const n = l.installments!, k = l.installment, data = l.base_date ?? mesmoDia(l.date, 1 - k)
      compras.push({ c, d: data, t: valor * (n - k + 1), n, k })
      for (let i = k; i <= n; i++) { const mes = i === k ? m.month! : seguintes[i - k - 1]; meses.add(mes); txs.push({ ...base, c: `${c}:${i}`, dt: mesmoDia(data, i - 1), v: valor, a: null, z: null, card: cartao.id, mes, compra: c, i }) }
    } else {
      if (cartao) meses.add(m.month!)
      const entra = l.amount > 0
      txs.push({ ...base, c, dt: l.date, v: valor, a: cartao ? null : outra && entra ? outra : m.account_id, z: outra ? (entra ? m.account_id : outra) : null, card: paga?.card.id ?? cartao?.id ?? null, mes: paga?.month ?? (cartao ? m.month : null), compra: null, i: null })
    }
  }
  const t = agora(), r = await env.DB.batch([
    abertaAinda(env, m), ...extras,
    ...(cartao ? [...meses].map(mes => garantirFatura(env, cartao, mes)) : []),
    ...blocos(compras).map(b => env.DB.prepare("INSERT INTO purchases (client_id, card_id, date, total, installments, first_installment, created_by, created_at) SELECT value->>'c', ?2, value->>'d', value->>'t', value->>'n', value->>'k', ?3, ?4 FROM json_each(?1)").bind(JSON.stringify(b), cartao!.id, s.user_id, t)),
    ...blocos(txs).map(b => env.DB.prepare(`INSERT INTO transactions (client_id, kind, status, date, amount, account_id, to_account_id, user_id, description, name_key, category_id, category_source, recurrence_id, period, created_by, created_at, invoice_id, purchase_id, installment, moved)
      SELECT value->>'c', value->>'kind', 'confirmado', value->>'dt', value->>'v', value->>'a', value->>'z', value->>'u', value->>'d', value->>'k', value->>'g', value->>'o', value->>'r', value->>'p', ?2, ?3,
        (SELECT id FROM invoices WHERE card_id = value->>'card' AND month = value->>'mes'), (SELECT id FROM purchases WHERE client_id = value->>'compra'), value->>'i', iif(value->>'card' IS NULL OR value->>'kind' = 'pagamento', 0, 1) FROM json_each(?1)`).bind(JSON.stringify(b), s.user_id, t)),
    env.DB.prepare(`UPDATE import_lines SET version = iif(decision = 'pendente', version + 1, NULL), decision = 'criada', tx_version = 1,
      transaction_id = (SELECT t.id FROM transactions t WHERE t.client_id = 'imp:' || import_lines.id || iif(EXISTS (SELECT 1 FROM purchases p WHERE p.client_id = 'imp:' || import_lines.id), ':' || import_lines.installment, '')) WHERE import_id = ?1 AND id IN (SELECT value FROM json_each(?2))`).bind(m.id, JSON.stringify(itens.map(i => i.l.id))),
  ]).catch(conflito)
  if (r === 'conflito') return r
  m.version++
}
/** Liga linhas a lançamentos que já existem. `banco`: usa o valor do banco. */
async function ligar(env: Env, s: Sessao, x: Situacao, pares: { l: Linha; c: Candidato; banco: boolean }[]) {
  if (!pares.length) return
  const { m } = x, mudam: object[] = [], linhasLigadas: object[] = [], sobras: { ultima: number; soma: number }[] = []
  for (const { l, c, banco } of pares) {
    const t = c.tx!, v = banco && t.kind !== 'pagamento' ? Math.abs(l.amount) : t.amount, traz = c.tipo === 'lugar', sai = traz || (x.cartao && t.fatura !== m.month), confirma = t.status === 'previsto', data = confirma || (c.mudou && !t.purchase_id) ? l.date : t.date, muda = v !== t.amount || data !== t.date || sai || confirma
    let resto: { ultima: number; soma: number } | undefined
    if (t.purchase_id && v !== t.amount && t.installment !== t.parcelas) resto = { ultima: t.purchase_id, soma: t.amount - v }
    if (resto) sobras.push(resto)
    if (muda) mudam.push({ t: t.id, w: t.version, v, d: data, z: traz ? 1 : 0 })
    linhasLigadas.push({ l: l.id, t: t.id, w: t.version + (muda ? 1 : 0), b: muda || c.mudou || c.compra ? JSON.stringify({ v: t.amount, s: t.status, d: t.date, i: t.invoice_id, m: t.moved, r: resto, mudou: c.mudou ? 1 : undefined, c: t.checked, tc: t.to_checked, ...(traz ? { z: 1 as const, a: t.account_id } : {}), compra: c.compra } satisfies Antes) : null })
  }
  const fica = x.cartao ? '(SELECT id FROM invoices WHERE card_id = ?4 AND month = ?5)' : 'iif(j.jz, NULL, coalesce(invoice_id, ?4, ?5))'
  const r = await env.DB.batch([
    abertaAinda(env, m),
    ...(x.f ? [garantirFatura(env, x.f.cartao, m.month!)] : []),
    // O IN faz o banco ir direto às linhas do bloco, em vez de ler a tabela toda para cada uma.
    ...blocos(mudam, 250).map(b => env.DB.prepare(`UPDATE transactions SET amount = j.jv, date = j.jd, status = 'confirmado', moved = iif(invoice_id IS ${fica}, moved, 1), invoice_id = ${fica}, account_id = iif(j.jz, ?6, account_id), checked = 0, to_checked = 0, version = iif(version = j.jw AND deleted_at IS NULL, version + 1, NULL), updated_by = ?2, updated_at = ?3
      FROM (SELECT value->>'t' jt, value->>'v' jv, value->>'d' jd, value->>'w' jw, value->>'z' jz FROM json_each(?1)) j WHERE transactions.id = j.jt AND transactions.id IN (SELECT value->>'t' FROM json_each(?1))`).bind(JSON.stringify(b), s.user_id, agora(), x.cartao ? m.card_id : null, x.cartao ? m.month : null, m.account_id)),
    // A última parcela absorve os centavos: o total da compra não muda.
    ...sobras.map(q => env.DB.prepare('UPDATE transactions SET amount = amount + ?1 WHERE id = (SELECT id FROM transactions WHERE purchase_id = ?2 ORDER BY installment DESC LIMIT 1)').bind(q.soma, q.ultima)),
    ...blocos(linhasLigadas, 250).map(b => env.DB.prepare(`UPDATE import_lines SET version = iif(decision = 'pendente', version + 1, NULL), decision = 'ligada', before = j.jb,
      transaction_id = (SELECT id FROM transactions WHERE id = j.jt AND deleted_at IS NULL AND version = j.jw), tx_version = j.jw FROM (SELECT value->>'l' jl, value->>'t' jt, value->>'b' jb, value->>'w' jw FROM json_each(?1)) j WHERE import_lines.id = j.jl AND import_lines.id IN (SELECT value->>'l' FROM json_each(?1)) AND +import_id = ?2`).bind(JSON.stringify(b), m.id)),
  ]).catch(conflito)
  if (r === 'conflito') return r
  m.version++
}
type Fim = Promise<Erro | 'conflito' | undefined>
const tipoDe = (x: Situacao, l: Linha) => (l.amount < 0 ? 'gasto' as const : x.cartao ? 'estorno' as const : 'receita' as const)
const ocorrencia = (l: Linha, c: Candidato): Criar => ({ l, kind: c.rec!.kind, description: c.rec!.description, user_id: c.rec!.user_id, category_id: (c.rec!.categoria_arquivada ? null : c.rec!.category_id) ?? undefined, outra: c.rec!.kind === 'transferencia' ? (l.amount > 0 ? c.rec!.account_id! : c.rec!.to_account_id!) : undefined, rec: { r: c.rec!, periodo: c.periodo! } })
export async function confirmarPares(env: Env, s: Sessao, x: Situacao, vistos: number): Fim {
  if (x.semDono.length) return { erro: 'Diga antes de quem é cada cartão.' }
  if (vistos !== x.pares.length) return 'conflito'
  const recs = x.pares.filter(p => p.c.rec), txs = x.pares.filter(p => p.c.tx)
  return (txs.length ? await ligar(env, s, x, txs.map(p => ({ ...p, banco: true }))) : undefined) ?? await criar(env, s, x, recs.map(p => ocorrencia(p.l, p.c)))
}
/** Logo depois do envio: o que é certo é ligado sozinho, e o que o banco mudou é atualizado. Se algo falhar, vira pergunta. */
export async function reconhecer(env: Env, s: Sessao, id: number) {
  const x = await situacao(env, (await importacao(env, id))!)
  if (x.m.problem) return
  const certos = x.pares.filter(p => p.certo && (!x.cartao || !p.c.tx || p.c.tx.fatura === x.m.month))
  await ligar(env, s, x, [...x.mudadas.map(p => ({ l: p.l, c: { ...p.c, mudou: true }, banco: true })), ...certos.filter(p => p.c.tx).map(p => ({ ...p, banco: true })), ...x.repetidas.filter(p => combina(p.l.name_key, p.c.key)).map(p => ({ ...p, banco: false }))])
    ?? await criar(env, s, x, certos.filter(p => p.c.rec).map(p => ocorrencia(p.l, p.c)))
}
/** Volta o lançamento ao que era antes de ser ligado. `t` e `w`: qual e em que versão; se mudou depois, o lote falha. */
const devolver = (env: Env, s: Sessao, antes: (Antes & { t: number; w: number })[]) => [
  ...blocos(antes, 250).map(b => env.DB.prepare(`UPDATE transactions SET amount = j.jv, status = j.js, date = j.jd, invoice_id = j.ji, account_id = iif(j.jz, j.ja, account_id), moved = j.jm, checked = j.jc, to_checked = j.jtc, version = iif(version = j.jw, version + 1, NULL), updated_by = ?2, updated_at = ?3
      FROM (SELECT value->>'t' jt, value->>'v' jv, value->>'s' js, value->>'d' jd, value->>'i' ji, value->>'m' jm, coalesce(value->>'c', 0) jc, coalesce(value->>'tc', 0) jtc, coalesce(value->>'z', 0) jz, value->>'a' ja, value->>'w' jw FROM json_each(?1)) j WHERE transactions.id = j.jt AND transactions.id IN (SELECT value->>'t' FROM json_each(?1))`).bind(JSON.stringify(b), s.user_id, agora())),
  ...antes.flatMap(a => (a.r ? [env.DB.prepare('UPDATE transactions SET amount = amount - ?1 WHERE id = (SELECT id FROM transactions WHERE purchase_id = ?2 ORDER BY installment DESC LIMIT 1)').bind(a.r.soma, a.r.ultima)] : [])),
  // Volta a ser à vista. Se outra parcela já foi usada em outro arquivo, o lote falha.
  ...antes.flatMap(a => (a.compra ? desparcelar(env, a.compra.p, a.compra.v) : [])),
]
/** "São duas compras": o lançamento volta ao que era, e a linha espera decisão sem ser ligada de novo sozinha. */
async function separar(env: Env, s: Sessao, x: Situacao, id: number): Fim {
  const l = await env.DB.prepare("SELECT l.decision d, l.transaction_id t, l.tx_version w, l.before, t.recurrence_id rec, t.version v FROM import_lines l JOIN transactions t ON t.id = l.transaction_id WHERE l.id = ? AND l.import_id = ? AND l.decision IN ('ligada', 'criada')").bind(id, x.m.id).first<{ d: string; t: number; w: number; before: string | null; rec: number | null; v: number }>()
  // O que a importação criou só se separa se for a ocorrência de uma recorrência, reconhecida sozinha.
  if (!l || (l.d === 'criada' && !l.rec)) return 'conflito'
  if (l.d === 'criada' && l.v !== l.w) return { erro: 'Este lançamento foi alterado depois de reconhecido. Abra-o para corrigir ou excluir.' }
  const r = await env.DB.batch([
    abertaAinda(env, x.m), ...(l.d === 'criada' ? [env.DB.prepare("UPDATE transactions SET client_id = 'separado:' || id, deleted_at = ?1, version = version + 1, updated_by = ?2, updated_at = ?1 WHERE id = ?3").bind(agora(), s.user_id, l.t)] : l.before && l.v === l.w ? devolver(env, s, [{ ...JSON.parse(l.before) as Antes, t: l.t, w: l.w }]) : []),
    // O que alguém alterou depois de ligado fica como está; só a ligação sai.
    env.DB.prepare("UPDATE import_lines SET version = version + 1, decision = 'pendente', transaction_id = NULL, tx_version = NULL, before = NULL, reason = ? WHERE id = ?").bind(SEPARADA, id),
  ]).catch(conflito)
  return r === 'conflito' ? r : undefined
}
/** O mesmo período veio antes em outro formato: a linha fica ligada ao lançamento que já existe, sem mudar nada nele. */
export async function reconhecerRepetidas(env: Env, s: Sessao, x: Situacao, vistos: number): Fim {
  return vistos !== x.repetidas.length ? 'conflito' : ligar(env, s, x, x.repetidas.map(p => ({ ...p, banco: false })))
}
export async function criarNovas(env: Env, s: Sessao, x: Situacao, vistos: number): Fim {
  if (x.semDono.length) return { erro: 'Diga antes de quem é cada cartão.' }
  if (x.m.problem) return { erro: 'A leitura deste arquivo não fechou. Crie uma de cada vez ou desfaça a importação.' }
  // O total visto na tela: se algo mudou nesse meio-tempo, a pessoa confere de novo antes de criar.
  return vistos !== x.novas.length ? 'conflito' : criar(env, s, x, x.novas.map(l => ({ l, kind: tipoDe(x, l) })))
}
async function ligarEspecial(env: Env, s: Sessao, x: Situacao, l: Linha, c: Candidato): Fim {
  if (c.tipo === 'apple') return criar(env, s, x, [{ l, kind: 'gasto', user_id: c.espera!.user_id, description: c.espera!.merchant || l.description }], [
    // Se alguém resolveu a espera nesse meio-tempo, nada é gravado.
    env.DB.prepare('UPDATE imports SET version = iif(EXISTS (SELECT 1 FROM wallet_inbox WHERE id = ?1 AND resolved_at IS NULL), version, NULL) WHERE id = ?2').bind(c.espera!.id, x.m.id),
    env.DB.prepare('UPDATE wallet_inbox SET resolved_at = ? WHERE id = ?').bind(agora(), c.espera!.id), env.DB.prepare('UPDATE import_lines SET before = ? WHERE id = ?').bind(JSON.stringify({ espera: c.espera!.id }), l.id),
  ])
  if (c.tipo === 'lugar') return ligar(env, s, x, [{ l, c, banco: true }])
  const t = c.tx!, campos: Record<string, string> = { parcelas: String(l.installments), versao: String(t.version) }, p = await parcelar(env, s, t, n => campos[n] ?? '', -l.amount * l.installments!)
  if (p === 'conflito' || 'erro' in p) return p
  const [tx] = await lancamentosOnde(env, 't.purchase_id = ? AND t.installment = 1', p.id), compra = { p: p.id, v: t.amount }
  const r = await ligar(env, s, x, [{ l, c: { ...c, tx, valor: -tx.amount, tipo: undefined, compra }, banco: true }])
  if (r) await env.DB.batch(desparcelar(env, p.id, t.amount))
  return r
}
export async function decidirLinha(env: Env, s: Sessao, x: Situacao, id: number, b: Bruto): Fim {
  const achada = x.pendentes.find(y => y.id === id), acao = b('acao')
  if (acao === 'separar') return separar(env, s, x, id)
  if (!achada) return 'conflito'
  // Texto colado sem sinal: quem decide diz se entrou.
  const l = achada.hint === 'sem_sinal' && b('tipo') === 'receita' ? { ...achada, amount: Math.abs(achada.amount) } : achada
  if (x.semDono.length) return { erro: 'Diga antes de quem é cada cartão.' }
  if (acao === 'ignorar') {
    const motivo = b('motivo').replace(/\s+/g, ' ').slice(0, 80)
    if (!motivo) return { erro: 'Diga por que esta linha não entra no app.' }
    const r = await env.DB.batch([abertaAinda(env, x.m), env.DB.prepare("UPDATE import_lines SET version = iif(decision = 'pendente', version + 1, NULL), decision = 'ignorada', reason = ? WHERE id = ?").bind(motivo, l.id)]).catch(conflito)
    return r === 'conflito' ? r : undefined
  }
  if (acao === 'ligar') {
    const c = [...(x.candidatos.get(l.id) ?? []), ...[...x.pares, ...x.repetidas].filter(p => p.l.id === l.id).map(p => p.c)].find(c => c.chave === b('alvo'))
    if (!c) return 'conflito'
    if (c.tipo) return ligarEspecial(env, s, x, l, c)
    if (c.rec) return criar(env, s, x, [ocorrencia({ ...l, amount: Math.sign(c.valor) * Math.abs(l.amount) }, c)])
    const banco = c.mudou || (b('valor') !== 'app' && !c.importado)
    if (banco && c.tx!.purchase_id && Math.abs(c.valor - l.amount) > CENTAVOS) return { erro: 'O valor da parcela no banco é diferente do da compra no app. Corrija a compra antes e volte aqui.' }
    return ligar(env, s, x, [{ l, c, banco }])
  }
  if (acao === 'transferir') {
    const outra = x.cartao ? undefined : (await contas(env)).find(a => String(a.id) === b('conta') && a.id !== x.m.account_id)
    if (!outra) return { erro: 'Escolha a outra conta.' }
    // Se ela começou depois desta data, o saldo inicial dela já inclui o valor: a transferência conta só aqui.
    return criar(env, s, x, [{ l, kind: 'transferencia', outra: outra.id }])
  }
  // Mexe no saldo desta conta sem virar gasto nem receita.
  if (acao === 'acertar') return x.cartao ? { erro: 'Escolha o que fazer com esta linha.' } : criar(env, s, x, [{ l, kind: 'ajuste' }])
  if (acao === 'pagar') {
    const o = x.opcoesDeFatura(l).find(o => o.fatura === b('fatura')), antes = o?.fatura.startsWith('antes|'), card = o && (await cartoes(env)).find(k => k.id === +/k(\d+)/.exec(o.fatura)![1])
    if (x.cartao || l.amount > 0 || !o || !card) return { erro: 'Escolha qual fatura foi paga.' }
    const month = antes ? l.date.slice(0, 7) : o.fatura.split('|')[1]
    const visto = antes ? 0 : x.faturas.find(f => f.card_id === card.id && f.month === month)?.pago ?? 0
    return criar(env, s, x, [{ l, kind: 'pagamento', description: `Fatura ${card.name}`, fatura: { card, month } }], [garantirFatura(env, card, month), garantirFatura(env, card, somarMeses(month, 1)),
      // Se alguém pagou esta fatura por outra tela nesse meio-tempo, nada é gravado.
      env.DB.prepare("UPDATE imports SET version = iif(coalesce((SELECT sum(t.amount) FROM transactions t JOIN invoices i ON i.id = t.invoice_id WHERE i.card_id = ?1 AND i.month = ?2 AND t.kind = 'pagamento' AND t.deleted_at IS NULL), 0) = ?3, version, NULL) WHERE id = ?4").bind(card.id, month, visto, x.m.id),
      ...(antes ? [env.DB.prepare("INSERT INTO transactions (client_id, kind, status, date, amount, user_id, description, name_key, created_by, created_at, invoice_id, moved) SELECT ?1, 'antes', 'confirmado', ?2, ?3, ?4, 'Antes do app', '', ?4, ?5, id, 1 FROM invoices WHERE card_id = ?6 AND month = ?7").bind(`imp:${l.id}:antes`, l.date, -l.amount, s.user_id, agora(), card.id, month)] : [])])
  }
  if (acao !== 'criar') return { erro: 'Escolha o que fazer com esta linha.' }
  const kind = tipoDe(x, l), escolhida = b('categoria'), cat = escolhida ? (await categorias(env)).find(c => String(c.id) === escolhida && c.kind === (kind === 'receita' ? 'receita' : 'gasto')) : undefined, desc = b('descricao').replace(/\s+/g, ' ')
  if (escolhida && !cat) return { erro: 'Escolha uma categoria ativa.' }
  if ([...desc].length > 80) return { erro: 'Use até 80 caracteres na descrição.' }
  return criar(env, s, x, [{ l, kind, category_id: cat?.id, description: desc || l.description }])
}
/** Final do cartão de cada pessoa; vale para as próximas faturas. */
export async function gravarFinais(env: Env, x: Situacao, b: Bruto): Promise<Erro | undefined> {
  // Também serve para corrigir um final já informado.
  const l = [...new Set([...x.semDono, ...x.finais.map(f => f.last4)])].filter(f => x.semDono.includes(f) || b(`final_${f}`)).map(f => ({ f, p: x.pessoas.find(p => String(p.id) === b(`final_${f}`)) }))
  if (l.some(y => !y.p)) return { erro: 'Escolha de quem é cada cartão.' }
  if (l.length) await env.DB.batch(l.map(y => env.DB.prepare('INSERT INTO card_endings VALUES (?1, ?2, ?3) ON CONFLICT (card_id, last4) DO UPDATE SET user_id = ?3').bind(x.m.card_id, y.f, y.p!.id)))
}
/** Lançamento que está no app e não veio no arquivo. */
export async function decidirSoApp(env: Env, s: Sessao, x: Situacao, id: number, acao: string): Fim {
  const t = x.soApp.find(y => y.id === id)
  if (!t) return 'conflito'
  if (acao === 'excluir' && !t.purchase_id) return await excluir(env, s, t.id) ? undefined : 'conflito'
  if (acao === 'proxima' && x.f && t.kind !== 'antes') return await mover(env, s, t, 1, x.f.month) ? undefined : 'conflito'
  if (acao === 'manter' && !x.cartao) {
    const r = await env.DB.batch([abertaAinda(env, x.m), env.DB.prepare("INSERT INTO import_lines (import_id, target, hash, date, amount, description, decision, transaction_id) VALUES (?, ?, ?, ?, ?, '', 'mantida', ?) ON CONFLICT (target, hash) DO UPDATE SET import_id = excluded.import_id").bind(x.m.id, x.m.target, `m:${t.id}`, t.date, t.amount, t.id)]).catch(conflito)
    if (r === 'conflito') return r
    x.m.version++
    return
  }
  return { erro: 'Escolha o que fazer com este lançamento.' }
}
/**
 * Todas as respostas da tela de uma vez. `l<linha>`: "novo" ou "=" e o candidato; `c<linha>`: categoria; `s<lançamento>`: o que
 * fazer com o que só está no app. O que ficou sem resposta continua pendente. Só vale o que o servidor ofereceu.
 */
export async function salvar(env: Env, s: Sessao, x: Situacao, b: Bruto): Promise<Erro | 'conflito' | 'parte' | undefined> {
  if (b('versao') !== String(x.m.version)) return 'conflito'
  if (x.semDono.length) return { erro: 'Diga antes de quem é cada cartão.' }
  const sugerir = await sugestoesDe(env), cats = await categorias(env), ligas: { l: Linha; c: Candidato }[] = [], novas: Criar[] = [], usados = new Set<string>(), doPar = new Map([...x.pares, ...x.repetidas].map(p => [p.l.id, p.c]))
  const comCategoria = new Set(x.novas.map(l => l.id))
  for (const l of x.pendentes) {
    const r = b(`l${l.id}`)
    if (r === 'novo') {
      if (l.hint === 'sem_sinal') return { erro: `Diga se "${l.description}" entrou ou saiu, em Mais opções.` }
      const kind = tipoDe(x, l), escolhida = b(`c${l.id}`), sug = sugerir(l, kind, l.name_key), cat = cats.find(c => String(c.id) === escolhida && !c.archived_at && c.kind === (kind === 'receita' ? 'receita' : 'gasto'))
      if (escolhida && !cat) return { erro: 'Escolha uma categoria ativa.' }
      // Aceitar a sugestão não é uma escolha nova: continua vindo do histórico. Em "A confirmar" não há campo: vale o histórico.
      novas.push({ l, kind, category_id: cat ? (cat.id === sug ? undefined : cat.id) : comCategoria.has(l.id) ? null : undefined })
    } else if (r.startsWith('=')) {
      const par = doPar.get(l.id), c = [...(x.candidatos.get(l.id) ?? []), ...(par ? [par] : [])].find(c => c.chave === r.slice(1))
      if (!c) return 'conflito'
      if (usados.has(c.chave)) return { erro: `Duas linhas do banco apontam para ${c.nome}. Escolha só uma.` }
      if (!c.tipo && c.tx?.purchase_id && Math.abs(c.valor - l.amount) > CENTAVOS) return { erro: 'O valor da parcela no banco é diferente do da compra no app. Corrija a compra antes e volte aqui.' }
      usados.add(c.chave); ligas.push({ l, c })
    } else if (r) return 'conflito'
  }
  if (x.m.problem && novas.length > 1) return { erro: 'A leitura deste arquivo não fechou. Lance uma de cada vez ou desfaça a importação.' }
  const soApp = x.soApp.flatMap(t => (b(`s${t.id}`) ? [{ t, acao: b(`s${t.id}`) }] : []))
  if (soApp.some(({ t, acao }) => !(acao === 'excluir' && !t.purchase_id) && !(acao === 'proxima' && x.cartao && t.kind !== 'antes') && !(acao === 'manter' && !x.cartao))) return { erro: 'Escolha o que fazer com cada lançamento que só está no app.' }
  let feito = false
  const passos: (() => Fim)[] = [
    ...(ligas.some(p => p.c.tx && !p.c.tipo) ? [() => ligar(env, s, x, ligas.filter(p => p.c.tx && !p.c.tipo).map(p => ({ ...p, banco: !p.c.importado || !!p.c.mudou })))] : []),
    ...ligas.filter(p => p.c.tipo).map(p => () => ligarEspecial(env, s, x, p.l, p.c)),
    ...(novas.length || ligas.some(p => p.c.rec) ? [() => criar(env, s, x, [...ligas.filter(p => p.c.rec).map(p => ocorrencia({ ...p.l, amount: Math.sign(p.c.valor) * Math.abs(p.l.amount) }, p.c)), ...novas])] : []),
    ...soApp.map(({ t, acao }) => () => decidirSoApp(env, s, x, t.id, acao)),
  ]
  for (const p of passos) { const r = await p(); if (r) return !feito ? r : r === 'conflito' ? 'parte' : { erro: `Uma parte foi salva. ${r.erro}` }; feito = true }
}
// ---------- concluir e desfazer ----------
/** `ajustar`: a pessoa viu a diferença `visto` e pediu o ajuste. `sem`: conclui sem conferir a conta ou a fatura. */
export async function concluir(env: Env, s: Sessao, x: Situacao, b: Bruto): Fim {
  const { m, f } = x, falta = x.pendentes.length + x.soApp.length, ajustar = b('acao') === 'ajustar', sem = b('acao') === 'sem', visto = b('visto') === '' ? NaN : +b('visto')
  if (m.status !== 'aberta') return 'conflito'
  if (falta) return { erro: falta === 1 ? 'Falta 1 decisão.' : `Faltam ${falta} decisões.` }
  let check: number | null = null
  if (f && x.fechada && !f.checked_at && f.id && !sem) {
    if (m.total === null) return { erro: 'O arquivo não traz o total da fatura. Conclua sem conferir e depois use "Conferir fatura".' }
    const campos: Record<string, string> = { total: numero(m.total), negativo: m.total < 0 ? '1' : '', versao: String(f.version) }, marcou = await marcar(env, f, n => campos[n] ?? '', [], true)
    if (marcou) return marcou
    const r = await concluirFatura(env, s, (await fatura(env, f.card_id, f.month))!.f, ajustar, visto)
    if (r) return r
  } else if (x.conta && x.diferenca !== null && !sem) {
    if (x.diferenca && (!ajustar || visto !== x.diferenca)) return { erro: 'O saldo do app ainda não é o do banco.' }
    if (await conferirSaldo(env, s, x.conta, m.total! + x.depois, m.client_id, x.diferenca ? 'ajuste' : undefined, x.corte!) === 'mudou') return 'conflito'
    check = (await env.DB.prepare('SELECT max(id) id FROM balance_checks WHERE account_id = ?').bind(x.conta.id).first<{ id: number }>())!.id
  }
  // O texto original do banco não fica guardado.
  const r = await env.DB.batch([
    env.DB.prepare("UPDATE imports SET version = iif(status = 'aberta', version + 1, NULL), status = 'concluida', finished_at = ?, unread = NULL, check_id = ? WHERE id = ?").bind(agora(), check, m.id),
    env.DB.prepare("UPDATE import_lines SET description = '' WHERE import_id = ?").bind(m.id),
    // Está no extrato: do lado desta conta, já apareceu no banco. `seen` lembra o que já estava marcado antes.
    ...(m.account_id ? [env.DB.prepare('UPDATE import_lines SET seen = 1 WHERE import_id = ?2 AND transaction_id IN (SELECT id FROM transactions WHERE (account_id = ?1 AND checked = 1) OR (to_account_id = ?1 AND to_checked = 1))').bind(m.account_id, m.id), env.DB.prepare("UPDATE transactions SET checked = iif(account_id = ?1, 1, checked), to_checked = iif(to_account_id = ?1, 1, to_checked) WHERE status = 'confirmado' AND deleted_at IS NULL AND id IN (SELECT transaction_id FROM import_lines WHERE import_id = ?2 AND decision IN ('criada', 'ligada'))").bind(m.account_id, m.id)] : []),
  ]).catch(conflito)
  return r === 'conflito' ? r : undefined
}
type Desfazer = { id: number; decision: Linha['decision']; transaction_id: number | null; tx_version: number | null; before: string | null; seen: number; versao: number | null; excluido: number | null; purchase_id: number | null; compra: number | null; outras: number; partes: number }
/** Volta tudo o que a importação fez. O que alguém alterou depois é mantido, com a linha, para não entrar em dobro na próxima. */
export async function desfazer(env: Env, s: Sessao, m: Importacao): Promise<Erro | 'conflito' | { mantidas: number }> {
  if (m.status === 'desfeita') return 'conflito'
  if (m.card_id && (await env.DB.prepare('SELECT checked_at FROM invoices WHERE card_id = ? AND month = ?').bind(m.card_id, m.month).first<{ checked_at: number | null }>())?.checked_at) return { erro: 'A fatura já foi conferida. Reabra a conferência antes de desfazer a importação.' }
  const ls = await linhas<Desfazer>(env.DB.prepare(`SELECT l.id, l.decision, l.transaction_id, l.tx_version, l.before, l.seen, t.version versao, t.deleted_at excluido, t.purchase_id, p.version compra,
    (SELECT count(*) FROM import_lines o WHERE o.transaction_id = l.transaction_id AND o.import_id <> l.import_id AND o.decision = 'ligada') outras,
    (SELECT count(*) FROM transactions q WHERE q.purchase_id = t.purchase_id AND (l.decision = 'criada' OR q.id <> t.id) AND (q.version <> 1 OR EXISTS (SELECT 1 FROM import_lines o WHERE o.transaction_id = q.id AND o.import_id <> l.import_id))) partes
    FROM import_lines l LEFT JOIN transactions t ON t.id = l.transaction_id LEFT JOIN purchases p ON p.id = t.purchase_id WHERE l.import_id = ?`).bind(m.id))
  const compraDe = (l: Desfazer) => (l.before ? (JSON.parse(l.before) as Antes).compra : undefined)
  const criadas = ls.filter(l => l.decision === 'criada' && !l.excluido), mexida = (l: Desfazer) => l.versao !== l.tx_version || !!l.outras || ((l.decision === 'criada' || !!compraDe(l)) && !!l.purchase_id && (l.compra !== 1 || !!l.partes))
  const ligadas = ls.filter(l => l.decision === 'ligada' && l.before && !l.excluido), mantidas = [...criadas, ...ligadas].filter(mexida), ids = new Set(mantidas.map(l => l.id)), volta = criadas.filter(l => !ids.has(l.id)), json = (l: unknown[]) => JSON.stringify(l), t = agora()
  const antes = ligadas.filter(l => !ids.has(l.id)).map(l => ({ t: l.transaction_id!, w: l.tx_version!, ...JSON.parse(l.before!) as Antes }))
  const inicio = inicioDe(m)
  const apagar = "deleted_at = ?1, version = version + 1, updated_by = ?2, updated_at = ?1"
  const r = await env.DB.batch([
    env.DB.prepare("UPDATE imports SET version = iif(status = ?3 AND version = ?4, version + 1, NULL), status = 'desfeita', finished_at = ?1, unread = NULL WHERE id = ?2").bind(t, m.id, m.status, m.version),
    env.DB.prepare(`UPDATE transactions SET ${apagar} WHERE id IN (SELECT value FROM json_each(?3)) AND deleted_at IS NULL`).bind(t, s.user_id, json(volta.filter(l => !l.purchase_id).map(l => l.transaction_id))),
    env.DB.prepare(`UPDATE transactions SET ${apagar} WHERE purchase_id IN (SELECT value FROM json_each(?3)) AND deleted_at IS NULL`).bind(t, s.user_id, json(volta.flatMap(l => l.purchase_id ?? []))),
    // O total "Antes do app" criado com o pagamento e o ajuste de saldo da conferência.
    env.DB.prepare(`UPDATE transactions SET ${apagar} WHERE client_id IN (SELECT value FROM json_each(?3)) AND deleted_at IS NULL`).bind(t, s.user_id, json([m.client_id, ...volta.map(l => `imp:${l.id}:antes`)])),
    env.DB.prepare('DELETE FROM balance_checks WHERE id = ?1 OR transaction_id = (SELECT id FROM transactions WHERE client_id = ?2)').bind(m.check_id, m.client_id),
    // As colunas podem ter sido o motivo de desfazer: o próximo CSV pergunta de novo.
    ...(m.source === 'csv' ? [env.DB.prepare('DELETE FROM import_formats WHERE target = ?').bind(m.target)] : []),
    ...devolver(env, s, antes),
    env.DB.prepare('UPDATE wallet_inbox SET resolved_at = NULL WHERE id IN (SELECT value FROM json_each(?))').bind(json(volta.flatMap(l => (l.before ? (JSON.parse(l.before) as { espera?: number }).espera ?? [] : [])))),
    // A conta volta a começar quando começava. O que ficou de antes disso não entra no saldo.
    ...(inicio ? [env.DB.prepare('UPDATE accounts SET opening_date = ?, opening_balance = ?, version = version + 1 WHERE id = ? AND opening_date = ? AND opening_balance = ?').bind(inicio.antesData, inicio.antesSaldo, m.account_id, inicio.data, inicio.saldo)] : []),
    // Perde a marca o que só esta importação viu no banco. A que nem foi concluída não marcou nada.
    ...(m.account_id && m.status === 'concluida' ? [
      // Outra importação que também viu passa a ser a dona da marca.
      env.DB.prepare('UPDATE import_lines SET seen = 0 WHERE target = ?1 AND import_id <> ?2 AND transaction_id IN (SELECT transaction_id FROM import_lines WHERE import_id = ?2 AND seen = 0)').bind(m.target, m.id),
      env.DB.prepare(`UPDATE transactions SET checked = iif(account_id = ?1, 0, checked), to_checked = iif(to_account_id = ?1, 0, to_checked) WHERE id IN (SELECT value FROM json_each(?2))
      AND NOT EXISTS (SELECT 1 FROM import_lines l JOIN imports o ON o.id = l.import_id WHERE l.transaction_id = transactions.id AND o.id <> ?3 AND o.account_id = ?1 AND o.status = 'concluida' AND l.decision IN ('criada', 'ligada'))`).bind(m.account_id, json(ls.filter(l => l.decision === 'ligada' && !l.seen && !ids.has(l.id)).map(l => l.transaction_id)), m.id)] : []),
    env.DB.prepare('DELETE FROM import_lines WHERE import_id = ?1 AND id NOT IN (SELECT value FROM json_each(?2))').bind(m.id, json([...ids])),
    env.DB.prepare("UPDATE import_lines SET description = '' WHERE import_id = ?").bind(m.id),
  ]).catch(conflito)
  return r === 'conflito' ? r : { mantidas: mantidas.length }
}
export const doImport = (env: Env, id: number) => lancamentosOnde(env, 't.deleted_at IS NULL AND t.id IN (SELECT transaction_id FROM import_lines WHERE import_id = ?)', id)
/** Lançamentos recém-criados sem categoria, para a IA sugerir. */
export const semCategoriaDe = async (env: Env, id: number) => (await linhas<{ t: number }>(env.DB.prepare("SELECT t.id t FROM import_lines l JOIN transactions t ON t.id = l.transaction_id WHERE l.import_id = ? AND l.decision = 'criada' AND t.category_id IS NULL LIMIT 1000").bind(id))).map(x => x.t)
