import { createHash } from 'node:crypto'
import { agora, hashToken, novoToken, type Sessao } from './auth.ts'
import { cartoes } from './cartoes.ts'
import { contas, lancamento, lancar, linhas, parecidos, type Bruto } from './dados.ts'
import { valorDaCarteira } from './domain/cards.ts'
import { diferenca, hoje } from './domain/dates.ts'
import { centavos, numero, reais } from './domain/dinheiro.ts'

export type Chave = { id: number; device: string; created_at: number; last_used_at: number | null }
export type Espera = { id: number; client_id: string; user_id: number; amount_text: string; merchant: string; wallet_name: string; date: string; reason: string; pessoa: string }
const POR_DIA = 100, LIMITE = 4096

// ---------- chaves ----------
export const chaves = (env: Env, user: number) => linhas<Chave>(env.DB.prepare('SELECT id, device, created_at, last_used_at FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY id').bind(user))
export async function criarChave(env: Env, s: Sessao, aparelho: string) {
  const chave = `fin_${novoToken()}`
  await env.DB.prepare('INSERT INTO api_keys (user_id, device, key_hash, created_at) VALUES (?, ?, ?, ?)').bind(s.user_id, aparelho.slice(0, 40) || 'iPhone', hashToken(chave), agora()).run()
  return chave
}
export const revogarChave = (env: Env, s: Sessao, id: number) => env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(agora(), id, s.user_id).run()
/** Dono da chave, ou undefined. Quem não tem chave válida não pode perceber que esta rota existe. */
export async function donoDaChave(env: Env, cabecalho: string | undefined) {
  const chave = /^Bearer (fin_[\w-]{43})$/.exec(cabecalho ?? '')?.[1]
  return chave ? await env.DB.prepare('SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL').bind(hashToken(chave)).first<{ id: number; user_id: number }>() ?? undefined : undefined
}

