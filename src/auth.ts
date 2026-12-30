import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export const agora = () => Math.floor(Date.now() / 1000)
const MIN = 60, HORA = 3600, DIA = 86400

export type Usuario = { id: number; name: string; login: string; password_hash: string | null; totp_secret_enc: string | null; activated_at: number | null }
export type Sessao = { token_hash: string; user_id: number; level: 'partial' | 'full'; device: string; created_at: number; last_seen_at: number; reauth_at: number; name: string; login: string }

// ---------- segredos ----------
export const novoToken = () => randomBytes(32).toString('base64url')
/** Só para valores de 256 bits; o que tem pouca entropia usa `mac`. */
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')
const mac = (env: Env, uso: string, v: string) => createHmac('sha256', env.CHAVE_APP).update(`${uso}:${v}`).digest('hex')
const chaveAes = (env: Env) => createHmac('sha256', env.CHAVE_APP).update('aes').digest()

export function cifrar(env: Env, dado: Buffer, contexto: string) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', chaveAes(env), iv).setAAD(Buffer.from(contexto))
  const corpo = Buffer.concat([c.update(dado), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), corpo]).toString('base64url')
}
/** Lança erro se o texto ou o contexto tiver sido alterado. */
export function decifrar(env: Env, texto: string, contexto: string) {
  const b = Buffer.from(texto, 'base64url')
  const d = createDecipheriv('aes-256-gcm', chaveAes(env), b.subarray(0, 12), { authTagLength: 16 })
  d.setAAD(Buffer.from(contexto)).setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()])
}

// ---------- senha ----------
const N = 2 ** 15, R = 8, P = 3
// Síncrono de propósito: um cálculo por vez em cada instância, 32 MiB cada.
const derivar = (senha: string, sal: Buffer, n = N, r = R, p = P) => scryptSync(senha.normalize('NFKC'), sal, 32, { N: n, r, p, maxmem: 64 * 1024 * 1024 })

export function hashSenha(senha: string) {
  const sal = randomBytes(16)
  return ['scrypt', N, R, P, sal.toString('base64url'), derivar(senha, sal).toString('base64url')].join('$')
}
/** Sem hash (login inexistente), gasta o mesmo cálculo e responde falso. */
export function conferirSenha(senha: string, hash: string | null | undefined) {
  if (senha.length > 256) return false
  if (!hash) return derivar(senha, randomBytes(16)), false
  const [, n, r, p, sal, esperado] = hash.split('$')
  return timingSafeEqual(derivar(senha, Buffer.from(sal, 'base64url'), +n, +r, +p), Buffer.from(esperado, 'base64url'))
}
export function problemaSenha(senha: string, login: string) {
  const n = [...senha].length
  if (n < 12) return 'Use pelo menos 12 caracteres.'
  if (n > 128) return 'Use no máximo 128 caracteres.'
  if (senha.toLowerCase().includes(login.toLowerCase())) return 'A senha não pode conter o seu login.'
}

// ---------- TOTP (RFC 6238) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function base32(b: Uint8Array) {
  let bits = '', s = ''
  for (const x of b) bits += x.toString(2).padStart(8, '0')
  for (let i = 0; i < bits.length; i += 5) s += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]
  return s
}
export function codigoTotp(segredo: Buffer, passo: number) {
  const contador = Buffer.alloc(8)
  contador.writeBigUInt64BE(BigInt(passo))
  const h = createHmac('sha1', segredo).update(contador).digest()
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0')
}
/** Passo de 30 s em que o código vale (atual, anterior ou seguinte), ou undefined. */
export function passoTotp(segredo: Buffer, codigo: string) {
  if (!/^\d{6}$/.test(codigo)) return
  const atual = Math.floor(agora() / 30)
  return [atual, atual - 1, atual + 1].find(p => timingSafeEqual(Buffer.from(codigoTotp(segredo, p)), Buffer.from(codigo)))
}
export const novoSegredo = () => randomBytes(20)
/** Segredo proposto na troca: o mesmo a cada recarga da página, até ser confirmado. */
export const segredoDaTroca = (env: Env, s: Sessao, u: Usuario) => Buffer.from(mac(env, 'troca', `${s.token_hash}:${u.totp_secret_enc}`), 'hex').subarray(0, 20)
export const lerSegredo = (env: Env, u: Usuario) => decifrar(env, u.totp_secret_enc!, `totp:${u.id}`)

