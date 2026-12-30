import { Hono } from 'hono'
import { campos, depois, type Ambiente, type C } from './comum.ts'
import * as ia from './ai.ts'
import { esperando } from './apple.ts'
import { marcarVisto, mostrarDeNovo, vistosDe } from './avisos.ts'
import { calcularTudo, cartoes, manterRepetido, montarFaturas, pendenciasDeFatura, repetidos, separarFaturas } from './cartoes.ts'
import * as d from './dados.ts'
import { generico } from './domain/categorize.ts'
import { dataValida, feriadosDoAno, fimDoMes, hoje, HORIZONTE, inicioDoPeriodo, ocorrencias, somarDias, somarMeses } from './domain/dates.ts'
import { centavos, numero, saldo } from './domain/dinheiro.ts'
import { aberta } from './importacao.ts'
import * as pr from './previsao.ts'
import { criada, recorrenciaDe } from './repetir.ts'
import { faturasDe, PENDENTES, pendentesDe, situacaoDasFaturas, SITUACOES, type Filtro } from './situacao.ts'
import * as tp from './telas-previsao.ts'
import * as t from './telas.ts'
import { quantas } from './transferir.ts'
import { erro } from './views.ts'

const app = new Hono<Ambiente>()
export const listas = async (c: C, todas = false): Promise<t.Listas> => {
  const [contas, arquivadas, categorias, pessoas, ks] = await Promise.all([d.contas(c.env), todas ? d.contas(c.env, true) : [], d.categorias(c.env, todas), d.pessoas(c.env), cartoes(c.env, todas)])
  return { contas: [...contas, ...arquivadas], categorias, pessoas, cartoes: ks }
}
export const nada = (c: C, texto = 'Ele pode ter sido alterado ou excluído.') => c.html(erro('Não encontrado', texto), 404)
const idDe = (c: C) => +c.req.param('id')!
const vazio = () => ''
const mesDe = (s: string | undefined) => (s && /^20\d{2}-(0[1-9]|1[0-2])$/.test(s) ? s : undefined)

