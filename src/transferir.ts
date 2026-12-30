import { agora, type Sessao } from './auth.ts'
import { lancamentosOnde, type Conta, type Lancamento } from './dados.ts'
import { diferenca, somarDias } from './domain/dates.ts'

export type Tipo = 'gasto' | 'receita'
/** Só gasto ou receita já confirmado, em conta ativa. Compra no cartão não é transferência. */
export const PODE = "t.deleted_at IS NULL AND t.status = 'confirmado' AND t.kind IN ('gasto', 'receita') AND t.account_id IS NOT NULL AND a.archived_at IS NULL"
export const podeVirar = (l: Lancamento) => !l.deleted_at && l.status === 'confirmado' && (l.kind === 'gasto' || l.kind === 'receita') && l.account_id !== null && !l.travado
export const podem = (env: Env, ids: number[]) => lancamentosOnde(env, `t.id IN (SELECT value FROM json_each(?)) AND ${PODE}`, JSON.stringify(ids))

const DIAS = 5
/** O outro lado que talvez já esteja lançado na outra conta: mesmo valor, sentido contrário, poucos dias de distância. */
export async function outroLado(env: Env, ls: Lancamento[], outra: number) {
  if (!ls.length) return new Map<number, Lancamento[]>()
  const datas = ls.map(l => l.date).sort(), meus = new Set(ls.map(l => l.id))
  const la = (await lancamentosOnde(env, "t.deleted_at IS NULL AND t.status = 'confirmado' AND t.kind IN ('gasto', 'receita', 'transferencia') AND ?1 IN (t.account_id, t.to_account_id) AND t.date BETWEEN ?2 AND ?3 AND t.amount IN (SELECT value FROM json_each(?4))",
    outra, somarDias(datas[0], -DIAS), somarDias(datas.at(-1)!, DIAS), JSON.stringify(ls.map(l => l.amount)))).filter(x => !meus.has(x.id))
  const serve = (l: Lancamento, x: Lancamento) => x.amount === l.amount && Math.abs(diferenca(l.date, x.date)) <= DIAS
    && (x.kind === 'transferencia' ? (l.kind === 'gasto' ? x.account_id === l.account_id && x.to_account_id === outra : x.account_id === outra && x.to_account_id === l.account_id) : x.kind !== l.kind && x.account_id === outra)
  return new Map(ls.map(l => [l.id, la.filter(x => serve(l, x)).sort((x, y) => Math.abs(diferenca(l.date, x.date)) - Math.abs(diferenca(l.date, y.date)))] as const).filter(([, x]) => x.length))
}

export type Item = { l: Lancamento; par?: Lancamento }
/**
 * Com `par`, os dois lados eram o mesmo dinheiro: fica um registro só. Se o par já é a transferência, sai o lançamento
 * daqui; se é o outro lado solto, sai ele. O que veio de recorrência fica como pulado, para ela não voltar a cobrar. Se alguém mexeu em qualquer um depois da leitura, nada é gravado.
 */
export async function transferir(env: Env, s: Sessao, itens: Item[], outra: Conta, quando: number): Promise<'conflito' | undefined> {
  const junta = (i: Item) => i.par?.kind === 'transferencia', v = (l: Lancamento, outro?: Lancamento) => ({ i: l.id, v: l.version, c: outro?.checked ?? 0, g: outro?.kind === 'gasto' ? 1 : 0 })
  const viram = itens.filter(i => !junta(i)).map(i => v(i.l, i.par)), saem = itens.flatMap(i => (junta(i) ? [{ ...v(i.l), m: i.l.checked && !(i.l.kind === 'gasto' ? i.par!.checked : i.par!.to_checked) ? i.par!.id : null }] : i.par ? [v(i.par)] : [])), ficam = itens.flatMap(i => (junta(i) ? [v(i.par!, i.l)] : []))
  const troca = itens.flatMap(i => (junta(i) ? [{ d: i.l.id, p: i.par!.id }] : i.par ? [{ d: i.par.id, p: i.l.id }] : []))
  const VERSAO = 'version = iif(version = j.v AND deleted_at IS NULL, version + 1, NULL)', DE = "FROM (SELECT value->>'i' i, value->>'v' v, value->>'c' c, value->>'g' g, value->>'m' m FROM json_each(?1)) j WHERE transactions.id = j.i"
  // O que já foi visto em cada banco acompanha o lado certo da transferência.
  try {
    await env.DB.batch([
      env.DB.prepare(`UPDATE transactions SET to_account_id = iif(kind = 'gasto', ?2, account_id), account_id = iif(kind = 'gasto', account_id, ?2), kind = 'transferencia', category_id = NULL, category_source = NULL, ai_probability = NULL, repeated = 0, checked = iif(kind = 'gasto', checked, j.c), to_checked = iif(kind = 'gasto', j.c, checked), updated_by = ?3, updated_at = ?4, ${VERSAO} ${DE}`).bind(JSON.stringify(viram), outra.id, s.user_id, quando),
      env.DB.prepare(`UPDATE transactions SET deleted_at = iif(recurrence_id IS NULL, ?3, NULL), status = iif(recurrence_id IS NULL, status, 'pulado'), mark_on = j.m, updated_by = ?2, updated_at = ?3, ${VERSAO} ${DE}`).bind(JSON.stringify(saem), s.user_id, quando),
      env.DB.prepare(`UPDATE transactions SET checked = max(checked, iif(j.g, j.c, 0)), to_checked = max(to_checked, iif(j.g, 0, j.c)), ${VERSAO} ${DE}`).bind(JSON.stringify(ficam)),
      // A linha do extrato passa a apontar para o que ficou; `reason` guarda o de antes, e a versão 0 impede que desfazer a importação o apague.
      env.DB.prepare("UPDATE import_lines SET reason = 'par:' || transaction_id, transaction_id = j.p, tx_version = 0 FROM (SELECT value->>'d' d, value->>'p' p FROM json_each(?1)) j WHERE transaction_id = j.d").bind(JSON.stringify(troca)),
    ])
  } catch (e) { if (/constraint failed/.test(String(e))) return 'conflito'; throw e }
}

