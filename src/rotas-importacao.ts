import { Hono } from 'hono'
import { sugerir } from './ai.ts'
import { calcularTudo, cartoes, fatura } from './cartoes.ts'
import { depois, type Ambiente, type C } from './comum.ts'
import * as d from './dados.ts'
import { nada, recado } from './dia.ts'
import { hoje } from './domain/dates.ts'
import { saldo } from './domain/dinheiro.ts'
import { lerArquivo, type Formato } from './domain/importar.ts'
import * as m from './importacao.ts'
import * as t from './telas-importacao.ts'

const app = new Hono<Ambiente>()
const s = (c: C) => c.get('sessao')
/** Rotas que recebem arquivo: só para quem já entrou, aceitam mais que o limite geral (`src/index.ts`). */
export const RECEBE_ARQUIVO = /^\/(contas\/\d+|faturas\/\d+\/[\d-]+)\/importar$/

// ---------- enviar ----------
const contaDe = async (c: C): Promise<m.Alvo | undefined> => { const a = await d.conta(c.env, +c.req.param('id')!); return a && !a.archived_at ? { conta: a } : undefined }
const faturaDe = async (c: C): Promise<m.Alvo | undefined> => { const x = await fatura(c.env, +c.req.param('id')!, c.req.param('mes')!); return x && !x.cartao.archived_at ? { cartao: x.cartao, f: x.f } : undefined }
async function abrir(c: C, alvo: m.Alvo | undefined) {
  if (!alvo) return nada(c)
  const [aberta, comecar] = await Promise.all([m.aberta(c.env, m.chaveDe(alvo)), alvo.conta ? m.podeComecarAntes(c.env, alvo.conta) : false])
  return c.html(t.enviar(s(c), alvo, { aberta: aberta?.id, comecar }))
}
async function receber(c: C, alvo: m.Alvo | undefined) {
  if (!alvo) return nada(c)
  const corpo = await c.req.parseBody(), b = (n: string) => { const x = corpo[n]; return typeof x === 'string' ? x : '' }, arquivo = corpo.arquivo, target = m.chaveDe(alvo), cartao = !alvo.conta, escolheu = !!b('texto')
  const num = (n: string) => (/^\d{1,2}$/.test(b(n)) ? +b(n) : -1), ordem = (['dma', 'mda', 'amd'] as const).find(o => o === b('ordem')), sep = b('separador') === 'tab' ? '\t' : b('separador')
  const escolhido: Formato | undefined = escolheu && ordem && [';', ',', '\t'].includes(sep) ? { separador: sep, data: num('c_data'), valor: num('c_valor'), descricao: num('c_descricao'), id: num('c_id'), ordem, inverter: b('inverter') === '1' ? 1 : 0 } : undefined
  const bytes = escolheu ? new TextEncoder().encode(b('texto')) : b('colado') ? new TextEncoder().encode(b('colado')) : arquivo instanceof File ? new Uint8Array(await arquivo.arrayBuffer()) : new Uint8Array()
  const guardado = escolheu || b('colado') ? undefined : await m.formatoDe(c.env, target), ref = alvo.conta ? hoje() : alvo.f.due_date
  let r = lerArquivo({ bytes, colado: !!b('colado'), formato: escolhido ?? guardado, cartao, ref })
  // As colunas guardadas não servem mais (o banco mudou o arquivo), ou as escolhidas não têm data ou valor: pergunta de novo.
  let erro: string | undefined
  if ('erro' in r && (escolhido || guardado)) { erro = escolhido ? r.erro : undefined; r = lerArquivo({ bytes, cartao, ref }) }
  const comecar = b('comecar') === '1', final = alvo.conta && b('saldo_final').trim() ? saldo(b('saldo_final'), false) : undefined
  if (!('erro' in r) && alvo.conta && b('saldo_final').trim() && final === undefined) r = { erro: 'Informe o saldo final do extrato, como 1.234,56, ou deixe vazio.' }
  if ('erro' in r) return c.html(t.enviar(s(c), alvo, { ...r, texto: b('colado'), comecar: !!alvo.conta && await m.podeComecarAntes(c.env, alvo.conta) }), 422)
  if ('colunas' in r) return c.html(t.colunas(s(c), alvo, r.colunas, escolhido ?? r.palpite, r.ambigua && !escolhido, r.texto, { comecar, saldo: b('saldo_final') }, erro ?? (escolheu && !escolhido ? 'Escolha a ordem da data.' : undefined)), erro || (escolheu && !escolhido) ? 422 : 200)
  if (escolhido && r.origem === 'csv') await m.guardarFormato(c.env, s(c), target, escolhido)
  if (r.total === undefined) r.total = final
  const x = await m.receber(c.env, s(c), alvo, r, comecar)
  if ('id' in x) await m.reconhecer(c.env, s(c), x.id)
  return 'erro' in x ? c.html(t.enviar(s(c), alvo, { erro: x.erro, aberta: (await m.aberta(c.env, target))?.id }), 422) : c.redirect(`/importacoes/${x.id}`, 303)
}
app.get('/contas/:id{[0-9]+}/importar', async c => abrir(c, await contaDe(c)))
app.post('/contas/:id{[0-9]+}/importar', async c => receber(c, await contaDe(c)))
app.get('/faturas/:id{[0-9]+}/:mes/importar', async c => abrir(c, await faturaDe(c)))
app.post('/faturas/:id{[0-9]+}/:mes/importar', async c => receber(c, await faturaDe(c)))