const FEITO: Record<string, string> = {
  quitado_gasto: 'Marcado como pago.', quitado_receita: 'Marcado como recebido.', quitado_estorno: 'Marcado como recebido.', quitado_transferencia: 'Marcada como feita.', aberto: 'Voltou a ficar em aberto. O saldo não conta mais com ele.', naoabre: 'Nada foi mudado: já foi conferido no banco ou alguém mudou antes.', desconferido: 'Conferência retirada.', semmarca: 'Alterações salvas. Como mudou o que o banco mostra, confira de novo no extrato.', avulso: 'A recorrência foi desfeita. Este lançamento voltou a ser avulso.', jarepete: 'Não dá mais para desfazer, porque algo mudou depois. Para parar, abra a recorrência e toque em "Encerrar recorrência".', confirmado: 'Confirmado.', pulado: 'Pulado só desta vez.', previsto: 'Salvo como previsto.', editado: 'Alterações salvas.', recuperado: 'Lançamento recuperado.', categoria: 'Categoria salva.', aplicada: 'Categoria aplicada aos outros também.',
  conta: 'Conta salva.', arquivada: 'Conta arquivada.', reativada: 'Conta reativada.', conferido: 'Saldo conferido.', cartao: 'Cartão salvo.', compra: 'Compra salva.', movido: 'Movido de fatura.', pago: 'Pagamento registrado.', marcas: 'Marcas guardadas. Dá para continuar depois.', conferida: 'Fatura conferida.', reaberta: 'Conferência reaberta.', datas: 'Fatura atualizada.', antes: 'Total informado.', recebido: 'Lançado.', descartado: 'Envio descartado.', mantido: 'Os dois foram mantidos.', revogada: 'Chave revogada.', recorrencia: 'Recorrência salva.', mudou: 'A outra pessoa alterou esta recorrência antes. Nada foi encerrado: confira como ela está.', encerrada: 'Recorrência encerrada.', feriado: 'Lista de feriados atualizada.', estimativa: 'Estimativas atualizadas.', sugestoes: 'Sugestões confirmadas.', sotransf: 'Nada foi mudado: compra no cartão não pode virar transferência.', transfdesfeita: 'Desfeito: voltou a ser como antes.', marque: 'Nada foi mudado: marque pelo menos um item.', semcategoria: 'Nada foi mudado: escolha uma das categorias da barra de baixo.', recusadas: 'Sugestões retiradas.', desclassificado: 'Desfeito: voltaram a ficar sem categoria.', sugeridas: 'Sugestões prontas. Confira abaixo.', semsugestao: 'Nenhuma sugestão nova.', iafalha: 'A IA parou de responder no meio. Tente de novo em alguns minutos.', ialimite: 'O limite da IA de hoje acabou. O resto pode ser pedido amanhã.', finais: 'Cartões identificados.', pares: 'Pares confirmados.', repetidas: 'Reconhecidas, sem duplicar.', novas: 'Lançamentos criados.', linha: 'Resolvido.', importada: 'Importação concluída.', desfeita: 'Importação desfeita.', desfeitaparte: 'Importação desfeita, menos o que alguém alterou depois.', sugestaomudou: 'Nada foi confirmado: a sugestão mudou ou alguém já resolveu. Veja como está agora.', ialigada: 'Categorias com IA ligadas.', iadesligada: 'Categorias com IA desligadas. Nada mais será enviado.', reaberto: 'Voltou para a lista de previstos.', ja: 'Outra pessoa já tinha resolvido isto. A sua ação não foi aplicada.',
}
/** Recado do que acabou de ser feito, com "Desfazer" quando dá. */
export async function recado(c: C): Promise<t.Recado> {
  const q = (n: string) => c.req.query(n), num = (s: string | undefined) => (/^\d{1,15}$/.test(s ?? '') ? +s! : 0)
  if (num(q('excluido'))) return { texto: 'Lançamento excluído.', desfazer: `/lancamentos/${num(q('excluido'))}/recuperar` }
  // Na lista, desfazer volta para os mesmos filtros.
  const volta: Record<string, string> = c.req.path === '/lancamentos' ? { volta: enderecoLista(lerFiltros(q)) } : /^\/lancamentos\/\d+$/.test(c.req.path) ? { de: 'lancamento' } : {}
  if (num(q('reabrir'))) return { texto: FEITO[q('feito') ?? ''] ?? 'Feito.', desfazer: `/lancamentos/${num(q('reabrir'))}/reabrir`, campos: { ...volta, ...(dataValida(q('era') ?? '') ? { era: q('era')! } : {}) } }
  if (num(q('visto'))) return { texto: 'Aviso escondido só para você. Volta se piorar ou quando o dia chegar.', desfazer: '/avisos/mostrar', campos: { conta: num(q('visto')) } }
  const em = num(q('transf')), outra = num(q('outra')), tipo = q('tipo') === 'receita' ? 'receita' : 'gasto'
  if (em && outra) {
    const { n, total } = await quantas(c.env, c.get('sessao'), tipo, outra, em)
    return n ? { texto: n === 1 ? 'Agora é uma transferência.' : `${n} agora são transferências.`, desfazer: num(q('juntos')) && num(q('juntos')) !== total ? undefined : '/transferencias/desfazer', campos: { juntos: num(q('juntos')), fonte: q('fonte') === 'manual' || q('fonte') === 'historico' ? q('fonte')! : '', prob: /^[\d.]{1,20}$/.test(q('prob') ?? '') ? q('prob')! : '', em, outra, tipo, onde: /^k?\d{1,15}$/.test(q('onde') ?? '') ? q('onde')! : '', categoria: num(q('categoria')), era: num(q('era')) } } : undefined
  }
  // A fila do aparelho pode enviar vários de uma vez.
  const varios = (q('salvo') ?? '').split(',').slice(0, 20)
  if (varios.length > 1) {
    const avisos = []
    for (const x of varios) { const l = await d.lancamento(c.env, num(x)), iguais = l && !l.deleted_at ? await d.parecidos(c.env, l) : []; if (iguais.length) avisos.push(t.repetido(l!, iguais[0])) }
    return { texto: `${varios.length} lançamentos enviados.`, outros: t.juntar(avisos) }
  }
  const l = num(q('salvo')) ? await d.lancamento(c.env, num(q('salvo'))) : null
  if (l && !l.deleted_at) {
    const iguais = await d.parecidos(c.env, l)
    return { texto: `${{ gasto: 'Gasto salvo', receita: 'Receita salva', transferencia: 'Transferência salva', ajuste: 'Ajuste salvo', estorno: 'Estorno salvo', pagamento: 'Pagamento registrado', antes: 'Total informado' }[l.kind]}${l.status === 'previsto' ? ' como previsto' : ''}: ${l.parcelas ? `${l.parcelas}x de ` : ''}${numero(l.amount)}${l.categoria ? `, ${l.categoria}` : ''}${l.fatura && l.kind !== 'pagamento' ? `, fatura de ${t.nomeMes(l.fatura)}` : ''}.`, desfazer: l.purchase_id ? `/compras/${l.purchase_id}/excluir` : `/lancamentos/${l.id}/excluir`, outros: iguais.length ? t.repetido(l, iguais[0]) : '' }
  }
  const texto = FEITO[q('feito') ?? '']
  return texto ? { texto, desfazer: num(q('desfazer')) ? `/lancamentos/${num(q('desfazer'))}/excluir` : undefined, campos: volta } : undefined
}

// ---------- início ----------
// Tudo o que a tela precisa é lido de uma vez; saldos, faturas e pendências saem da mesma leitura da previsão.
app.get('/', async c => {
  const dia = hoje(), semana = somarDias(dia, 7)
  const [dados, sem, sugeridas, faltaAno, gastos, espera, dobro, r, vistos] = await Promise.all([pr.carregarPrevisao(c.env, dia), d.semCategoria(c.env), d.sugestoes(c.env), d.faltaCalendario(c.env), d.gastosDoMes(c.env, dia.slice(0, 7)), esperando(c.env), repetidos(c.env), recado(c), vistosDe(c.env, c.get('sessao'))]), p = dados.pendencias
  return c.html(t.inicio(c.get('sessao'), {
    contas: dados.cs, aConfirmar: p.aConfirmar, proximos: p.proximos.filter(x => x.data <= semana), semCategoria: sem.length, sugestoes: sugeridas.length, semConferir: d.semConferir(dados.cs), faltaAno: faltaAno || undefined, gastos, temRecorrencia: p.temRecorrencia,
    cartoes: dados.base.cs.filter(k => !k.archived_at), faturas: separarFaturas(montarFaturas(dados.base, dia), semana, dia), recebidos: espera.length + dobro.length, previsao: pr.prever(dados), vistos,
  }, r))
})
app.post('/avisos/visto', async c => {
  const b = await campos(c), n = (x: string) => (/^\d{1,15}$/.test(b(x)) ? +b(x) : 0)
  return c.redirect(await marcarVisto(c.env, c.get('sessao'), n('conta'), b('data'), n('falta'), hoje()) ? `/?visto=${n('conta')}` : '/', 303)
})
app.post('/avisos/mostrar', async c => { const x = (await campos(c))('conta'); if (/^\d{1,15}$/.test(x)) await mostrarDeNovo(c.env, c.get('sessao'), +x); return c.redirect('/', 303) })
app.get('/resolver', async c => {
  const [contas, p, sem, sugeridas, faltaAno, categorias, f, ks, espera, dobro, r] = await Promise.all([d.contas(c.env), d.pendencias(c.env, hoje()), d.semCategoria(c.env), d.sugestoes(c.env), d.faltaCalendario(c.env), d.categorias(c.env), pendenciasDeFatura(c.env, hoje()), cartoes(c.env), esperando(c.env), repetidos(c.env), recado(c)])
  return c.html(t.resolver(c.get('sessao'), { aConfirmar: p.aConfirmar, semCategoria: sem, sugestoes: sugeridas, semConferir: d.semConferir(contas), faltaAno: faltaAno || undefined, categorias, contas, cartoes: ks, faturas: { conferir: f.conferir, pagar: f.pagar, espera, repetidos: dobro } }, r))
})
app.get('/gastos', async c => c.html(t.gastos(c.get('sessao'), await d.gastosDoMes(c.env, mesDe(c.req.query('mes')) ?? hoje().slice(0, 7), c.req.query('visao') === 'pagamento' ? 'pagamento' : 'compra'))))
app.get('/menu', c => c.html(t.menu(c.get('sessao'))))

