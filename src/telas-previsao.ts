import { html, raw } from 'hono/html'
import type { Sessao } from './auth.ts'
import { escondido, type Visto } from './avisos.ts'
import type { Categoria, Conta } from './dados.ts'
import { diaSemana, diferenca, fimDoMes, somarDias } from './domain/dates.ts'
import { numero, reais } from './domain/dinheiro.ts'
import type { Alerta } from './domain/forecast.ts'
import { menoresDaConta, TRANSF, type Estimativa, type MesPrevisto, type Previsao, type Simulacao } from './previsao.ts'
import { acao, contasECartoes, dm, dma, MESES, nomeMes, opcoes, ponto, quando, recado, SEMANA, type Listas, type Recado } from './telas.ts'
import { aviso, tela, type H } from './views.ts'

const neg = (v: number) => (v < 0 ? raw('class="falta"') : '')
/** Transferência pronta para revisar e salvar. Vai no corpo do pedido, para o valor não ficar no endereço. */
const transferir = (a: Alerta, p: Previsao, classe: string, para = false) => a.doadoras.map(d => acao('/novo', `${d.hoje ? 'Transferir' : 'Agendar'} ${reais(d.cede)} de ${nome(p, d.id)}${para ? ` para ${nome(p, a.conta)}` : ''}`, classe, { tipo: 'transferencia', conta: d.id, destino: a.conta, valor: numero(d.cede), data: d.hoje ? '' : somarDias(p.dia, a.dia) }))
const nome = (p: Previsao, id: number) => p.contas.find(a => a.id === id)!.name
const visto = (a: Alerta, p: Previsao) => acao('/avisos/visto', 'Ok, já vi', 'botao2', { conta: a.conta, data: somarDias(p.dia, a.dia), falta: a.falta }, `Ok, já vi o aviso de ${nome(p, a.conta)}`)
/** No Início, com `vistos`: dá para esconder o que já foi visto. Na Previsão, aparecem todos. Mais de uma falta vira um aviso só. */
export function avisos(p: Previsao, vistos?: Map<number, Visto>): H {
  const l = p.alertas.filter(a => !vistos || !escondido(a, vistos.get(a.conta), p.dia)), quando = (a: Alerta) => (a.dia ? `em ${dm(somarDias(p.dia, a.dia))}` : 'hoje')
  const margem = (a: Alerta) => !!p.contas.find(x => x.id === a.conta)!.safety_margin
  if (!l.length) return html``
  const descobertas = l.filter(a => a.doadoras.reduce((t, d) => t + d.cede, 0) < a.falta), cede = l.some(a => a.doadoras.length)
  // O guardado é o mesmo para todas: aparece uma vez, ou uma por data, se houver resgate no meio do caminho.
  const cofres = [...new Map(descobertas.filter(a => a.guardado).map(a => [a.guardado, a])).values()]
  const resto = descobertas.length ? html`<p>${cede ? 'Isso não cobre tudo.' : 'Não há sobra em outra conta livre.'} ${cofres.length ? `Nas caixinhas, há ${cofres.map(a => reais(a.guardado) + (cofres.length > 1 ? ` ${a.dia ? `até ${dm(somarDias(p.dia, a.dia))}` : 'hoje'}` : '')).join(' e ')} disponíveis para resgate.` : ''}</p>` : ''
  if (l.length === 1) {
    const a = l[0], c = nome(p, a.conta)
    return html`<section class="aviso erro alerta" role="alert"><p><strong>${a.pior < 0 ? `${c} fica no negativo${margem(a) ? ' ou abaixo da margem' : ''} ${quando(a)}` : `${c} fica abaixo da margem ${quando(a)}`}.</strong> ${a.pior < 0 ? 'Faltam' : 'Para manter a margem, faltam'} ${reais(a.falta)}.</p>
${transferir(a, p, 'botao')}${resto}${vistos ? visto(a, p) : ''}</section>`
  }
  return html`<section class="aviso erro alerta" role="alert"><p><strong>${l.length} contas ficam ${l.every(a => a.pior >= 0) ? 'abaixo da margem' : `no negativo${l.some(margem) ? ' ou abaixo da margem' : ''}`}.</strong> Faltam ${reais(l.reduce((t, a) => t + a.falta, 0))} no total.</p>
<ul>${l.map(a => html`<li><p><strong>${nome(p, a.conta)}</strong>, ${quando(a)}: faltam ${reais(a.falta)}.</p>${transferir(a, p, 'botao', true)}${vistos ? visto(a, p) : ''}</li>`)}</ul>${resto}</section>`
}

