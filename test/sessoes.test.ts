import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as a from '../src/auth.ts'
import { SENHA, MIN, DIA, env, passar, aparelho, segredoDa, codigo, errado, ativar, entrar, dentro } from './apoio.ts'

test('SE-01: 30 dias sem uso', async () => {
  const u = await ativar()
  passar(29 * DIA)
  assert.ok(await dentro(u.ap))
  passar(31 * DIA)
  assert.equal((await u.ap.get('/')).para, '/entrar')
})
test('SE-02: 90 dias no total, mesmo com uso diário', async () => {
  const u = await ativar()
  for (let d = 1; d < 90; d++) { passar(DIA); assert.ok(await dentro(u.ap), `dia ${d}`) }
  passar(2 * DIA)
  assert.equal((await u.ap.get('/')).para, '/entrar')
})
test('SE-03: trocar a senha desconecta só os outros', async () => {
  const u = await ativar(), pc = await entrar(aparelho('1.1.1.1', 'Windows'), u.segredo)
  const nova = 'jabuticaba madura'
  assert.equal((await u.ap.post('/seguranca/senha', { senha: nova })).para, '/seguranca?feito=senha')
  assert.ok(await dentro(u.ap))
  assert.ok(!await dentro(pc))
  assert.equal((await pc.post('/entrar', { login: 'ana', senha: SENHA })).status, 401)
  assert.equal((await pc.post('/entrar', { login: 'ana', senha: nova })).para, '/codigo')
})
test('Trocar autenticador: o novo passa a valer, o antigo não', async () => {
  const u = await ativar(), pc = await entrar(aparelho(), u.segredo)
  const t = (await u.ap.get('/seguranca/autenticador')).texto, novo = segredoDa(t)
  assert.deepEqual(segredoDa((await u.ap.get('/seguranca/autenticador')).texto), novo) // recarregar não troca a chave
  assert.equal((await u.ap.post('/seguranca/autenticador', { codigo: errado(novo) })).status, 422)
  assert.equal((await u.ap.post('/seguranca/autenticador', { codigo: codigo(novo) })).para, '/seguranca?feito=autenticador')
  assert.ok(!await dentro(pc))
  passar(MIN)
  await pc.post('/entrar', { login: 'ana', senha: SENHA })
  assert.equal((await pc.post('/codigo', { codigo: codigo(u.segredo) })).status, 401)
  assert.equal((await pc.post('/codigo', { codigo: codigo(novo) })).para, '/')
})
test('SE-04: cada um vê e encerra só as próprias sessões', async () => {
  const ana = await ativar(), bruno = await ativar('bruno', 'Bruno', aparelho('1.1.1.1', 'Android'))
  const t = (await ana.ap.get('/seguranca')).texto
  assert.match(t, /iPhone/)
  assert.doesNotMatch(t, /Android/)
  const { h } = (await env.DB.prepare('SELECT token_hash h FROM sessions WHERE user_id = ?').bind(bruno.id).first<{ h: string }>())!
  await ana.ap.post('/seguranca/encerrar', { sessao: h })
  assert.ok(await dentro(bruno.ap))
  const outro = await entrar(aparelho(), ana.segredo)
  const alvo = /name="sessao" value="(\w+)"/.exec((await ana.ap.get('/seguranca')).texto)![1]
  await ana.ap.post('/seguranca/encerrar', { sessao: alvo })
  assert.ok(!await dentro(outro))
})
test('SE-05: ação sensível pede a senha depois de 5 minutos', async () => {
  const { ap } = await ativar()
  passar(6 * MIN)
  for (const u of ['/seguranca/encerrar', '/seguranca/codigos', '/seguranca/senha', '/seguranca/autenticador'])
    assert.match((await ap.post(u, { senha: 'outra senha qualquer' })).para!, /^\/seguranca\/confirmar/)
  assert.equal((await ap.post('/seguranca/confirmar', { senha: 'errada', destino: '/seguranca/senha' })).status, 401)
  assert.equal((await ap.post('/seguranca/confirmar', { senha: SENHA, destino: '/seguranca/senha' })).para, '/seguranca/senha')
  assert.equal((await ap.get('/seguranca/senha')).status, 200)
  assert.equal((await ap.post('/seguranca/confirmar', { senha: SENHA, destino: 'https://mau.test' })).para, '/seguranca?feito=confirmada')
})
test('SE-06: entrada em andamento não sobrevive à troca de senha', async () => {
  const u = await ativar(), hash = (await env.DB.prepare('SELECT password_hash h FROM users').first<{ h: string }>())!.h
  const parcial = await a.abrirSessao(env, u.id, 'partial', 'x', 0, { sql: 'EXISTS (SELECT 1 FROM users WHERE password_hash = ?)', valor: hash })
  assert.ok(parcial)
  await u.ap.post('/seguranca/senha', { senha: 'jabuticaba madura' })
  const h = a.hashToken(parcial)
  assert.equal(await a.abrirSessao(env, u.id, 'full', 'x', 0, a.sessaoViva(h), h), undefined)
  assert.equal(await a.abrirSessao(env, u.id, 'partial', 'x', 0, { sql: 'EXISTS (SELECT 1 FROM users WHERE password_hash = ?)', valor: hash }), undefined)
})
