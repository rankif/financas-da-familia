import { Hono } from 'hono'
import { confirmarSugestoes, estaLigada } from './ai.ts'
import { agora, type Sessao } from './auth.ts'
import type { Ambiente, C } from './comum.ts'
import { categorias, lancamentosOnde, linhas, type Lancamento } from './dados.ts'
import { recado } from './dia.ts'
import { generico } from './domain/categorize.ts'
import * as t from './telas-classificar.ts'

export type Tipo = 'gasto' | 'receita'
export type Grupo = { nome: string; itens: Lancamento[]; valor: number }
const MAXIMO = 1000

// Uma linha por compra; a parcelada aparece pela primeira parcela. O previsto só entra com sugestão, como em "A resolver".
const FALTA = `FROM transactions x LEFT JOIN purchases p ON p.id = x.purchase_id LEFT JOIN invoices f ON f.id = x.invoice_id WHERE x.deleted_at IS NULL AND (x.status = 'confirmado' OR (x.status = 'previsto' AND x.ai_probability IS NOT NULL))
  AND x.kind IN ('gasto', 'receita', 'estorno') AND (x.category_id IS NULL OR x.ai_probability IS NOT NULL) AND (p.id IS NULL OR x.installment = p.first_installment)`
const LUGAR = "coalesce('k' || f.card_id, CAST(x.account_id AS TEXT))"
const faltam = async (env: Env, onde: string, tipo: Tipo) => (await lancamentosOnde(env, `t.id IN (SELECT x.id ${FALTA} AND (?1 = '' OR ${LUGAR} = ?1) AND (x.kind = 'receita') = ?2 ORDER BY x.date DESC, x.id DESC LIMIT ${MAXIMO + 1})`, onde, tipo === 'receita' ? 1 : 0))
/** Contas e cartões com algo sem categoria, mesmo o que não cabe na tela. */
const lugaresDe = (env: Env) => linhas<{ lugar: string; nome: string }>(env.DB.prepare(`SELECT DISTINCT y.lugar, coalesce(k.name, a.name) nome FROM (SELECT ${LUGAR} lugar, f.card_id, x.account_id ${FALTA}) y LEFT JOIN cards k ON k.id = y.card_id LEFT JOIN accounts a ON a.id = y.account_id`))
/** Junta pela mesma loja. Texto que não diz de quem é fica sozinho: um não vale pelo outro. */
export function agrupar(ls: Lancamento[]): Grupo[] {
  const grupos = Map.groupBy(ls, l => (!l.name_key || generico(l.name_key) ? `#${l.id}` : l.name_key))
  return [...grupos.values()].map(itens => ({ nome: t.nomeDe(itens.at(-1)!), itens: itens.toReversed(), valor: itens.reduce((s, l) => s + (l.kind === 'gasto' ? -l.amount : l.amount), 0) }))
    .sort((a, b) => b.itens.length - a.itens.length || Math.abs(b.valor) - Math.abs(a.valor))
}

/** Muda só o que ainda está sem categoria ou com sugestão da IA; a escolha de alguém nunca é trocada aqui. */
async function classificar(env: Env, s: Sessao, ids: number[], categoria: number, tipo: Tipo, quando: number) {
  // Na parcelada, decide-se pela parcela que a pessoa viu e muda-se a compra inteira.
  const LIVRE = `deleted_at IS NULL AND status <> 'pulado' AND (category_id IS NULL OR ai_probability IS NOT NULL) AND kind IN (${tipo === 'receita' ? "'receita'" : "'gasto', 'estorno'"}) AND id IN (SELECT value FROM json_each(?1))`
  const ALVO = `deleted_at IS NULL AND ((purchase_id IS NULL AND ${LIVRE}) OR purchase_id IN (SELECT purchase_id FROM transactions WHERE purchase_id IS NOT NULL AND ${LIVRE}))`
  const vistos = JSON.stringify(ids)
  await env.DB.batch([
    // Quem estiver com a compra aberta em outra tela é avisado de que ela mudou.
    env.DB.prepare(`UPDATE purchases SET version = version + 1 WHERE id IN (SELECT purchase_id FROM transactions WHERE ${ALVO})`).bind(vistos),
    env.DB.prepare(`UPDATE transactions SET category_id = ?2, category_source = 'manual', ai_probability = NULL, version = version + 1, updated_by = ?3, updated_at = ?4 WHERE ${ALVO}`).bind(vistos, categoria, s.user_id, quando),
  ])
}
/** As sugestões que a pessoa viu e desmarcou deixam de valer. */
const recusar = (env: Env, ids: number[], categoria: number) => {
  const VISTAS = `ai_probability IS NOT NULL AND category_id = ?2 AND deleted_at IS NULL
    AND (id IN (SELECT value FROM json_each(?1)) OR purchase_id IN (SELECT v.purchase_id FROM transactions v JOIN json_each(?1) j ON v.id = j.value WHERE v.purchase_id IS NOT NULL))`, vistos = JSON.stringify(ids)
  return env.DB.batch([
    env.DB.prepare(`UPDATE purchases SET version = version + 1 WHERE id IN (SELECT purchase_id FROM transactions WHERE ${VISTAS})`).bind(vistos, categoria),
    env.DB.prepare(`UPDATE transactions SET category_id = NULL, category_source = NULL, ai_probability = NULL, version = version + 1 WHERE ${VISTAS}`).bind(vistos, categoria),
  ])
}