// ---------- recebimento ----------
const limpo = (x: unknown, max: number) => (typeof x === 'string' || typeof x === 'number' ? String(x).replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, max) : '')
const nomeCarteira = (s: string) => s.toLowerCase()
const uuidDe = (s: string) => createHash('sha256').update(s).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
/** Conta ou cartão ligado ao nome da Carteira, no formato do formulário ("3" ou "k3"). */
async function destinoDe(env: Env, user_id: number, nome: string) {
  if (!nome) return
  const w = await env.DB.prepare('SELECT card_id, account_id FROM wallet_cards WHERE user_id = ? AND wallet_name = ?').bind(user_id, nomeCarteira(nome)).first<{ card_id: number | null; account_id: number | null }>()
  if (w?.card_id && (await cartoes(env)).some(c => c.id === w.card_id)) return `k${w.card_id}`
  if (w?.account_id && (await contas(env)).some(a => a.id === w.account_id)) return String(w.account_id)
}
const campos = (e: Pick<Espera, 'client_id' | 'user_id' | 'merchant' | 'date'>, amount: number, conta: string): Bruto => {
  const m: Record<string, string> = { client_id: e.client_id, tipo: 'gasto', valor: numero(amount), conta, pessoa: String(e.user_id), data: e.date, descricao: e.merchant }
  return n => m[n] ?? ''
}
/** Lança e marca se já houver outro parecido, para alguém decidir depois: ninguém está com o app aberto agora. */
async function gravar(env: Env, user_id: number, b: Bruto) {
  const r = await lancar(env, { user_id }, b)
  if ('erro' in r) return r
  const l = await lancamento(env, r.id)
  if (l && !l.deleted_at && (await parecidos(env, l)).length) await env.DB.prepare('UPDATE transactions SET repeated = 1 WHERE id = ? AND created_at >= ?').bind(l.id, agora() - 60).run()
  return r
}
export async function receber(env: Env, dono: { id: number; user_id: number }, corpo: ReadableStream | null, tamanho: number): Promise<{ status: 200 | 400 | 413 | 429; mensagem: string; id?: number }> {
  const dia = hoje()
  const usou = await env.DB.prepare('UPDATE api_keys SET last_used_at = ?1, day_count = iif(day = ?2, day_count + 1, 1), day = ?2 WHERE id = ?3 AND (day <> ?2 OR day_count < ?4)').bind(agora(), dia, dono.id, POR_DIA).run()
  if (!usou.meta.changes) return { status: 429, mensagem: 'Limite de envios de hoje atingido. Lance pelo app.' }
  if (tamanho > LIMITE) return { status: 413, mensagem: 'Envio grande demais.' }
  const texto = corpo ? await new Response(corpo).text() : ''
  if (texto.length > LIMITE) return { status: 413, mensagem: 'Envio grande demais.' }
  let x: Record<string, unknown>
  try { x = JSON.parse(texto) } catch { return { status: 400, mensagem: 'Envio ilegível. Confira o atalho.' } }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { status: 400, mensagem: 'Envio ilegível. Confira o atalho.' }
  const valor = limpo(x.valor, 40), loja = limpo(x.estabelecimento, 80) || limpo(x.name, 80), cartao = limpo(x.cartao, 80), quando = limpo(x.data, 40)
  const instante = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(quando) ? Date.parse(quando) : NaN, data = Number.isNaN(instante) ? dia : hoje(instante)
  // Data do futuro ou muito antiga: vale a de chegada.
  const date = data > dia || diferenca(dia, data) > 30 ? dia : data
  const client_id = uuidDe([dono.id, quando || crypto.randomUUID(), valor, loja, cartao].join('|')), e = { client_id, user_id: dono.user_id, merchant: loja, date }
  const ja = await env.DB.prepare('SELECT 1 FROM wallet_inbox WHERE client_id = ?').bind(client_id).first()
  const amount = valorDaCarteira(valor), conta = await destinoDe(env, dono.user_id, cartao)
  let motivo = !amount ? 'Valor não entendido' : !cartao ? 'Sem o nome do cartão' : !conta ? 'Cartão novo' : ''
  if (!ja && !motivo) {
    const r = await gravar(env, dono.user_id, campos(e, amount!, conta!))
    if ('id' in r) return { status: 200, mensagem: `${reais(amount!)}${loja ? ` em ${loja}` : ''}`, id: r.id }
    motivo = r.erro
  }
  await env.DB.prepare('INSERT INTO wallet_inbox (client_id, user_id, amount_text, merchant, wallet_name, date, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(client_id, dono.user_id, valor, loja, cartao, date, motivo || 'Repetido', agora()).run()
  return { status: 200, mensagem: 'Recebido. Complete no app, em A resolver.' }
}

// ---------- o que espera decisão ----------
export const esperando = (env: Env) => linhas<Espera>(env.DB.prepare('SELECT w.*, u.name AS pessoa FROM wallet_inbox w JOIN users u ON u.id = w.user_id WHERE w.resolved_at IS NULL ORDER BY w.id LIMIT 50'))
const resolvida = (env: Env, id: number) => env.DB.prepare('UPDATE wallet_inbox SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL').bind(agora(), id)
export async function completar(env: Env, id: number, b: Bruto): Promise<{ erro: string } | { ids: number[] }> {
  const e = (await esperando(env)).find(x => x.id === id), amount = centavos(b('valor')), conta = b('conta')
  if (!e) return { erro: 'Este envio já foi resolvido.' }
  if (!amount) return { erro: 'Informe o valor, como 18,50.' }
  const r = await gravar(env, e.user_id, campos({ ...e, merchant: b('descricao') || e.merchant }, amount, conta))
  if ('erro' in r) return r
  await resolvida(env, id).run()
  const ids = [r.id]
  if (!e.wallet_name) return { ids }
  // A resposta vale para os próximos e para os que já esperavam com o mesmo cartão.
  const k = conta.startsWith('k')
  await env.DB.prepare('INSERT INTO wallet_cards (user_id, wallet_name, card_id, account_id) VALUES (?4, ?1, ?2, ?3) ON CONFLICT (user_id, wallet_name) DO UPDATE SET card_id = ?2, account_id = ?3').bind(nomeCarteira(e.wallet_name), k ? +conta.slice(1) : null, k ? null : +conta, e.user_id).run()
  for (const o of await esperando(env)) {
    const v = valorDaCarteira(o.amount_text)
    if (o.user_id !== e.user_id || nomeCarteira(o.wallet_name) !== nomeCarteira(e.wallet_name) || !v) continue
    const outro = await gravar(env, o.user_id, campos(o, v, conta))
    if ('id' in outro) { ids.push(outro.id); await resolvida(env, o.id).run() }
  }
  return { ids }
}
export const descartar = (env: Env, id: number) => resolvida(env, id).run()
