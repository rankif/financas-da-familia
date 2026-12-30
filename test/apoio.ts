// Preparação comum: banco local vazio, relógio controlado e um "aparelho" que guarda o cookie.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { after, before, beforeEach, mock } from 'node:test'
import { getPlatformProxy } from 'wrangler'
import * as a from '../src/auth.ts'
import app from '../src/index.ts'

export const ORIGEM = 'https://app.test', SENHA = 'girassol na varanda', MIN = 60, HORA = 3600, DIA = 86400
/** IA simulada; cada teste troca `responde`. Nenhum teste chama a de verdade. */
export const ia = { chamadas: [] as { questions: Record<string, { instructions: { estabelecimento: string }; criteria: Record<string, string> }> }[], responde: (_nome: string, _opcoes: Record<string, string>): [string, number] => ['nao_sei', 0.9], falha: false, tokens: 1000 }
const semIA = { run: async (_m: string, p: (typeof ia.chamadas)[number]) => {
  ia.chamadas.push(p)
  if (ia.falha) throw new Error('fora do ar')
  return { model: 'clef-2', usage: { input_tokens: ia.tokens, output_tokens: 0 }, answers: Object.fromEntries(Object.entries(p.questions).map(([k, q]) => { const [choice, v] = ia.responde(q.instructions.estabelecimento, q.criteria); return [k, { type: 'choice', choice, confidence: v, probabilities: { [choice]: v } }] })) }
} } as unknown as Ai
export let env: Env, fechar: () => Promise<void>, relogio = 0

before(async () => {
  const p = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  env = { ...p.env, AI: semIA, CHAVE_APP: 'chave-de-teste', ASSETS: { fetch: async () => new Response('arquivo') } as unknown as Fetcher }
  fechar = p.dispose
  for (const arquivo of readdirSync('migrations').sort()) {
    const sql = readFileSync(`migrations/${arquivo}`, 'utf8').replace(/^\s*--.*$/gm, '')
    await env.DB.batch(sql.split(/;\s*\n/).filter(x => x.trim()).map(x => env.DB.prepare(x)))
  }
})
after(() => fechar())
beforeEach(async () => {
  await env.DB.batch(['import_lines', 'imports', 'import_formats', 'card_endings', 'ai_answers', 'ai_usage', 'settings', 'estimates', 'wallet_inbox', 'wallet_cards', 'api_keys', 'UPDATE invoices SET checked_at = NULL', 'balance_checks', 'transactions', 'purchases', 'invoices', 'card_holders', 'UPDATE recurrences SET previous_id = NULL', 'recurrences', 'cards', 'UPDATE accounts SET parent_id = NULL', 'accounts', 'UPDATE categories SET archived_at = NULL', 'DELETE FROM categories WHERE created_by IS NOT NULL', 'DELETE FROM holidays WHERE created_by IS NOT NULL', 'DELETE FROM work_calendars WHERE created_by IS NOT NULL', 'sessions', 'recovery_codes', 'activations', 'login_attempts', 'users']
    .map(t => env.DB.prepare(t.includes(' ') ? t : `DELETE FROM ${t}`)))
  mock.timers.reset()
  mock.timers.enable({ apis: ['Date'], now: relogio = Date.parse('2027-01-04T10:00:00-04:00') }) // segunda, 10h
})
export const passar = (s: number) => mock.timers.setTime(relogio += s * 1000)

/** Um aparelho: guarda o cookie e segue o endereço de internet dado. */
export function aparelho(ip = '1.1.1.1', ua = 'iPhone', cookie = '') {
  const pedir = async (method: string, url: string, corpo?: Record<string, string> | string, extra: Record<string, string> = {}) => {
    const r = await app.request(ORIGEM + url, {
      method, body: typeof corpo === 'object' ? new URLSearchParams(corpo) : corpo,
      headers: { cookie, 'user-agent': ua, 'cf-connecting-ip': ip, ...(method === 'POST' ? { origin: ORIGEM } : {}), ...extra },
    }, env)
    const novo = r.headers.get('set-cookie')
    // A aparência é um cookie à parte: não troca o da sessão.
    if (novo && !novo.startsWith('__Host-tema')) cookie = novo.split(';')[0]
    return { status: r.status, para: r.headers.get('location'), texto: await r.text(), cabecalhos: r.headers }
  }
  return {
    get: (u: string) => pedir('GET', u), post: (u: string, c: Record<string, string> = {}, h?: Record<string, string>) => pedir('POST', u, c, h),
    json: (u: string, x: unknown) => pedir('POST', u, JSON.stringify(x), { 'content-type': 'application/json' }),
    cookie: () => cookie,
  }
}
export type Aparelho = ReturnType<typeof aparelho>