// O que uma vez mudou é achado por quem, quando e qual conta; quem mexeu depois muda uma dessas marcas.
const ATIVA = 'NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id IN (transactions.account_id, transactions.to_account_id) AND a.archived_at IS NOT NULL)'
const VIRARAM = (tipo: Tipo) => `kind = 'transferencia' AND deleted_at IS NULL AND updated_by = ?1 AND updated_at = ?2 AND ${tipo === 'gasto' ? 'to_account_id' : 'account_id'} = ?3 AND ${ATIVA}`
const SAIRAM = `kind IN ('gasto', 'receita') AND updated_at = ?2 AND updated_by = ?1 AND (deleted_at = ?2 OR (deleted_at IS NULL AND status = 'pulado')) AND ${ATIVA}`
/** `n`: lançamentos que viraram transferência. `total`: tudo o que mudou, com os pares que saíram. */
export const quantas = async (env: Env, s: Sessao, tipo: Tipo, outra: number, quando: number) => (await env.DB.prepare(`SELECT v + m AS n, v + t AS total FROM (SELECT (SELECT count(*) FROM transactions WHERE ${VIRARAM(tipo)}) v, (SELECT count(*) FROM transactions WHERE ${SAIRAM} AND kind = ?4) m, (SELECT count(*) FROM transactions WHERE ${SAIRAM}) t)`).bind(s.user_id, quando, outra, tipo).first<{ n: number; total: number }>())!
export type Volta = { categoria: number | null; fonte: 'manual' | 'historico' | null; prob: number | null; juntos: number }
/** `juntos`: quando houve pares, quantos registros mudaram. Se algum já foi mexido, nada volta: meio par contaria em dobro. */
export async function desfazer(env: Env, s: Sessao, tipo: Tipo, outra: number, quando: number, v: Volta) {
  const t = agora()
  if (v.juntos && (await quantas(env, s, tipo, outra, quando)).total !== v.juntos) return 0
  try {
    const r = await env.DB.batch([
      env.DB.prepare(`UPDATE transactions SET kind = ?4, account_id = ${tipo === 'gasto' ? 'account_id' : 'to_account_id'}, to_account_id = NULL, checked = ${tipo === 'gasto' ? 'checked' : 'to_checked'}, to_checked = 0, category_id = ?5, category_source = ?7, ai_probability = ?8, version = version + 1, updated_at = ?6 WHERE ${VIRARAM(tipo)}`).bind(s.user_id, quando, outra, tipo, v.categoria, t, v.fonte, v.prob),
      ...(v.juntos ? [
        // A transferência que já existia perde a marca que veio do lançamento.
        env.DB.prepare(`UPDATE transactions SET checked = iif(id IN (SELECT mark_on FROM transactions WHERE ${SAIRAM} AND kind = 'gasto'), 0, checked), to_checked = iif(id IN (SELECT mark_on FROM transactions WHERE ${SAIRAM} AND kind = 'receita'), 0, to_checked) WHERE id IN (SELECT mark_on FROM transactions WHERE ${SAIRAM})`).bind(s.user_id, quando),
        env.DB.prepare(`UPDATE import_lines SET transaction_id = CAST(substr(reason, 5) AS INTEGER), reason = '' WHERE reason LIKE 'par:%' AND CAST(substr(reason, 5) AS INTEGER) IN (SELECT id FROM transactions WHERE ${SAIRAM})`).bind(s.user_id, quando),
        env.DB.prepare(`UPDATE transactions SET deleted_at = NULL, status = 'confirmado', mark_on = NULL, version = version + 1, updated_at = ?3 WHERE ${SAIRAM}`).bind(s.user_id, quando, t),
      ] : []),
    ])
    return r.reduce((n, x) => n + x.meta.changes, 0)
  } catch (e) { if (/constraint failed/.test(String(e))) return 0; throw e }
}
