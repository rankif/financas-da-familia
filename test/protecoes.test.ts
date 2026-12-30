import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as a from '../src/auth.ts'
import app, { ARQUIVOS_PUBLICOS, PUBLICAS } from '../src/index.ts'
import { SENHA, env, aparelho, ativar, dentro } from './apoio.ts'

test('PR-01: toda rota não pública exige sessão', async () => {
  const rotas = app.routes.filter(r => r.method !== 'ALL')
  assert.ok(rotas.length > 15)
  const publicas = new Set<string>()
  for (const r of rotas) {
    const url = r.path.replace(':token', 'x')
    if (ARQUIVOS_PUBLICOS.includes(url)) continue
    if (PUBLICAS.some(p => p.test(url))) { publicas.add(r.path); continue }
    const ap = aparelho()
    assert.equal((await (r.method === 'GET' ? ap.get(url) : ap.post(url))).para, '/entrar', `${r.method} ${r.path}`)
  }
  assert.deepEqual([...publicas].sort(), ['/ativar/:token', '/ativar/:token/codigo', '/entrar'])
  assert.equal((await aparelho().get('/rota-que-nao-existe')).para, '/entrar')
})
test('PR-02: formulário de outro site é recusado', async () => {
  const { ap } = await ativar()
  for (const origin of ['https://mau.test', 'null', '']) assert.equal((await ap.post('/sair', {}, { origin })).status, 403)
  assert.ok(await dentro(ap))
})
test('PR-03: nenhum segredo legível no banco', async () => {
  const u = await ativar()
  const tabelas = await Promise.all(['users', 'activations', 'sessions', 'recovery_codes', 'login_attempts'].map(t => env.DB.prepare(`SELECT * FROM ${t}`).all()))
  const tudo = JSON.stringify(tabelas.map(t => t.results))
  for (const s of [SENHA, a.base32(u.segredo), u.segredo.toString('hex'), u.segredo.toString('base64url'), u.token, u.ap.cookie().split('=')[1], ...u.codigos, ...u.codigos.map(c => c.replace('-', ''))])
    assert.ok(!tudo.includes(s))
})
test('Cookie e cabeçalhos de proteção', async () => {
  const u = await ativar(), r = await aparelho().post('/entrar', { login: 'ana', senha: SENHA })
  assert.match(r.cabecalhos.get('set-cookie')!, /^__Host-sessao=[\w-]{43}; Max-Age=300; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
  const h = (await u.ap.get('/')).cabecalhos
  assert.match(h.get('content-security-policy')!, /default-src 'none'.*frame-ancestors 'none'/)
  assert.equal(h.get('cache-control'), 'no-store')
})
test('Texto do usuário é escapado', async () => {
  const u = await ativar('eva', '<b>Eva</b>')
  assert.match((await u.ap.get('/')).texto, /&lt;b&gt;Eva/)
  assert.doesNotMatch((await aparelho().post('/entrar', { login: '"><script>', senha: 'x' })).texto, /"><script>/)
})
test('PR-04: endereço sem cadeado leva ao https', async () => {
  const r = await app.request('http://app.test/entrar?x=1', { headers: { 'cf-visitor': '{"scheme":"http"}' } }, env)
  assert.deepEqual([r.status, r.headers.get('location')], [301, 'https://app.test/entrar?x=1'])
  assert.equal((await app.request('https://app.test/entrar', { headers: { 'cf-visitor': '{"scheme":"https"}' } }, env)).status, 200)
})
test('PR-05: o que abre sem entrar não revela rotas nem telas', async () => {
  const rotas = [...new Set(app.routes.filter(r => r.method !== 'ALL').map(r => r.path.split('/')[1]))].filter(r => r && !['entrar', 'codigo', 'ativar', ':token'].includes(r) && !r.includes('.'))
  assert.ok(rotas.includes('api') && rotas.includes('lancamentos') && rotas.length > 10)
  const ap = aparelho(), publico: Record<string, string> = { '/entrar': (await ap.get('/entrar')).texto, '/ativar': (await ap.get('/ativar/x')).texto, recusa: (await ap.post('/x', {}, { origin: 'https://mau.test' })).texto }
  for (const f of ARQUIVOS_PUBLICOS) if (/\.(js|css|webmanifest)$/.test(f)) publico[f] = readFileSync(`public${f}`, 'utf8')
  for (const [nome, texto] of Object.entries(publico)) {
    assert.doesNotMatch(texto, /app\.(js|css)|fetch\(|sourceMappingURL/, nome)
    for (const r of rotas) assert.doesNotMatch(texto, new RegExp(`${nome.includes('.') ? '\\b' : '[/"\'#.]'}${r}\\b`, 'i'), `${nome} cita ${r}`)
  }
})
test('PR-06: sem entrar, o que existe responde igual ao que não existe', async () => {
  const ver = async (metodo: 'get' | 'post', u: string) => { const { cabecalhos, ...r } = await aparelho()[metodo](u); return { ...r, cabecalhos: [...cabecalhos] } }
  const nada = await ver('get', '/isto-nao-existe'), nadaPost = await ver('post', '/isto-nao-existe')
  for (const f of readdirSync('public').map(f => `/${f}`).filter(f => !ARQUIVOS_PUBLICOS.includes(f))) assert.deepEqual(await ver('get', f), nada, f)
  for (const u of ['/', '/contas', '/codigo', '/api/lancamentos', '/seguranca']) { assert.deepEqual(await ver('get', u), nada, u); assert.deepEqual(await ver('post', u), nadaPost, u) }
  // Só com a senha, ainda sem o código, também não.
  const { ap } = await ativar(), meio = aparelho()
  await meio.post('/entrar', { login: 'ana', senha: SENHA })
  assert.equal((await meio.get('/app.js')).para, '/codigo')
  assert.equal((await ap.get('/app.js')).status, 200)
})
test('Aparência: escolha por aparelho, vale na entrada e só aceita valores conhecidos', async () => {
  const { ap } = await ativar(), escolher = async (tema: string) => (await ap.post('/aparencia', { tema })).cabecalhos.get('set-cookie')!
  assert.match(await escolher('escuro'), /^__Host-tema=escuro; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
  assert.match(await escolher('auto'), /^__Host-tema=; Max-Age=0/)
  assert.match(await escolher('"><script>'), /^__Host-tema=; Max-Age=0/)
  const abrir = async (cookie: string) => (await app.request('https://app.test/entrar', { headers: { cookie } }, env)).text()
  assert.match(await abrir('__Host-tema=claro'), /<html lang="pt-BR" data-tema="claro">.*theme-color" content="#f5f6f5">/s)
  for (const c of ['', '__Host-tema=x"><b>']) assert.doesNotMatch(await abrir(c), /data-tema|<b>/)
  assert.match((await ap.get('/menu')).texto, /aria-pressed="true">Automático/)
})
test('PR-07: arquivo só fica guardado se a versão pedida for a deste servidor', async () => {
  const { ap } = await ativar(), e = { ...env, VERSAO: { id: 'abcdef12-0000', tag: '', timestamp: '' } }
  const ver = async (u: string, cookie = ap.cookie()) => { const r = await app.request(`https://app.test${u}`, { headers: { cookie } }, e); return [r.status, r.headers.get('cache-control')] }
  assert.deepEqual(await ver('/app.js?v=abcdef12'), [200, 'private, max-age=31536000, immutable'])
  for (const u of ['/app.js?v=velha', '/app.js', '/acesso.css?v=']) assert.deepEqual(await ver(u), [200, 'private, no-cache'], u)
  assert.deepEqual(await ver('/figtree.woff2'), [200, 'private, max-age=2592000'])
  assert.deepEqual(await ver('/menu?v=abcdef12'), [200, 'no-store'])
  assert.deepEqual(await ver('/app.js?v=abcdef12', ''), await ver('/nao-existe', '')) // sem entrar, nada muda
  const t = await (await app.request('https://app.test/menu', { headers: { cookie: ap.cookie() } }, e)).text()
  for (const f of ['acesso.css', 'app.css', 'acesso.js', 'app.js']) assert.ok(t.includes(`/${f}?v=abcdef12"`), f)
})