export async function criar(login = 'ana', nome = 'Ana') {
  const token = a.novoToken()
  const { id } = (await env.DB.prepare('INSERT INTO users (name, login, created_at) VALUES (?, ?, 0) RETURNING id').bind(nome, login).first<{ id: number }>())!
  await env.DB.prepare('INSERT INTO activations VALUES (?, ?, ?, NULL)').bind(a.hashToken(token), id, a.agora() + DIA).run()
  return { id, login, link: `/ativar/${token}`, token }
}
export const segredoDa = (html: string) => {
  const s = /id="chave">([A-Z2-7 ]+)</.exec(html)![1].replaceAll(' ', '')
  const bits = [...s].map(x => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0')).join('')
  return Buffer.from(bits.match(/.{8}/g)!.map(b => parseInt(b, 2)))
}
export const codigo = (segredo: Buffer, passos = 0) => a.codigoTotp(segredo, Math.floor(a.agora() / 30) + passos)
export const errado = (segredo: Buffer) => String((+codigo(segredo) + 500_000) % 1e6).padStart(6, '0')

/** Passo 1 da ativação; devolve a chave mostrada no passo 2. */
export async function iniciar(ap: Aparelho, link: string) {
  assert.equal((await ap.post(link, { senha: SENHA })).para, `${link}/codigo`)
  return segredoDa((await ap.get(`${link}/codigo`)).texto)
}
export async function ativar(login = 'ana', nome = 'Ana', ap = aparelho()) {
  const u = await criar(login, nome)
  const segredo = await iniciar(ap, u.link)
  const r = await ap.post(`${u.link}/codigo`, { codigo: codigo(segredo) })
  assert.match(r.texto, /Guarde os códigos/)
  passar(MIN) // o próximo código já é outro
  return { ...u, ap, segredo, codigos: /id="codigos">([^<]+)</.exec(r.texto)![1].split('\n') }
}
export async function entrar(ap: Aparelho, segredo: Buffer, login = 'ana') {
  assert.equal((await ap.post('/entrar', { login, senha: SENHA })).para, '/codigo')
  assert.equal((await ap.post('/codigo', { codigo: codigo(segredo) })).para, '/')
  passar(MIN)
  return ap
}
export const dentro = async (ap: Aparelho) => (await ap.get('/')).status === 200
export const errar = (ap: Aparelho) => ap.post('/entrar', { login: 'ana', senha: 'errada' })

// ---------- dia a dia ----------
/** Usuário já dentro do app, sem passar pela ativação (que tem testes próprios). */
export async function pessoa(nome: string) {
  const { id } = (await env.DB.prepare('INSERT INTO users (name, login, created_at, activated_at, password_hash) VALUES (?1, lower(?1), 0, 1, ?1) RETURNING id').bind(nome).first<{ id: number }>())!
  const token = await a.abrirSessao(env, id, 'full', 'iPhone', 0, { sql: '? <> 0', valor: 1 })
  return Object.assign(aparelho('1.1.1.1', 'iPhone', `__Host-sessao=${token}`), { id })
}
/** Muda a data e mantém as sessões vivas; quem testa validade de sessão usa `passar`. */
export async function dizer(data: string) {
  mock.timers.setTime(relogio = Date.parse(data.length > 10 ? data : `${data}T12:00:00-04:00`))
  await env.DB.prepare('UPDATE sessions SET created_at = ?1, last_seen_at = ?1').bind(a.agora()).run()
}
export async function novaConta(p: Aparelho, nome: string, saldo: string, tipo_conta = 'corrente') {
  assert.equal((await p.post('/contas', { nome, saldo, tipo_conta, livre: ['corrente', 'dinheiro'].includes(tipo_conta) ? '1' : '' })).para, '/contas?feito=conta')
  return (await env.DB.prepare('SELECT max(id) id FROM accounts').first<{ id: number }>())!.id
}
export const categoria = async (nome: string) => String((await env.DB.prepare('SELECT id FROM categories WHERE name = ?').bind(nome).first<{ id: number }>())!.id)
