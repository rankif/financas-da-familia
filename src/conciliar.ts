import { agora, type Sessao } from './auth.ts'
import { lancamentosOnde, saldoIntacto, type Conta, type Lancamento } from './dados.ts'
import { hoje } from './domain/dates.ts'

/** Quanto o lançamento soma ou tira desta conta. */
export const valorNa = (l: Lancamento, conta: number) => (l.to_account_id === conta || !['gasto', 'transferencia', 'pagamento'].includes(l.kind) ? l.amount : -l.amount)
/** O que está no saldo e ainda não foi visto no banco, do lado desta conta. */
export const porConferir = (env: Env, a: Conta) => lancamentosOnde(env, "t.deleted_at IS NULL AND t.status = 'confirmado' AND t.date >= ?1 AND ((t.account_id = ?2 AND t.checked = 0) OR (t.to_account_id = ?2 AND t.to_checked = 0))", a.opening_date, a.id)
export const vistosDe = (ls: Lancamento[]) => ls.map(l => `${l.id}-${l.version}`).join(',')
/** Só volta ou é excluído o que o outro banco também não mostrou. */
export const podeSair = (l: Lancamento) => !l.travado && !l.checked && !l.to_checked
export const podeVoltar = (l: Lancamento) => podeSair(l) && ['gasto', 'receita', 'estorno', 'transferencia'].includes(l.kind)

export type Destino = 'fica' | 'voltar' | 'excluir'
/**
 * Guarda o que foi visto no extrato e, com `concluir`, resolve o que não foi e registra a conferência.
 * Tudo ou nada: se alguém mexeu na conta ou em um dos itens depois da leitura, nada é gravado.
 */
export async function gravar(env: Env, s: Sessao, a: Conta, ls: Lancamento[], marcados: Set<number>, fim?: { informado: number; destino: (id: number) => Destino }): Promise<{ erro: string } | 'conflito' | undefined> {
  const sobra = ls.filter(l => !marcados.has(l.id)), vai = (d: Destino) => (fim ? sobra.filter(l => fim.destino(l.id) === d) : []), voltam = vai('voltar'), saem = vai('excluir')
  if (voltam.some(l => !podeVoltar(l)) || saem.some(l => !podeSair(l))) return { erro: 'Um dos itens já foi conferido na outra conta, ou não pode voltar. Deixe-o como "Ainda não apareceu".' }
  const t = agora(), ids = (l: Lancamento[]) => JSON.stringify(l.map(x => x.id)), depois = a.balance - [...voltam, ...saem].reduce((v, l) => v + valorNa(l, a.id), 0)
  if (fim && fim.informado - a.balance + sobra.reduce((v, l) => v + valorNa(l, a.id), 0)) return { erro: 'Ainda não bate com o banco.' }
  try {
    await env.DB.batch([
      saldoIntacto(env, a),
      env.DB.prepare(`UPDATE accounts SET version = iif((SELECT count(*) FROM transactions t JOIN json_each(?1) j ON t.id = j.value->>'i' AND t.version = j.value->>'v' WHERE t.deleted_at IS NULL AND t.status = 'confirmado') = ?2
        AND NOT EXISTS (SELECT 1 FROM transactions WHERE id IN (SELECT value FROM json_each(?4)) AND (checked = 1 OR to_checked = 1)), version, NULL) WHERE id = ?3`).bind(JSON.stringify(ls.map(l => ({ i: l.id, v: l.version }))), ls.length, a.id, ids([...voltam, ...saem])),
      // Marcar não muda a versão: desfazer uma importação continua possível.
      env.DB.prepare('UPDATE transactions SET checked = iif(account_id = ?1, 1, checked), to_checked = iif(to_account_id = ?1, 1, to_checked) WHERE id IN (SELECT value FROM json_each(?2))').bind(a.id, ids(ls.filter(l => marcados.has(l.id)))),
      ...(fim ? [
        env.DB.prepare("UPDATE transactions SET status = 'previsto', version = version + 1, updated_by = ?1, updated_at = ?2 WHERE id IN (SELECT value FROM json_each(?3))").bind(s.user_id, t, ids(voltam)),
        env.DB.prepare('UPDATE transactions SET deleted_at = ?2, version = version + 1, updated_by = ?1, updated_at = ?2 WHERE id IN (SELECT value FROM json_each(?3))').bind(s.user_id, t, ids(saem)),
        env.DB.prepare("INSERT INTO balance_checks (account_id, date, informed, difference, resolution, created_by, created_at) VALUES (?, ?, ?, ?, 'nenhuma', ?, ?)").bind(a.id, hoje(), fim.informado, fim.informado - depois, s.user_id, t),
      ] : []),
    ])
  } catch (e) { if (/constraint failed/.test(String(e))) return 'conflito'; throw e }
}
export const tirarConferencia = async (env: Env, id: number) => (await env.DB.prepare('UPDATE transactions SET checked = 0, to_checked = 0 WHERE id = ? AND account_id IS NOT NULL AND deleted_at IS NULL AND (checked = 1 OR to_checked = 1)').bind(id).run()).meta.changes > 0