// ---------- gráfico ----------
/** Degraus em SVG, desenhados no servidor. O detalhe de cada dia vai em `data-dias`, para o controle deslizante. */
function grafico(p: Previsao, cheia: number[], tracejada: number[], de: number, ate: number, eventos: Map<string, { texto: string; valor: number }[]>) {
  const L = 340, A = 170, dias = ate - de, a = cheia.slice(de, ate + 1), b = tracejada.slice(de, ate + 1), hi = Math.max(...a, ...b, 10000), lo = Math.min(...a, ...b, 0), X = (d: number) => 6 + (d * (L - 12)) / (dias || 1), Y = (v: number) => 10 + ((hi - v) * (A - 34)) / (hi - lo)
  const linha = (l: number[]) => l.map((v, d) => (d ? `H${X(d).toFixed(1)}V${Y(v).toFixed(1)}` : `M${X(0)} ${Y(v).toFixed(1)}`)).join('')
  const dia = (d: number) => somarDias(p.dia, de + d), rotulo = (d: number) => (de + d ? dm(dia(d)) : 'Hoje')
  let i = 0
  b.forEach((v, d) => { if (v < b[i]) i = d })
  const dados = b.map((v, d) => { const data = dia(d); return [de + d ? `${SEMANA[diaSemana(data)].replace('-feira', '')}, ${dm(data)}` : 'Hoje', reais(v), (eventos.get(data) ?? []).map(e => `${e.texto}: ${e.valor > 0 ? '+ ' : ''}${reais(e.valor)}`), +X(d).toFixed(1), +Y(v).toFixed(1), v < 0 ? 1 : 0] })
  return html`<div id="previsao" data-dias="${JSON.stringify(dados)}"><div class="resumo" aria-live="polite"><span id="p-data">${dados[i][0]}${de + i ? ', menor saldo' : ''}</span><strong class="grande" id="p-saldo">${dados[i][1]}</strong><small id="p-eventos">${(dados[i][2] as string[]).join(' · ') || 'Nada previsto neste dia'}</small></div>
<svg class="grafico" viewBox="0 0 ${L} ${A}" role="img" aria-label="Saldo previsto: ${de ? 'no primeiro dia' : 'hoje'}, ${dados[0][1]}; menor, ${dados[i][1]}, em ${dma(dia(i))}; no último dia, ${dados[dias][1]}. A lista abaixo traz os mesmos dados.">
<path class="zero" d="M6 ${Y(0).toFixed(1)}H${L - 6}"/><path class="cheia" d="${linha(a)}"/>${p.temEstimativa ? html`<path class="tracejada" d="${linha(b)}"/>` : ''}
<path class="cursor" id="p-cursor" d="M${X(i)} 6V${A - 22}"/><circle class="marca" id="p-marca" cx="${X(i)}" cy="${Y(b[i])}" r="5"/>
<text x="6" y="${A - 6}">${rotulo(0)}</text>${dias > 1 ? html`<text x="${X(Math.round(dias / 2)).toFixed(1)}" y="${A - 6}" text-anchor="middle">${rotulo(Math.round(dias / 2))}</text>` : ''}${dias ? html`<text x="${L - 6}" y="${A - 6}" text-anchor="end">${rotulo(dias)}</text>` : ''}</svg>
<label for="p-dia" hidden>Arraste para ver cada dia</label><input type="range" id="p-dia" min="0" max="${dias}" value="${i}" hidden></div>
${p.temEstimativa ? html`<p class="dica">Linha cheia: o que já se sabe. Tracejada: com o gasto variável estimado.</p>` : ''}`
}
export const SEM_NADA = 'Cadastre as contas, o salário e o que se repete. A previsão usa os saldos, as recorrências, o que vocês agendarem e as faturas.'
export function previsao(s: Sessao, p: Previsao, l: Listas, o: { conta: string; mes: string; fica?: boolean; sim?: Simulacao; com?: Previsao; campos?: (n: string) => string; erro?: string }) {
  if (!p.contas.length) return tela(s, 'Previsão', '/previsao', html`<section class="cartao"><p>${SEM_NADA}</p><a class="botao" href="/contas/nova">Cadastrar uma conta</a></section>`)
  const escolhida = p.contas.find(a => String(a.id) === o.conta), qual = o.conta === 'tudo' && p.temGuardado ? 'tudo' : escolhida ? o.conta : '', nomeVisao = qual === 'tudo' ? 'Livre + guardado' : escolhida?.name ?? 'Dinheiro livre'
  const antes = p.visao(qual), com = o.com?.visao(qual), serie = com ?? antes, eventos = new Map<string, { texto: string; valor: number }[]>(), b = o.campos ?? (() => '')
  for (const m of serie.movimentos) if (!m.estimado) {
    const d = m.data < p.dia ? p.dia : m.data, l = eventos.get(d) ?? [], par = m.grupo === TRANSF ? l.findIndex(x => x.texto === m.texto) : -1
    // Transferência entre contas da mesma visão: as duas pontas se anulam, e nada mudou.
    eventos.set(d, par < 0 ? [...l, { texto: m.texto, valor: m.valor }] : l.with(par, { texto: m.texto, valor: l[par].valor + m.valor }))
  }
  for (const [d, l] of eventos) { const x = l.filter(e => e.valor); if (x.length) eventos.set(d, x); else eventos.delete(d) }
  // Fora dos 12 meses calculados, vale o atual. Ao simular, abre no primeiro mês que a compra muda, se o que estava na tela não muda.
  const muda = (m: MesPrevisto, i: number) => !com || com.meses[i].fim !== m.fim, i0 = Math.max(p.meses.findIndex(m => m.mes === o.mes), 0)
  const i = o.fica || muda(antes.meses[i0], i0) ? i0 : Math.max(antes.meses.findIndex(muda), 0) || i0, mes = p.meses[i].mes
  const de = Math.max(diferenca(`${mes}-01`, p.dia), 0), ate = diferenca(fimDoMes(mes), p.dia), movimentados = Array.from({ length: ate - de + 1 }, (_, d) => somarDias(p.dia, de + d)).filter(d => eventos.has(d))
  /** Troca o mês do gráfico. Com uma compra simulada, reenvia o formulário dela, para a simulação continuar. */
  const irPara = (m: string, texto: string, rotulo: string, classe = '') => (o.com ? html`<button form="simulacao" formaction="/previsao/simular#grafico" formnovalidate name="ir" value="${m}" class="${classe}" aria-label="${rotulo}">${texto}</button>` : html`<a href="/previsao?conta=${qual}&mes=${m}#grafico" class="${classe}" aria-label="${rotulo}">${texto}</a>`)
  // O botão escondido vem antes das setas: Enter no formulário aciona o primeiro, e deve simular.
  const seta = (n: 1 | -1) => { const m = p.meses[i + n]?.mes, s = n < 0 ? '‹' : '›'; return m ? irPara(m, s, `${n < 0 ? 'Mês anterior' : 'Próximo mês'}: ${nomeMes(m)}`) : html`<span aria-hidden="true">${s}</span>` }
  return tela(s, 'Previsão', '/previsao', html`${avisos(p)}${p.temAlgo ? '' : html`<p class="aviso certo">${SEM_NADA}</p>`}
<section class="cartao" id="grafico"><form method="get" action="/previsao#grafico" class="lado"><input type="hidden" name="mes" value="${mes}"><select name="conta" aria-label="Conta"><option value="">Dinheiro livre</option>${p.temGuardado ? html`<option value="tudo" ${qual === 'tudo' ? raw('selected') : ''}>Livre + guardado</option>` : ''}${opcoes(p.contas, qual)}</select><button class="botao2">Ver</button></form>
${o.com ? raw('<button form="simulacao" hidden></button>') : ''}<div class="mes">${seta(-1)}<strong>${nomeMes(mes)}</strong>${seta(1)}</div>
${o.com ? html`<p class="aviso certo">O gráfico inclui a compra simulada.</p>` : ''}${grafico(p, serie.confirmado, serie.previsto, de, ate, eventos)}
${qual === 'tudo' ? html`<p class="dica">Soma as caixinhas e as contas fora do Livre. Cada fatura ainda sai de uma conta, então os alertas continuam valendo.${serie.travadas.map(a => ` ${a.name} só entra em ${dma(a.available_from!)}, quando o resgate é liberado.`)}</p>` : ''}
<div class="dois"><div class="resumo"><span>${de ? 'Começa com' : 'Hoje'}</span><strong class="medio">${reais(serie.meses[i].comeca)}</strong></div><div class="resumo"><span>Termina com</span><strong class="medio">${reais(serie.previsto[ate])}</strong></div></div>
<details><summary>Ver em lista</summary>${movimentados.length ? '' : html`<p class="dica">Nada previsto neste mês.</p>`}<ul>${movimentados.map(d => [d, serie.previsto[diferenca(d, p.dia)]] as const).map(([d, v]) => html`<li><span class="cresce">${quando(d, p.dia)}<small>${eventos.get(d)!.map(e => `${e.texto}: ${e.valor > 0 ? '+ ' : ''}${reais(e.valor)}`).join(' · ')}</small></span><span class="valor">${reais(v)}</span></li>`)}</ul></details></section>
<section class="cartao" id="simular"><h2>E se eu comprar?</h2>${aviso(o.erro)}<form method="post" action="/previsao/simular#simular" id="simulacao"><input type="hidden" name="mes" value="${mes}"><input type="hidden" name="visao" value="${qual}"><label for="s-valor">Valor da compra</label><input id="s-valor" name="valor" class="dinheiro" value="${b('valor')}" inputmode="decimal" placeholder="0,00" autocomplete="off" required>
<div class="par"><div><label for="s-conta">Conta ou cartão</label><select id="s-conta" name="conta">${contasECartoes(l, b('conta'))}</select></div><div><label for="s-parcelas">Parcelas</label><input id="s-parcelas" name="parcelas" type="number" min="1" max="48" value="${b('parcelas') || '1'}"></div></div><button class="botao">Simular</button></form>
${o.com && o.sim ? resposta(p, o.com, o.sim, l) : html`<p class="dica">Nada é gravado.</p>`}</section>
<section class="cartao"><h2>12 meses <small>${nomeVisao}</small></h2><ul>${antes.meses.map((m, k) => linhaMes(m, com?.meses[k], qual === 'tudo' ? [['Só o Livre', (o.com ?? p).meses[k].fim]] : qual ? [] : [['Guardado', (com ?? antes).meses[k].guardado], ...(p.temBeneficio ? [['Benefício', (com ?? antes).meses[k].beneficio] as [string, number]] : [])], irPara(m.mes, 'Ver no gráfico', `Ver ${nomeMes(m.mes)} no gráfico`, 'botao2')))}</ul><p class="dica">"Menor" é o saldo mais baixo do mês, em geral logo antes do salário. Toque em um mês para ver o que compõe o número.</p></section>
<a class="botao2" href="/estimativas">Estimativas de gasto (opcional)</a>`)
}
const linhaMes = (m: MesPrevisto, com: MesPrevisto | undefined, fora: [string, number][], ver: H) => {
  const x = com ?? m
  return html`<li class="pendente"><details><summary class="item"><span class="cresce">${nomeMes(m.mes)}<small>${x.faltaDia && x.fim >= 0 ? `Falta dinheiro em ${dm(x.faltaDia)}, antes de voltar ao positivo` : x.faltaDia ? `Falta dinheiro desde ${dm(x.faltaDia)}` : `Menor em ${dm(x.menorDia)}`}</small></span><span class="valor"><span ${neg(x.menor)}>${reais(x.menor)}</span>${com && com.menor !== m.menor ? html`<small>antes ${reais(m.menor)}</small>` : html`<small>fim ${reais(x.fim)}</small>`}</span></summary>
<dl class="conta-do-mes"><dt>Começa com</dt><dd>${reais(x.comeca)}</dd>${x.grupos.map(([g, v]) => html`<dt>${g}</dt><dd>${v > 0 ? '+ ' : ''}${reais(v)}</dd>`)}<dt>Termina com</dt><dd>${reais(x.fim)}</dd>${fora.map(([g, v]) => html`<dt>${g}</dt><dd>${reais(v)}</dd>`)}</dl>${x.provavel ? html`<p class="dica">Alguma data deste mês é provável: falta a lista de feriados do trabalho.</p>` : ''}${ver}</details></li>`
}
function resposta(p: Previsao, com: Previsao, sim: Simulacao, l: Listas) {
  // Conta fora do "Livre", como o benefício: quem precisa aguentar a compra é ela, e não o total.
  const paga = sim.conta.startsWith('k') ? l.cartoes.find(c => `k${c.id}` === sim.conta)!.account_id : +sim.conta, conta = p.contas.find(a => a.id === paga)!, fora = !conta.is_free
  const antes = fora ? menoresDaConta(p, paga) : p.meses, depois = fora ? menoresDaConta(com, paga) : com.meses, onde = fora ? ` em ${conta.name}` : ''
  const novo = depois.find((m, i) => m.menor < 0 && antes[i].menor >= 0), ja = antes.find(m => m.menor < 0), pior = depois.reduce((a, m) => (m.menor < a.menor ? m : a)), nomeCurto = (m: { mes: string }) => MESES[+m.mes.slice(5) - 1]
  // O app não conta com o guardado sozinho: só diz se ele bastaria.
  const falta = novo && ja ? (novo.mes < ja.mes ? novo : ja) : novo ?? ja, semNada = falta && !fora && p.temGuardado ? com.visao('tudo').meses.find(m => m.menor < 0) : undefined
  const guardado = !falta || fora || !p.temGuardado ? '' : !semNada ? ' O guardado cobre essa falta, se for resgatado.' : semNada.mes > falta.mes ? ` O guardado cobre só por um tempo: mesmo com ele, falta em ${nomeCurto(semNada)}.` : ' Nem o guardado cobre.'
  return html`<div class="aviso ${novo || ja ? 'erro' : 'certo'}" role="status"><p><strong>${novo ? `Falta dinheiro${onde} em ${nomeCurto(novo)}: ${reais(novo.menor)}` : ja ? `Já faltava dinheiro${onde} em ${nomeCurto(ja)}, mesmo sem esta compra` : 'Cabe nos 12 meses'}.</strong></p>
<p>${sim.parcelas > 1 ? `${sim.parcelas} parcelas de ${reais(Math.floor(sim.valor / sim.parcelas))}. ` : ''}O menor saldo${onde || ' do Livre'} nos 12 meses passa a ser ${reais(pior.menor)}, em ${dma(pior.menorDia)}.${novo && ja ? ` Sem a compra, já faltava em ${nomeCurto(ja)}.` : ''}${guardado}</p></div>
${acao('/novo', 'Lançar esta compra', 'botao2', { tipo: 'gasto', conta: sim.conta, valor: numero(sim.valor), parcelas: sim.parcelas })}`
}