// ---------- lançamentos ----------
const valoresDe = (b: d.Bruto): t.Valores => ({ client_id: b('client_id'), tipo: b('tipo'), valor: b('valor'), descricao: b('descricao'), conta: b('conta'), destino: b('destino'), categoria: b(`categoria_${b('tipo') === 'estorno' ? 'gasto' : b('tipo')}`), parcelas: b('parcelas'), estorno: b('estorno'), falta: b('falta'), pessoa: b('pessoa'), data: b('data') })
/** Formulário aberto por um botão do app já vem preenchido (POST, para o valor não ficar no endereço). Nada é gravado aqui. */
const abrirNovo = async (c: C, q: d.Bruto) => {
  const s = c.get('sessao')
  const [l, ultima] = await Promise.all([listas(c), c.env.DB.prepare("SELECT coalesce('k' || i.card_id, t.account_id) a FROM transactions t LEFT JOIN invoices i ON i.id = t.invoice_id WHERE t.created_by = ? AND t.kind = 'gasto' ORDER BY t.id DESC LIMIT 1").bind(s.user_id).first<{ a: string }>()])
  return c.html(t.novo(s, { client_id: crypto.randomUUID(), tipo: ['receita', 'transferencia'].find(x => x === q('tipo')) ?? 'gasto', valor: centavos(q('valor')) ? q('valor') : '', descricao: '', conta: q('conta') || String(ultima?.a ?? ''), destino: q('destino'), categoria: '', pessoa: String(s.user_id), data: dataValida(q('data')) ? q('data') : hoje(), parcelas: /^\d{1,2}$/.test(q('parcelas')) ? q('parcelas') : '' }, l))
}
app.get('/novo', c => abrirNovo(c, n => (n === 'conta' || n === 'tipo' ? c.req.query(n) ?? '' : '')))
app.post('/novo', async c => abrirNovo(c, await campos(c)))
app.post('/lancamentos', async c => {
  const b = await campos(c), r = await d.lancar(c.env, c.get('sessao'), b)
  if ('erro' in r) return c.html(t.novo(c.get('sessao'), valoresDe(b), await listas(c), r.erro), 422)
  await depois(c, ia.sugerir(c.env, [r.id]))
  return c.redirect(`/?salvo=${r.id}`, 303)
})
/** Fila do aparelho. Cada item é aceito ou recusado sozinho. */
app.post('/api/lancamentos', async c => {
  const corpo: unknown = await c.req.json().catch(() => null), itens = corpo && typeof corpo === 'object' && 'itens' in corpo ? corpo.itens : null
  if (!Array.isArray(itens) || !itens.length || itens.length > 20) return c.json({ erro: 'Envie de 1 a 20 itens.' }, 400)
  const s = c.get('sessao'), resultados: { client_id: string; id?: number; erro?: string; parecido?: boolean }[] = []
  for (const x of itens) {
    const b: d.Bruto = campo => (x && typeof x === 'object' && typeof (x as Record<string, unknown>)[campo] === 'string' ? ((x as Record<string, string>)[campo]).trim() : '')
    const r = b('dono') === String(s.user_id) ? await d.lancar(c.env, s, b).catch(e => { if (String(e).includes('fatura_conferida')) return { erro: 'A fatura foi conferida neste momento. Tente de novo.' }; throw e }) : { erro: 'Este item é de outra pessoa.' }
    const l = 'id' in r ? await d.lancamento(c.env, r.id) : null
    resultados.push({ client_id: b('client_id'), ...r, parecido: !!l && !l.deleted_at && (await d.parecidos(c.env, l)).length > 0 })
  }
  const novos = resultados.flatMap(x => x.id ?? [])
  if (novos.length) await depois(c, ia.sugerir(c.env, novos))
  return c.json({ resultados })
})
const lerFiltros = (ler: (n: string) => string | undefined): d.Filtros => {
  const q = (n: string) => ler(n) || undefined, nums = (n: string) => (/^\d{1,15}$/.test(q(n) ?? '') ? q(n) : undefined)
  const f: d.Filtros = { q: q('q')?.slice(0, 80), categoria: q('categoria') === 'sem' ? 'sem' : nums('categoria'), pessoa: nums('pessoa'), conta: /^k?\d{1,15}$/.test(q('conta') ?? '') ? q('conta') : undefined, mes: mesDe(q('mes')), situacao: Object.hasOwn(SITUACOES, q('situacao') ?? '') ? q('situacao') as Filtro : undefined }
  // Sem mês nem filtro, mostra o mês atual; com filtro e mês vazio, busca em todos.
  if (!f.mes && !f.q && !f.categoria && !f.pessoa && !f.conta && (!f.situacao || ler('mes') === undefined)) f.mes = hoje().slice(0, 7)
  return f
}
/** Os mesmos filtros, para voltar à lista ou trocar um deles. O mês vazio também vai: quer dizer "todos". */
export const enderecoLista = (f: d.Filtros) => { const p = new URLSearchParams({ mes: f.mes ?? '' }); for (const k of ['situacao', 'conta', 'categoria', 'pessoa', 'q'] as const) if (f[k]) p.set(k, f[k]); return p.toString() }
app.get('/lancamentos', async c => {
  const f = lerFiltros(n => c.req.query(n)), dia = hoje(), fim = f.mes ? fimDoMes(f.mes) : dia, pendente = !!f.situacao && PENDENTES.includes(f.situacao), dependeDaFatura = f.situacao === 'quitados' || f.situacao === 'fatura'
  // Recorrências até o 12º mês, como na previsão.
  const ate = f.situacao === 'atrasados' || !f.mes || f.mes > somarMeses(dia.slice(0, 7), 11) ? dia : fim, tudo = calcularTudo(c.env, dia), faturas = tudo.then(situacaoDasFaturas)
  const [itens, p, fs, situacoes, l, r] = await Promise.all([pendente ? [] : dependeDaFatura ? faturas.then(m => d.listar(c.env, f, [...m].flatMap(([id, x]) => (x === 'paga' ? id : [])))) : d.listar(c.env, f), d.pendencias(c.env, ate, dia, f.situacao === 'atrasados' ? dia : f.mes ? fim : '9999-12-31'), tudo, faturas, listas(c, true), recado(c)])
  const lista = [...p.aConfirmar, ...p.proximos], de = (s: 'pagar' | 'receber') => ({ itens: pendentesDe(lista, f, dia, s), faturas: faturasDe(fs, f, dia, s) })
  return c.html(t.lista(c.get('sessao'), { itens, pendentes: pendentesDe(lista, f, dia), faturas: faturasDe(fs, f, dia), situacoes, pagar: de('pagar'), receber: de('receber') }, f, enderecoLista, l, r))
})
const daLinha = (l: d.Lancamento): t.Valores => ({ client_id: '', tipo: l.kind, valor: numero(l.amount), descricao: l.description, conta: l.card_id && l.kind !== 'pagamento' ? `k${l.card_id}` : String(l.account_id), destino: String(l.to_account_id ?? ''), categoria: String(l.category_id ?? ''), pessoa: String(l.user_id), data: l.date, falta: l.status === 'previsto' ? '1' : '' })
const listasDe = async (c: C, l: d.Lancamento) => {
  const x = await listas(c, true)
  return { ...x, contas: x.contas.filter(a => !a.archived_at), categorias: x.categorias.filter(k => !k.archived_at || k.id === l.category_id) }
}
app.get('/lancamentos/:id{[0-9]+}', async c => {
  const l = await d.lancamento(c.env, idDe(c))
  if (!l || l.status === 'pulado') return nada(c)
  const feito = c.req.query('feito') ?? '', [ls, repete, faturas] = await Promise.all([listasDe(c, l), recorrenciaDe(c.env, l), l.account_id === null ? calcularTudo(c.env).then(situacaoDasFaturas) : undefined]), nova = repete && c.req.query('repetido') ? await criada(c.env, l, repete) : undefined
  const criou: t.Recado = nova && { texto: `Recorrência criada.${nova.proxima ? ` Próxima: ${t.dma(nova.proxima)}.` : ''}`, desfazer: nova.desfazer ? `/lancamentos/${l.id}/repetir/desfazer` : undefined }
  return c.html(t.editar(c.get('sessao'), l, daLinha(l), ls, { repete, daFatura: faturas?.get(l.invoice_id!), era: c.req.query('era'), rec: criou ?? (c.req.query('transf') || c.req.query('reabrir') ? await recado(c) : undefined), feito: c.req.query('reabrir') ? undefined : FEITO[feito], irmaos: feito === 'editado' || feito === 'categoria' ? await d.irmaos(c.env, l) : 0 }))
})
app.post('/lancamentos/:id{[0-9]+}', async c => {
  const b = await campos(c), s = c.get('sessao'), l = await d.lancamento(c.env, idDe(c))
  if (!l || l.deleted_at || l.status === 'pulado') return nada(c)
  const r = await d.editar(c.env, s, l, +b('versao'), b)
  const agora = (await d.lancamento(c.env, l.id))!
  if (!r) { await depois(c, ia.sugerir(c.env, [l.id])); return c.redirect(`/lancamentos/${l.id}?feito=${l.account_id !== null && (l.checked > agora.checked || l.to_checked > agora.to_checked) ? 'semmarca' : 'editado'}`, 303) }
  if (agora.deleted_at) return nada(c)
  return c.html(t.editar(s, agora, valoresDe(b), await listasDe(c, agora), { repete: await recorrenciaDe(c.env, agora), ...(r === 'conflito' ? { conflito: true } : r) }), r === 'conflito' ? 409 : 422)
})
/** Para onde ir depois de um toque: o próprio lançamento, a lista com os mesmos filtros ou "A resolver". `volta` é relida, nunca usada como veio. */
const voltarPara = (b: d.Bruto, id: number, feito: string, resto = '') => {
  const p = new URLSearchParams(b('volta'))
  return b('de') === 'lancamento' ? `/lancamentos/${id}?feito=${feito}${resto}` : `${b('volta') ? `/lancamentos?${enderecoLista(lerFiltros(n => p.get(n) ?? undefined))}&` : '/resolver?'}feito=${feito}${resto}`
}
app.post('/lancamentos/:id{[0-9]+}/excluir', async c => {
  const b = await campos(c)
  if (!await d.excluir(c.env, c.get('sessao'), idDe(c))) return nada(c, 'Ele já foi excluído ou a conta está arquivada.')
  return c.redirect(b('volta') ? voltarPara(b, idDe(c), 'aberto') : `/lancamentos?excluido=${idDe(c)}`, 303)
})
app.post('/lancamentos/:id{[0-9]+}/recuperar', async c => await d.recuperar(c.env, c.get('sessao'), idDe(c)) ? c.redirect(`/lancamentos/${idDe(c)}?feito=recuperado`, 303) : nada(c, 'Ele já foi recuperado, a conta está arquivada ou essa recorrência já foi confirmada de novo.'))
app.post('/lancamentos/:id{[0-9]+}/confirmar', async c => {
  const b = await campos(c), l = await d.lancamento(c.env, idDe(c)), ok = await d.confirmar(c.env, c.get('sessao'), idDe(c)), aqui = b('de') === 'lancamento' || !!b('volta')
  return c.redirect(voltarPara(b, idDe(c), !ok ? 'ja' : aqui ? `quitado_${l!.kind}` : 'confirmado', ok ? `&reabrir=${idDe(c)}${l!.date > hoje() ? `&era=${l!.date}` : ''}` : ''), 303)
})
app.post('/lancamentos/:id{[0-9]+}/reabrir', async c => {
  const b = await campos(c), ok = await d.reabrir(c.env, c.get('sessao'), idDe(c), b('era')), aqui = b('de') === 'lancamento' || !!b('volta')
  return c.redirect(voltarPara(b, idDe(c), aqui ? (ok ? 'aberto' : 'naoabre') : ok ? 'reaberto' : 'ja'), 303)
})
app.post('/lancamentos/:id{[0-9]+}/pular', async c => {
  const l = await d.lancamento(c.env, idDe(c))
  if (!l || !await d.pularPrevisto(c.env, c.get('sessao'), l.id)) return c.redirect('/resolver?feito=ja', 303)
  return c.redirect(l.recurrence_id ? `/resolver?feito=pulado&reabrir=${l.id}` : `/resolver?excluido=${l.id}`, 303)
})
app.post('/lancamentos/:id{[0-9]+}/categoria', async c => {
  const l = await d.lancamento(c.env, idDe(c)), s = c.get('sessao')
  if (!l || !await d.categorizar(c.env, s, l, (await campos(c))('categoria'))) return nada(c)
  const irmaos = await d.irmaos(c.env, (await d.lancamento(c.env, l.id))!)
  return c.redirect(irmaos ? `/lancamentos/${l.id}?feito=categoria` : '/resolver?feito=categoria', 303)
})
app.post('/lancamentos/:id{[0-9]+}/aplicar-categoria', async c => {
  const l = await d.lancamento(c.env, idDe(c))
  if (!l?.category_id || l.category_source !== 'manual' || generico(l.name_key)) return nada(c)
  await d.aplicarAosIrmaos(c.env, c.get('sessao'), l)
  return c.redirect(`/lancamentos/${l.id}?feito=aplicada`, 303)
})
app.post('/lancamentos/:id{[0-9]+}/manter', async c => { await manterRepetido(c.env, idDe(c)); return c.redirect('/resolver?feito=mantido', 303) })
app.get('/excluidos', async c => c.html(t.excluidos(c.get('sessao'), await d.excluidos(c.env))))

