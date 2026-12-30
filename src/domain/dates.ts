// Datas são textos AAAA-MM-DD. Nada aqui lê banco ou relógio, exceto `hoje`.
const DIA = 86_400_000
const ms = (d: string) => Date.parse(d + 'T00:00:00Z')
const texto = (t: number) => new Date(t).toISOString().slice(0, 10)
const montar = (ano: number, mes: number, dia: number) => texto(Date.UTC(ano, mes - 1, dia))

export const hoje = (agora = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Manaus' }).format(agora)
export const somarDias = (d: string, n: number) => texto(ms(d) + n * DIA)
export const diferenca = (a: string, b: string) => Math.round((ms(a) - ms(b)) / DIA)
export const diaSemana = (d: string) => new Date(ms(d)).getUTCDay()
export const fimDoMes = (mes: string) => montar(+mes.slice(0, 4), +mes.slice(5, 7) + 1, 0)
export const somarMeses = (mes: string, n: number) => montar(+mes.slice(0, 4), +mes.slice(5, 7) + n, 1).slice(0, 7)
export const dataValida = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(ms(d)) && texto(ms(d)) === d

// ---------- feriados ----------
function pascoa(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - (b >> 2) - Math.floor((8 * b + 13) / 25) + 15) % 30
  const l = (32 + 2 * (b % 4) + 2 * (c >> 2) - h - (c % 4)) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), q = h + l - 7 * m + 114
  return montar(y, Math.floor(q / 31), (q % 31) + 1)
}
/** Feriados nacionais em que os bancos não abrem. Os locais são cadastrados na tela de feriados. */
export function feriadosDoAno(y: number): [string, string][] {
  const p = pascoa(y)
  return ([
    [`${y}-01-01`, 'Ano Novo'], [somarDias(p, -48), 'Carnaval'], [somarDias(p, -47), 'Carnaval'], [somarDias(p, -2), 'Sexta-feira Santa'],
    [`${y}-04-21`, 'Tiradentes'], [`${y}-05-01`, 'Dia do Trabalho'], [somarDias(p, 60), 'Corpus Christi'],
    [`${y}-09-07`, 'Independência'], [`${y}-10-12`, 'Nossa Senhora Aparecida'], [`${y}-11-02`, 'Finados'],
    [`${y}-11-15`, 'Proclamação da República'], [`${y}-11-20`, 'Consciência Negra'], [`${y}-12-25`, 'Natal'],
  ] as [string, string][]).sort((a, b) => (a[0] < b[0] ? -1 : 1))
}

