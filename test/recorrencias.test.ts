import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as d from '../src/dados.ts'
import { hoje } from '../src/domain/dates.ts'
import { categoria, dizer, env, novaConta, pessoa } from './apoio.ts'

type P = Awaited<ReturnType<typeof pessoa>>
const saldo = async (id: number) => (await d.conta(env, id))!.balance
const pend = async (ate = hoje()) => { const p = await d.pendencias(env, ate); return [...p.aConfirmar, ...p.proximos].map(x => [x.data, x.amount]) }
const luz = (p: P, c: number, x: object = {}) => ({ tipo: 'gasto', descricao: 'Conta de luz', valor: '180', conta: String(c), pessoa: String(p.id), regra: 'dia_mes', n: '10', nao_util: 'adiar', calendario: 'bancos', inicio: '2027-01-04', acao: 'salvar', ...x })
async function preparar() {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), bruno = await pessoa('Bruno'), c = await novaConta(ana, 'BB', '1000')
  assert.equal((await ana.post('/recorrencias', luz(ana, c))).para, '/recorrencias?feito=recorrencia')
  const id = (await d.recorrencias(env))[0].id
  return { ana, bruno, c, id, url: (periodo: string) => `/ocorrencias/${id}/${periodo}` }
}

test('RE-08 e RE-09: atrasada não muda o saldo; corrigir vale só para ela', async () => {
  const { ana, c, url } = await preparar()
  await dizer('2027-01-13')
  assert.match((await ana.get('/resolver')).texto, /Conta de luz.*atrasado/s)
  assert.equal(await saldo(c), 100000)
  assert.match((await ana.post(url('2027-01'), { acao: 'confirmar', valor: '192,40', data: '2027-01-12' })).para!, /feito=confirmado/)
  assert.equal(await saldo(c), 80760)
  assert.deepEqual(await pend('2027-02-28'), [['2027-02-10', 18000]])
})
test('RE-10: dois confirmam ao mesmo tempo', async () => {
  const { ana, bruno, c, url } = await preparar()
  await dizer('2027-01-11')
  await Promise.all([ana, bruno].map(p => p.post(url('2027-01'), { acao: 'confirmar' })))
  assert.equal(await saldo(c), 82000)
})
test('RE-11: esta e as próximas', async () => {
  const { ana, c, id, url } = await preparar()
  await dizer('2027-01-11')
  await ana.post(url('2027-01'), { acao: 'confirmar' })
  await ana.post(url('2027-04'), { acao: 'salvar', valor: '250', data: '2027-04-12' }) // já corrigida adiante
  const ver = await ana.post(`/recorrencias/${id}`, luz(ana, c, { versao: '1', valor: '200', periodo: '2027-03', acao: 'ver' }))
  assert.match(ver.texto, /10\/03\/2027, quarta-feira/)
  const r = await ana.post(`/recorrencias/${id}`, luz(ana, c, { versao: '1', valor: '200', periodo: '2027-03' }))
  assert.equal(r.para, '/recorrencias?feito=recorrencia')
  assert.deepEqual(await pend('2027-05-31'), [['2027-02-10', 18000], ['2027-03-10', 20000], ['2027-04-12', 25000], ['2027-05-10', 20000]])
  assert.equal(await saldo(c), 82000)
  assert.equal((await ana.post(`/recorrencias/${id}`, luz(ana, c, { versao: '1', valor: '300', periodo: '2027-02' }))).status, 409)
  assert.equal((await d.recorrencias(env)).length, 2)
})
test('RE-12: feriado novo não recria o que já foi confirmado', async () => {
  const { ana, url } = await preparar()
  await dizer('2027-02-10')
  for (const m of ['2027-01', '2027-02']) await ana.post(url(m), { acao: 'confirmar' })
  await ana.post('/feriados', { ano: '2027', de: '2027-02-10', ate: '2027-02-11', nome: 'Local', calendario: 'ambos' })
  await ana.post('/feriados', { ano: '2027', de: '2027-03-10', nome: 'Local', calendario: 'bancos' })
  assert.deepEqual(await pend('2027-03-31'), [['2027-03-11', 18000]])
})
test('RE-13: pular, e desfazer o que foi pulado ou confirmado', async () => {
  const { ana, c, url } = await preparar()
  await dizer('2027-02-10')
  await ana.post(url('2027-01'), { acao: 'confirmar' })
  const r = await ana.post(url('2027-02'), { acao: 'pular' })
  assert.deepEqual(await pend('2027-03-31'), [['2027-03-10', 18000]])
  assert.equal(await saldo(c), 82000)
  await ana.post(`/lancamentos/${/desfazer=(\d+)/.exec(r.para!)![1]}/excluir`)
  assert.deepEqual(await pend(), [['2027-02-10', 18000]])
  const l = (await d.listar(env, {}))[0]
  await ana.post(`/lancamentos/${l.id}/excluir`)
  assert.equal((await pend()).length, 2)
  await ana.post(url('2027-01'), { acao: 'confirmar' })
  assert.equal((await ana.post(`/lancamentos/${l.id}/recuperar`)).status, 404) // já foi confirmada de novo
  assert.equal(await saldo(c), 82000)
})
test('Confirmar antes da data usa hoje; data futura não confirma', async () => {
  const { ana, c, url } = await preparar()
  assert.equal((await ana.post(url('2027-01'), { acao: 'confirmar', data: '2027-01-11' })).status, 422)
  await ana.post(url('2027-01'), { acao: 'confirmar' })
  assert.equal((await d.listar(env, {}))[0].date, '2027-01-04')
  assert.equal((await ana.get(url('2027-01'))).status, 404)
  assert.equal((await ana.get(url('1999-01'))).status, 404)
  assert.equal(await saldo(c), 82000)
})
test('Salário e transferência recorrente; encerrar e arquivar', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '0'), cx = await novaConta(ana, 'Cofre', '0', 'caixinha')
  const base = { conta: String(c), pessoa: String(ana.id), inicio: '2027-01-04', acao: 'salvar', regra: 'util_fim', n: '1', calendario: 'trabalho' }
  await ana.post('/recorrencias', { ...base, tipo: 'receita', descricao: 'Salário', valor: '6400', categoria_receita: await categoria('Salário') })
  await ana.post('/recorrencias', { ...base, tipo: 'transferencia', descricao: 'Guardar', valor: '300', destino: String(cx) })
  assert.match((await ana.get('/recorrencias')).texto, /no último dia útil/)
  await dizer('2027-01-29')
  for (const r of await d.recorrencias(env)) await ana.post(`/ocorrencias/${r.id}/2027-01`, { acao: 'confirmar' })
  assert.deepEqual([await saldo(c), await saldo(cx)], [610000, 30000])
  await ana.post('/lancamentos', { client_id: crypto.randomUUID(), tipo: 'transferencia', conta: String(cx), destino: String(c), valor: '300', data: '2027-01-29', pessoa: String(ana.id) })
  assert.match((await ana.post(`/contas/${cx}/arquivar`)).texto, /Encerre antes: Guardar/)
  const guardar = (await d.recorrencias(env)).find(r => r.description === 'Guardar')!
  await ana.post(`/recorrencias/${guardar.id}/encerrar`, { versao: '1' })
  assert.equal((await ana.post(`/contas/${cx}/arquivar`)).para, '/contas?feito=arquivada')
  assert.deepEqual(await pend('2027-02-28'), [['2027-02-26', 640000]])
})
test('Lembrete do calendário do trabalho em dezembro', async () => {
  const { ana, c } = await preparar()
  await dizer('2027-12-01')
  assert.equal(await d.faltaCalendario(env), undefined)
  await ana.post('/recorrencias', luz(ana, c, { descricao: 'Salário', tipo: 'receita', calendario: 'trabalho', inicio: '2027-12-01' }))
  assert.equal(await d.faltaCalendario(env), 2028)
  assert.match((await ana.get('/resolver')).texto, /Calendário de 2028/)
  await ana.post('/feriados', { ano: '2028', de: '2028-01-03', ate: '2028-01-06', nome: 'Recesso', calendario: 'trabalho' })
  assert.equal(await d.faltaCalendario(env), 2028) // um recesso cadastrado não é a lista completa
  await ana.post('/feriados/completo', { ano: '2028', completo: '1' })
  assert.equal(await d.faltaCalendario(env), undefined)
})
test('Todas as telas abrem, vazias e com dados', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), urls = ['/', '/resolver', '/gastos', '/gastos?mes=2026-12', '/menu', '/novo', '/novo?tipo=transferencia', '/lancamentos', '/lancamentos?q=100%25&mes=', '/lancamentos?categoria=sem', '/contas', '/contas/nova', '/recorrencias', '/recorrencias/nova', '/categorias', '/feriados', '/previsao', '/previsao?dias=90&conta=1', '/estimativas', '/feriados?ano=2028', '/excluidos', '/seguranca']
  for (const u of urls) assert.equal((await ana.get(u)).status, 200, u)
  const c = await novaConta(ana, '<i>BB</i>', '-50')
  await ana.post('/recorrencias', luz(ana, c, { descricao: '<b>Luz</b>' }))
  const r = (await d.recorrencias(env))[0].id
  for (const u of [...urls, `/contas/${c}`, `/contas/${c}/conferir`, `/recorrencias/${r}`, `/ocorrencias/${r}/2027-01`]) {
    const x = await ana.get(u)
    assert.equal(x.status, 200, u)
    assert.doesNotMatch(x.texto, /<i>BB|<b>Luz|undefined|NaN|\[object/, u)
  }
  assert.equal((await ana.get('/lancamentos/999')).status, 404)
})

