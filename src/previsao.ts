import { agora, type Sessao } from './auth.ts'
import { carregarFaturas, cartoes, montarFaturas, type Cartao, type Extra } from './cartoes.ts'
import { categorias, contas, historico, identificador, linhas, pendencias, type Bruto, type Conta } from './dados.ts'
import { classificador, limparNome } from './domain/categorize.ts'
import { dividir, mesDaCompra } from './domain/cards.ts'
import { diferenca, fimDoMes, hoje, somarDias, somarMeses } from './domain/dates.ts'
import { centavos } from './domain/dinheiro.ts'
import { alertas, espalhar, faltaPorLugar, posicaoDoMenor, saldosDiarios, somar, type Movimento } from './domain/forecast.ts'

// ---------- estimativas ----------
export type Estimativa = { id: number; category_id: number; account_id: number | null; card_id: number | null; amount: number; version: number; categoria: string; cor: string; lugar: string }
/** Lugar inativo não entra: não há onde gastar. */
export const estimativas = (env: Env) => linhas<Estimativa>(env.DB.prepare(`SELECT e.*, c.name categoria, c.color cor, coalesce(a.name, k.name) lugar FROM estimates e JOIN categories c ON c.id = e.category_id
  LEFT JOIN accounts a ON a.id = e.account_id LEFT JOIN cards k ON k.id = e.card_id WHERE a.archived_at IS NULL AND k.archived_at IS NULL AND c.archived_at IS NULL ORDER BY c.name COLLATE NOCASE, lugar`))
