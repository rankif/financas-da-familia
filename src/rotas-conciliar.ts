import { Hono } from 'hono'
import type { Ambiente, C } from './comum.ts'
import * as r from './conciliar.ts'
import * as d from './dados.ts'
import { nada } from './dia.ts'
import { saldo } from './domain/dinheiro.ts'
import * as t from './telas-conciliar.ts'

/** Uma conta nunca conferida pode ter mais de mil itens, e cada um vai no envio. */
export const LISTA_LONGA = /^\/contas\/\d+\/conferir\/itens$/
const app = new Hono<Ambiente>()
const idDe = (c: C) => +c.req.param('id')!
/** O saldo do banco vem no corpo do pedido, para não ficar no endereço. */
app.post('/contas/:id{[0-9]+}/conferir/itens', async c => {
  const corpo = await c.req.parseBody({ all: true }), b: d.Bruto = n => (typeof corpo[n] === 'string' ? corpo[n].trim() : ''), s = c.get('sessao'), a = await d.conta(c.env, idDe(c))
  if (!a || a.archived_at || a.kind === 'dinheiro') return nada(c)
  const ls = await r.porConferir(c.env, a), acao = b('acao'), negativo = b('negativo') === '1', informado = saldo(b('total'), negativo), vistos = r.vistosDe(ls)
  const pedidos = [corpo.item ?? []].flat().map(Number), marcados = new Set(acao === 'todos' ? ls.map(l => l.id) : pedidos)
  const destino = (id: number): r.Destino => (['voltar', 'excluir'] as const).find(x => x === b(`destino_${id}`)) ?? 'fica'
  const tela = (erro?: string, status: 200 | 409 | 422 = 200) => c.html(t.umPorUm(s, a, ls, { total: b('total'), negativo, informado, marcados, destino, vistos, erro }), status)
  if (informado === undefined) return tela('Informe o saldo do banco, como 1.234,56.', 422)
  if (acao !== 'salvar' && acao !== 'concluir') return tela()
  const MUDOU = 'Algo mudou nesta conta enquanto você conferia. Nada foi gravado: compare de novo.'
  if (b('vistos') !== vistos || b('saldo') !== String(a.balance)) return tela(MUDOU, 409)
  // Só vale o que está na lista desta conta.
  if (pedidos.some(id => !ls.some(l => l.id === id))) return nada(c)
  const e = await r.gravar(c.env, s, a, ls, marcados, acao === 'concluir' ? { informado, destino } : undefined)
  return e === 'conflito' ? tela(MUDOU, 409) : e ? tela(e.erro, 422) : c.redirect(`/contas/${a.id}?feito=${acao === 'concluir' ? 'conferido' : 'marcas'}`, 303)
})
app.post('/lancamentos/:id{[0-9]+}/desconferir', async c => await r.tirarConferencia(c.env, idDe(c)) ? c.redirect(`/lancamentos/${idDe(c)}?feito=desconferido`, 303) : nada(c))
export default app