const auxilio = (p: P, c: number, x: object = {}) => luz(p, c, { descricao: 'Auxílio', tipo: 'receita', valor: '600', regra: 'util_fim', n: '1', desloca: '3', sentido: 'antes', unidade: 'uteis', nao_util: 'manter', calendario: 'trabalho', ...x })
test('Encerrar mantém o que já venceu, corta o que viria e respeita a versão', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '0')
  await ana.post('/recorrencias', auxilio(ana, c))
  await ana.post('/recorrencias', luz(ana, c)) // 10/01 é domingo: vence em 11/01
  const [aux, l] = await d.recorrencias(env)
  await dizer('2027-01-10')
  assert.equal((await ana.post(`/recorrencias/${l.id}/encerrar`, { versao: '9' })).para, '/recorrencias?feito=mudou')
  await ana.post(`/recorrencias/${l.id}/encerrar`, { versao: '1' })
  assert.deepEqual(await pend('2027-01-25'), [])
  await dizer('2027-01-27')
  await ana.post(`/recorrencias/${aux.id}/encerrar`, { versao: '1' })
  assert.deepEqual(await pend('2027-12-31'), [['2027-01-26', 60000]])
  assert.match((await ana.post(`/contas/${c}/arquivar`)).texto, /esperando confirmação/)
})
test('Trocar entre mensal, semanal e anual pede outra recorrência', async () => {
  const { ana, c, id } = await preparar()
  const r = await ana.post(`/recorrencias/${id}`, luz(ana, c, { versao: '1', regra: 'semanal', semana: '1', periodo: '2027-02' }))
  assert.equal(r.status, 422)
  assert.match(r.texto, /encerre esta recorrência/)
  assert.equal((await d.recorrencias(env)).length, 1)
})
test('Toque repetido não cria duas contas nem duas recorrências', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), client_id = crypto.randomUUID(), x = { client_id, nome: 'BB', saldo: '1000', tipo_conta: 'corrente', livre: '1' }
  await Promise.all([ana.post('/contas', x), ana.post('/contas', x)])
  const cs = await d.contas(env)
  assert.equal(cs.length, 1)
  await Promise.all([0, 1].map(() => ana.post('/recorrencias', luz(ana, cs[0].id, { client_id }))))
  assert.equal((await d.recorrencias(env)).length, 1)
})
test('Pular ou confirmar um previsto corrigido pode ser desfeito', async () => {
  const { ana, url } = await preparar()
  await ana.post(url('2027-01'), { acao: 'salvar', valor: '250', data: '2027-01-12' })
  await dizer('2027-01-12')
  const { id } = (await d.listar(env, {}))[0]
  for (const x of ['pular', 'confirmar']) {
    const r = await ana.post(`/lancamentos/${id}/${x}`)
    assert.deepEqual(await pend(), [])
    assert.match((await ana.get(r.para!)).texto, new RegExp(`/lancamentos/${id}/reabrir`))
    await ana.post(`/lancamentos/${id}/reabrir`)
    assert.deepEqual(await pend(), [['2027-01-12', 25000]])
  }
})
test('Quem resolve por último é avisado', async () => {
  const { ana, bruno, url, c } = await preparar()
  await dizer('2027-01-11')
  await ana.post(url('2027-01'), { acao: 'confirmar' })
  const r = await bruno.post(url('2027-01'), { acao: 'confirmar', valor: '192,40', data: '2027-01-11' })
  assert.match((await bruno.get(r.para!)).texto, /já tinha resolvido.*180,00/s)
  assert.equal(await saldo(c), 82000)
})
test('Categoria arquivada não entra pela recorrência, e editar não a apaga em silêncio', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'BB', '1000'), lazer = await categoria('Lazer')
  await ana.post('/recorrencias', luz(ana, c, { categoria_gasto: lazer }))
  await ana.post(`/categorias/${lazer}`, { acao: 'arquivar' })
  const { id } = (await d.recorrencias(env))[0]
  assert.match((await ana.get(`/recorrencias/${id}`)).texto, /selected>Lazer \(arquivada\)/)
  await ana.post(`/ocorrencias/${id}/2027-01`, { acao: 'confirmar' })
  assert.equal((await d.listar(env, {}))[0].category_id, null)
})
test('Salvar aparece sem passar por "Ver as próximas datas"; regra sem data não é salva', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'Nubank', '1000'), SALVAR = /value="salvar">Salvar</, total = async () => (await env.DB.prepare('SELECT count(*) n FROM recurrences').first<{ n: number }>())!.n
  assert.match((await ana.get('/recorrencias/nova')).texto, SALVAR)
  const sem = await ana.post('/recorrencias', luz(ana, c, { inicio: '2027-01-15', fim: '2027-01-20', acao: 'salvar' }))
  assert.equal(sem.status, 422); assert.match(sem.texto, /não gera nenhuma data/); assert.match(sem.texto, SALVAR); assert.equal(await total(), 0)
  assert.equal((await ana.post('/recorrencias', luz(ana, c, { acao: 'salvar' }))).status, 303); assert.equal(await total(), 1)
  const { id } = (await env.DB.prepare('SELECT id FROM recurrences').first<{ id: number }>())!
  assert.match((await ana.get(`/recorrencias/${id}`)).texto, SALVAR)
})
test('LA-08: a recorrência aparece em Lançamentos no mês em que cai, até ser confirmada ou pulada', async () => {
  await dizer('2027-01-04')
  const ana = await pessoa('Ana'), c = await novaConta(ana, 'Nubank', '1000'), outra = await novaConta(ana, 'Bradesco', '0'), cat = await categoria('Contas da casa')
  await ana.post('/recorrencias', luz(ana, c, { categoria_gasto: cat }))
  const { id } = (await env.DB.prepare('SELECT id FROM recurrences').first<{ id: number }>())!, vezes = async (q: string) => (await ana.get(`/lancamentos?${q}`)).texto.split('>Conta de luz').length - 1
  const jan = (await ana.get('/lancamentos')).texto
  assert.match(jan, new RegExp(`href="/ocorrencias/${id}/2027-01"`)); assert.match(jan, /recorrência/); assert.match(jan, /A pagar/)
  assert.deepEqual([await vezes('mes=2027-02'), await vezes('mes=2027-12'), await vezes('mes=2028-01'), await vezes('mes=2026-12')], [1, 1, 0, 0])
  assert.deepEqual([await vezes(`mes=2027-02&conta=${c}`), await vezes(`mes=2027-02&conta=${outra}`), await vezes(`mes=2027-02&categoria=${cat}`), await vezes('mes=2027-02&categoria=sem'), await vezes('mes=2027-02&q=LUZ'), await vezes('mes=2027-02&q=agua'), await vezes(`mes=2027-02&pessoa=${ana.id}`), await vezes('mes=2027-02&pessoa=99')], [1, 0, 1, 0, 1, 0, 1, 0])
  assert.equal(await saldo(c), 100000)
  await ana.post(`/ocorrencias/${id}/2027-01`, { acao: 'confirmar' }); await ana.post(`/ocorrencias/${id}/2027-02`, { acao: 'pular' })
  assert.deepEqual([await vezes('mes=2027-01'), await vezes('mes=2027-02'), await vezes('mes=2027-03')], [1, 0, 1])
  assert.doesNotMatch((await ana.get('/lancamentos?mes=2027-01')).texto, /\/ocorrencias\//)
})
