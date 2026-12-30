import { Hono } from 'hono'
import { sugerir } from './ai.ts'
import * as p from './apple.ts'
import { senhaRecente } from './auth.ts'
import * as k from './cartoes.ts'
import { campos, depois, type Ambiente, type C } from './comum.ts'
import * as d from './dados.ts'
import { listas, nada, recado } from './dia.ts'
import { hoje, somarMeses } from './domain/dates.ts'
import { numero } from './domain/dinheiro.ts'
import { aberta } from './importacao.ts'
import * as t from './telas-cartoes.ts'

const app = new Hono<Ambiente>()
const idDe = (c: C) => +c.req.param('id')!
const s = (c: C) => c.get('sessao')
const achar = async (c: C) => (await k.cartoes(c.env, true)).find(x => x.id === idDe(c))

// ---------- cartões ----------
app.get('/cartoes', async c => {
  const [tudo, r] = await Promise.all([k.calcularTudo(c.env), recado(c)]), l = [...tudo.values()]
  return c.html(t.cartoes(s(c), l.filter(x => !x.cartao.archived_at), l.filter(x => x.cartao.archived_at).map(x => x.cartao), r))
})
app.get('/cartoes/novo', async c => c.html(t.cartaoNovo(s(c), () => '', await d.contas(c.env), await d.pessoas(c.env))))
app.post('/cartoes', async c => {
  const b = await campos(c), r = await k.criarCartao(c.env, s(c), b)
  return 'erro' in r ? c.html(t.cartaoNovo(s(c), b, await d.contas(c.env), await d.pessoas(c.env), r.erro), 422) : c.redirect(`/cartoes/${r.id}?feito=cartao`, 303)
})
const ver = async (c: C, x: k.Cartao, b?: d.Bruto, erro?: string, status: 200 | 409 | 422 = 200) => {
  const [tudo, contas, pessoas, finais, l] = await Promise.all([k.calcularTudo(c.env), d.contas(c.env), d.pessoas(c.env), k.titulares(c.env, x.id),
    d.linhas<t.Parcelada>(c.env.DB.prepare(`SELECT p.id, max(t.description) descricao, count(*) restam, p.installments n, max(t.amount) valor FROM purchases p JOIN transactions t ON t.purchase_id = p.id JOIN invoices i ON i.id = t.invoice_id
      WHERE p.card_id = ? AND t.deleted_at IS NULL AND i.closing_date > ? GROUP BY p.id ORDER BY p.id DESC`).bind(x.id, hoje()))])
  const m: Record<string, string | number> = { nome: x.name, banco: x.bank, fechamento: x.closing_day, vencimento: x.due_day, limite: numero(x.credit_limit), conta: x.account_id, ...Object.fromEntries(finais.map(f => [`final_${f.user_id}`, f.last4])) }
  return c.html(t.cartaoVer(s(c), x, b ?? (n => String(m[n] ?? '')), tudo.get(x.id)!.faturas, l, contas, pessoas, erro, await recado(c)), status)
}
app.get('/cartoes/:id{[0-9]+}', async c => { const x = await achar(c); return x ? ver(c, x) : nada(c) })
app.post('/cartoes/:id{[0-9]+}', async c => {
  const x = await achar(c), b = await campos(c)
  if (!x || x.archived_at) return nada(c)
  const r = await k.editarCartao(c.env, x, b)
  if (r === 'conflito') return ver(c, (await achar(c))!, undefined, 'O cartão foi alterado enquanto você editava. Confira os dados atuais e salve de novo.', 409)
  return r ? ver(c, x, b, r.erro, 422) : c.redirect(`/cartoes/${x.id}?feito=cartao`, 303)
})
app.post('/cartoes/:id{[0-9]+}/arquivar', async c => {
  const x = await achar(c)
  if (!x || x.archived_at) return nada(c)
  const r = await k.arquivarCartao(c.env, x)
  return r ? ver(c, x, undefined, r.erro, 422) : c.redirect('/cartoes?feito=cartao', 303)
})
app.post('/cartoes/:id{[0-9]+}/reativar', async c => { await k.reativarCartao(c.env, idDe(c)); return c.redirect(`/cartoes/${idDe(c)}?feito=cartao`, 303) })