// O que uma classificação mudou é achado por quem, quando e qual categoria: quem mexeu depois muda uma dessas marcas.
const DAQUELA = "category_source = 'manual' AND ai_probability IS NULL AND deleted_at IS NULL AND kind IN ('gasto', 'receita', 'estorno') AND category_id = ?1 AND updated_by = ?2 AND updated_at = ?3"
const quantas = async (env: Env, s: Sessao, categoria: number, quando: number) => (await env.DB.prepare(`SELECT count(DISTINCT coalesce('c' || purchase_id, id)) n FROM transactions WHERE ${DAQUELA}`).bind(categoria, s.user_id, quando).first<{ n: number }>())!.n
// Na parcelada, volta a compra inteira ou nada: mover uma parcela de fatura não muda a categoria dela.
const VOLTA = `deleted_at IS NULL AND ((purchase_id IS NULL AND ${DAQUELA}) OR purchase_id IN (SELECT purchase_id FROM transactions WHERE purchase_id IS NOT NULL AND ${DAQUELA}
  EXCEPT SELECT purchase_id FROM transactions WHERE purchase_id IS NOT NULL AND deleted_at IS NULL AND (category_id IS NOT ?1 OR category_source IS NOT 'manual')))`
const desfazer = (env: Env, s: Sessao, categoria: number, quando: number) => env.DB.batch([
  env.DB.prepare(`UPDATE purchases SET version = version + 1 WHERE id IN (SELECT purchase_id FROM transactions WHERE ${VOLTA})`).bind(categoria, s.user_id, quando),
  env.DB.prepare(`UPDATE transactions SET category_id = NULL, category_source = NULL, version = version + 1, updated_at = ?4 WHERE ${VOLTA}`).bind(categoria, s.user_id, quando, agora()),
])

// ---------- rotas ----------
const app = new Hono<Ambiente>()
export const num = (x: string | undefined) => (/^\d{1,15}$/.test(x ?? '') ? +x! : 0)
const lista = (x: unknown) => [...new Set((Array.isArray(x) ? x : [x]).flatMap(v => (typeof v === 'string' ? v.split(',') : [])).map(num).filter(Boolean))].slice(0, MAXIMO)
/** A caixa da loja ("12,15,18") vale por todas, a menos que venham compras dela marcadas uma a uma. */
export const marcadosDe = (b: Record<string, unknown>) => { const umas = lista(b.item), so = new Set(umas); return lista([...umas.map(String), ...(Array.isArray(b.loja) ? b.loja : [b.loja]).filter(g => !lista(g).some(i => so.has(i)))]) }
export const texto = (x: unknown) => (typeof x === 'string' ? x : '')
export const filtroDe = (onde: string | undefined, tipo: string | undefined) => ({ onde: /^k?\d{1,15}$/.test(onde ?? '') ? onde! : '', tipo: tipo === 'receita' || tipo === 'gasto' ? tipo as Tipo : undefined })
export const endereco = (f: { onde: string; tipo?: Tipo }, x: Record<string, string | number> = {}) => `/classificar?${new URLSearchParams({ ...(f.onde ? { onde: f.onde } : {}), ...(f.tipo ? { tipo: f.tipo } : {}), ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, String(v)])) })}`

