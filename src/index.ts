import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { contextStorage } from 'hono/context-storage'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { routePath } from 'hono/route'
import { sugerir } from './ai.ts'
import { donoDaChave, receber } from './apple.ts'
import * as a from './auth.ts'
import rotasCartoes from './rotas-cartoes.ts'
import rotasClassificar from './classificar.ts'
import rotasConciliar, { LISTA_LONGA } from './rotas-conciliar.ts'
import rotasRepetir from './rotas-repetir.ts'
import rotasTransferir from './rotas-transferir.ts'
import rotasImportacao, { RECEBE_ARQUIVO } from './rotas-importacao.ts'
import { campos, COOKIE_TEMA, depois, TEMAS, versao, type Ambiente, type C } from './comum.ts'
import dia from './dia.ts'
import * as v from './views.ts'

const COOKIE = '__Host-sessao', COOKIE_ATIVACAO = '__Host-ativacao'
/** Únicos arquivos que abrem sem entrar. Não podem citar rotas, telas nem recursos internos (teste PR-05). */
export const ARQUIVOS_PUBLICOS = ['/acesso.css', '/acesso.js', '/figtree.woff2', '/manifest.webmanifest', '/icone-192.png', '/icone-512.png', '/apple-touch-icon.png']
const ARQUIVOS = [...ARQUIVOS_PUBLICOS, '/app.css', '/app.js', '/figtree-LICENSE.txt']
const app = new Hono<Ambiente>()

/**
 * Quanto tempo o navegador guarda. Páginas, nunca. CSS e JavaScript, para sempre, mas só se o endereço traz a versão
 * deste servidor: durante uma publicação, um servidor antigo não pode gravar o arquivo velho no endereço novo.
 */
function validade(c: C) {
  if (!ARQUIVOS.includes(c.req.path)) return 'no-store'
  if (/\.(woff2|png)$/.test(c.req.path)) return 'private, max-age=2592000'
  const v = versao(c.env)
  return v && c.req.query('v') === v ? 'private, max-age=31536000, immutable' : 'private, no-cache'
}
// ---------- proteções de todas as rotas ----------
app.use(contextStorage())
app.use(async (c, next) => {
  await next()
  const h = c.res.headers
  h.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
  h.set('Strict-Transport-Security', 'max-age=31536000')
  h.set('X-Content-Type-Options', 'nosniff')
  // 'no-referrer' faria o navegador mandar Origin: null nos formulários e quebraria a checagem abaixo.
  h.set('Referrer-Policy', 'same-origin')
  h.set('X-Robots-Tag', 'noindex, nofollow')
  h.set('Cache-Control', c.res.ok || c.res.status === 304 ? validade(c) : 'no-store')
})
app.use(async (c, next) => {
  // Cabeçalho posto pela Cloudflare; não existe no computador, onde o app roda em http.
  if (!c.req.header('cf-visitor')?.includes('"http"')) return next()
  const url = new URL(c.req.url)
  url.protocol = 'https:'
  return c.redirect(url.href, 301)
})
// Atalho do iPhone: sem sessão nem cookie, só com a chave. Sem chave válida, segue adiante e recebe
// a mesma recusa de qualquer endereço que não existe.
app.post('/api/apple-pay', async (c, next) => {
  const dono = await donoDaChave(c.env, c.req.header('authorization'))
  if (!dono) return next()
  const r = await receber(c.env, dono, c.req.raw.body, +(c.req.header('content-length') ?? 0))
  if (r.id) await depois(c, sugerir(c.env, [r.id]))
  return c.json({ mensagem: r.mensagem }, r.status)
})
app.use(async (c, next) => {
  if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.header('origin') === new URL(c.req.url).origin) return next()
  return c.html(v.erro('Pedido recusado', 'O envio não veio do próprio app.'), 403)
})
const limite = (maxSize: number) => bodyLimit({ maxSize, onError: c => c.html(v.erro('Envio grande demais', 'Volte e tente de novo.'), 413) })
const comum = limite(32 * 1024), comArquivo = limite(1200 * 1024)
// O limite maior exige sessão: para quem não entrou, a rota que recebe arquivo ou lista longa recusa igual a qualquer outro endereço.
app.use(async (c, next) => (c.req.method === 'POST' && (RECEBE_ARQUIVO.test(c.req.path) || LISTA_LONGA.test(c.req.path)) && (await a.lerSessao(c.env, getCookie(c, COOKIE)))?.level === 'full' ? comArquivo : comum)(c, next))