// ---------- faturas ----------
const F = '/faturas/:id{[0-9]+}/:mes'
const faturaDe = (c: C) => k.fatura(c.env, idDe(c), c.req.param('mes')!)
const MUDOU = 'A fatura mudou enquanto você editava. Nada do que você enviou foi gravado: confira como ela está agora.'
const voltar = (c: C, feito: string, resto = '') => c.redirect(`/faturas/${idDe(c)}/${c.req.param('mes')}${resto}?feito=${feito}`, 303)
const verFatura = async (c: C, x: NonNullable<Awaited<ReturnType<typeof faturaDe>>>, erro?: string) => { const [itens, cs, r, metade] = await Promise.all([x.f.id ? k.itensDaFatura(c.env, x.f.id) : [], d.contas(c.env), recado(c), aberta(c.env, `k${x.f.card_id}`)]); return c.html(t.faturaVer(s(c), x.f, itens, cs, erro, r, metade?.month === x.f.month), erro ? 422 : 200) }
/** Fatura de um cartão ativo, para as ações que mudam algo. */
const ativaDe = async (c: C) => { const x = await faturaDe(c); return x && !x.cartao.archived_at ? x : undefined }
app.get(F, async c => { const x = await faturaDe(c); return x ? verFatura(c, x) : nada(c) })
app.post(`${F}/datas`, async c => {
  const x = await ativaDe(c)
  if (!x) return nada(c)
  const r = await k.corrigirDatas(c.env, x.cartao, x.f, await campos(c))
  if (r === 'conflito') return verFatura(c, (await faturaDe(c))!, MUDOU)
  return r ? verFatura(c, x, r.erro) : voltar(c, 'datas')
})
app.post(`${F}/antes`, async c => {
  const x = await ativaDe(c)
  if (!x) return nada(c)
  const r = await k.informarAntes(c.env, s(c), x.cartao, x.f.month, await campos(c))
  return r ? verFatura(c, x, r.erro) : voltar(c, 'antes')
})
app.get(`${F}/pagar`, async c => { const x = await ativaDe(c); return x ? c.html(t.pagar(s(c), x.f, await d.contas(c.env), () => '')) : nada(c) })
app.post(`${F}/pagar`, async c => {
  const x = await ativaDe(c), b = await campos(c)
  if (!x) return nada(c)
  const r = await k.pagar(c.env, s(c), x.f, b)
  if (r === 'mudou') return c.html(t.pagar(s(c), (await faturaDe(c))!.f, await d.contas(c.env), () => '', 'Outra pessoa registrou um pagamento enquanto você preenchia. O seu não foi gravado: confira o que falta.'), 409)
  return 'erro' in r ? c.html(t.pagar(s(c), x.f, await d.contas(c.env), b, r.erro), 422) : c.redirect(`/faturas/${idDe(c)}/${x.f.month}?salvo=${r.id}`, 303)
})
const verConferencia = async (c: C, erro?: string, status: 200 | 409 | 422 = 200) => { const { f } = (await faturaDe(c))!; return c.html(t.conferir(s(c), f, await k.itensDaFatura(c.env, f.id), erro, await recado(c)), status) }
app.get(`${F}/conferir`, async c => { const x = await ativaDe(c); return !x || !x.f.id ? nada(c) : x.f.checked_at ? voltar(c, '') : verConferencia(c) })
app.post(`${F}/conferir`, async c => {
  const corpo = await c.req.parseBody({ all: true }), b: d.Bruto = n => (typeof corpo[n] === 'string' ? corpo[n].trim() : ''), acao = b('acao')
  const ids = [corpo.item ?? []].flat().map(Number).filter(Number.isSafeInteger), x = await ativaDe(c)
  if (!x?.f.id) return nada(c)
  const r = await k.marcar(c.env, x.f, b, ids, acao === 'todos')
  if (r === 'conflito') return verConferencia(c, MUDOU, 409)
  if (r) return verConferencia(c, r.erro, 422)
  // As marcas já foram guardadas; os botões de cada item agem sobre ele.
  const alvo = +(b('proxima') || b('excluir')), l = alvo ? await d.lancamento(c.env, alvo) : null
  if (l && l.invoice_id === x.f.id) {
    if (b('proxima')) return l.kind === 'antes' || l.kind === 'ajuste' ? verConferencia(c, 'Este item não muda de fatura. Exclua e informe de novo.', 422) : await k.mover(c.env, s(c), l, 1, x.f.month) ? voltar(c, 'movido', '/conferir') : nada(c)
    if (!l.purchase_id) return await d.excluir(c.env, s(c), l.id) ? c.redirect(`/faturas/${idDe(c)}/${x.f.month}/conferir?excluido=${l.id}`, 303) : nada(c)
    return c.redirect(`/compras/${l.purchase_id}`, 303)
  }
  if (acao !== 'concluir' && acao !== 'ajustar') return voltar(c, 'marcas', '/conferir')
  const fim = await k.concluir(c.env, s(c), (await faturaDe(c))!.f, acao === 'ajustar', b('visto') === '' ? NaN : +b('visto'))
  if (fim === 'conflito') return verConferencia(c, 'A fatura mudou enquanto você conferia. Nada foi concluído: confira de novo.', 409)
  return fim ? verConferencia(c, fim.erro, 422) : voltar(c, 'conferida')
})
app.post(`${F}/reabrir`, async c => { const x = await ativaDe(c); if (!x?.f.id) return nada(c); await k.reabrirFatura(c.env, s(c), x.f.id); return voltar(c, 'reaberta') })