// ---------- estimativas ----------
export const estimativas = (s: Sessao, l: Estimativa[], medias: Map<number, number>, op: Listas, b: (n: string) => string, erro?: string, rec?: Recado) => {
  const semEstimativa = op.categorias.filter(c => c.kind === 'gasto' && medias.has(c.id) && !l.some(e => e.category_id === c.id))
  return tela(s, 'Estimativas', '/menu', html`${recado(rec)}<section class="cartao"><p>São opcionais. Servem para incluir na previsão o gasto que varia, como mercado e combustível. O app desconta sozinho o que já foi gasto no mês.</p></section>
${l.length ? html`<section class="cartao"><h2>Por mês <span class="valor">${reais(l.reduce((t, e) => t + e.amount, 0))}</span></h2><ul>${l.map(e => html`<li class="pendente"><details><summary class="item">${ponto(e.cor)}<span class="cresce">${e.categoria}<small>${e.lugar}${medias.has(e.category_id) ? ` · média de 3 meses: ${reais(medias.get(e.category_id)!)}` : ''}</small></span><span class="valor">${reais(e.amount)}</span></summary>
<form method="post" action="/estimativas/${e.id}"><input type="hidden" name="versao" value="${e.version}"><label for="e${e.id}">Valor por mês</label><input id="e${e.id}" name="valor" value="${numero(e.amount)}" inputmode="decimal" autocomplete="off" required><button class="botao">Salvar</button></form>${acao(`/estimativas/${e.id}/excluir`, 'Excluir', 'botao2')}</details></li>`)}</ul></section>` : ''}
<section class="cartao"><h2>Nova estimativa</h2>${aviso(erro)}<form method="post" action="/estimativas"><input type="hidden" name="client_id" value="${crypto.randomUUID()}"><div class="par"><div><label for="categoria">Categoria</label><select id="categoria" name="categoria" required>${opcoes(op.categorias.filter((c: Categoria) => c.kind === 'gasto'), b('categoria'))}</select></div><div><label for="conta">Onde se gasta</label><select id="conta" name="conta" required>${contasECartoes({ ...op, contas: op.contas.filter((a: Conta) => a.kind !== 'caixinha') }, b('conta'))}</select></div></div>
<label for="valor">Valor por mês</label><input id="valor" name="valor" class="dinheiro" value="${b('valor')}" inputmode="decimal" placeholder="0,00" autocomplete="off" required><p class="dica">A mesma categoria pode ter mais de um lugar, como mercado no benefício e no cartão.</p><button class="botao">Criar</button></form></section>
${semEstimativa.length ? html`<section class="cartao"><h2>Média dos últimos 3 meses</h2><ul>${semEstimativa.map(c => html`<li>${ponto(c.color)}<span class="cresce">${c.name}</span><span class="valor">${reais(medias.get(c.id)!)}</span></li>`)}</ul></section>` : ''}`)
}
