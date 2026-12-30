import { ratear } from './cards.ts'
import { diferenca, somarDias } from './dates.ts'

export type Movimento = { data: string; conta: number; valor: number; texto: string; grupo: string; estimado?: boolean; provavel?: boolean }
export type ContaPrevista = { id: number; saldo: number }

/** Saldo de cada conta no fim de cada dia, de `hoje` a `ate`. O que venceu antes pesa hoje. */
export function saldosDiarios(contas: ContaPrevista[], movimentos: Movimento[], hoje: string, ate: string) {
  const n = diferenca(ate, hoje) + 1, por = new Map(contas.map(c => [c.id, new Array<number>(n).fill(0)]))
  for (const m of movimentos) { const i = Math.max(diferenca(m.data, hoje), 0), l = por.get(m.conta); if (l && i < n) l[i] += m.valor }
  for (const c of contas) { const l = por.get(c.id)!; l[0] += c.saldo; for (let i = 1; i < n; i++) l[i] += l[i - 1] }
  return por
}
export const somar = (listas: number[][], n: number) => Array.from({ length: n }, (_, i) => listas.reduce((t, l) => t + l[i], 0))
/** Primeiro dia com o menor valor, entre `de` e `ate` (posições, inclusive). */
export const posicaoDoMenor = (l: number[], de = 0, ate = l.length - 1) => { let p = de; for (let i = de; i <= ate; i++) if (l[i] < l[p]) p = i; return p }

/** Valor por dia, sem perder centavos: a soma é sempre o total. */
export const espalhar = (total: number, dias: number) => Array.from({ length: dias }, (_, i) => Math.round((total * (i + 1)) / dias) - Math.round((total * i) / dias))

/**
 * Quanto falta gastar em cada lugar. O gasto feito num lugar abate primeiro a estimativa dele;
 * o que passou dela, ou foi pago em outro lugar, abate as demais na proporção do que ainda falta.
 */
export function faltaPorLugar(estimado: Map<string, number>, contado: Map<string, number>) {
  let fora = 0
  const lugares = [...estimado.keys()], resta = lugares.map(k => { const x = estimado.get(k)! - (contado.get(k) ?? 0); if (x < 0) fora -= x; return Math.max(x, 0) })
  for (const [k, v] of contado) if (!estimado.has(k)) fora += v
  const total = resta.reduce((a, b) => a + b, 0)
  return new Map(ratear(Math.max(total - Math.max(fora, 0), 0), resta).map((v, i) => [lugares[i], v]))
}

/** `hoje`: dá para transferir já; senão, a conta só terá o dinheiro no dia da falta, e a transferência é agendada. */
export type Doadora = { id: number; cede: number; hoje: boolean }
export type Alerta = { conta: number; dia: number; pior: number; falta: number; doadoras: Doadora[]; guardado: number }
/** Arredonda para reais inteiros, para a sugestão ficar fácil de transferir. */
const paraCima = (c: number) => Math.ceil(c / 100) * 100, paraBaixo = (c: number) => Math.floor(c / 100) * 100
/**
 * Contas que ficam abaixo da margem nos primeiros `dias`. Trata uma falta de cada vez: vale a pior situação até
 * a próxima entrada de dinheiro (`entradas`, em posições). Sugere tirar de contas livres que continuem acima da
 * margem delas; só o que ainda faltar é comparado com o dinheiro guardado e disponível.
 * Com mais de uma falta, atende primeiro a que vem antes e, no mesmo dia, a menor.
 */
export function alertas(contas: { id: number; livre: boolean; margem: number }[], saldos: Map<number, number[]>, guardado: { saldo: number; desde: string | null }[], hoje: string, dias: number, entradas: number[] = []) {
  const pior = (id: number, de: number, ate: number) => { const l = saldos.get(id)!, u = Math.min(ate, l.length - 1); return l[posicaoDoMenor(l, Math.min(de, u), u)] }
  const faltas = contas.flatMap(c => {
    const dia = saldos.get(c.id)!.findIndex((v, i) => i <= dias && v < c.margem)
    if (dia < 0) return []
    const proxima = entradas.filter(e => e > dia).reduce((a, b) => Math.min(a, b), dias + 1), pontoBaixo = pior(c.id, dia, proxima - 1)
    return [{ conta: c.id, dia, pior: pontoBaixo, falta: paraCima(c.margem - pontoBaixo) }]
  }).sort((a, b) => a.dia - b.dia || a.falta - b.falta)
  // O que uma conta cede para uma falta não é oferecido de novo para a seguinte.
  const cedido = new Map<number, number>(), sobra = (o: { id: number; margem: number }, de: number) => pior(o.id, de, dias) - o.margem - (cedido.get(o.id) ?? 0)
  return faltas.map((f): Alerta => {
    const possiveis = contas.filter(o => o.livre && o.id !== f.conta).map(o => ({ id: o.id, cede: paraBaixo(sobra(o, f.dia)), desdeJa: sobra(o, 0) })).filter(o => o.cede > 0).sort((a, b) => b.cede - a.cede)
    // A menor que resolve sozinha; se nenhuma resolve, as maiores, até completar.
    const sozinha = possiveis.findLast(o => o.cede >= f.falta), doadoras: Doadora[] = []
    let resta = f.falta
    for (const o of sozinha ? [sozinha] : possiveis) { if (!resta) break; const cede = Math.min(o.cede, resta); doadoras.push({ id: o.id, cede, hoje: o.desdeJa >= cede }); cedido.set(o.id, (cedido.get(o.id) ?? 0) + cede); resta -= cede }
    const data = somarDias(hoje, f.dia)
    return { ...f, doadoras, guardado: resta ? guardado.filter(g => !g.desde || g.desde <= data).reduce((t, g) => t + Math.max(g.saldo, 0), 0) : 0 }
  })
}