/** Confere e gasta o código. O UPDATE condicional impede usar o mesmo duas vezes, mesmo em paralelo. */
export async function gastarTotp(env: Env, u: Usuario, codigo: string) {
  const passo = passoTotp(lerSegredo(env, u), codigo)
  if (passo === undefined) return false
  const r = await env.DB.prepare('UPDATE users SET totp_last_step = ?1 WHERE id = ?2 AND totp_last_step < ?1').bind(passo, u.id).run()
  return r.meta.changes === 1
}

// ---------- códigos de recuperação ----------
const limparCodigo = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '')
const macCodigo = (env: Env, id: number, c: string) => mac(env, `recuperacao:${id}`, limparCodigo(c))

/** Condição conferida dentro da própria escrita, para um acesso encerrado no meio do caminho não valer. */
export type Guarda = { sql: string; valor: string | number }
export const sessaoViva = (hash: string): Guarda => ({ sql: 'EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)', valor: hash })
export const linkAberto = (hash: string): Guarda => ({ sql: 'EXISTS (SELECT 1 FROM activations WHERE token_hash = ? AND used_at IS NULL)', valor: hash })

/** Gera 10 códigos e devolve os comandos que trocam os antigos por eles. */
export function novosCodigos(env: Env, userId: number, g: Guarda) {
  const codigos = Array.from({ length: 10 }, () => base32(randomBytes(10)).slice(0, 10).replace(/(.{5})/, '$1-'))
  const comandos = [
    env.DB.prepare(`DELETE FROM recovery_codes WHERE user_id = ? AND ${g.sql}`).bind(userId, g.valor),
    ...codigos.map(c => env.DB.prepare(`INSERT INTO recovery_codes (user_id, code_hash) SELECT ?, ? WHERE ${g.sql}`).bind(userId, macCodigo(env, userId, c), g.valor)),
  ]
  return { codigos, comandos }
}
export async function gastarCodigo(env: Env, userId: number, codigo: string) {
  const r = await env.DB.prepare('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL')
    .bind(agora(), userId, macCodigo(env, userId, codigo)).run()
  return r.meta.changes === 1
}

// ---------- bloqueio ----------
const chaves = (env: Env, login: string, ip: string) => [`${login}|${ip}`, `login:${login}`, `ip:${ip}`].map(k => mac(env, 'tentativa', k))
const DEVOLVE = 'UPDATE login_attempts SET failures = max(failures - 1, 0), blocked_until = 0 WHERE key = ?'

/** Erros seguidos do mesmo login no mesmo endereço: 5, 10, 15 e depois a cada 5. */
const SEGUIDOS = `INSERT INTO login_attempts VALUES (?1, 1, ?2, 0)
  ON CONFLICT (key) DO UPDATE SET failures = failures + 1, window_start = ?2, blocked_until = CASE
    WHEN (failures + 1) % 5 THEN 0 WHEN failures + 1 = 5 THEN ?2 + ${MIN} WHEN failures + 1 = 10 THEN ?2 + ${5 * MIN}
    WHEN failures + 1 = 15 THEN ?2 + ${15 * MIN} ELSE ?2 + ${HORA} END
  WHERE blocked_until <= ?2`
/** 30 erros em 1 hora no mesmo login (de qualquer endereço) ou no mesmo endereço (com qualquer login). */
const POR_HORA = `INSERT INTO login_attempts VALUES (?1, 1, ?2, 0)
  ON CONFLICT (key) DO UPDATE SET
    failures = CASE WHEN window_start <= ?2 - ${HORA} THEN 1 ELSE failures + 1 END,
    window_start = CASE WHEN window_start <= ?2 - ${HORA} THEN ?2 ELSE window_start END,
    blocked_until = CASE WHEN window_start > ?2 - ${HORA} AND (failures + 1) % 30 = 0 THEN ?2 + ${15 * MIN} ELSE 0 END
  WHERE blocked_until <= ?2`

/**
 * Conta a tentativa ANTES de conferir, para que pedidos em paralelo não escapem do limite.
 * Devolve os segundos de espera; 0 = pode conferir. Se der certo, chamar `devolver` ou `zerar`.
 */