/** "8 compras em Restaurante", com Desfazer; sem isso, o recado comum. */
async function feito(c: C, f: { onde: string; tipo?: Tipo }) {
  const cat = num(c.req.query('cat')), em = num(c.req.query('em')), fora = num(c.req.query('fora'))
  if (!cat || !em) return recado(c)
  const [n, cs] = await Promise.all([quantas(c.env, c.get('sessao'), cat, em), categorias(c.env, true)]), nome = cs.find(x => x.id === cat)?.name
  return nome && (n || fora) ? t.recadoFeito(nome, n, fora, n ? { cat, em, onde: f.onde, tipo: f.tipo ?? '' } : undefined) : undefined
}
app.get('/classificar', async c => {
  const f = filtroDe(c.req.query('onde'), c.req.query('tipo'))
  const [gastos, receitas, lugares, cs, r, ligada] = await Promise.all([faltam(c.env, f.onde, 'gasto'), faltam(c.env, f.onde, 'receita'), lugaresDe(c.env), categorias(c.env), feito(c, f), estaLigada(c.env)])
  const tipo = f.tipo ?? (!gastos.length && receitas.length ? 'receita' : 'gasto'), todos = tipo === 'gasto' ? gastos : receitas, mostrar = todos.slice(-MAXIMO), ativas = cs.filter(x => x.kind === tipo)
  // Sugestão de uma categoria já arquivada não vale mais.
  const sugerida = (l: Lancamento) => l.ai_probability !== null && ativas.some(x => x.id === l.category_id), sem = mostrar.filter(l => !sugerida(l))
  const sugestoes = [...Map.groupBy(mostrar.filter(sugerida), l => l.category_id!)].map(([id, l]) => ({ categoria: ativas.find(x => x.id === id)!, grupos: agrupar(l) })).sort((a, b) => b.grupos.length - a.grupos.length)
  return c.html(t.classificar(c.get('sessao'), { onde: f.onde, tipo, lugares: lugares.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')), url: (x: { onde?: string; tipo?: Tipo }) => endereco({ onde: f.onde, tipo, ...x }), outros: lugares.length > 0, cortada: todos.length > MAXIMO, grupos: agrupar(sem), sugestoes, categorias: ativas, pedir: ligada && tipo === 'gasto' && sem.length > 0 }, r))
})
app.post('/classificar', async c => {
  const b = await c.req.parseBody({ all: true }), f = filtroDe(texto(b.onde), texto(b.tipo)), tipo = f.tipo ?? 'gasto', ids = marcadosDe(b), id = num(texto(b.categoria)), em = agora()
  if (!ids.length) return c.redirect(endereco(f, { feito: 'marque' }), 303)
  // Enter numa caixa envia sem categoria: o primeiro botão do formulário não escolhe nenhuma.
  if (!(await categorias(c.env)).some(x => x.id === id && x.kind === tipo)) return c.redirect(endereco(f, { feito: 'semcategoria' }), 303)
  await classificar(c.env, c.get('sessao'), ids, id, tipo, em)
  return c.redirect(endereco(f, { cat: id, em, fora: Math.max(0, ids.length - await quantas(c.env, c.get('sessao'), id, em)) }), 303)
})
app.post('/classificar/sugestoes', async c => {
  const b = await c.req.parseBody({ all: true }), f = filtroDe(texto(b.onde), texto(b.tipo)), id = num(texto(b.categoria)), vistos = lista(b.vistos), marcados = marcadosDe(b).filter(x => vistos.includes(x)), em = agora()
  if (!id || !vistos.length) return c.redirect(endereco(f, { feito: 'marque' }), 303)
  if (marcados.length) await confirmarSugestoes(c.env, c.get('sessao'), marcados.map(x => [x, id]), em)
  const fora = vistos.filter(x => !marcados.includes(x))
  if (fora.length) await recusar(c.env, fora, id)
  if (!marcados.length) return c.redirect(endereco(f, { feito: 'recusadas' }), 303)
  return c.redirect(endereco(f, { cat: id, em, fora: Math.max(0, marcados.length - await quantas(c.env, c.get('sessao'), id, em)) }), 303)
})
app.post('/classificar/desfazer', async c => {
  const b = await c.req.parseBody(), f = filtroDe(texto(b.onde), texto(b.tipo)), cat = num(texto(b.cat)), em = num(texto(b.em))
  const n = cat && em ? (await desfazer(c.env, c.get('sessao'), cat, em))[1].meta.changes : 0
  return c.redirect(endereco(f, { feito: n ? 'desclassificado' : 'ja' }), 303)
})
export default app