// ---------- contas ----------
app.get('/contas', async c => c.html(t.contas(c.get('sessao'), ...await Promise.all([d.contas(c.env), d.contas(c.env, true), recado(c)]))))
app.get('/contas/nova', async c => c.html(t.contaNova(c.get('sessao'), await d.contas(c.env), vazio)))
app.post('/contas', async c => {
  const b = await campos(c), r = await d.criarConta(c.env, c.get('sessao'), b)
  return r ? c.html(t.contaNova(c.get('sessao'), await d.contas(c.env), b, r.erro), 422) : c.redirect('/contas?feito=conta', 303)
})
const verConta = async (c: C, a: d.Conta, problema?: string) => { const [cs, itens, r, metade, sem] = await Promise.all([d.contas(c.env), d.listar(c.env, { conta: String(a.id) }), recado(c), aberta(c.env, String(a.id)), d.contaSemCategoria(c.env, a.id)]); return c.html(t.contaVer(c.get('sessao'), a, cs, itens.slice(0, 10), problema, r, !!metade, sem), problema ? 422 : 200) }
app.get('/contas/:id{[0-9]+}', async c => { const a = await d.conta(c.env, idDe(c)); return a ? verConta(c, a) : nada(c) })
app.post('/contas/:id{[0-9]+}', async c => {
  const a = await d.conta(c.env, idDe(c))
  if (!a || a.archived_at) return nada(c)
  const r = await d.editarConta(c.env, a, await campos(c))
  return r ? verConta(c, (await d.conta(c.env, a.id))!, r === 'conflito' ? 'A conta foi alterada enquanto você editava. Confira os dados atuais e salve de novo.' : r.erro) : c.redirect(`/contas/${a.id}?feito=conta`, 303)
})
app.post('/contas/:id{[0-9]+}/arquivar', async c => {
  const a = await d.conta(c.env, idDe(c))
  if (!a || a.archived_at) return nada(c)
  const r = await d.arquivarConta(c.env, a)
  return r ? verConta(c, a, r.erro) : c.redirect('/contas?feito=arquivada', 303)
})
app.post('/contas/:id{[0-9]+}/reativar', async c => { await d.reativarConta(c.env, idDe(c)); return c.redirect('/contas?feito=reativada', 303) })
app.get('/contas/:id{[0-9]+}/conferir', async c => { const a = await d.conta(c.env, idDe(c)); return a && !a.archived_at ? c.html(t.conferirSaldo(c.get('sessao'), a, '')) : nada(c) })
app.post('/contas/:id{[0-9]+}/conferir', async c => {
  const a = await d.conta(c.env, idDe(c)), b = await campos(c), s = c.get('sessao'), negativo = b('negativo') === '1', informado = saldo(b('informado'), negativo)
  if (!a || a.archived_at) return nada(c)
  if (informado === undefined) return c.html(t.conferirSaldo(s, a, '', { informado: b('informado'), negativo, erro: 'Informe o saldo do banco, como 1.234,56.' }), 422)
  const resolucao = (['ajuste', 'rendimento', 'imposto'] as const).find(x => x === b('resolucao'))
  const falta = await d.conferirSaldo(c.env, s, a, informado, /^[0-9a-f-]{36}$/.test(b('client_id')) ? b('client_id') : crypto.randomUUID(), resolucao)
  if (falta === 'mudou') {
    const atual = (await d.conta(c.env, a.id))!
    return c.html(t.conferirSaldo(s, atual, crypto.randomUUID(), { informado: b('informado'), negativo, diferenca: informado - atual.balance || undefined, erro: 'O saldo do app mudou enquanto você conferia. Nada foi ajustado: compare de novo.' }), 409)
  }
  return falta ? c.html(t.conferirSaldo(s, a, crypto.randomUUID(), { informado: b('informado'), negativo, diferenca: falta })) : c.redirect(`/contas/${a.id}?feito=conferido`, 303)
})

