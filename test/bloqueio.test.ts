import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SENHA, MIN, passar, aparelho, codigo, errado, ativar, entrar, errar } from './apoio.ts'

test('BL-01: 4 erros e o acerto; a contagem zera', async () => {
  const u = await ativar(), ap = aparelho()
  for (let volta = 0; volta < 2; volta++) {
    for (let i = 0; i < 4; i++) assert.equal((await errar(ap)).status, 401)
    await entrar(ap, u.segredo)
  }
})
test('BL-02: 5 erros esperam 1 minuto; 10, 5 minutos', async () => {
  const u = await ativar(), ap = aparelho()
  for (let i = 0; i < 5; i++) assert.equal((await errar(ap)).status, 401)
  const r = await ap.post('/entrar', { login: 'ana', senha: SENHA })
  assert.equal(r.status, 429)
  assert.match(r.texto, /em 1 minuto/)
  passar(MIN)
  for (let i = 0; i < 5; i++) assert.equal((await errar(ap)).status, 401)
  passar(4 * MIN)
  assert.equal((await errar(ap)).status, 429)
  passar(MIN)
  await entrar(ap, u.segredo)
})
test('BL-02: pedidos em paralelo não passam do limite', async () => {
  await ativar()
  const r = await Promise.all(Array.from({ length: 12 }, () => errar(aparelho())))
  assert.equal(r.filter(x => x.status === 401).length, 5)
})
test('BL-03: erros de senha e de código somam', async () => {
  const u = await ativar(), ap = aparelho()
  for (let i = 0; i < 3; i++) await errar(ap)
  await ap.post('/entrar', { login: 'ana', senha: SENHA })
  for (let i = 0; i < 2; i++) assert.equal((await ap.post('/codigo', { codigo: errado(u.segredo) })).status, 401)
  assert.equal((await ap.post('/codigo', { codigo: codigo(u.segredo) })).status, 429)
})
