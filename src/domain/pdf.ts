import { inflateSync } from 'node:zlib'

// Só extrai texto com a posição, dos PDFs simples que os bancos geram. Não executa nada nem segue links.
export type Trecho = { x: number; y: number; t: string }
const MAX_FLUXO = 3_000_000, MAX_TOTAL = 12_000_000, MAX_PAGINAS = 60, MAX_OBJETOS = 5000, MAX_LETRAS = 200_000, MAX_TRECHOS = 30_000, MAX_NA_PAGINA = 4000
const TEXTO = String.raw`\((?:\\[\s\S]|[^\\()])*\)|<[0-9A-Fa-f\s]*>`, N = String.raw`(-?[\d.]{1,15})`, E = String.raw`\s{1,20}`
// Tudo tem tamanho limitado, e o miolo do TJ não aceita outro "[": um arquivo malicioso não prende o servidor.
const COMANDOS = new RegExp(String.raw`/([^\s/\[\]()<>]{1,60})${E}-?[\d.]{1,15}${E}Tf\b|${N}${E}${N}${E}T[dD]\b|${N}${E}${N}${E}${N}${E}${N}${E}${N}${E}${N}${E}Tm\b|\b(BT)\b|(${TEXTO})\s{0,20}Tj|\[((?:${TEXTO}|[^\[\]()<>])*)\]\s{0,20}TJ`, 'g')

/** Páginas em ordem, cada uma com os seus trechos. `undefined` se não for um PDF que dê para ler. */
export function lerPdf(bytes: Uint8Array): Trecho[][] | undefined {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), s = b.toString('latin1'), objetos = new Map<number, [number, number]>()
  if (!s.startsWith('%PDF-') || /\/Encrypt\b/.test(s)) return
  let fim = 0
  for (const m of s.matchAll(/(?<!\d)(\d{1,7})\s{1,20}0\s{1,20}obj\b/g)) {
    const i = m.index + m[0].length
    if (i < fim) continue // dentro do objeto anterior
    fim = s.indexOf('endobj', i)
    if (fim < 0) break
    objetos.set(+m[1], [i, fim])
    if (objetos.size > MAX_OBJETOS) return
  }
  let gasto = 0, lidas = 0, total = 0
  const dicionarios = new Map<number, string>()
  const dicionario = (n: number) => { const o = objetos.get(n), ja = dicionarios.get(n); if (!o || ja !== undefined) return ja ?? ''; const x = s.slice(...o), i = x.search(/stream\r?\n/), d = (i < 0 ? x : x.slice(0, i)).slice(0, 50_000); dicionarios.set(n, d); return d }
  const fluxo = (n: number) => {
    const o = objetos.get(n), m = o && /stream\r?\n/.exec(s.slice(...o))
    if (!o || !m) return ''
    const i = o[0] + m.index + m[0].length, f = s.lastIndexOf('endstream', o[1]), cru = b.subarray(i, f > i ? f : o[1])
    const t = (/\/FlateDecode/.test(dicionario(n)) ? inflateSync(cru, { maxOutputLength: MAX_FLUXO, finishFlush: 2 }) : cru).toString('latin1')
    if ((gasto += t.length) > MAX_TOTAL) throw new RangeError('grande demais')
    return t
  }
  const refs = (x: string | undefined) => [...(x ?? '').matchAll(/(\d+)\s+0\s+R/g)].map(m => +m[1])
  /** Código de dois bytes para letra, nas fontes que trazem a tabela; nas outras, é o padrão do Windows. */
  const tabelas = new Map<number, Map<number, string> | null>()
  const tabela = (fonte: number) => {
    if (tabelas.has(fonte)) return tabelas.get(fonte)!
    const [n] = refs(/\/ToUnicode\s+\d+\s+0\s+R/.exec(dicionario(fonte))?.[0])
    if (!n) { tabelas.set(fonte, null); return null }
    const c = fluxo(n), r = new Map<number, string>(), letra = (h: string) => String.fromCharCode(...(h.match(/.{4}/g) ?? []).map(x => parseInt(x, 16)))
    for (const q of c.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of q[1].matchAll(/<(\w+)>\s*<(\w+)>/g)) r.set(parseInt(m[1], 16), letra(m[2]))
    for (const q of c.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) for (const m of q[1].matchAll(/<(\w+)>\s*<(\w+)>\s*<(\w+)>/g)) for (let i = parseInt(m[1], 16), j = 0; i <= parseInt(m[2], 16) && j < 65536 && lidas < MAX_LETRAS; i++, j++, lidas++) r.set(i, String.fromCharCode(parseInt(m[3], 16) + j))
    tabelas.set(fonte, r)
    return r
  }
  const windows = new TextDecoder('windows-1252')
  const letras = (x: string, fonte: number) => {
    const bytes = x[0] === '<' ? Buffer.from(x.replace(/[<>\s]/g, ''), 'hex') : Buffer.from(x.slice(1, -1).replace(/\\([0-7]{1,3}|\r?\n|[\s\S])/g, (_, e: string) => (/^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8) & 255) : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' } as Record<string, string>)[e] ?? (/\n/.test(e) ? '' : e))), 'latin1')
    const t = tabela(fonte)
    if (!t) return windows.decode(bytes)
    let r = ''
    for (let i = 0; i + 1 < bytes.length; i += 2) r += t.get(bytes[i] * 256 + bytes[i + 1]) ?? '\ufffd'
    return r
  }
  try {
    const ordem = [...new Set([...objetos.keys()].flatMap(n => refs(/\/Kids\s*\[[^\]]*\]/.exec(dicionario(n))?.[0])))].filter(n => /\/Type\s*\/Page\b/.test(dicionario(n)))
    if (!ordem.length || ordem.length > MAX_PAGINAS) return
    return ordem.map(n => {
      const d = dicionario(n), [res] = refs(/\/Resources\s+\d+\s+0\s+R/.exec(d)?.[0]), fontes = new Map([...(/\/Font\s*<<([^>]*)>>/.exec(res ? dicionario(res) : d)?.[1] ?? '').matchAll(/\/(\S+)\s+(\d+)\s+0\s+R/g)].map(m => [m[1], +m[2]]))
      const conteudo = refs(/\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/.exec(d)?.[0]).map(fluxo).join('\n'), trechos: Trecho[] = []
      let fonte = 0, x = 0, y = 0
      for (const m of conteudo.matchAll(COMANDOS)) {
        if (m[1] !== undefined) fonte = fontes.get(m[1]) ?? 0
        else if (m[2] !== undefined) { x += +m[2]; y += +m[3] }
        else if (m[4] !== undefined) { x = +m[8]; y = +m[9] }
        else if (m[10]) x = y = 0
        else { const t = m[11] !== undefined ? letras(m[11], fonte) : [...m[12].matchAll(new RegExp(TEXTO, 'g'))].map(q => letras(q[0], fonte)).join(''); if (t.trim()) { trechos.push({ x, y, t: t.slice(0, 500) }); if (trechos.length > MAX_NA_PAGINA || ++total > MAX_TRECHOS) throw new RangeError('grande demais') } }
      }
      return trechos
    })
  } catch { return }
}
/** Trechos da mesma altura formam uma linha, de cima para baixo. */
export function emLinhas(trechos: Trecho[], folga = 2.5) {
  const linhas: Trecho[][] = []
  for (const t of [...trechos].sort((a, b) => b.y - a.y || a.x - b.x)) { const l = linhas.at(-1); if (l && Math.abs(l[0].y - t.y) < folga) l.push(t); else linhas.push([t]) }
  return linhas.map(l => l.sort((a, b) => a.x - b.x))
}
