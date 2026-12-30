import { diaSemana, fimDoMes, somarDias, somarMeses } from './dates.ts'

// ---------- ciclo ----------
export type Ciclo = { closing_day: number; due_day: number }
const noMes = (mes: string, dia: number) => { const d = `${mes}-${String(dia).padStart(2, '0')}`, fim = fimDoMes(mes); return d < fim ? d : fim }
/** Fechamento e vencimento da fatura que vence em `mes`. */
export const datasDaFatura = (c: Ciclo, mes: string) => ({
  closing_date: noMes(c.closing_day < c.due_day ? mes : somarMeses(mes, -1), c.closing_day),
  due_date: noMes(mes, c.due_day),
})
/** Fatura em que cai uma compra: a primeira que ainda não fechou. No dia do fechamento, já é a seguinte. */
export function mesDaCompra(c: Ciclo, data: string, corrigidos: Map<string, string> = new Map()) {
  for (let mes = somarMeses(data.slice(0, 7), -1); ; mes = somarMeses(mes, 1))
    if (data < (corrigidos.get(mes) ?? datasDaFatura(c, mes).closing_date)) return mes
}
/** Mesmo dia, `n` meses depois; em mês curto, o último dia. */
export const mesmoDia = (data: string, n: number) => noMes(somarMeses(data.slice(0, 7), n), +data.slice(8))

// ---------- divisão de centavos ----------
/** Parcelas iguais; a última absorve a sobra. */
export const dividir = (total: number, n: number) => { const p = Math.floor(total / n); return Array.from({ length: n }, (_, i) => (i < n - 1 ? p : total - p * (n - 1))) }
/** Reparte `valor` na proporção dos pesos; a soma é sempre exata. */
export function ratear(valor: number, pesos: number[]) {
  const total = pesos.reduce((a, b) => a + b, 0)
  if (!total) return pesos.map(() => 0)
  const exatos = pesos.map(p => (valor * p) / total), partes = exatos.map(Math.floor)
  const sobra = valor - partes.reduce((a, b) => a + b, 0)
  exatos.map((x, i) => [x - partes[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, sobra).forEach(([, i]) => { partes[i]++ })
  return partes
}

// ---------- faturas ----------
/** Categoria, ou uma linha própria: sem categoria, ajuste, antes do app, pago a mais. */
export type Chave = number | 'sem' | 'ajuste' | 'antes' | 'a_mais'
export type Entrada = { month: string; closing_date: string; debita: string; itens: { chave: Chave; valor: number }[]; pagamentos: { data: string; valor: number }[] }
export type Situacao = 'aberta' | 'fechada' | 'paga em parte' | 'paga' | 'vazia'
export type Calculada = { month: string; compras: number; anterior: number; total: number; pago: number; falta: number; passou: boolean; situacao: Situacao }
type Partes = Map<Chave, number>
const soma = (p: Partes) => [...p.values()].reduce((a, b) => a + b, 0)

/**
 * Todas as faturas de um cartão, em ordem. O que faltou depois do vencimento de uma fatura paga em parte
 * passa para a seguinte, assim como o que foi pago a mais. Fatura sem pagamento nenhum continua esperando.
 */
export function calcularFaturas(entradas: Entrada[], hoje: string) {
  const faturas: Calculada[] = [], pagos: { data: string; chave: Chave; valor: number }[] = []
  let herdado: Partes = new Map(), credito = 0
  for (const f of [...entradas].sort((a, b) => (a.month < b.month ? -1 : 1))) {
    const proprias: Partes = new Map()
    for (const i of f.itens) proprias.set(i.chave, (proprias.get(i.chave) ?? 0) + i.valor)
    const compras = soma(proprias), anterior = soma(herdado) - credito, total = compras + anterior, inicio = herdado
    // Quanto de cada categoria está quitado quando já se pagou `x`: primeiro o saldo anterior, depois as compras.
    const quitado = (x: number): Partes => {
      const r: Partes = new Map(), por = (v: number, p: Partes) => { const k = [...p.keys()]; ratear(v, [...p.values()]).forEach((y, i) => r.set(k[i], (r.get(k[i]) ?? 0) + y)) }
      const devido = Math.max(Math.min(x, total), 0), velho = Math.min(devido, soma(inicio))
      por(velho, inicio)
      por(devido - velho, proprias)
      if (x > devido) r.set('a_mais', x - devido)
      return r
    }
    let pago = 0
    for (const p of [...f.pagamentos].sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0))) {
      const antes = quitado(pago), depois = quitado(pago += p.valor)
      for (const [chave, v] of depois) if (v - (antes.get(chave) ?? 0)) pagos.push({ data: p.data, chave, valor: v - (antes.get(chave) ?? 0) })
    }
    const resto = total - pago, passou = resto > 0 && pago > 0 && f.debita < hoje
    faturas.push({ month: f.month, compras, anterior, total, pago, passou, falta: passou ? 0 : Math.max(resto, 0), situacao: pago > 0 && resto <= 0 ? 'paga' : pago > 0 ? 'paga em parte' : hoje < f.closing_date ? 'aberta' : total > 0 ? 'fechada' : 'vazia' })
    credito = Math.max(-resto, 0)
    herdado = new Map()
    if (passou) {
      const feito = quitado(pago)
      for (const p of [inicio, proprias]) for (const [k, v] of p) herdado.set(k, (herdado.get(k) ?? 0) + v)
      for (const [k, v] of feito) herdado.set(k, (herdado.get(k) ?? 0) - v)
      // Crédito que já abateu esta fatura não pode voltar como dívida.
      const excesso = soma(herdado) - resto
      if (excesso) { const k = [...herdado.keys()]; ratear(resto, [...herdado.values()]).forEach((v, i) => herdado.set(k[i], v)) }
    }
  }
  return { faturas, pagos }
}
/** Dia em que o banco debita: vencimento em dia não útil passa para o próximo útil. */
export const debitaEm = (vencimento: string, util: (d: string) => boolean) => { let d = vencimento; while (diaSemana(d) === 0 || diaSemana(d) === 6 || !util(d)) d = somarDias(d, 1); return d }

// ---------- Apple Pay ----------
/** "R$ 1.234,56", "R$1,234.56" ou "18,50" em centavos; undefined para outra moeda, negativo ou texto estranho. */
export function valorDaCarteira(texto: string) {
  const s = texto.replace(/[\s\u00a0\u202f]/g, '').replace(/^(R\$|BRL)|(R\$|BRL)$/gi, '')
  const m = /^(\d{1,3}(?:([.,])\d{3})*|\d+)(?:([.,])(\d{1,2}))?$/.exec(s)
  if (!m || (m[2] && m[2] === m[3])) return
  const v = +m[1].replace(/[.,]/g, '') * 100 + +(m[4] ?? '').padEnd(2, '0')
  return v > 0 && v <= 999_999_999 ? v : undefined
}
