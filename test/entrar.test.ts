import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as a from '../src/auth.ts'
import { SENHA, MIN, DIA, env, passar, aparelho, criar, segredoDa, codigo, iniciar, ativar, dentro } from './apoio.ts'

test('AT-01: link vale 24 horas', async () => {
  const u = await criar()
  passar(DIA - MIN)
  assert.equal((await aparelho().get(u.link)).status, 200)
  passar(2 * MIN)
  assert.equal((await aparelho().get(u.link)).status, 410)
  assert.equal((await aparelho().post(u.link, { senha: SENHA })).status, 410)
})
test('AT-02: abrir o link não o gasta', async () => {
  const u = await criar()
  for (let i = 0; i < 3; i++) assert.equal((await aparelho().get(u.link)).status, 200)
})
test('AT-03: link recusado depois da ativação', async () => {
  const u = await ativar()
  assert.equal((await aparelho().get(u.link)).status, 410)
  assert.equal((await aparelho().post(`${u.link}/codigo`, { codigo: codigo(u.segredo) })).status, 410)
  assert.ok(await dentro(u.ap))
})
test('AT-04: sem confirmar o código, não entra', async () => {
  const u = await criar()
  await aparelho().post(u.link, { senha: SENHA })
  assert.equal((await aparelho().post('/entrar', { login: 'ana', senha: SENHA })).status, 401)
})

test('LG-01: tamanho mínimo da senha', async () => {
  const u = await criar()
  assert.equal((await aparelho().post(u.link, { senha: 'abcdefghijk' })).status, 422)
  assert.equal((await aparelho().post(u.link, { senha: 'abcdefghijkl' })).status, 303)
})
test('LG-02: senha não pode conter o login', async () => {
  const u = await criar()
  assert.match((await aparelho().post(u.link, { senha: 'ana-e-as-chaves' })).texto, /não pode conter/)
})
test('LG-03: mesma resposta para login inexistente e senha errada', async () => {
  await ativar()
  const [x, y] = [await aparelho('2.2.2.2').post('/entrar', { login: 'ana', senha: 'x' }), await aparelho('2.2.2.2').post('/entrar', { login: 'eva', senha: 'x' })]
  assert.equal(x.status, 401)
  assert.equal(y.status, 401)
  assert.equal(x.texto.replace('value="ana"', ''), y.texto.replace('value="eva"', ''))
})
test('LG-04: só com a senha, volta para o código', async () => {
  await ativar()
  const ap = aparelho()
  await ap.post('/entrar', { login: 'ana', senha: SENHA })
  for (const u of ['/', '/seguranca', '/lancamentos']) assert.equal((await ap.get(u)).para, '/codigo')
})
test('LG-05: tela do código vale 5 minutos', async () => {
  const u = await ativar(), ap = aparelho()
  await ap.post('/entrar', { login: 'ana', senha: SENHA })
  passar(6 * MIN)
  assert.equal((await ap.get('/codigo')).para, '/entrar')
  assert.equal((await ap.post('/codigo', { codigo: codigo(u.segredo) })).para, '/entrar')
})

test('TO-01: vetores da RFC 6238', () => {
  const s = Buffer.from('12345678901234567890')
  assert.equal(a.codigoTotp(s, Math.floor(59 / 30)), '287082')
  assert.equal(a.codigoTotp(s, Math.floor(1111111109 / 30)), '081804')
})
test('TO-02: aceita um período de diferença, não dois', () => {
  const s = a.novoSegredo()
  assert.ok(a.passoTotp(s, codigo(s, -1)))
  assert.ok(a.passoTotp(s, codigo(s, 1)))
  assert.equal(a.passoTotp(s, codigo(s, -2)), undefined)
})
test('TO-03: código vale uma vez, mesmo em paralelo', async () => {
  const u = await ativar(), x = aparelho(), y = aparelho()
  for (const ap of [x, y]) await ap.post('/entrar', { login: 'ana', senha: SENHA })
  const c = codigo(u.segredo)
  const r = await Promise.all([x, y].map(ap => ap.post('/codigo', { codigo: c })))
  assert.deepEqual(r.map(z => z.status).sort(), [303, 401])
})
test('TO-04: código de recuperação vale uma vez', async () => {
  const u = await ativar(), x = aparelho(), y = aparelho()
  await x.post('/entrar', { login: 'ana', senha: SENHA })
  assert.equal((await x.post('/codigo', { recuperacao: u.codigos[0].toLowerCase() })).para, '/')
  await y.post('/entrar', { login: 'ana', senha: SENHA })
  assert.equal((await y.post('/codigo', { recuperacao: u.codigos[0] })).status, 401)
  assert.match((await x.get('/seguranca')).texto, /Restam 9 códigos/)
})
test('AT-05: recarregar o passo 2 mantém a chave; outro navegador não a vê', async () => {
  const u = await criar(), ap = aparelho(), segredo = await iniciar(ap, u.link)
  assert.deepEqual(segredoDa((await ap.get(`${u.link}/codigo`)).texto), segredo)
  assert.equal((await aparelho().get(`${u.link}/codigo`)).para, u.link)
  assert.equal((await aparelho().post(`${u.link}/codigo`, { codigo: codigo(segredo) })).para, u.link)
})
test('AT-06: falha do banco no fim da ativação não gasta o link', async () => {
  const u = await criar(), ap = aparelho(), segredo = await iniciar(ap, u.link)
  await env.DB.prepare("CREATE TRIGGER falha BEFORE UPDATE OF used_at ON activations BEGIN SELECT RAISE(ABORT, 'x'); END").run()
  assert.equal((await ap.post(`${u.link}/codigo`, { codigo: codigo(segredo) })).status, 500)
  await env.DB.prepare('DROP TRIGGER falha').run()
  passar(30)
  assert.match((await ap.post(`${u.link}/codigo`, { codigo: codigo(segredo) })).texto, /Guarde os códigos/)
})
