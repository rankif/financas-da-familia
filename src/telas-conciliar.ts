import { html, raw } from 'hono/html'
import type { Sessao } from './auth.ts'
import { podeSair, podeVoltar, valorNa, type Destino } from './conciliar.ts'
import type { Conta, Lancamento } from './dados.ts'
import { numero, reais } from './domain/dinheiro.ts'
import { FEITO_COMO } from './situacao.ts'
import { acao, dma, titulo } from './telas.ts'
import { aviso, tela } from './views.ts'

const VOLTA: Record<string, string> = { gasto: 'Voltar para a pagar', receita: 'Voltar para a receber', estorno: 'Voltar para a receber', transferencia: 'Voltar para a fazer' }
type Dados = { total: string; negativo: boolean; informado?: number; marcados: Set<number>; destino: (id: number) => Destino; vistos: string; erro?: string }
export const umPorUm = (s: Sessao, a: Conta, ls: Lancamento[], x: Dados) => {
  const soma = (l: Lancamento[]) => l.reduce((t, i) => t + valorNa(i, a.id), 0), ja = a.balance - soma(ls), falta = x.informado === undefined ? undefined : x.informado - ja - soma(ls.filter(l => x.marcados.has(l.id)))
  return tela(s, 'Conferir um por um', '/contas', html`${aviso(x.erro)}<form method="post" action="/contas/${a.id}/conferir/itens" id="conferir" class="uma-vez" data-anterior="${ja}" data-livre><button class="oculto" name="acao" value="ver" tabindex="-1" aria-hidden="true">Comparar</button><input type="hidden" name="vistos" value="${x.vistos}"><input type="hidden" name="saldo" value="${a.balance}">
<section class="cartao"><h2>${a.name}</h2><label for="total">Saldo que o banco mostra agora</label><input id="total" name="total" class="dinheiro" value="${x.total}" inputmode="decimal" placeholder="0,00" autocomplete="off"><label class="marcar"><input type="checkbox" name="negativo" value="1" ${x.negativo ? raw('checked') : ''}> Está negativo</label></section>
<section class="cartao"><h2>Marque o que está no extrato</h2>${ls.length ? html`<p class="dica">Só aparece aqui o que ainda não foi visto no banco.</p><button class="botao2" name="acao" value="todos">Marcar todos</button><ul>${ls.toReversed().map(l => html`<li class="pendente"><label class="marcar item"><input type="checkbox" name="item" value="${l.id}" data-valor="${valorNa(l, a.id)}" ${x.marcados.has(l.id) ? raw('checked') : ''}><span class="cresce">${titulo(l)}<small>${dma(l.date)} · ${l.kind === 'transferencia' ? `${l.conta} para ${l.destino}` : FEITO_COMO[l.kind] ?? 'Ajuste'}</small></span><span class="valor">${valorNa(l, a.id) < 0 ? '−' : '+'}&nbsp;${numero(l.amount)}</span></label>
${podeSair(l) ? html`<div class="nao-esta"><select name="destino_${l.id}" aria-label="O que fazer com ${titulo(l)}, que não está no extrato"><option value="fica">Ainda não apareceu</option>${podeVoltar(l) ? html`<option value="voltar" ${x.destino(l.id) === 'voltar' ? raw('selected') : ''}>${VOLTA[l.kind]}</option>` : ''}<option value="excluir" ${x.destino(l.id) === 'excluir' ? raw('selected') : ''}>Excluir</option></select></div>` : ''}</li>`)}</ul>` : html`<p>Tudo o que está no app já apareceu no banco. Se há diferença, falta lançar algo.</p>`}</section>
<section class="cartao pe"><div class="resumo"><span>Falta para bater</span><strong class="medio" id="diferenca" role="status">${falta === undefined ? 'Informe o saldo' : reais(falta)}</strong></div><button class="botao" name="acao" value="concluir">Concluir conferência</button><button class="botao2" name="acao" value="salvar">Continuar depois</button></section></form>
<section class="cartao"><h2>Não bate?</h2>${acao('/novo', 'Lançar o que falta', 'botao2', { conta: a.id, tipo: (falta ?? 0) < 0 ? 'gasto' : 'receita', valor: falta ? numero(Math.abs(falta)) : '' })}<a class="botao2" href="/contas/${a.id}/conferir">Voltar e criar um ajuste</a></section>`)
}
