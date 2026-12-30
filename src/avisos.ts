import { agora, type Sessao } from './auth.ts'
import { linhas } from './dados.ts'
import { dataValida, diferenca, somarDias } from './domain/dates.ts'
import type { Alerta } from './domain/forecast.ts'

/** O aviso que a pessoa viu: quando faltava, quanto, e em que dia tocou em "Ok, já vi". */
export type Visto = { data: string; falta: number; em: string }
const PIORA = 1.1, ADIA = 7, LEMBRA = 7
/**
 * Continua escondido enquanto for a mesma falta. Volta se ficou mais de 10% maior, se vem antes, se passou para mais de
 * uma semana depois (é outra falta) ou se o dia chegou. Faltando já hoje, lembra de novo a cada semana.
 */
export function escondido(a: Pick<Alerta, 'dia' | 'falta'>, v: Visto | undefined, dia: string) {
  if (!v || a.falta > v.falta * PIORA) return false
  if (v.data <= v.em) return a.dia === 0 && diferenca(dia, v.em) < LEMBRA
  const data = somarDias(dia, a.dia)
  return a.dia > 0 && data >= v.data && diferenca(data, v.data) <= ADIA
}
const chave = (s: Sessao, conta: number) => `visto:${s.user_id}:${conta}`
export async function vistosDe(env: Env, s: Sessao) {
  const inicio = `visto:${s.user_id}:`
  return new Map((await linhas<{ key: string; value: string }>(env.DB.prepare('SELECT key, value FROM settings WHERE substr(key, 1, length(?1)) = ?1').bind(inicio))).map(x => [+x.key.slice(inicio.length), JSON.parse(x.value) as Visto]))
}
/** Guarda o que estava na tela, e não o de agora: se piorou nesse meio-tempo, o aviso continua. */
export async function marcarVisto(env: Env, s: Sessao, conta: number, data: string, falta: number, dia: string) {
  if (!conta || !dataValida(data) || data < somarDias(dia, -1) || data > somarDias(dia, 31) || !falta) return false
  return (await env.DB.prepare('INSERT INTO settings SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ?5) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?4')
    .bind(chave(s, conta), JSON.stringify({ data, falta, em: dia } satisfies Visto), s.user_id, agora(), conta).run()).meta.changes > 0
}
export const mostrarDeNovo = (env: Env, s: Sessao, conta: number) => env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(chave(s, conta)).run()
