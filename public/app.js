// ---------- fila de lançamentos ----------
// O item é gravado no aparelho antes de ser enviado e só sai daqui quando o servidor confirma.
const dono = document.body.dataset.usuario
const abrir = () => new Promise((ok, falha) => {
  const p = indexedDB.open('financas', 1)
  p.onupgradeneeded = () => p.result.createObjectStore('fila', { keyPath: 'client_id' })
  p.onsuccess = () => ok(p.result)
  p.onerror = () => falha(p.error)
})
const fila = async (modo, usar) => {
  const db = await abrir()
  try {
    return await new Promise((ok, falha) => {
      const t = db.transaction('fila', modo), r = usar(t.objectStore('fila'))
      t.oncomplete = () => ok(r.result)
      t.onerror = t.onabort = () => falha(t.error)
    })
  } finally { db.close() }
}
const guardar = item => fila('readwrite', f => f.put(item))
const apagar = id => fila('readwrite', f => f.delete(id))
const meus = async () => (await fila('readonly', f => f.getAll())).filter(x => x.dono === dono)

/** Devolve os itens aceitos; em caso de falha, eles continuam guardados. */
async function enviar(so) {
  const itens = (await meus()).filter(x => (so ? x.client_id === so : !x.erro)).slice(0, 20)
  if (!itens.length) return { aceitos: [] }
  let r
  try {
    r = await fetch('/api/lancamentos', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ itens }), signal: AbortSignal.timeout(12000) })
  } catch { return { aceitos: [], motivo: 'conexao' } }
  if (r.type === 'opaqueredirect') return { aceitos: [], motivo: 'sessao' }
  if (!r.ok) return { aceitos: [], motivo: 'servidor' }
  // Se a resposta se perder no caminho, o item fica na fila; reenviar não duplica.
  let resultados
  try { ({ resultados } = await r.json()) } catch { return { aceitos: [], motivo: 'conexao' } }
  const aceitos = []
  for (const x of resultados) {
    if (x.id) { await apagar(x.client_id); aceitos.push(x) }
    else await guardar({ ...itens.find(i => i.client_id === x.client_id), erro: x.erro })
  }
  return { aceitos }
}
const elemento = (tag, props = {}, ...filhos) => { const e = Object.assign(document.createElement(tag), props); e.append(...filhos); return e }
async function mostrarPendentes() {
  const alvo = document.getElementById('pendentes')
  if (!alvo) return
  const itens = await meus()
  if (!itens.length) return alvo.replaceChildren()
  const lista = itens.map(x => elemento('li', {},
    elemento('span', { className: 'cresce' }, `${x.descricao || 'Sem descrição'}: R$ ${x.valor.replace(/R\$\s*/, '')}`, elemento('small', {}, x.erro ?? 'Aguardando envio')),
    ...(x.erro ? [elemento('button', { type: 'button', className: 'texto', textContent: 'Corrigir', onclick: () => { location.href = `/novo?pendente=${x.client_id}` } })] : []),
    elemento('button', { type: 'button', className: 'texto', textContent: 'Apagar', onclick: async () => { if (confirm('Apagar este lançamento? Ele ainda não foi enviado.')) { await apagar(x.client_id); mostrarPendentes() } } })))
  alvo.replaceChildren(elemento('section', { className: 'cartao' }, elemento('h2', { textContent: itens.length === 1 ? '1 lançamento por enviar' : `${itens.length} lançamentos por enviar` }), elemento('ul', {}, ...lista)))
}
async function sincronizar() {
  const { aceitos } = await enviar()
  await mostrarPendentes()
  return aceitos
}

