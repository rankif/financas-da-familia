import type { Context } from 'hono'
import { tryGetContext } from 'hono/context-storage'
import { getCookie } from 'hono/cookie'
import type { Sessao } from './auth.ts'

export type Ambiente = { Bindings: Env; Variables: { sessao: Sessao } }
export type C = Context<Ambiente>

/** Aparência: fica no aparelho, em cookie, e vale também na tela de entrada. */
export const COOKIE_TEMA = '__Host-tema'
export const TEMAS = [['auto', 'Automático'], ['claro', 'Claro'], ['escuro', 'Escuro']] as const
export const temaAtual = () => { const c = tryGetContext<Ambiente>(), t = c && getCookie(c, COOKIE_TEMA); return t === 'claro' || t === 'escuro' ? t : 'auto' }

/** Muda a cada publicação. No computador é vazia, e nada fica guardado. */
export const versao = (env: Env) => env.VERSAO?.id?.slice(0, 8) ?? ''
export const arquivo = (nome: string) => { const v = tryGetContext<Ambiente>(), x = v ? versao(v.env) : ''; return x ? `${nome}?v=${x}` : nome }

/** Trabalho que não segura a resposta. Nos testes, que não têm esse recurso, espera terminar. */
export async function depois(c: C, trabalho: Promise<unknown>) {
  try { c.executionCtx.waitUntil(trabalho) } catch { await trabalho }
}

export const campos = async (c: C) => {
  const f = await c.req.parseBody()
  return (nome: string) => {
    const x = f[nome]
    return typeof x === 'string' ? (nome === 'senha' ? x : x.trim()) : ''
  }
}