// Só o que está aqui abre sem sessão. Todo o resto, inclusive rota ou arquivo novo, exige sessão completa,
// e responde igual ao que não existe: quem não entrou não descobre o que há aqui.
export const PUBLICAS = [/^\/entrar$/, /^\/ativar\/[^/]+(\/codigo)?$/]
app.use(async (c, next) => {
  if (PUBLICAS.some(r => r.test(c.req.path)) || ARQUIVOS_PUBLICOS.includes(c.req.path)) return next()
  const s = await a.lerSessao(c.env, getCookie(c, COOKIE))
  if (!s) return c.redirect('/entrar', 303)
  if ((s.level === 'partial') !== (c.req.path === '/codigo')) return c.redirect(s.level === 'partial' ? '/codigo' : '/', 303)
  c.set('sessao', s)
  return next()
})

// ---------- arquivos ----------
for (const f of ARQUIVOS) app.get(f, async c => { const r = await c.env.ASSETS.fetch(c.req.raw); return new Response(r.body, r) })

// ---------- apoio ----------
const ip = (c: C) => a.enderecoBase(c.req.header('cf-connecting-ip') ?? 'local')
const aparelho = (c: C) => {
  const ua = c.req.header('user-agent') ?? ''
  return (['iPhone', 'iPad', 'Android', 'Windows', 'Macintosh', 'Linux'].find(x => ua.includes(x)) ?? 'Aparelho desconhecido').replace('Macintosh', 'Mac')
}
const esperar = (s: number) => {
  const m = Math.ceil(s / 60)
  return `Muitas tentativas. Tente de novo em ${m === 1 ? '1 minuto' : `${m} minutos`}.`
}
const gravarCookie = (c: C, token: string, maxAge: number) => setCookie(c, COOKIE, token, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge })
const usuario = async (c: C) => (await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(c.get('sessao').user_id).first<a.Usuario>())!
const pedirSenha = (c: C, destino: string) => c.redirect(`/seguranca/confirmar?destino=${encodeURIComponent(destino)}`, 303)

// ---------- entrar ----------
app.get('/entrar', async c => (await a.lerSessao(c.env, getCookie(c, COOKIE)))?.level === 'full' ? c.redirect('/', 303) : c.html(v.entrar()))

app.post('/entrar', async c => {
  const f = await campos(c), login = f('login').trim().toLowerCase().slice(0, 30)
  const espera = await a.tentar(c.env, login, ip(c))
  if (espera) return c.html(v.entrar(login, esperar(espera)), 429)
  const u = await c.env.DB.prepare('SELECT * FROM users WHERE login = ? AND activated_at IS NOT NULL').bind(login).first<a.Usuario>()
  if (!a.conferirSenha(f('senha'), u?.password_hash) || !u) return c.html(v.entrar(login, 'Login ou senha incorretos.'), 401)
  await a.devolver(c.env, login, ip(c))
  const token = await a.abrirSessao(c.env, u.id, 'partial', aparelho(c), a.agora(), { sql: 'EXISTS (SELECT 1 FROM users WHERE password_hash = ?)', valor: u.password_hash! })
  if (!token) return c.html(v.entrar(login, 'Login ou senha incorretos.'), 401)
  gravarCookie(c, token, a.PARCIAL)
  return c.redirect('/codigo', 303)
})

app.get('/codigo', c => c.html(v.codigo(c.req.query('recuperacao') === '1')))

app.post('/codigo', async c => {
  const f = await campos(c), s = c.get('sessao'), recuperacao = f('recuperacao') !== ''
  const espera = await a.tentar(c.env, s.login, ip(c))
  if (espera) return c.html(v.codigo(recuperacao, esperar(espera)), 429)
  const certo = recuperacao ? await a.gastarCodigo(c.env, s.user_id, f('recuperacao')) : await a.gastarTotp(c.env, await usuario(c), f('codigo').replaceAll(' ', ''))
  if (!certo) return c.html(v.codigo(recuperacao, recuperacao ? 'Código incorreto ou já usado.' : 'Código incorreto ou já usado. Espere o próximo aparecer no app.'), 401)
  await a.zerar(c.env, s.login, ip(c))
  const token = await a.abrirSessao(c.env, s.user_id, 'full', aparelho(c), s.created_at, a.sessaoViva(s.token_hash), s.token_hash)
  if (!token) return c.redirect('/entrar', 303)
  gravarCookie(c, token, a.TOTAL)
  return c.redirect('/', 303)
})

app.post('/sair', async c => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(c.get('sessao').token_hash).run()
  deleteCookie(c, COOKIE, { path: '/', secure: true })
  return c.redirect('/entrar', 303)
})

// ---------- ativar ----------
app.get('/ativar/:token', async c => {
  const u = await a.usuarioDoLink(c.env, c.req.param('token'))
  return u ? c.html(v.ativarSenha(u.name, u.login, c.req.param('token'))) : c.html(v.linkInvalido(), 410)
})