// ---------- recorrências ----------
const naoFeitas = async (c: C, id: number, ate: string) => { const p = await d.pendencias(c.env, ate); return [...p.aConfirmar, ...p.proximos].flatMap(x => (x.rec && x.rec.id === id ? [{ periodo: x.periodo, data: x.data, provavel: x.provavel }] : [])) }
app.get('/recorrencias', async c => {
  const [recs, p] = await Promise.all([d.recorrencias(c.env), d.pendencias(c.env, somarDias(hoje(), HORIZONTE))]), todas = [...p.aConfirmar, ...p.proximos]
  const l = recs.filter(r => d.ativa(r)).map(r => { const x = todas.find(y => y.rec?.id === r.id); return { r, proxima: x && { data: x.data, provavel: x.provavel } } })
  l.sort((a, b) => ((a.proxima?.data ?? '9') < (b.proxima?.data ?? '9') ? -1 : 1))
  return c.html(t.recorrencias(c.get('sessao'), l, recs.filter(r => !d.ativa(r) && !recs.some(x => x.previous_id === r.id)), await recado(c)))
})
app.get('/recorrencias/nova', async c => c.html(t.recorrencia(c.get('sessao'), n => (n === 'pessoa' ? String(c.get('sessao').user_id) : ''), await listas(c))))
export const SEM_DATAS = 'Esta regra não gera nenhuma data. Confira o início, o fim e quando se repete.'
app.post('/recorrencias', async c => {
  const b = await campos(c), s = c.get('sessao'), r = await d.lerRecorrencia(c.env, b)
  if ('erro' in r && r.erro !== undefined) return c.html(t.recorrencia(s, b, await listas(c), { erro: r.erro }), 422)
  const datas = ocorrencias(r, await d.calendarios(c.env), somarDias(r.start_date, HORIZONTE), 6), salvar = b('acao') === 'salvar'
  if (salvar && datas.length) { await d.criarRecorrencia(c.env, s, r, b('client_id')); return c.redirect('/recorrencias?feito=recorrencia', 303) }
  return c.html(t.recorrencia(s, b, await listas(c), salvar ? { erro: SEM_DATAS } : { datas }), salvar ? 422 : 200)
})
/** Na edição, a categoria atual aparece mesmo se já estiver arquivada. */
const listasRec = async (c: C, r: d.Recorrencia) => { const l = await listas(c); return r.categoria_arquivada ? { ...l, categorias: [...l.categorias, ...(await d.categorias(c.env, true)).filter(k => k.id === r.category_id)] } : l }
const camposDe = (r: d.Recorrencia, periodo: string): d.Bruto => {
  const m: Record<string, string | number | null> = { versao: r.version, tipo: r.kind, valor: numero(r.amount), descricao: r.description, conta: r.card_id ? `k${r.card_id}` : r.account_id, destino: r.to_account_id, [`categoria_${r.kind}`]: r.category_id, pessoa: r.user_id, regra: r.rule, n: r.n, ordem: r.n, semana: r.weekday, mes: r.month, desloca: Math.abs(r.offset_days), sentido: r.offset_days > 0 ? 'depois' : 'antes', unidade: r.offset_unit, nao_util: r.non_business, calendario: r.calendar, fim: r.end_date, periodo }
  return n => String(m[n] ?? '')
}
const paraEditar = async (c: C) => {
  const atual = (await d.recorrencias(c.env)).find(r => r.id === idDe(c) && d.ativa(r))
  return atual && { atual, periodos: (await naoFeitas(c, atual.id, somarDias(hoje(), HORIZONTE))).slice(0, 24) }
}
app.get('/recorrencias/:id{[0-9]+}', async c => {
  const x = await paraEditar(c)
  return x ? c.html(t.recorrencia(c.get('sessao'), camposDe(x.atual, x.periodos[0]?.periodo ?? ''), await listasRec(c, x.atual), x)) : nada(c)
})
app.post('/recorrencias/:id{[0-9]+}', async c => {
  const x = await paraEditar(c), b = await campos(c), s = c.get('sessao')
  if (!x) return nada(c)
  const tela = async (o: object, status: 200 | 409 | 422) => c.html(t.recorrencia(s, b, await listasRec(c, x.atual), { ...x, ...o }), status)
  const r = await d.lerRecorrencia(c.env, b, x.atual)
  if ('erro' in r && r.erro !== undefined) return tela({ erro: r.erro }, 422)
  if (!x.periodos.some(p => p.periodo === b('periodo'))) return tela({ erro: 'Escolha a partir de quando muda.' }, 422)
  const datas = ocorrencias({ ...r, start_date: inicioDoPeriodo(b('periodo')), previous_id: x.atual.id }, await d.calendarios(c.env), somarDias(hoje(), HORIZONTE), 6)
  if (b('acao') !== 'salvar') return tela({ datas }, 200)
  if (!datas.length) return tela({ erro: SEM_DATAS }, 422)
  return await d.mudarRecorrencia(c.env, s, x.atual, +b('versao'), b('periodo'), r) ? c.redirect('/recorrencias?feito=recorrencia', 303) : tela({ erro: 'A recorrência foi alterada enquanto você editava. Abra de novo para ver a versão atual.' }, 409)
})
app.post('/recorrencias/:id{[0-9]+}/encerrar', async c => c.redirect(await d.encerrarRecorrencia(c.env, idDe(c), +(await campos(c))('versao')) ? '/recorrencias?feito=encerrada' : '/recorrencias?feito=mudou', 303))

