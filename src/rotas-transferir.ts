import { Hono } from 'hono'
import { agora } from './auth.ts'
import { endereco, filtroDe, marcadosDe, num, texto } from './classificar.ts'
import type { Ambiente } from './comum.ts'
import { categorias, contas } from './dados.ts'
import { nada } from './dia.ts'
import { dma } from './telas.ts'
import { escolher } from './telas-transferir.ts'
import * as t from './transferir.ts'

const app = new Hono<Ambiente>()
/** Sem conta, ou com algo a decidir, só mostra a tela; grava quando está tudo respondido. */
app.post('/transferencias', async c => {
  const b = await c.req.parseBody({ all: true }), f = filtroDe(texto(b.onde), texto(b.tipo)), so = b.de === 'lancamento', ids = marcadosDe(b), s = c.get('sessao')
  if (!ids.length) return so ? nada(c) : c.redirect(endereco(f, { feito: 'marque' }), 303)
  const [ls, cs] = await Promise.all([t.podem(c.env, ids), contas(c.env)]), tipo = ls[0]?.kind as t.Tipo | undefined
  if (!tipo || ls.some(l => l.kind !== tipo)) return so ? nada(c, 'Ele foi alterado, ou não pode virar transferência.') : c.redirect(endereco(f, { feito: 'sotransf' }), 303)
  const outra = cs.find(a => a.id === num(texto(b.conta)))
  const tela = (pares: Awaited<ReturnType<typeof t.outroLado>>, erro?: string, status: 200 | 409 | 422 = 200) => c.html(escolher(s, { ls, tipo, contas: cs, outra: outra?.id, pares, fora: ids.length - ls.length, so, filtro: f, resposta: id => texto(b[`par_${id}`]) }, erro), status)
  if (!outra) return tela(new Map(), 'conta' in b ? 'Escolha a outra conta.' : undefined, 'conta' in b ? 422 : 200)
  if (ls.some(l => l.account_id === outra.id)) return tela(new Map(), `A outra conta não pode ser a mesma do lançamento: ${outra.name}.`, 422)
  // Só vale o que a pessoa viu: cada lançamento vem com a versão mostrada.
  const vistos = new Map([...texto(b.vistos).matchAll(/(\d{1,15})-(\d{1,15})/g)].map(x => [+x[1], +x[2]]))
  if (vistos.size !== ls.length || ls.some(l => vistos.get(l.id) !== l.version)) return tela(new Map(), 'Algo mudou enquanto você decidia, e nada foi gravado. Confira como está agora.', 409)
  // A resposta vale para a conta sobre a qual a pergunta foi feita.
  const respondeu = num(texto(b.perguntada)) === outra.id
  const pares = await t.outroLado(c.env, ls, outra.id), itens: t.Item[] = [], usados = new Set<number>()
  for (const l of ls) {
    const cand = pares.get(l.id), r = respondeu ? texto(b[`par_${l.id}`]) : '', par = cand?.find(x => String(x.id) === r)
    if (!par && r !== 'nao' && (cand || r)) return tela(pares, r ? 'Algo mudou enquanto você decidia. Confira de novo.' : undefined, r ? 409 : 200)
    if (par && usados.has(par.id)) return tela(pares, 'O mesmo lançamento foi escolhido duas vezes. Cada um só tem um par.', 422)
    if (par) usados.add(par.id)
    // O par contava no saldo da outra conta, e a transferência, com a data daqui, não contaria.
    if (par && par.kind !== 'transferencia' && l.date < outra.opening_date && par.date >= outra.opening_date) return tela(pares, `${outra.name} começou em ${dma(outra.opening_date)}, depois deste lançamento. Mude antes a data dele para ${dma(par.date)}, a mesma do outro, e tente de novo.`, 422)
    itens.push({ l, par })
  }
  const em = agora()
  if (await t.transferir(c.env, s, itens, outra, em)) return tela(pares, 'Alguém alterou um destes lançamentos agora, e nada foi gravado. Confira de novo.', 409)
  const juntos = itens.some(i => i.par) ? itens.reduce((n, i) => n + (i.par && i.par.kind !== 'transferencia' ? 2 : 1), 0) : 0, q = { transf: em, outra: outra.id, ...(juntos ? { juntos } : {}) }
  if (!so) return c.redirect(endereco({ ...f, tipo }, q), 303)
  const [{ l, par }] = itens
  return c.redirect(`/lancamentos/${par?.kind === 'transferencia' ? par.id : l.id}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])), tipo, ...(l.category_id ? { categoria: String(l.category_id), fonte: l.category_source ?? '', prob: String(l.ai_probability ?? '') } : {}), era: String(l.id) })}`, 303)
})
app.post('/transferencias/desfazer', async c => {
  const b = await c.req.parseBody(), f = filtroDe(texto(b.onde), texto(b.tipo)), cat = num(texto(b.categoria)), era = num(texto(b.era)), em = num(texto(b.em)), outra = num(texto(b.outra))
  const fonte = b.fonte === 'manual' || b.fonte === 'historico' ? b.fonte : null, p = /^(0(\.\d+)?|1)$/.test(texto(b.prob)) ? +texto(b.prob) : null
  const valida = cat && (fonte || p !== null) && (await categorias(c.env)).some(x => x.id === cat && x.kind === f.tipo) ? cat : null
  const volta: t.Volta = { categoria: valida, fonte: valida ? fonte : null, prob: valida && !fonte ? p : null, juntos: num(texto(b.juntos)) }
  const n = f.tipo && em && outra ? await t.desfazer(c.env, c.get('sessao'), f.tipo, outra, em, volta) : 0, feito = n ? 'transfdesfeita' : 'ja'
  return c.redirect(era ? `/lancamentos/${era}?feito=${feito}` : endereco(f, { feito }), 303)
})
export default app
