import { html, raw } from 'hono/html'
import type { Sessao } from './auth.ts'
import type { Grupo, Tipo } from './classificar.ts'
import type { Categoria, Lancamento } from './dados.ts'
import { reais } from './domain/dinheiro.ts'
import { acao, ponto, quando, recado, titulo, valorDe, type Recado } from './telas.ts'
import { podeVirar } from './transferir.ts'
import { tela } from './views.ts'

const compras = (n: number, tipo: Tipo = 'gasto') => (tipo === 'receita' ? (n === 1 ? '1 entrada' : `${n} entradas`) : n === 1 ? '1 compra' : `${n} compras`)
export const nomeDe = (l: Lancamento) => titulo(l.ai_probability === null ? l : { ...l, categoria: null })
const detalhe = (l: Lancamento, conta: boolean) => [quando(l.date), l.parcelas ? `${l.installment}/${l.parcelas}` : '', l.kind === 'estorno' ? 'estorno' : '', conta ? l.conta : '', l.pessoa].filter(Boolean).join(' · ')
const caixa = (valor: string, marcada: boolean, nome: string, embaixo: string, v: string, classe = '') => html`<label class="marcar item ${classe}"><input type="checkbox" name="${classe === 'todas' ? 'loja' : 'item'}" value="${valor}" ${marcada ? raw('checked') : ''}><span class="cresce">${nome}<small>${embaixo}</small></span><span class="valor">${v}</span></label>`
/** Uma loja. Com mais de uma compra, dá para abrir e marcar só algumas. */
const loja = (g: Grupo, tipo: Tipo, conta: boolean, marcada = false) => g.itens.length === 1 ? html`<li class="pendente">${caixa(String(g.itens[0].id), marcada, g.nome, detalhe(g.itens[0], conta), valorDe(g.itens[0]))}</li>`
  : html`<li class="pendente loja">${caixa(g.itens.map(l => l.id).join(','), marcada, g.nome, [compras(g.itens.length, tipo), ...(conta ? [[...new Set(g.itens.map(l => l.conta))].join(', ')] : [])].join(' · '), g.valor > 0 ? `+ ${reais(g.valor)}` : reais(g.valor), 'todas')}
<details><summary>Ver ${tipo === 'receita' ? 'as entradas' : 'as compras'}<span class="oculto"> de ${g.nome}</span></summary><div>${g.itens.map(l => caixa(String(l.id), false, titulo({ ...l, categoria: null }), detalhe(l, conta), valorDe(l), 'uma'))}</div></details></li>`

export const recadoFeito = (nome: string, n: number, fora: number, volta?: Record<string, string | number>): Recado => ({
  texto: [n ? `${n === 1 ? '1 lançamento' : `${n} lançamentos`} em ${nome}.` : 'Nada mudou.', fora === 1 ? '1 já tinha sido resolvido e ficou como estava.' : fora ? `${fora} já tinham sido resolvidos e ficaram como estavam.` : ''].filter(Boolean).join(' '),
  ...(volta ? { desfazer: '/classificar/desfazer', campos: volta } : {}),
})
type Dados = { onde: string; tipo: Tipo; lugares: { lugar: string; nome: string }[]; url: (x: { onde?: string; tipo?: Tipo }) => string; outros: boolean; cortada: boolean; grupos: Grupo[]; sugestoes: { categoria: Categoria; grupos: Grupo[] }[]; categorias: Categoria[]; pedir: boolean }
export const classificar = (s: Sessao, x: Dados, r?: Recado) => {
  const atual = (a: boolean) => (a ? raw('aria-current="page"') : ''), filtro = html`<input type="hidden" name="onde" value="${x.onde}"><input type="hidden" name="tipo" value="${x.tipo}">`
  const total = x.grupos.length + x.sugestoes.reduce((t, g) => t + g.grupos.length, 0)
  return tela(s, 'Classificar', '/menu', html`${recado(r)}
${x.lugares.length > 1 || x.onde ? html`<div class="filtros" role="group" aria-label="Conta ou cartão"><a href="${x.url({ onde: '' })}" ${atual(!x.onde)}>Todas</a>${x.lugares.map(({ lugar: id, nome }) => html`<a href="${x.url({ onde: id })}" ${atual(x.onde === id)}>${nome}</a>`)}</div>` : ''}
<div class="opcoes" role="group" aria-label="Tipo"><a href="${x.url({ tipo: 'gasto' })}" ${atual(x.tipo === 'gasto')}>Gastos</a><a href="${x.url({ tipo: 'receita' })}" ${atual(x.tipo === 'receita')}>Receitas</a></div>
${total ? '' : html`<section class="cartao"><p>${x.outros ? 'Nada sem categoria aqui. Ainda há itens em outra conta ou no outro tipo.' : 'Tudo tem categoria.'}</p></section>`}
${x.cortada ? html`<p class="dica">São muitas: aqui estão as 1.000 mais recentes. As outras aparecem conforme você classifica.</p>` : ''}
${x.sugestoes.map(({ categoria: c, grupos }) => html`<form method="post" action="/classificar/sugestoes" class="cartao sugeridas">${filtro}<input type="hidden" name="categoria" value="${c.id}"><input type="hidden" name="vistos" value="${grupos.flatMap(g => g.itens.map(l => l.id)).join(',')}">
<h2><span>${ponto(c.color)} ${c.name}?</span></h2><p class="dica">Sugestão da IA. O que você desmarcar vai para a lista sem categoria.</p><ul>${grupos.map(g => loja(g, x.tipo, !x.onde, true))}</ul><button class="botao">Confirmar ${c.name}</button></form>`)}
${x.grupos.length ? html`<form method="post" action="/classificar" id="classificar">${filtro}<button class="oculto" tabindex="-1" aria-hidden="true">Nenhuma</button>
<section class="cartao"><h2>Sem categoria <small>${x.grupos.length === 1 ? 'falta 1 nome' : `faltam ${x.grupos.length} nomes`}</small></h2><p class="dica">Marque os que são da mesma categoria e escolha embaixo.</p><ul>${x.grupos.map(g => loja(g, x.tipo, !x.onde))}</ul></section>
<div class="pe fichas" role="group" aria-label="Categoria"><p><strong id="marcadas" role="status">Categoria dos marcados</strong>${x.grupos.some(g => g.itens.some(podeVirar)) ? html`<button class="texto" formaction="/transferencias">É transferência</button>` : ''}</p><div>${x.categorias.map(c => html`<button name="categoria" value="${c.id}">${ponto(c.color)}${c.name}</button>`)}</div></div></form>` : ''}
${x.pedir ? html`<section class="cartao"><p>A IA pode sugerir a categoria do que ela reconhecer.</p>${acao('/ia/sugerir', 'Pedir sugestões', 'botao2', { volta: 'classificar', onde: x.onde })}</section>` : ''}`)
}