app.get('/ocorrencias/:id{[0-9]+}/:periodo', async c => {
  const x = await d.acharOcorrencia(c.env, idDe(c), c.req.param('periodo'))
  return x ? c.html(t.ocorrencia(c.get('sessao'), x.rec, x.o, numero(x.rec.amount), x.o.data)) : nada(c, 'Esta ocorrência já foi resolvida.')
})
app.post('/ocorrencias/:id{[0-9]+}/:periodo', async c => {
  const x = await d.acharOcorrencia(c.env, idDe(c), c.req.param('periodo')), b = await campos(c)
  const resolvida = async () => { const l = await d.jaResolvida(c.env, idDe(c), c.req.param('periodo')); return c.redirect(b('volta') ? voltarPara(b, 0, 'ja') : l && l.status !== 'pulado' ? `/lancamentos/${l.id}?feito=ja` : '/resolver?feito=ja', 303) }
  if (!x) return resolvida()
  const acao = (['salvar', 'pular'] as const).find(k => k === b('acao')) ?? 'confirmar'
  const r = await d.resolverOcorrencia(c.env, c.get('sessao'), x.rec, x.o, acao, b('valor') || undefined, b('data') || undefined)
  if (r === 'resolvida') return resolvida()
  if ('erro' in r) return c.html(t.ocorrencia(c.get('sessao'), x.rec, x.o, b('valor') || numero(x.rec.amount), b('data') || x.o.data, r.erro), 422)
  if (acao === 'confirmar') await depois(c, ia.sugerir(c.env, [r.id]))
  return c.redirect(voltarPara(b, r.id, acao === 'confirmar' && b('volta') ? `quitado_${x.rec.kind}` : { confirmar: 'confirmado', pular: 'pulado', salvar: 'previsto' }[acao], `&desfazer=${r.id}`), 303)
})

