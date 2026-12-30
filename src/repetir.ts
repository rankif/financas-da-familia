import { agora, type Sessao } from './auth.ts'
import { ativa, calendarios, inserirRecorrencia, lancamentosOnde, recorrencias, type Bruto, type Lancamento, type NovaRecorrencia, type Recorrencia } from './dados.ts'
import { generico, limparNome } from './domain/categorize.ts'
import { diaSemana, diferenca, grupo, hoje, HORIZONTE, inicioDoPeriodo, ocorrencias, somarDias, type Calendarios, type Ocorrencia, type Regra } from './domain/dates.ts'
import { numero } from './domain/dinheiro.ts'

export const podeRepetir = (l: Lancamento) => (l.kind === 'gasto' || l.kind === 'receita' || l.kind === 'transferencia') && !l.purchase_id && !l.recurrence_id && !l.deleted_at && !l.travado && l.status !== 'pulado'
/** Período da regra em que uma data cai: o mês, o ano ou a semana, que começa no dia da regra. */
const periodoDe = (r: Regra, data: string) => (grupo(r.rule) === 'mensal' ? data.slice(0, 7) : r.rule === 'anual' ? data.slice(0, 4) : somarDias(data, -((diaSemana(data) - r.weekday + 7) % 7)))
const mesmoLugar = (a: { kind: string; account_id: number | null; card_id: number | null; to_account_id: number | null }, b: typeof a) => a.kind === b.kind && a.to_account_id === b.to_account_id && (a.card_id ? a.card_id === b.card_id : !b.card_id && a.account_id === b.account_id)