app.post('/ativar/:token', async c => {
  const token = c.req.param('token'), u = await a.usuarioDoLink(c.env, token)
  if (!u) return c.html(v.linkInvalido(), 410)
  const senha = (await campos(c))('senha'), problema = a.problemaSenha(senha, u.login)
  if (problema) return c.html(v.ativarSenha(u.name, u.login, token, problema), 422)
  const segredo = a.novoSegredo()
  const hash = a.hashSenha(senha)
  await c.env.DB.prepare('UPDATE users SET password_hash = ?, totp_secret_enc = ?, totp_last_step = 0 WHERE id = ? AND activated_at IS NULL')
    .bind(hash, a.cifrar(c.env, segredo, `totp:${u.id}`), u.id).run()
  // O passo 2 só abre no navegador que criou a senha: ter o link não basta para ver a chave.
  setCookie(c, COOKIE_ATIVACAO, a.hashToken(hash), { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 3600 })
  return c.redirect(`/ativar/${token}/codigo`, 303)
})

const criouSenha = (c: C, u: a.Usuario) => !!u.password_hash && getCookie(c, COOKIE_ATIVACAO) === a.hashToken(u.password_hash)
app.get('/ativar/:token/codigo', async c => {
  const token = c.req.param('token'), u = await a.usuarioDoLink(c.env, token)
  if (!u) return c.html(v.linkInvalido(), 410)
  return criouSenha(c, u) ? c.html(v.ativarTotp(u.login, token, a.base32(a.lerSegredo(c.env, u)))) : c.redirect(`/ativar/${token}`, 303)
})

app.post('/ativar/:token/codigo', async c => {
  const token = c.req.param('token'), u = await a.usuarioDoLink(c.env, token)
  if (!u) return c.html(v.linkInvalido(), 410)
  if (!criouSenha(c, u)) return c.redirect(`/ativar/${token}`, 303)
  if (!await a.gastarTotp(c.env, u, (await campos(c))('codigo').replaceAll(' ', '')))
    return c.html(v.ativarTotp(u.login, token, a.base32(a.lerSegredo(c.env, u)), 'Código incorreto. Confira a hora do celular e use o código que aparece agora.'), 422)
  const aberto = a.linkAberto(a.hashToken(token)), { codigos, comandos } = a.novosCodigos(c.env, u.id, aberto), t = a.agora()
  // Tudo ou nada; o link é gasto por último porque as outras escritas dependem dele.
  const feito = await c.env.DB.batch([
    ...comandos,
    c.env.DB.prepare(`UPDATE users SET activated_at = ? WHERE id = ? AND password_hash = ? AND ${aberto.sql}`).bind(t, u.id, u.password_hash, aberto.valor),
    c.env.DB.prepare('UPDATE activations SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').bind(t, aberto.valor),
  ])
  if (!feito.at(-1)!.meta.changes) return c.html(v.linkInvalido(), 410)
  await a.zerar(c.env, u.login, ip(c), true)
  const nova = await a.abrirSessao(c.env, u.id, 'full', aparelho(c), t, { sql: 'EXISTS (SELECT 1 FROM users WHERE password_hash = ? AND activated_at IS NOT NULL)', valor: u.password_hash! })
  if (nova) gravarCookie(c, nova, a.TOTAL)
  return c.html(v.ativarCodigos(codigos))
})

// ---------- segurança ----------
const FEITO: Record<string, string> = { senha: 'Senha trocada. Os outros aparelhos foram desconectados.', autenticador: 'Autenticador trocado. Os outros aparelhos foram desconectados.', sessao: 'Aparelho desconectado.', confirmada: 'Senha confirmada. Escolha de novo o que você quer fazer.' }

app.get('/seguranca', async c => {
  const s = c.get('sessao')
  const [sessoes, codigos] = await c.env.DB.batch<any>([
    c.env.DB.prepare("SELECT * FROM sessions WHERE user_id = ? AND level = 'full' ORDER BY last_seen_at DESC").bind(s.user_id),
    c.env.DB.prepare('SELECT count(*) n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').bind(s.user_id),
  ])
  return c.html(v.seguranca(s, sessoes.results, codigos.results[0].n, FEITO[c.req.query('feito') ?? '']))
})

const DESTINOS = ['/seguranca/senha', '/seguranca/autenticador', '/seguranca/apple-pay']
app.get('/seguranca/confirmar', c => c.html(v.confirmar(c.get('sessao'), c.req.query('destino') ?? '')))
app.post('/seguranca/confirmar', async c => {
  // Contagem só desta sessão: erros de quem está de fora não podem travar quem já entrou.
  const f = await campos(c), s = c.get('sessao'), destino = f('destino'), conta = `sessao:${s.token_hash}`
  const espera = await a.tentar(c.env, conta, conta)
  if (espera) return c.html(v.confirmar(s, destino, esperar(espera)), 429)
  if (!a.conferirSenha(f('senha'), (await usuario(c)).password_hash)) return c.html(v.confirmar(s, destino, 'Senha incorreta.'), 401)
  await a.devolver(c.env, conta, conta)
  await c.env.DB.prepare('UPDATE sessions SET reauth_at = ? WHERE token_hash = ?').bind(a.agora(), s.token_hash).run()
  return c.redirect(DESTINOS.includes(destino) ? destino : '/seguranca?feito=confirmada', 303)
})