// ---------- itens e compras ----------
/** A sugestão vale para a compra toda; basta pedir por uma das parcelas. */
const sugerirCompra = async (env: Env, id: number) => { const x = await k.compra(env, id); if (x) await sugerir(env, [x.itens[0].id]) }
app.post('/lancamentos/:id{[0-9]+}/mover', async c => {
  const l = await d.lancamento(c.env, idDe(c)), b = await campos(c), mes = l && !l.deleted_at ? await k.mover(c.env, s(c), l, b('sentido') === '-1' ? -1 : 1, b('de')) : undefined
  return mes ? c.redirect(`/faturas/${l!.card_id}/${mes}?feito=movido`, 303) : nada(c)
})
app.post('/lancamentos/:id{[0-9]+}/parcelar', async c => {
  const l = await d.lancamento(c.env, idDe(c)), r = l && await k.parcelar(c.env, s(c), l, await campos(c))
  if (!r || r === 'conflito' || 'erro' in r) return nada(c, r && r !== 'conflito' ? r.erro : 'O lançamento mudou enquanto você editava. Abra de novo para ver como está.')
  await depois(c, sugerirCompra(c.env, r.id))
  return c.redirect(`/compras/${r.id}?feito=compra`, 303)
})
const mesesPerto = () => [-2, -1, 0, 1, 2].map(n => somarMeses(hoje().slice(0, 7), n))
app.get('/compras/nova', async c => c.html(t.emAndamento(s(c), await k.cartoes(c.env), await listas(c), n => (n === 'pessoa' ? String(s(c).user_id) : n === 'conta' ? c.req.query('conta') ?? '' : ''), mesesPerto())))
app.post('/compras', async c => {
  const b = await campos(c), r = await k.emAndamento(c.env, s(c), b)
  if ('erro' in r) return c.html(t.emAndamento(s(c), await k.cartoes(c.env), await listas(c), b, mesesPerto(), r.erro), 422)
  await depois(c, sugerirCompra(c.env, r.id))
  return c.redirect(`/compras/${r.id}?feito=compra`, 303)
})
const verCompra = async (c: C, b?: d.Bruto, erro?: string, status: 200 | 409 | 422 = 200) => {
  const x = await k.compra(c.env, idDe(c))
  if (!x) return nada(c)
  const a = x.itens[0], l = await listas(c, true)
  return c.html(t.compraVer(s(c), x, b ? { descricao: b('descricao'), valor: b('valor'), parcelas: b('parcelas'), categoria: b('categoria_gasto'), pessoa: b('pessoa') } : { descricao: a.description, valor: numero(x.p.total), parcelas: String(x.p.installments), categoria: String(a.category_id ?? ''), pessoa: String(a.user_id) },
    { ...l, categorias: l.categorias.filter(q => !q.archived_at || q.id === a.category_id) }, erro, await recado(c)), status)
}
app.get('/compras/:id{[0-9]+}', c => verCompra(c))
app.post('/compras/:id{[0-9]+}', async c => {
  const x = await k.compra(c.env, idDe(c)), b = await campos(c)
  if (!x || x.itens[0].deleted_at) return nada(c)
  const r = await k.editarCompra(c.env, s(c), x, b)
  if (!r) await depois(c, sugerirCompra(c.env, x.p.id))
  return r === 'conflito' ? verCompra(c, undefined, 'A compra foi alterada enquanto você editava. Confira como está e salve de novo.', 409) : r ? verCompra(c, b, r.erro, 422) : c.redirect(`/compras/${x.p.id}?feito=compra`, 303)
})
for (const [acao, volta] of [['excluir', false], ['recuperar', true]] as const) app.post(`/compras/:id{[0-9]+}/${acao}`, async c => {
  const r = await k.excluirCompra(c.env, s(c), idDe(c), volta)
  return r ? nada(c, r.erro) : c.redirect(`/compras/${idDe(c)}?feito=${volta ? 'recuperado' : 'compra'}`, 303)
})

// ---------- Apple Pay ----------
app.post('/recebidos/:id{[0-9]+}', async c => { const r = await p.completar(c.env, idDe(c), await campos(c)); if ('erro' in r) return nada(c, r.erro); await depois(c, sugerir(c.env, r.ids)); return c.redirect('/resolver?feito=recebido', 303) })
app.post('/recebidos/:id{[0-9]+}/descartar', async c => { await p.descartar(c.env, idDe(c)); return c.redirect('/resolver?feito=descartado', 303) })
const pedirSenha = (c: C) => c.redirect('/seguranca/confirmar?destino=%2Fseguranca%2Fapple-pay', 303)
const verChaves = async (c: C, nova?: string) => c.html(t.applePay(s(c), await p.chaves(c.env, s(c).user_id), `${new URL(c.req.url).origin}/api/apple-pay`, nova, await recado(c)))
app.get('/seguranca/apple-pay', c => verChaves(c))
app.post('/seguranca/apple-pay', async c => senhaRecente(s(c)) ? verChaves(c, await p.criarChave(c.env, s(c), (await campos(c))('aparelho'))) : pedirSenha(c))
app.post('/seguranca/apple-pay/:id{[0-9]+}/revogar', async c => { await p.revogarChave(c.env, s(c), idDe(c)); return c.redirect('/seguranca/apple-pay?feito=revogada', 303) })

export default app