// ---------- categorias e feriados ----------
app.get('/categorias', async c => c.html(t.categorias(c.get('sessao'), await d.categorias(c.env, true), undefined, await recado(c))))
app.post('/categorias', async c => {
  const r = await d.salvarCategoria(c.env, c.get('sessao'), await campos(c))
  return r ? c.html(t.categorias(c.get('sessao'), await d.categorias(c.env, true), r.erro), 422) : c.redirect('/categorias?feito=categoria', 303)
})
app.post('/categorias/:id{[0-9]+}', async c => {
  const b = await campos(c), todas = await d.categorias(c.env, true), atual = todas.find(x => x.id === idDe(c))
  if (!atual) return nada(c)
  if (b('acao') === 'arquivar' || b('acao') === 'reativar') await d.arquivarCategoria(c.env, atual.id, b('acao') === 'arquivar')
  else { const r = await d.salvarCategoria(c.env, c.get('sessao'), b, atual); if (r) return c.html(t.categorias(c.get('sessao'), todas, r.erro), 422) }
  return c.redirect('/categorias?feito=categoria', 303)
})
const anoDe = (s: string | undefined) => (/^20\d{2}$/.test(s ?? '') ? +s! : +(hoje().slice(5) > '12-01' ? somarMeses(hoje().slice(0, 7), 1) : hoje()).slice(0, 4))
const verFeriados = async (c: C, ano: number, problema?: string) => c.html(t.feriados(c.get('sessao'), ano, feriadosDoAno(ano), (await d.feriados(c.env)).filter(f => f.date.startsWith(`${ano}-`)), (await d.anosCompletos(c.env)).includes(ano), problema, await recado(c)), problema ? 422 : 200)
app.get('/feriados', c => verFeriados(c, anoDe(c.req.query('ano'))))
app.post('/feriados', async c => {
  const b = await campos(c), r = await d.criarFeriado(c.env, c.get('sessao'), b)
  return r ? verFeriados(c, anoDe(b('ano')), r.erro) : c.redirect(`/feriados?ano=${anoDe(b('de').slice(0, 4))}&feito=feriado`, 303)
})
app.post('/feriados/completo', async c => {
  const b = await campos(c), ano = anoDe(b('ano'))
  await d.marcarAno(c.env, c.get('sessao'), ano, b('completo') === '1')
  return c.redirect(`/feriados?ano=${ano}&feito=feriado`, 303)
})
app.post('/feriados/:id{[0-9]+}/excluir', async c => {
  await c.env.DB.prepare('DELETE FROM holidays WHERE id = ?').bind(idDe(c)).run()
  return c.redirect(`/feriados?ano=${anoDe((await campos(c))('ano'))}&feito=feriado`, 303)
})