export type Calendario = 'bancos' | 'trabalho'
export type Feriado = { date: string; calendar: Calendario | 'ambos' }
export class Calendarios {
  #extras: Record<Calendario, Set<string>>
  #anos = new Map<number, Set<string>>()
  /** Anos com a lista do trabalho declarada completa. */
  anosDoTrabalho: Set<number>
  constructor(feriados: Feriado[], anosDoTrabalho: number[]) {
    const de = (c: Calendario) => new Set(feriados.filter(f => f.calendar === c || f.calendar === 'ambos').map(f => f.date))
    this.#extras = { bancos: de('bancos'), trabalho: de('trabalho') }
    this.anosDoTrabalho = new Set(anosDoTrabalho)
  }
  util(d: string, c: Calendario) {
    const ano = +d.slice(0, 4), s = diaSemana(d)
    if (!this.#anos.has(ano)) this.#anos.set(ano, new Set(feriadosDoAno(ano).map(f => f[0])))
    // 31/12: o trabalho paga antes, mesmo sem a lista do ano.
    return s !== 0 && s !== 6 && !this.#anos.get(ano)!.has(d) && !this.#extras[c].has(d) && !(c === 'trabalho' && d.endsWith('-12-31'))
  }
  /** Anda `n` dias úteis para frente (positivo) ou para trás (negativo). */
  andar(d: string, n: number, c: Calendario) {
    const passo = Math.sign(n)
    for (let falta = Math.abs(n); falta;) { d = somarDias(d, passo); if (this.util(d, c)) falta-- }
    return d
  }
}

// ---------- recorrências ----------
export const REGRAS = ['dia_mes', 'dia_util', 'util_fim', 'semana_mes', 'semanal', 'anual'] as const
export type Regra = {
  rule: (typeof REGRAS)[number]
  /** Dia do mês; ordem do dia útil; ordem da semana no mês (5 = última). */
  n: number
  weekday: number
  month: number
  offset_days: number
  offset_unit: 'uteis' | 'corridos'
  non_business: 'manter' | 'antecipar' | 'adiar'
  calendar: Calendario
  start_date: string
  end_date: string | null
  previous_id?: number | null
  /** Continuada por outra ("esta e as próximas"): o fim separa períodos, e não datas. */
  dividida?: number
}
/** Regras do mesmo grupo identificam as ocorrências do mesmo jeito. */
export const grupo = (r: Regra['rule']) => (r === 'semanal' || r === 'anual' ? r : 'mensal')
/** `periodo` identifica a ocorrência mesmo se um feriado novo mudar a data. */
export type Ocorrencia = { periodo: string; data: string; provavel: boolean }

function nominal(r: Regra, periodo: string, cal: Calendarios) {
  if (r.rule === 'semanal') return periodo
  if (r.rule === 'anual') periodo = `${periodo}-${String(r.month).padStart(2, '0')}`
  const primeiro = `${periodo}-01`, fim = fimDoMes(periodo)
  switch (r.rule) {
    case 'dia_util': return cal.andar(somarDias(primeiro, -1), r.n, r.calendar)
    case 'util_fim': return cal.andar(somarDias(fim, 1), -r.n, r.calendar)
    case 'semana_mes':
      return r.n === 5 ? somarDias(fim, -((diaSemana(fim) - r.weekday + 7) % 7)) : somarDias(primeiro, ((r.weekday - diaSemana(primeiro) + 7) % 7) + 7 * (r.n - 1))
    default: { const d = `${periodo}-${String(r.n).padStart(2, '0')}`; return d < fim ? d : fim }
  }
}
function ocorrencia(r: Regra, periodo: string, cal: Calendarios): Ocorrencia & { nominal: string } {
  const base = nominal(r, periodo, cal)
  let data = r.offset_unit === 'uteis' ? cal.andar(base, r.offset_days, r.calendar) : somarDias(base, r.offset_days)
  if (r.non_business !== 'manter' && !cal.util(data, r.calendar)) data = cal.andar(data, r.non_business === 'adiar' ? 1 : -1, r.calendar)
  return { periodo, data, nominal: base, provavel: r.calendar === 'trabalho' && !cal.anosDoTrabalho.has(+base.slice(0, 4)) }
}
/** Início do período, usado ao dividir uma recorrência em "esta e as próximas". */
export const inicioDoPeriodo = (p: string) => (p.length === 4 ? `${p}-01-01` : p.length === 7 ? `${p}-01` : p)

/** Alcance da busca de datas: um lançamento pode ser agendado para até 5 anos, e a vez anual seguinte vem depois. */
export const HORIZONTE = 2300
/** Ocorrências com data até `ate`, em ordem. */
export function ocorrencias(r: Regra, cal: Calendarios, ate: string, limite = 1000) {
  const lista: Ocorrencia[] = []
  // Folga: o deslocamento pode trazer para trás uma ocorrência de um período seguinte.
  const ultimo = somarDias(ate, 60 + Math.abs(r.offset_days) * 2)
  const passo = (p: string) => (r.rule === 'semanal' ? somarDias(p, 7) : r.rule === 'anual' ? String(+p + 1) : somarMeses(p, 1))
  let p = r.rule === 'semanal' ? somarDias(r.start_date, (r.weekday - diaSemana(r.start_date) + 7) % 7) : r.start_date.slice(0, r.rule === 'anual' ? 4 : 7)
  for (; inicioDoPeriodo(p) <= ultimo && lista.length < limite; p = passo(p)) {
    const { nominal: base, ...o } = ocorrencia(r, p, cal)
    if (r.end_date && (r.dividida ? base : o.data) > r.end_date) continue
    if (base < r.start_date || (!r.previous_id && o.data < r.start_date) || o.data > ate) continue
    lista.push(o)
  }
  return lista.sort((a, b) => (a.data < b.data ? -1 : 1))
}