app.get('/seguranca/senha', c => a.senhaRecente(c.get('sessao')) ? c.html(v.trocarSenha(c.get('sessao'))) : pedirSenha(c, '/seguranca/senha'))
app.post('/seguranca/senha', async c => {
  const s = c.get('sessao')
  if (!a.senhaRecente(s)) return pedirSenha(c, '/seguranca/senha')
  const senha = (await campos(c))('senha'), problema = a.problemaSenha(senha, s.login)
  if (problema) return c.html(v.trocarSenha(s, problema), 422)
  const viva = a.sessaoViva(s.token_hash)
  await c.env.DB.batch([c.env.DB.prepare(`UPDATE users SET password_hash = ? WHERE id = ? AND ${viva.sql}`).bind(a.hashSenha(senha), s.user_id, viva.valor), a.encerrarOutras(c.env, s)])
  return c.redirect('/seguranca?feito=senha', 303)
})

app.get('/seguranca/autenticador', async c => {
  const s = c.get('sessao')
  if (!a.senhaRecente(s)) return pedirSenha(c, '/seguranca/autenticador')
  return c.html(v.trocarTotp(s, a.base32(a.segredoDaTroca(c.env, s, await usuario(c)))))
})
app.post('/seguranca/autenticador', async c => {
  const s = c.get('sessao')
  if (!a.senhaRecente(s)) return pedirSenha(c, '/seguranca/autenticador')
  const segredo = a.segredoDaTroca(c.env, s, await usuario(c)), viva = a.sessaoViva(s.token_hash)
  const passo = a.passoTotp(segredo, (await campos(c))('codigo').replaceAll(' ', ''))
  if (passo === undefined) return c.html(v.trocarTotp(s, a.base32(segredo), 'Código incorreto. Use o código da conta que você acabou de adicionar.'), 422)
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET totp_secret_enc = ?, totp_last_step = ? WHERE id = ? AND ${viva.sql}`).bind(a.cifrar(c.env, segredo, `totp:${s.user_id}`), passo, s.user_id, viva.valor),
    a.encerrarOutras(c.env, s),
  ])
  return c.redirect('/seguranca?feito=autenticador', 303)
})

app.post('/seguranca/codigos', async c => {
  const s = c.get('sessao')
  if (!a.senhaRecente(s)) return pedirSenha(c, '/seguranca')
  const { codigos, comandos } = a.novosCodigos(c.env, s.user_id, a.sessaoViva(s.token_hash))
  await c.env.DB.batch(comandos)
  return c.html(v.codigosNovos(codigos))
})

app.post('/seguranca/encerrar', async c => {
  const s = c.get('sessao')
  if (!a.senhaRecente(s)) return pedirSenha(c, '/seguranca')
  await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ? AND user_id = ?').bind((await campos(c))('sessao'), s.user_id).run()
  return c.redirect('/seguranca?feito=sessao', 303)
})

app.post('/aparencia', async c => {
  const tema = (await campos(c))('tema')
  if (tema !== 'auto' && TEMAS.some(t => t[0] === tema)) setCookie(c, COOKIE_TEMA, tema, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 400 * 86400 })
  else deleteCookie(c, COOKIE_TEMA, { path: '/', secure: true })
  return c.redirect('/menu', 303)
})
app.route('/', dia)
app.route('/', rotasCartoes)
app.route('/', rotasImportacao)
app.route('/', rotasClassificar)
app.route('/', rotasTransferir)
app.route('/', rotasRepetir)
app.route('/', rotasConciliar)

app.notFound(c => c.html(v.erro('Página não encontrada', 'O endereço pode ter mudado.'), 404))
app.onError((e, c) => {
  // Trava do próprio banco (migração 0003).
  if (e.message.includes('fatura_conferida')) return c.html(v.erro('Fatura já conferida', 'Nada foi mudado. Para alterar, abra a fatura em Cartões e toque em Reabrir conferência.'), 409)
  // Só o tipo e a rota: a mensagem e o endereço podem trazer dados.
  console.error(JSON.stringify({ erro: e.name, metodo: c.req.method, rota: routePath(c) }))
  return c.html(v.erro('Algo deu errado', 'Tente de novo em instantes. Nada foi perdido.'), 500)
})

export default app