export async function tentar(env: Env, login: string, ip: string) {
  const t = agora(), contadas: string[] = []
  for (const k of chaves(env, login, ip)) {
    const r = await env.DB.prepare(contadas.length ? POR_HORA : SEGUIDOS).bind(k, t).run()
    if (!r.meta.changes) {
      if (contadas.length) await env.DB.batch(contadas.map(x => env.DB.prepare(DEVOLVE).bind(x)))
      const b = await env.DB.prepare('SELECT blocked_until b FROM login_attempts WHERE key = ?').bind(k).first<{ b: number }>()
      return Math.max((b?.b ?? 0) - t, 1)
    }
    contadas.push(k)
  }
  return 0
}
/** Acertou: a tentativa não conta, mas os erros anteriores continuam. */
export const devolver = (env: Env, login: string, ip: string) => env.DB.batch(chaves(env, login, ip).map(k => env.DB.prepare(DEVOLVE).bind(k)))
/** Login completo: zera os erros seguidos. Com `acessoNovo` (ativação), zera também os do login. */
export async function zerar(env: Env, login: string, ip: string, acessoNovo = false) {
  await env.DB.batch(chaves(env, login, ip).map((k, i) => env.DB.prepare(i < (acessoNovo ? 2 : 1) ? 'DELETE FROM login_attempts WHERE key = ?' : DEVOLVE).bind(k)))
}
/** Só a rede do IPv6 (/64): uma única conexão pode trocar de endereço dentro dela à vontade. */
export function enderecoBase(ip: string) {
  if (!ip.includes(':')) return ip
  const [ini, fim] = ip.toLowerCase().split('::').map(x => x.split(':').filter(Boolean))
  return (fim ? [...ini, ...Array(Math.max(8 - ini.length - fim.length, 0)).fill('0'), ...fim] : ini).slice(0, 4).join(':')
}

// ---------- sessões ----------
export const PARCIAL = 5 * MIN, TOTAL = 90 * DIA
const PARADA = 30 * DIA, CONFIRMADA = 5 * MIN

/** Devolve undefined se a guarda já não valer (ex.: senha trocada enquanto a pessoa entrava). */
export async function abrirSessao(env: Env, userId: number, level: Sessao['level'], device: string, reauth: number, g: Guarda, parcial = '') {
  const token = novoToken(), t = agora()
  const [nova] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO sessions SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${g.sql}`).bind(hashToken(token), userId, level, device, t, t, reauth, g.valor),
    env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(parcial),
    // Limpeza do que já venceu, aproveitando a escrita.
    env.DB.prepare(`DELETE FROM sessions WHERE created_at <= ?1 - ${TOTAL} OR last_seen_at <= ?1 - ${PARADA} OR (level = 'partial' AND created_at <= ?1 - ${PARCIAL})`).bind(t),
    env.DB.prepare(`DELETE FROM login_attempts WHERE window_start <= ?1 - ${DIA} AND blocked_until <= ?1`).bind(t),
  ])
  return nova.meta.changes ? token : undefined
}
export async function lerSessao(env: Env, token: string | undefined) {
  if (!token) return
  const s = await env.DB.prepare(`SELECT s.*, u.name, u.login FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND u.activated_at IS NOT NULL`).bind(hashToken(token)).first<Sessao>()
  const t = agora()
  if (!s || t - s.created_at >= (s.level === 'partial' ? PARCIAL : TOTAL) || t - s.last_seen_at >= PARADA) return
  if (t - s.last_seen_at >= HORA) await env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').bind(t, s.token_hash).run()
  return s
}
export const senhaRecente = (s: Sessao) => agora() - s.reauth_at < CONFIRMADA
export const encerrarOutras = (env: Env, s: Sessao) => env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(s.user_id, s.token_hash)

// ---------- ativação ----------
export const usuarioDoLink = (env: Env, token: string) => env.DB.prepare(`SELECT u.* FROM activations a JOIN users u ON u.id = a.user_id
  WHERE a.token_hash = ? AND a.used_at IS NULL AND a.expires_at > ? AND u.activated_at IS NULL`).bind(hashToken(token), agora()).first<Usuario>()