// ---------- categorias com IA ----------
const verIA = async (c: C, teste?: ia.Teste | { erro: string }, texto?: string) => c.html(t.telaIA(c.get('sessao'), await ia.estado(c.env), teste, texto ? { texto } : await recado(c)))
app.get('/ia', c => verIA(c))
app.post('/ia', async c => { const sim = (await campos(c))('ligar') === '1'; await ia.ligar(c.env, c.get('sessao'), sim); return c.redirect(`/ia?feito=${sim ? 'ialigada' : 'iadesligada'}`, 303) })
app.post('/ia/testar', async c => verIA(c, await ia.testar(c.env)))
app.post('/ia/sugerir', async c => {
  const b = await campos(c), { feitas: n, parou } = await ia.sugerir(c.env)
  if (b('volta') === 'classificar') return c.redirect(`/classificar?${/^k?\d{1,15}$/.test(b('onde')) ? `onde=${b('onde')}&` : ''}feito=${parou ? { falha: 'iafalha', limite: 'ialimite', desligada: 'iadesligada' }[parou] : n ? 'sugeridas' : 'semsugestao'}`, 303)
  const motivo = { falha: ' A IA parou de responder no meio; tente de novo em alguns minutos.', limite: ' O limite de hoje acabou; o resto pode ser pedido amanhã.', desligada: ' A IA está desligada.' }
  return verIA(c, undefined, (n ? `${n === 1 ? '1 lançamento recebeu' : `${n} lançamentos receberam`} categoria. Confira em A resolver.` : parou ? 'Nenhuma sugestão nova.' : 'Nenhuma sugestão nova. O que a IA não reconheceu continua em Revisar categoria.') + (parou ? motivo[parou] : ''))
})
app.post('/sugestoes/confirmar', async c => {
  const pares = [...(await campos(c))('ids').matchAll(/(?:^|,)(\d{1,15})-(\d{1,15})(?=,|$)/g)].slice(0, d.LIMITE_LISTA).map((m): [number, number] => [+m[1], +m[2]])
  const n = await ia.confirmarSugestoes(c.env, c.get('sessao'), pares)
  return c.redirect(`/resolver?feito=${n ? 'sugestoes' : 'sugestaomudou'}`, 303)
})

// ---------- previsão ----------
const listasSim = async (c: C) => { const l = await listas(c); return { ...l, contas: l.contas.filter(a => a.kind !== 'caixinha') } }
const verPrevisao = async (c: C, o: { conta?: string; mes?: string; fica?: boolean; sim?: pr.Simulacao; campos?: d.Bruto; erro?: string } = {}) => {
  const [dados, l] = await Promise.all([pr.carregarPrevisao(c.env), listasSim(c)]), p = pr.prever(dados)
  return c.html(tp.previsao(c.get('sessao'), p, l, { ...o, conta: o.conta ?? '', mes: o.mes ?? '', com: o.sim && pr.prever(dados, o.sim) }), o.erro ? 422 : 200)
}
app.get('/previsao', c => verPrevisao(c, { conta: c.req.query('conta'), mes: c.req.query('mes') }))
app.post('/previsao/simular', async c => {
  const b = await campos(c), r = await pr.lerSimulacao(c.env, b)
  return verPrevisao(c, { campos: b, conta: b('visao'), mes: b('ir') || b('mes'), fica: !!b('ir'), ...('erro' in r ? { erro: r.erro } : { sim: r }) })
})
const verEstimativas = async (c: C, b: d.Bruto = vazio, erro?: string, status: 200 | 409 | 422 = 200) => c.html(tp.estimativas(c.get('sessao'), await pr.estimativas(c.env), await pr.medias(c.env), await listas(c), b, erro, await recado(c)), status)
app.get('/estimativas', c => verEstimativas(c))
app.post('/estimativas', async c => {
  const b = await campos(c), r = await pr.salvarEstimativa(c.env, c.get('sessao'), b)
  return r && r !== 'conflito' ? verEstimativas(c, b, r.erro, 422) : c.redirect('/estimativas?feito=estimativa', 303)
})
app.post('/estimativas/:id{[0-9]+}', async c => {
  const e = (await pr.estimativas(c.env)).find(x => x.id === idDe(c))
  if (!e) return nada(c)
  const r = await pr.salvarEstimativa(c.env, c.get('sessao'), await campos(c), e)
  return r === 'conflito' ? verEstimativas(c, vazio, `Outra pessoa alterou ${e.categoria} enquanto você editava. Confira como está e salve de novo.`, 409) : r ? verEstimativas(c, vazio, r.erro, 422) : c.redirect('/estimativas?feito=estimativa', 303)
})
app.post('/estimativas/:id{[0-9]+}/excluir', async c => { await pr.excluirEstimativa(c.env, idDe(c)); return c.redirect('/estimativas?feito=estimativa', 303) })

export default app