/** Formulário preenchido com o lançamento: todo mês, no mesmo dia. */
export const preenchido = (l: Lancamento): Bruto => {
  const dia = +l.date.slice(8), m: Record<string, string | number | null> = {
    versao: l.version, tipo: l.kind, valor: numero(l.amount), descricao: l.description, conta: l.card_id ? `k${l.card_id}` : l.account_id, destino: l.to_account_id, pessoa: l.user_id,
    // Sugestão da IA ainda não confirmada não vira escolha da pessoa.
    [`categoria_${l.kind}`]: l.ai_probability === null ? l.category_id : null,
    regra: 'dia_mes', n: dia, ordem: Math.ceil(dia / 7), semana: diaSemana(l.date), mes: +l.date.slice(5, 7),
  }
  return n => String(m[n] ?? '')
}
/** O que a pessoa precisa saber antes de salvar: o mesmo gasto já lançado depois, e recorrência igual que já existe. */
export async function parecidas(env: Env, l: Lancamento) {
  const nome = l.name_key && !generico(l.name_key) ? l.name_key : ''
  const [depois, recs] = await Promise.all([nome ? lancamentosOnde(env, "t.name_key = ? AND t.date > ? AND t.purchase_id IS NULL AND t.deleted_at IS NULL AND t.status <> 'pulado'", nome, l.date) : [], recorrencias(env)])
  return { ultimo: depois.filter(x => mesmoLugar(l, x)).at(-1), igual: nome ? recs.find(r => ativa(r) && mesmoLugar(l, r) && limparNome(r.description) === nome) : undefined }
}
/** Primeira vez depois do período do lançamento, e do último igual, que ainda não passou. `desde` é a data escolhida, se houver. */
export function comecar(r: NovaRecorrencia, l: Lancamento, ultimo: Lancamento | undefined, cal: Calendarios, desde = ''): { periodo: string; regra: NovaRecorrencia; datas: Ocorrencia[] } | undefined {
  const dia = hoje(), piso = desde > dia ? desde : dia, ate = somarDias(piso > l.date ? piso : l.date, HORIZONTE)
  const todas = ocorrencias({ ...r, start_date: somarDias(l.date, -400), end_date: null, previous_id: 1 }, cal, ate)
  // Antecipar, adiar ou deslocar pode levar a vez de um mês para o vizinho: se a regra dá exatamente aquela data, vale o período dela.
  const vez = (data: string) => todas.find(o => o.data === data)?.periodo ?? periodoDe(r, data), periodo = vez(l.date), feito = ultimo ? vez(ultimo.date) : periodo
  const i = todas.findIndex(o => o.periodo > feito && o.data >= piso && o.data > (ultimo ?? l).date)
  if (i < 1) return
  // O início fica no meio do caminho desde a vez anterior: um feriado cadastrado depois muda a data sem tirar esta vez nem trazer aquela.
  const inicio = inicioDoPeriodo(todas[i].periodo), antes = todas[i - 1].data, meio = somarDias(antes, Math.ceil(diferenca(todas[i].data, antes) / 2)), regra = { ...r, start_date: inicio < meio ? inicio : meio }
  const datas = ocorrencias(regra, cal, ate).slice(0, 6)
  return datas.length ? { periodo, regra, datas } : undefined
}
/** Cria a recorrência e liga o lançamento, ou nada. Falso se ele mudou enquanto a tela estava aberta. */
export async function repetir(env: Env, s: Sessao, l: Lancamento, versao: number, regra: NovaRecorrencia, periodo: string, client_id: string) {
  const em = agora(), LIVRE = 'id = ? AND version = ? AND recurrence_id IS NULL AND purchase_id IS NULL AND deleted_at IS NULL'
  const r = await env.DB.batch([
    inserirRecorrencia(env, s, regra, client_id, null, { sql: `EXISTS (SELECT 1 FROM transactions WHERE ${LIVRE})`, v: [l.id, versao] }, em),
    env.DB.prepare(`UPDATE transactions SET recurrence_id = (SELECT id FROM recurrences WHERE client_id = ?), period = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE ${LIVRE} AND EXISTS (SELECT 1 FROM recurrences WHERE client_id = ?)`).bind(client_id, periodo, s.user_id, em, l.id, versao, client_id),
  ])
  return r[1].meta.changes > 0
}
/** A recorrência do lançamento; se ela foi dividida em "esta e as próximas", a mais nova. */
export async function recorrenciaDe(env: Env, l: Lancamento) {
  if (!l.recurrence_id) return
  const recs = await recorrencias(env)
  let r = recs.find(x => x.id === l.recurrence_id)
  for (let n; r && (n = recs.find(x => x.previous_id === r!.id));) r = n
  return r
}
/** Só enquanto nada aconteceu depois de criar: as duas gravações têm o mesmo instante. */
const daParaDesfazer = (l: Lancamento, r: Recorrencia) => l.recurrence_id === r.id && r.version === 1 && l.updated_at === r.created_at
export async function criada(env: Env, l: Lancamento, r: Recorrencia) {
  const [o] = ocorrencias(r, await calendarios(env), somarDias(r.start_date, HORIZONTE), 1)
  return { proxima: o?.data, desfazer: daParaDesfazer(l, r) }
}
export async function desfazer(env: Env, s: Sessao, l: Lancamento) {
  const r = await recorrenciaDe(env, l)
  if (!r || !daParaDesfazer(l, r)) return false
  const f = await env.DB.batch([
    env.DB.prepare(`UPDATE transactions SET recurrence_id = NULL, period = NULL, version = version + 1, updated_by = ?1, updated_at = ?2 WHERE id = ?3 AND version = ?4 AND recurrence_id = ?5
      AND NOT EXISTS (SELECT 1 FROM transactions o WHERE o.recurrence_id = ?5 AND o.id <> ?3) AND EXISTS (SELECT 1 FROM recurrences WHERE id = ?5 AND version = 1)`).bind(s.user_id, agora(), l.id, l.version, r.id),
    env.DB.prepare('DELETE FROM recurrences WHERE id = ?1 AND version = 1 AND NOT EXISTS (SELECT 1 FROM transactions WHERE recurrence_id = ?1)').bind(r.id),
  ])
  return f[1].meta.changes > 0
}
