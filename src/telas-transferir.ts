import { html, raw } from 'hono/html'
import type { Sessao } from './auth.ts'
import type { Conta, Lancamento } from './dados.ts'
import { opcoes, quando, titulo, valorDe } from './telas.ts'
import type { Tipo } from './transferir.ts'
import { aviso, tela } from './views.ts'

const linha = (l: Lancamento) => html`<div class="item"><span class="cresce">${titulo(l)}<small>${quando(l.date)} · ${l.conta}</small></span><span class="valor">${valorDe(l)}</span></div>`
/** Conta da outra ponta e o botão; serve também dentro do lançamento. */
export const campoConta = (tipo: string, contas: Conta[], atual?: number) => html`<label for="outra">${tipo === 'gasto' ? 'Para qual conta foi' : 'De qual conta veio'}</label><select id="outra" name="conta" required><option value="">Escolha a conta</option>${opcoes(contas, atual)}</select>`
export const SEM_CONTA = html`<p>A outra conta precisa estar no app. Cadastre com o saldo de hoje e volte aqui.</p><a class="botao2" href="/contas/nova">Cadastrar uma conta</a>`

export const vistos = (ls: Lancamento[]) => ls.map(l => `${l.id}-${l.version}`).join(',')
type Dados = { ls: Lancamento[]; tipo: Tipo; contas: Conta[]; outra?: number; pares: Map<number, Lancamento[]>; fora: number; so: boolean; filtro: { onde: string; tipo?: string }; resposta: (id: number) => string }
export const escolher = (s: Sessao, x: Dados, erro?: string) => {
  const usadas = new Set(x.ls.map(l => l.account_id)), outras = x.contas.filter(a => usadas.size > 1 || !usadas.has(a.id)), volta = x.so ? `/lancamentos/${x.ls[0].id}` : `/classificar?${new URLSearchParams({ onde: x.filtro.onde, tipo: x.tipo })}`
  return tela(s, 'É uma transferência', x.so ? '/lancamentos' : '/menu', html`${aviso(erro)}
${x.pares.size ? html`<div class="aviso erro" role="alert">O outro lado pode já estar lançado. Responda abaixo para não contar em dobro.</div>` : ''}
<form method="post" action="/transferencias" class="cartao uma-vez"><input type="hidden" name="item" value="${x.ls.map(l => l.id).join(',')}"><input type="hidden" name="vistos" value="${vistos(x.ls)}">${x.pares.size ? html`<input type="hidden" name="perguntada" value="${x.outra}">` : ''}<input type="hidden" name="onde" value="${x.filtro.onde}"><input type="hidden" name="tipo" value="${x.tipo}">${x.so ? html`<input type="hidden" name="de" value="lancamento">` : ''}
<h2>${x.ls.length === 1 ? '1 lançamento' : `${x.ls.length} lançamentos`}</h2>${x.fora ? html`<p class="dica">${x.fora === 1 ? '1 ficou de fora: é compra no cartão, está arquivado ou mudou.' : `${x.fora} ficaram de fora: são compras no cartão, estão arquivados ou mudaram.`}</p>` : ''}
<ul>${x.ls.map(l => html`<li class="pendente">${linha(l)}${x.pares.has(l.id) ? html`<fieldset class="par-de"><legend>É o mesmo dinheiro que este?</legend>${x.pares.get(l.id)!.map(p => html`<label class="marcar"><input type="radio" name="par_${l.id}" value="${p.id}" required ${x.resposta(l.id) === String(p.id) ? raw('checked') : ''}> <span>Sim: ${titulo(p)}, ${valorDe(p)}, ${quando(p.date)}${p.kind === 'transferencia' ? ' (já é transferência)' : ''}</span></label>`)}<label class="marcar"><input type="radio" name="par_${l.id}" value="nao" required ${x.resposta(l.id) === 'nao' ? raw('checked') : ''}> <span>Não, são dois movimentos</span></label></fieldset>` : ''}</li>`)}</ul>
${outras.length ? html`${campoConta(x.tipo, outras, x.outra)}<p class="dica">Deixa de contar como ${x.tipo} e fica sem categoria. O saldo ${usadas.size === 1 ? `de ${x.ls[0].conta}` : 'das contas de origem'} não muda.</p><button class="botao">Transformar em transferência</button>` : SEM_CONTA}<a class="botao2" href="${volta}">Voltar</a></form>`)
}