const hojeAqui = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Manaus' }).format(new Date())
const lancar = document.getElementById('lancar')
if (lancar) {
  const estado = document.getElementById('estado'), botao = lancar.querySelector('.botao'), campo = n => lancar.elements[n]
  const avisar = texto => { estado.textContent = texto; estado.hidden = false }
  // Só a página recém-aberta acompanha o dia; num formulário devolvido com erro, a data é escolha da pessoa.
  // O mesmo vale para a data que já veio agendada por um alerta.
  let dataTocada = location.pathname !== '/novo' || campo('data').value !== hojeAqui()
  campo('data').oninput = () => { dataTocada = true }
  const pendente = new URLSearchParams(location.search).get('pendente')
  if (pendente) meus().then(l => {
    const x = l.find(i => i.client_id === pendente)
    if (!x) return
    for (const [k, v] of Object.entries(x)) if (campo(k) && campo(k).type !== 'checkbox') campo(k).value = v
    for (const c of lancar.querySelectorAll('[type=checkbox]')) c.checked = x[c.name] === c.value
    dataTocada = true
    if (x.erro) avisar(x.erro)
  }).catch(() => {})
  lancar.onsubmit = async e => {
    e.preventDefault()
    botao.disabled = true
    // Página aberta desde ontem: a data padrão acompanha o dia.
    if (!dataTocada) campo('data').value = hojeAqui()
    const item = { ...Object.fromEntries(new FormData(lancar)), dono }
    try { await guardar(item) } catch { return lancar.submit() } // sem armazenamento no navegador: envia direto
    avisar('Guardado no aparelho. Enviando…')
    const { aceitos: [aceito], motivo } = await enviar(item.client_id).catch(() => ({ aceitos: [], motivo: 'conexao' }))
    if (aceito) return void (location.href = `/?salvo=${aceito.id}`)
    botao.disabled = false
    const recusado = (await meus()).find(x => x.client_id === item.client_id)?.erro
    if (recusado) { avisar(recusado); return mostrarPendentes() }
    // Guardado: o formulário fica pronto para o próximo.
    campo('client_id').value = crypto.randomUUID()
    campo('valor').value = campo('descricao').value = ''
    campo('parcelas').value = '1'
    campo('data').value = hojeAqui()
    dataTocada = false
    lancar.dispatchEvent(new Event('input'))
    campo('estorno').checked = campo('falta').checked = false
    campo('valor').focus()
    avisar(motivo === 'sessao' ? 'Guardado no aparelho. Entre de novo para enviar.' : 'Guardado no aparelho. Será enviado quando a conexão voltar.')
    mostrarPendentes()
  }
}
const sair = document.getElementById('sair')
if (sair) sair.onsubmit = async e => {
  e.preventDefault()
  try {
    const itens = await meus()
    if (itens.length && !confirm(`Há ${itens.length} lançamento(s) por enviar. Se sair agora, serão apagados. Sair mesmo assim?`)) return
    for (const x of itens) await apagar(x.client_id)
  } catch { /* sem armazenamento, não há pendentes */ }
  sair.submit()
}
if (dono) {
  // Na tela inicial, reabre com o saldo novo e os avisos. Nas outras, só avisa, para não interromper quem digita.
  const tentar = () => sincronizar().then(a => {
    if (!a.length) return
    const destino = `/?salvo=${a.map(x => x.id).join(',')}`
    if (location.pathname === '/') return void (location.href = destino)
    const repetido = a.some(x => x.parecido), texto = repetido ? 'Enviado, mas pode haver um lançamento repetido.' : a.length === 1 ? '1 lançamento enviado.' : `${a.length} lançamentos enviados.`
    document.getElementById('pendentes')?.append(elemento('p', { className: `aviso ${repetido ? 'erro' : 'certo'}` }, `${texto} `, elemento('a', { href: destino, textContent: 'Ver' })))
  }).catch(() => {})
  tentar()
  addEventListener('online', tentar)
}
// Conferir fatura: mostra a diferença enquanto a pessoa marca. Quem decide é o servidor, ao salvar.
const conferir = document.getElementById('conferir')
if (conferir) conferir.addEventListener('input', () => {
  const t = conferir.elements.total.value.replace(/[^\d,]/g, '').replace(',', '.'), saida = document.getElementById('diferenca')
  if (!t) return void (saida.textContent = 'Informe o total')
  const falta = conferir.querySelectorAll('[name=item]:not(:checked)').length
  // Na conta, o que ficar sem marca pode ser só algo que ainda não apareceu.
  if (!('livre' in conferir.dataset)) conferir.querySelector('[value=concluir]').textContent = falta ? `Concluir (${falta === 1 ? 'falta 1 decisão' : `faltam ${falta} decisões`})` : 'Concluir conferência'
  let c = Math.round(+t * 100) * (conferir.elements.negativo.checked ? -1 : 1) - +conferir.dataset.anterior
  for (const x of conferir.querySelectorAll('[data-valor]:checked')) c -= +x.dataset.valor
  saida.textContent = `${c < 0 ? '−\u00a0' : ''}R$\u00a0${(Math.abs(c) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
})
// Conferir com o banco: o total acompanha as respostas. Quem decide é o servidor, ao salvar.
const fechamento = document.getElementById('fechamento')
if (fechamento) {
  const { banco, app, centavos, sobram } = fechamento.dataset, reais = c => `${c < 0 ? '−\u00a0' : ''}R$\u00a0${(Math.abs(c) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
  const somar = () => {
    const todas = [...document.querySelectorAll('[data-efeito]')], respondidas = todas.filter(x => x.checked && x.value), faltam = new Set(todas.map(x => x.name)).size - respondidas.length + +sobram, aviso = fechamento.querySelector('[data-faltam]')
    aviso.hidden = !faltam
    aviso.textContent = `${faltam === 1 ? 'Falta 1 resposta' : `Faltam ${faltam} respostas`}. O que ficar sem resposta continua aqui.`
    document.querySelector('#salvar .botao').textContent = faltam ? 'Salvar respostas' : 'Salvar e concluir'
    if (banco === undefined) return
    const total = respondidas.reduce((t, x) => t + +x.dataset.efeito, +app)
    fechamento.querySelector('[data-total]').textContent = reais(total)
    fechamento.querySelector('[data-diferenca]').textContent = +banco - total === +centavos ? 'Confere' : reais(+banco - total)
  }
  // Resolver uma linha à parte recarrega a tela: as respostas ainda não salvas continuam como a pessoa deixou.
  const chave = `respostas${document.getElementById('salvar').getAttribute('action')}`, campos = [...document.querySelectorAll('[form=salvar]')]
  let dadas = {}
  try { dadas = JSON.parse(sessionStorage.getItem(chave) ?? '{}') } catch { /* sem armazenamento: valem as sugestões */ }
  for (const c of campos) if (c.name in dadas) { if (c.type === 'radio') { if (c.value === dadas[c.name]) c.checked = true } else if (c.type === 'checkbox') c.checked = dadas[c.name]; else c.value = dadas[c.name] }
  addEventListener('change', e => {
    const c = e.target
    if (c.getAttribute?.('form') === 'salvar') { dadas[c.name] = c.type === 'checkbox' ? c.checked : c.value; try { sessionStorage.setItem(chave, JSON.stringify(dadas)) } catch { /* idem */ } }
    somar()
  })
  addEventListener('pageshow', somar)
}
// O filtro escolhido pode estar fora da tela, à direita.
document.querySelector('.filtros [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' })
// Data futura: o lançamento é um agendamento.
if (lancar) {
  const botao = lancar.querySelector('.botao'), rotular = () => { botao.textContent = lancar.elements.data.value > hojeAqui() ? 'Agendar' : 'Salvar' }
  lancar.addEventListener('input', rotular)
  rotular()
}
// Previsão: o servidor manda cada dia pronto; aqui só se escolhe qual mostrar.
const previsao = document.getElementById('previsao')
if (previsao) {
  const dias = JSON.parse(previsao.dataset.dias), g = id => document.getElementById(id), controle = g('p-dia'), grafico = previsao.querySelector('svg')
  const mostrar = i => {
    const [data, saldo, eventos, x, y, falta] = dias[i]
    g('p-data').textContent = data
    g('p-saldo').textContent = saldo
    g('p-saldo').classList.toggle('falta', !!falta)
    g('p-eventos').textContent = eventos.join(' · ') || 'Nada previsto neste dia'
    g('p-marca').setAttribute('cx', x)
    g('p-marca').setAttribute('cy', y)
    g('p-cursor').setAttribute('d', `M${x} 6V148`)
    controle.value = i
    controle.setAttribute('aria-valuetext', `${data}: ${saldo}`)
  }
  controle.hidden = previsao.querySelector('label').hidden = dias.length < 2
  controle.oninput = () => mostrar(+controle.value)
  const tocar = e => { const r = grafico.getBoundingClientRect(), alvo = ((e.clientX - r.left) / r.width) * 340; mostrar(dias.reduce((m, d, i) => (Math.abs(d[3] - alvo) < Math.abs(dias[m][3] - alvo) ? i : m), 0)) }
  grafico.addEventListener('pointerdown', tocar)
  grafico.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || e.buttons) tocar(e) })
}
// Classificar: marcar a loja marca as compras dela, e tirar uma compra desmarca a loja. O servidor soma o que vier marcado.
const contar = document.getElementById('marcadas')
for (const l of document.querySelectorAll('.loja')) if (l.querySelector('.todas input').checked) for (const u of l.querySelectorAll('.uma input')) u.checked = true
// Dois toques seguidos: vale o primeiro, para o Desfazer não se perder.
addEventListener('submit', e => { if (!e.target.matches('#classificar, .sugeridas, .uma-vez')) return; if (e.target.dataset.foi) e.preventDefault(); else e.target.dataset.foi = '1' })
addEventListener('pageshow', () => { for (const f of document.querySelectorAll('#classificar, .sugeridas, .uma-vez')) delete f.dataset.foi })
addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.type === 'checkbox' && e.target.closest('#classificar, .sugeridas')) e.preventDefault() })
addEventListener('change', e => {
  const x = e.target, loja = x.closest?.('.loja')
  if (!['item', 'loja'].includes(x.name) || !x.closest('#classificar, .sugeridas')) return
  if (loja) {
    const todas = loja.querySelector('.todas input'), umas = [...loja.querySelectorAll('.uma input')]
    if (x === todas) for (const u of umas) u.checked = x.checked
    else { const n = umas.filter(u => u.checked).length; todas.checked = n === umas.length; todas.indeterminate = n > 0 && n < umas.length }
  }
  const n = new Set([...document.querySelectorAll('#classificar [type=checkbox]:checked')].flatMap(i => i.value.split(','))).size
  if (contar) contar.textContent = n === 1 ? '1 marcado. Qual categoria?' : `${n} marcados. Qual categoria?`
})
// Mostra na hora que o toque foi recebido, enquanto o servidor responde.
const raiz = document.documentElement
addEventListener('click', e => {
  const a = e.target.closest?.('a[href^="/"]')
  if (a && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && e.button === 0) raiz.classList.add('indo')
})
addEventListener('submit', e => setTimeout(() => { if (!e.defaultPrevented) raiz.classList.add('indo') }))
addEventListener('pageshow', () => raiz.classList.remove('indo'))
// Depois de resolver um item, a mesma tela volta na mesma altura: o próximo fica no lugar do que saiu.
const abertos = () => [...document.querySelectorAll('section > details')].map(d => [`${d.parentElement.querySelector('h2')?.textContent.replace(/\d+/g, '')}|${d.querySelector('summary').textContent}`, d])
addEventListener('submit', e => {
  if (e.defaultPrevented) return
  try { sessionStorage.setItem('altura', JSON.stringify({ onde: location.pathname, y: scrollY, abertos: abertos().filter(([, d]) => d.open).map(([k]) => k), quando: Date.now() })) } catch { /* sem armazenamento: volta ao topo */ }
})
try {
  const a = JSON.parse(sessionStorage.getItem('altura') ?? 'null')
  sessionStorage.removeItem('altura')
  // Um erro abre em outro endereço e fica no topo, onde está a explicação.
  if (a && a.onde === location.pathname && a.y > 0 && Date.now() - a.quando < 30000) {
    for (const [k, d] of abertos()) if (a.abertos.includes(k)) d.open = true
    document.querySelector('.recado')?.classList.add('preso')
    scrollTo({ top: a.y, behavior: 'instant' })
  }
} catch { /* idem */ }
