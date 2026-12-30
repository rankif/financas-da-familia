import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as a from '../src/auth.ts'
import { SENHA, MIN, env, passar, aparelho, codigo, iniciar, ativar, entrar, dentro, errar } from './apoio.ts'

test('BL-04: 30 erros de vários endereços bloqueiam novas entradas, não quem já entrou', async () => {
  const u = await ativar()
  for (let i = 0; i < 30; i++) assert.equal((await errar(aparelho(`9.9.9.${i}`))).status, 401)
  const novo = aparelho('8.8.8.8')
  assert.equal((await novo.post('/entrar', { login: 'ana', senha: SENHA })).status, 429)
  assert.ok(await dentro(u.ap))
  passar(6 * MIN)
  assert.equal((await u.ap.post('/seguranca/confirmar', { senha: SENHA })).status, 303)
  passar(9 * MIN)
  await entrar(novo, u.segredo)
})
test('BL-05: 30 erros do mesmo endereço, com logins diferentes, bloqueiam só o endereço', async () => {
  const u = await ativar(), ap = aparelho('7.7.7.7')
  for (let i = 0; i < 30; i++) assert.equal((await ap.post('/entrar', { login: `alguem${i}`, senha: 'x' })).status, 401)
  assert.equal((await ap.post('/entrar', { login: 'outro', senha: 'x' })).status, 429)
  await entrar(aparelho('6.6.6.6'), u.segredo)
})
test('BL-06: IPv6 conta pela rede, não pelo endereço', async () => {
  await ativar()
  for (let i = 0; i < 5; i++) assert.equal((await errar(aparelho(`2001:db8:1:2:${i}::9`))).status, 401)
  assert.equal((await errar(aparelho('2001:db8:1:2::1'))).status, 429)
  assert.equal((await errar(aparelho('2001:db8:1:3::1'))).status, 401)
  assert.equal(a.enderecoBase('2001:db8::1'), '2001:db8:0:0')
})
test('BL-07: confirmar a senha também tem limite, contado só naquela sessão', async () => {
  const u = await ativar()
  for (let i = 0; i < 5; i++) assert.equal((await u.ap.post('/seguranca/confirmar', { senha: 'x' })).status, 401)
  assert.equal((await u.ap.post('/seguranca/confirmar', { senha: SENHA })).status, 429)
  await entrar(aparelho(), u.segredo)
})
test('BL-08: acesso refeito não herda o bloqueio antigo', async () => {
  const u = await ativar()
  for (let i = 0; i < 5; i++) await errar(aparelho())
  await env.DB.prepare('UPDATE users SET activated_at = NULL WHERE id = ?').bind(u.id).run()
  await env.DB.prepare('UPDATE activations SET used_at = NULL').run()
  const segredo = await iniciar(u.ap, u.link)
  await u.ap.post(`${u.link}/codigo`, { codigo: codigo(segredo) })
  passar(30)
  await entrar(aparelho(), segredo)
})