// ---------- resolver ----------
const achar = (c: C) => m.importacao(c.env, +c.req.param('id')!)
async function ver(c: C, erro?: string, status: 200 | 409 | 422 = 200) {
  const x = await achar(c)
  if (!x) return nada(c)
  if (x.status !== 'aberta') { const [itens, r] = await Promise.all([m.doImport(c.env, x.id), recado(c)]); return c.html(t.pronta(s(c), x, itens, erro, r), status) }
  const [sit, cats, cs, r, sug] = await Promise.all([m.situacao(c.env, x), d.categorias(c.env), d.contas(c.env), recado(c), m.sugestoesDe(c.env)])
  return c.html(t.resolver(s(c), sit, cats, cs, sug, erro, r), status)
}
const ARQUIVADO = 'A conta ou o cartão está arquivado. Reative para continuar.'
const arquivado = async (c: C, x: m.Importacao) => !!(x.card_id ? (await cartoes(c.env, true)).find(k => k.id === x.card_id) : await d.conta(c.env, x.account_id!))?.archived_at
const JA = 'Algo mudou enquanto você decidia, e nada foi gravado agora. Veja como está.'
/** Aplica uma decisão sobre a situação de agora; se outra pessoa já resolveu, avisa. */
const agir = async (c: C, f: (x: m.Situacao, b: d.Bruto) => Promise<{ erro: string } | 'conflito' | undefined>, feito = 'linha', cria = false) => {
  const x = await achar(c), corpo = await c.req.parseBody(), b: d.Bruto = n => { const v = corpo[n]; return typeof v === 'string' ? v.trim() : '' }
  if (!x) return nada(c)
  if (x.status !== 'aberta') return ver(c, JA, 409)
  if (await arquivado(c, x)) return ver(c, ARQUIVADO, 422)
  const r = await f(await m.situacao(c.env, x), b)
  if (r === 'conflito') return ver(c, JA, 409)
  if (r) return ver(c, r.erro, 422)
  if (cria) await depois(c, m.semCategoriaDe(c.env, x.id).then(ids => (ids.length ? sugerir(c.env, ids) : undefined)))
  return c.redirect(`/importacoes/${x.id}?feito=${feito}`, 303)
}
app.get('/conferir', async c => {
  const [cs, tudo, abertas, ultimas] = await Promise.all([d.contas(c.env), calcularTudo(c.env), m.abertas(c.env), m.ultimasConferencias(c.env)])
  return c.html(t.comOBanco(s(c), cs.filter(a => a.kind !== 'dinheiro'), [...tudo.values()].filter(x => !x.cartao.archived_at), abertas, ultimas))
})
app.get('/importacoes', async c => c.html(t.lista(s(c), ...await Promise.all([m.importacoes(c.env), recado(c)]))))
app.get('/importacoes/:id{[0-9]+}', c => ver(c))
app.post('/importacoes/:id{[0-9]+}/finais', c => agir(c, (x, b) => m.gravarFinais(c.env, x, b), 'finais'))
app.post('/importacoes/:id{[0-9]+}/pares', c => agir(c, (x, b) => m.confirmarPares(c.env, s(c), x, +b('vistos')), 'pares'))
app.post('/importacoes/:id{[0-9]+}/repetidas', c => agir(c, (x, b) => m.reconhecerRepetidas(c.env, s(c), x, +b('vistos')), 'repetidas'))
app.post('/importacoes/:id{[0-9]+}/novas', c => agir(c, (x, b) => m.criarNovas(c.env, s(c), x, +b('vistos')), 'novas', true))
app.post('/importacoes/:id{[0-9]+}/linhas/:linha{[0-9]+}', c => agir(c, (x, b) => m.decidirLinha(c.env, s(c), x, +c.req.param('linha')!, b), 'linha', true))
app.post('/importacoes/:id{[0-9]+}/so-app/:alvo{[0-9]+}', c => agir(c, (x, b) => m.decidirSoApp(c.env, s(c), x, +c.req.param('alvo')!, b('acao'))))
/** Todas as respostas da tela em um toque. Sem mais nada pendente e batendo com o banco, também conclui. */
app.post('/importacoes/:id{[0-9]+}/salvar', async c => {
  const x = await achar(c), corpo = await c.req.parseBody(), b: d.Bruto = n => { const v = corpo[n]; return typeof v === 'string' ? v.trim() : '' }
  if (!x) return nada(c)
  if (x.status !== 'aberta') return ver(c, JA, 409)
  if (await arquivado(c, x)) return ver(c, ARQUIVADO, 422)
  const r = await m.salvar(c.env, s(c), await m.situacao(c.env, x), b)
  if (r === 'conflito') return ver(c, JA, 409)
  if (r === 'parte') return ver(c, 'Algo mudou enquanto o app salvava. Uma parte foi salva; confira o que ainda falta.', 409)
  if (r) return ver(c, r.erro, 422)
  await depois(c, m.semCategoriaDe(c.env, x.id).then(ids => (ids.length ? sugerir(c.env, ids) : undefined)))
  const y = await m.situacao(c.env, (await achar(c))!), banco = y.diferenca !== null && y.fechada
  if (y.pendentes.length || y.soApp.length || (banco && y.falta)) return c.redirect(`/importacoes/${x.id}?feito=linha`, 303)
  const fim: Record<string, string> = !banco ? { acao: 'sem' } : y.diferenca ? { acao: 'ajustar', visto: String(y.diferenca) } : { acao: 'concluir' }, e = await m.concluir(c.env, s(c), y, n => fim[n] ?? '')
  return e === 'conflito' ? ver(c, JA, 409) : e ? ver(c, e.erro, 422) : c.redirect(`/importacoes/${x.id}?feito=importada`, 303)
})
app.post('/importacoes/:id{[0-9]+}/concluir', c => agir(c, (x, b) => m.concluir(c.env, s(c), x, b), 'importada'))
app.post('/importacoes/:id{[0-9]+}/desfazer', async c => {
  const x = await achar(c)
  if (!x) return nada(c)
  if (await arquivado(c, x)) return ver(c, ARQUIVADO, 422)
  const r = await m.desfazer(c.env, s(c), x)
  return r === 'conflito' ? ver(c, JA, 409) : 'erro' in r ? ver(c, r.erro, 422) : c.redirect(`/importacoes/${x.id}?feito=${r.mantidas ? 'desfeitaparte' : 'desfeita'}`, 303)
})
export default app
