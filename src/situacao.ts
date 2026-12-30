// O que falta pagar ou receber, o que já foi quitado e o que já apareceu no banco. Só leitura.
import type { calcularTudo, Fatura } from './cartoes.ts'
import type { Filtros, Lancamento, Pendencia, Tipo } from './dados.ts'
import { limparNome } from './domain/categorize.ts'
import { fimDoMes } from './domain/dates.ts'

export const SITUACOES = { pagar: 'A pagar', receber: 'A receber', quitados: 'Quitados', atrasados: 'Atrasados', transferir: 'Transferências a fazer', fatura: 'Na fatura', banco: 'Falta conferir no banco' } as const
export type Filtro = keyof typeof SITUACOES
/** Estes saem das pendências; os outros, do que já está gravado. */
export const PENDENTES: Filtro[] = ['pagar', 'receber', 'atrasados', 'transferir']

type Faturas = Awaited<ReturnType<typeof calcularTudo>>
export type DaFatura = 'aberta' | 'parte' | 'paga'
/** Situação das compras de cada fatura. O que passou para a fatura seguinte está pago quando ela for paga. */
export function situacaoDasFaturas(tudo: Faturas) {
  const m = new Map<number, DaFatura>()
  for (const { faturas } of tudo.values()) {
    let seguinte: DaFatura = 'aberta'
    for (const f of faturas.toReversed()) {
      seguinte = f.situacao === 'paga' || f.situacao === 'vazia' ? 'paga' : f.passou ? (seguinte === 'paga' ? 'paga' : 'parte') : f.situacao === 'paga em parte' ? 'parte' : 'aberta'
      if (f.id) m.set(f.id, seguinte)
    }
  }
  return m
}

const ABERTO: Partial<Record<Tipo, string>> = { gasto: 'A pagar', receita: 'A receber', estorno: 'A receber', transferencia: 'A fazer' }
export const FEITO_COMO: Partial<Record<Tipo, string>> = { gasto: 'Pago', receita: 'Recebido', estorno: 'Recebido', transferencia: 'Feita', pagamento: 'Pago' }
export const aberto = (kind: Tipo, cartao: boolean, atrasado: boolean) => `${cartao ? 'Previsto' : ABERTO[kind] ?? 'Previsto'}${atrasado ? ' · atrasado' : ''}`
/** Sem `daFatura`, a compra no cartão não diz nada: na tela da fatura, por exemplo, já se sabe. */
export function rotulo(l: Lancamento, dia: string, daFatura?: DaFatura) {
  if (l.status === 'previsto') return aberto(l.kind, l.account_id === null, l.date < dia)
  if (l.account_id === null) return daFatura ? { aberta: 'Na fatura', parte: 'Fatura paga em parte', paga: 'Fatura paga' }[daFatura] : ''
  return l.no_banco ? '✓✓ No banco' : FEITO_COMO[l.kind] ? `✓ ${FEITO_COMO[l.kind]}` : ''
}

// Estorno na conta é dinheiro que entra.
const TIPOS: Partial<Record<Filtro, Tipo[]>> = { pagar: ['gasto'], receber: ['receita', 'estorno'], transferir: ['transferencia'] }
const serve = (x: Pendencia, s: Filtro | undefined, noCartao: boolean) => (s === 'atrasados' ? x.atrasado : s === 'fatura' ? noCartao : !!s && !!TIPOS[s]?.includes(x.kind) && !noCartao)
/** No mês atual, o que ficou para trás também está a pagar. Sem mês, a recorrência aparece só até hoje. */
const cabe = (data: string, f: Filtros, s: Filtro | undefined, dia: string, avulso = false) => s === 'atrasados' ? data < dia : !f.mes ? avulso || data <= dia
  : f.mes === dia.slice(0, 7) && s && s !== 'fatura' ? data <= fimDoMes(f.mes) : data.startsWith(f.mes)
/** Sem situação, só as recorrências do mês: o agendado já vem com os lançamentos. */
export function pendentesDe(lista: Pendencia[], f: Filtros, dia: string, s = f.situacao) {
  const q = f.q?.toLowerCase(), chave = limparNome(f.q ?? '')
  return lista.filter(x => {
    const o = x.rec ?? x.lanc
    if (s && s !== 'fatura' ? !serve(x, s, !!o.card_id) : !x.rec || (s ? !serve(x, s, !!o.card_id) : !f.mes)) return false
    return cabe(x.data, f, s, dia, !x.rec) && (!f.conta || [`k${o.card_id}`, String(o.account_id), String(o.to_account_id)].includes(f.conta)) && (!f.pessoa || String(o.user_id) === f.pessoa)
      && (!f.categoria || (f.categoria === 'sem' ? !o.category_id && x.kind !== 'transferencia' : String(o.category_id) === f.categoria))
      && (!q || x.description.toLowerCase().includes(q) || (!!chave && limparNome(x.description).includes(chave)))
  })
}
/** Faturas que contam como "a pagar". Fatura não tem categoria nem pessoa. */
export function faturasDe(tudo: Faturas, f: Filtros, dia: string, s = f.situacao): Fatura[] {
  if ((s !== 'pagar' && s !== 'atrasados') || f.categoria || f.pessoa) return []
  return [...tudo.values()].filter(x => !x.cartao.archived_at).flatMap(x => x.faturas).filter(x => x.falta > 0 && cabe(x.debita, f, s, dia)
    && (!f.conta || [`k${x.card_id}`, String(x.paga_por)].includes(f.conta)) && (!f.q || `fatura ${x.cartao.name}`.toLowerCase().includes(f.q.toLowerCase())))
}
/** Soma por sentido. Transferência não conta em nenhum; `pagamentos` conta a fatura paga no lugar das compras dela. */
export function somar(l: { kind: Tipo; amount: number; account_id: number | null }[], pagamentos = false) {
  let sai = 0, entra = 0
  for (const x of l) if (x.kind === 'receita' || (x.kind === 'estorno' && x.account_id !== null)) entra += x.amount; else if (x.kind === 'estorno') sai -= x.amount; else if (x.kind === 'gasto' || (pagamentos && x.kind === 'pagamento')) sai += x.amount
  return { sai, entra }
}
