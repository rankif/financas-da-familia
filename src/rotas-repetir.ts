import { Hono } from 'hono'
import { campos, type Ambiente, type C } from './comum.ts'
import * as d from './dados.ts'
import { listas, nada, SEM_DATAS } from './dia.ts'
import { dataValida } from './domain/dates.ts'
import * as r from './repetir.ts'
import { recorrencia } from './telas.ts'

const app = new Hono<Ambiente>()
const NAO = 'Ele pode ter sido alterado, ou este tipo de lançamento não se repete.'
const achar = async (c: C) => { const l = await d.lancamento(c.env, +c.req.param('id')!); return l ?? undefined }
/** Confere a regra e acha a primeira vez. O tipo é sempre o do lançamento. */
async function calcular(c: C, l: d.Lancamento, b: d.Bruto, ultimo?: d.Lancamento) {
  const desde = b('inicio')
  if (desde && (!dataValida(desde) || desde <= l.date)) return { erro: 'Escolha um começo depois da data deste lançamento, ou deixe vazio.' }
  const n = await d.lerRecorrencia(c.env, x => (x === 'tipo' ? l.kind : x === 'estorno' ? '' : b(x)))
  if ('erro' in n && n.erro !== undefined) return { erro: n.erro }
  return r.comecar(n as d.NovaRecorrencia, l, ultimo, await d.calendarios(c.env), desde) ?? { erro: SEM_DATAS }
}
app.get('/lancamentos/:id{[0-9]+}/repetir', async c => {
  const l = await achar(c)
  if (!l || !r.podeRepetir(l)) return nada(c, NAO)
  const b = r.preenchido(l), [p, ls] = await Promise.all([r.parecidas(c.env, l), listas(c)]), x = await calcular(c, l, b, p.ultimo)
  // Sem nome, por exemplo, ainda não há o que calcular: a pessoa completa e salva.
  return c.html(recorrencia(c.get('sessao'), b, ls, { de: { l, ...p }, datas: 'datas' in x ? x.datas : undefined }))
})
app.post('/lancamentos/:id{[0-9]+}/repetir', async c => {
  const l = await achar(c), b = await campos(c), s = c.get('sessao'), client_id = d.identificador(b('client_id'))
  // Segundo toque em Salvar: a primeira já criou.
  if (l?.recurrence_id && (await r.recorrenciaDe(c.env, l))?.client_id === client_id) return c.redirect(`/lancamentos/${l.id}?repetido=1`, 303)
  if (!l || !r.podeRepetir(l)) return nada(c, NAO)
  const p = await r.parecidas(c.env, l), x = await calcular(c, l, b, p.ultimo)
  const tela = async (o: object, status: 200 | 409 | 422) => c.html(recorrencia(s, b, await listas(c), { de: { l, ...p }, ...o }), status)
  if ('erro' in x) return tela({ erro: x.erro }, 422)
  if (b('acao') !== 'salvar') return tela({ datas: x.datas }, 200)
  if (await r.repetir(c.env, s, l, +b('versao'), x.regra, x.periodo, client_id)) return c.redirect(`/lancamentos/${l.id}?repetido=1`, 303)
  const agora = await achar(c)
  if (agora?.recurrence_id && (await r.recorrenciaDe(c.env, agora))?.client_id === client_id) return c.redirect(`/lancamentos/${l.id}?repetido=1`, 303)
  return tela({ erro: 'O lançamento foi alterado enquanto você preenchia, e nada foi gravado. Abra de novo para ver como ele está.' }, 409)
})
app.post('/lancamentos/:id{[0-9]+}/repetir/desfazer', async c => {
  const l = await achar(c)
  return l ? c.redirect(`/lancamentos/${l.id}?feito=${await r.desfazer(c.env, c.get('sessao'), l) ? 'avulso' : 'jarepete'}`, 303) : nada(c)
})
export default app