export async function salvarEstimativa(env: Env, s: Sessao, b: Bruto, atual?: Estimativa): Promise<{ erro: string } | 'conflito' | undefined> {
  const amount = centavos(b('valor')), k = b('conta').startsWith('k'), lugar = k ? (await cartoes(env)).find(c => `k${c.id}` === b('conta')) : (await contas(env)).find(a => String(a.id) === b('conta') && a.kind !== 'caixinha')
  const cat = (await categorias(env)).find(c => String(c.id) === b('categoria') && c.kind === 'gasto')
  if (!amount) return { erro: 'Informe quanto costuma gastar por mês, como 800,00.' }
  if (atual) return (await env.DB.prepare('UPDATE estimates SET amount = ?, version = version + 1 WHERE id = ? AND version = ?').bind(amount, atual.id, +b('versao')).run()).meta.changes ? undefined : 'conflito'
  if (!cat || !lugar) return { erro: 'Escolha a categoria e onde costuma gastar.' }
  const client_id = identificador(b('client_id'))
  await env.DB.prepare('INSERT INTO estimates (client_id, category_id, account_id, card_id, amount, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(client_id, cat.id, k ? null : lugar.id, k ? lugar.id : null, amount, s.user_id, agora()).run()
  if (!await env.DB.prepare('SELECT 1 FROM estimates WHERE client_id = ?').bind(client_id).first()) return { erro: 'Já existe uma estimativa desta categoria neste lugar. Altere a que já está na lista.' }
}
export const excluirEstimativa = (env: Env, id: number) => env.DB.prepare('DELETE FROM estimates WHERE id = ?').bind(id).run()
/** Média por categoria dos 3 últimos meses completos; vazia se o uso ainda não cobre os três. */
export async function medias(env: Env, dia = hoje()) {
  const de = `${somarMeses(dia.slice(0, 7), -3)}-01`, ate = fimDoMes(somarMeses(dia.slice(0, 7), -1))
  // O mês em que o uso começou só conta se começou no dia 1º: um mês pela metade puxaria a média para baixo.
  const uso = await env.DB.prepare("SELECT (SELECT min(opening_date) FROM accounts) conta, (SELECT min(date) FROM transactions WHERE kind = 'gasto' AND status = 'confirmado' AND deleted_at IS NULL) gasto").first<{ conta: string | null; gasto: string | null }>()
  if (!uso?.gasto || !uso.conta || uso.conta > de || uso.gasto.slice(0, 7) > de.slice(0, 7)) return new Map<number, number>()
  const l = await linhas<{ c: number; v: number }>(env.DB.prepare(`SELECT category_id c, sum(iif(kind = 'estorno', -amount, amount)) v FROM transactions WHERE kind IN ('gasto', 'estorno') AND status = 'confirmado' AND deleted_at IS NULL AND category_id IS NOT NULL AND date BETWEEN ? AND ? GROUP BY 1`).bind(de, ate))
  return new Map(l.filter(x => x.v > 0).map(x => [x.c, Math.round(x.v / 3)]))
}

// ---------- previsão ----------
export type Simulacao = { valor: number; parcelas: number; conta: string }
export type MesPrevisto = { mes: string; comeca: number; menor: number; menorDia: string; faltaDia: string | null; provavel: boolean; fim: number; guardado: number; beneficio: number; grupos: [string, number][] }
export type Previsao = Awaited<ReturnType<typeof prever>>
const CONTAS = 'Contas e agendados', ESTIMADO = 'Gasto variável estimado', RESGATE = 'Resgate liberado'
export const TRANSF = 'Guardado e transferências'

/** Tudo o que se sabe e o que se estima, dia a dia, até o fim do 12º mês. Nada é gravado. */
export async function carregarPrevisao(env: Env, dia = hoje()) {
  const ate = fimDoMes(somarMeses(dia.slice(0, 7), 11))
  const [cs, base, p, est, gastos, nomes] = await Promise.all([
    contas(env), carregarFaturas(env), pendencias(env, ate, dia), estimativas(env),
    linhas<{ mes: string; c: number; lugar: string; v: number }>(env.DB.prepare(`SELECT substr(t.date, 1, 7) mes, t.category_id c, coalesce('k' || i.card_id, CAST(t.account_id AS TEXT)) lugar, sum(iif(t.kind = 'estorno', -t.amount, t.amount)) v
      FROM transactions t LEFT JOIN invoices i ON i.id = t.invoice_id WHERE t.kind IN ('gasto', 'estorno') AND t.status = 'confirmado' AND t.deleted_at IS NULL AND t.category_id IS NOT NULL AND t.date BETWEEN ? AND ? GROUP BY 1, 2, 3`).bind(`${dia.slice(0, 7)}-01`, ate)),
    historico(env, 'gasto'),
  ])
  // Recorrência com categoria automática: vale a que ela receberá ao ser confirmada, para não pesar também na estimativa.
  const automatica = new Map<number, number | null>(), conhecida = classificador(nomes)
  const pend = [...p.aConfirmar, ...p.proximos].map(x => {
    const r = x.rec
    if (!r || r.kind !== 'gasto' || (r.category_id && !r.categoria_arquivada)) return { ...x, categoria: (r ?? x.lanc!).category_id }
    if (!automatica.has(r.id)) automatica.set(r.id, conhecida(limparNome(r.description)))
    return { ...x, categoria: automatica.get(r.id)! }
  })
  return { dia, ate, cs, base, pend, est, gastos, pendencias: p }
}
export function prever({ dia, ate, cs, base, pend, est, gastos }: Omit<Awaited<ReturnType<typeof carregarPrevisao>>, 'pendencias'>, sim?: Simulacao) {
  const cartao = new Map(base.cs.map(c => [c.id, c])), corrigidos = new Map(base.cs.map(c => [c.id, new Map(base.fs.filter(f => f.card_id === c.id).map(f => [f.month, f.closing_date]))]))
  const travadas = new Set(base.fs.filter(f => f.checked_at).map(f => `${f.card_id}|${f.month}`)), ativas = new Set(cs.map(a => a.id))
  /** A mesma fatura em que a compra cairá ao ser confirmada: pela data dela, pulando as já conferidas. */
  const faturaDe = (c: Cartao, data: string) => { let m = mesDaCompra(c, data, corrigidos.get(c.id)); while (travadas.has(`${c.id}|${m}`)) m = somarMeses(m, 1); return m }
  const certos: Movimento[] = [], extras: Extra[] = [], contado = new Map<string, Map<string, number>>()
  const contar = (mes: string, cat: number | null, lugar: string, v: number) => { if (cat === null) return; const k = `${mes}|${cat}`, m = contado.get(k) ?? new Map<string, number>(); m.set(lugar, (m.get(lugar) ?? 0) + v); contado.set(k, m) }
  for (const g of gastos) contar(g.mes, g.c, g.lugar, g.v)

  // Recorrências e agendados.
  for (const x of pend) {
    const o = x.rec ?? x.lanc, texto = `${x.description || x.conta}${x.provavel ? ' (data provável)' : ''}`, provavel = x.provavel
    if (x.kind === 'gasto' || x.kind === 'estorno') contar(x.data.slice(0, 7), x.categoria, o.card_id ? `k${o.card_id}` : String(o.account_id), x.kind === 'estorno' ? -x.amount : x.amount)
    if (o.card_id) { extras.push({ card: o.card_id, month: x.rec ? faturaDe(cartao.get(o.card_id)!, x.data) : x.lanc!.fatura!, valor: x.kind === 'estorno' ? -x.amount : x.amount }); continue }
    if (x.kind === 'transferencia') certos.push({ data: x.data, conta: o.account_id!, valor: -x.amount, texto, provavel, grupo: TRANSF }, { data: x.data, conta: o.to_account_id!, valor: x.amount, texto, provavel, grupo: TRANSF })
    else certos.push({ data: x.data, conta: o.account_id!, valor: x.kind === 'gasto' ? -x.amount : x.amount, texto, provavel, grupo: x.kind === 'gasto' ? CONTAS : 'Entradas' })
  }
  if (sim) {
    if (!sim.conta.startsWith('k')) certos.push({ data: dia, conta: +sim.conta, valor: -sim.valor, texto: 'Compra simulada', grupo: 'Compra simulada' })
    else { const c = cartao.get(+sim.conta.slice(1))!, mes = faturaDe(c, dia); dividir(sim.valor, sim.parcelas).forEach((valor, i) => extras.push({ card: c.id, month: somarMeses(mes, i), valor })) }
  }
  // Estimativas: o que falta gastar em cada mês, espalhado pelos dias que restam.
  const provaveis: Movimento[] = [], extrasEst: Extra[] = [], grupos = Map.groupBy(est, e => e.category_id)
  for (let mes = dia.slice(0, 7); mes <= ate.slice(0, 7); mes = somarMeses(mes, 1)) {
    const de = mes === dia.slice(0, 7) ? dia : `${mes}-01`, dias = diferenca(fimDoMes(mes), de) + 1
    for (const [cat, l] of grupos) for (const [lugar, total] of faltaPorLugar(new Map(l.map(e => [e.card_id ? `k${e.card_id}` : String(e.account_id), e.amount])), contado.get(`${mes}|${cat}`) ?? new Map())) {
      if (!total) continue
      const nome = l[0].categoria
      if (!lugar.startsWith('k')) espalhar(total, dias).forEach((v, i) => { if (v) provaveis.push({ data: somarDias(de, i), conta: +lugar, valor: -v, texto: nome, grupo: ESTIMADO, estimado: true }) })
      else { const c = cartao.get(+lugar.slice(1))!, porMes = new Map<string, number>(); espalhar(total, dias).forEach((v, i) => { const m = faturaDe(c, somarDias(de, i)); porMes.set(m, (porMes.get(m) ?? 0) + v) }); for (const [month, valor] of porMes) extrasEst.push({ card: c.id, month, valor }) }
    }
  }
  // Faturas: o que falta pagar em cada uma, na conta e no dia certos.
  const pagar = (ex: Extra[]): Movimento[] => [...montarFaturas(base, dia, ex).values()].flatMap(({ cartao: c, faturas }) => faturas.filter(f => f.falta > 0).map(f => ({ data: f.debita, conta: ativas.has(f.paga_por) ? f.paga_por : c.account_id, valor: -f.falta, texto: `Fatura ${c.name}`, grupo: `Fatura ${c.name}` })))
  const so = [...certos, ...pagar(extras)], tudo = est.length ? [...certos, ...provaveis, ...pagar([...extras, ...extrasEst])] : so
  const lista = cs.map(a => ({ id: a.id, saldo: a.balance })), n = diferenca(ate, dia) + 1, confirmado = saldosDiarios(lista, so, dia, ate), previsto = est.length ? saldosDiarios(lista, tudo, dia, ate) : confirmado
  const juntar = (s: Map<number, number[]>, f: (a: Conta) => boolean) => somar(cs.filter(f).map(a => s.get(a.id)!), n)
  const livre = juntar(previsto, a => !!a.is_free), guardado = juntar(previsto, a => a.kind === 'caixinha'), beneficio = juntar(previsto, a => a.kind === 'beneficio')
  /**
   * O que a tela mostra: '' é o Livre; 'tudo', Livre + guardado; ou o id de uma conta. Em 'tudo', a caixinha com resgate
   * futuro só entra no dia do resgate: até lá, o que se guarda nela sai do total.
   */
  const visao = (qual: string) => {
    const l = cs.filter(a => (qual === 'tudo' ? a.kind !== 'beneficio' : qual ? String(a.id) === qual : a.is_free)), ids = new Set(l.map(a => a.id))
    const abre = new Map(qual === 'tudo' ? l.flatMap(a => (a.kind === 'caixinha' && a.available_from && a.available_from > dia ? [[a.id, diferenca(a.available_from, dia)] as const] : [])) : [])
    const total = (s: Map<number, number[]>) => somar(l.map(a => { const v = s.get(a.id)!, k = abre.get(a.id) ?? 0; return k ? v.map((x, i) => (i < k ? 0 : x)) : v }), n)
    const saldo = total(previsto), movimentos = tudo.filter(m => ids.has(m.conta) && m.data <= ate && diferenca(m.data, dia) >= (abre.get(m.conta) ?? -Infinity))
    for (const [id, k] of abre) if (k < n) movimentos.push({ data: somarDias(dia, k), conta: id, valor: previsto.get(id)![k - 1], texto: `${RESGATE}: ${cs.find(a => a.id === id)!.name}`, grupo: RESGATE })
    const meses: MesPrevisto[] = [], porMes = Map.groupBy(movimentos, m => (m.data < dia ? dia : m.data).slice(0, 7))
    let comeca = l.reduce((t, a) => t + (abre.has(a.id) ? 0 : a.balance), 0)
    for (let mes = dia.slice(0, 7); mes <= ate.slice(0, 7); mes = somarMeses(mes, 1)) {
      const i = Math.max(diferenca(`${mes}-01`, dia), 0), f = diferenca(fimDoMes(mes), dia), p = posicaoDoMenor(saldo, i, f), g = new Map<string, number>(), falta = saldo.findIndex((v, k) => k >= i && k <= f && v < 0), doMes = porMes.get(mes) ?? []
      for (const m of doMes) g.set(m.grupo, (g.get(m.grupo) ?? 0) + m.valor)
      meses.push({ mes, comeca, menor: saldo[p], menorDia: somarDias(dia, p), faltaDia: falta < 0 ? null : somarDias(dia, falta), provavel: doMes.some(m => m.provavel), fim: saldo[f], guardado: guardado[f], beneficio: beneficio[f], grupos: [...g].filter(x => x[1]).sort((a, b) => b[1] - a[1]) })
      comeca = saldo[f]
    }
    return { previsto: saldo, confirmado: total(confirmado), movimentos, meses, travadas: cs.filter(a => abre.has(a.id)) }
  }
  const doLivre = visao(''), livres = new Set(cs.filter(a => a.is_free).map(a => a.id))
  const comuns = cs.filter(a => a.kind !== 'caixinha' && a.kind !== 'beneficio')
  return {
    dia, contas: cs, meses: doLivre.meses, visao, temGuardado: cs.some(a => !a.is_free && a.kind !== 'beneficio'), temEstimativa: est.length > 0, temAlgo: pend.length > 0 || so.length > 0,
    livre: { previsto: livre, confirmado: doLivre.confirmado }, previsto, confirmado, menor30: posicaoDoMenor(livre, 0, 30),
    alertas: alertas(comuns.map(a => ({ id: a.id, livre: !!a.is_free, margem: a.safety_margin })), previsto, cs.filter(a => a.kind === 'caixinha').map(a => ({ saldo: a.balance, desde: a.available_from })), dia, 30, tudo.filter(m => m.grupo === 'Entradas' && livres.has(m.conta)).map(m => diferenca(m.data, dia))),
    temBeneficio: cs.some(a => a.kind === 'beneficio'),
  }
}
/** Menor saldo de uma conta em cada mês, com o dia; serve à conta que paga a compra e não está no "Livre". */
export const menoresDaConta = (p: Previsao, conta: number) => p.meses.map(({ mes }) => {
  const l = p.previsto.get(conta)!, i = posicaoDoMenor(l, Math.max(diferenca(`${mes}-01`, p.dia), 0), diferenca(fimDoMes(mes), p.dia))
  return { mes, menor: l[i], menorDia: somarDias(p.dia, i) }
})
export async function lerSimulacao(env: Env, b: Bruto): Promise<Simulacao | { erro: string }> {
  const valor = centavos(b('valor')), n = /^\d{1,2}$/.test(b('parcelas') || '1') ? +(b('parcelas') || '1') : 0, conta = b('conta')
  if (!valor) return { erro: 'Informe o valor da compra, como 3.000,00.' }
  const noCartao = conta.startsWith('k'), existe = noCartao ? (await cartoes(env)).some(c => `k${c.id}` === conta) : (await contas(env)).some(a => String(a.id) === conta && a.kind !== 'caixinha')
  if (!existe) return { erro: 'Escolha o cartão ou a conta.' }
  if (n < 1 || n > 48 || valor < n) return { erro: 'Use de 1 a 48 parcelas.' }
  if (!noCartao && n > 1) return { erro: 'Parcelar só vale no cartão. Na conta, simule à vista.' }
  return { valor, parcelas: n, conta }
}
