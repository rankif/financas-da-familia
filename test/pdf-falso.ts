// PDFs inventados, com a mesma estrutura dos que o Bradesco gera. Nenhum dado real.
import { deflateSync } from 'node:zlib'
type Item = [x: number, y: number, t: string]
function montar(paginas: string[], extras: string[], fontes: string) {
  const objs = [`<</Type/Pages/Count ${paginas.length}/Kids[${paginas.map((_, i) => `${10 + i * 3} 0 R`).join(' ')}]>>`]
  let s = '%PDF-1.4\n1 0 obj\n' + objs[0] + '\nendobj\n'
  const fluxo = (n: number, t: string) => { const z = deflateSync(Buffer.from(t, 'latin1')).toString('latin1'); return `${n} 0 obj\n<</Length ${z.length}/Filter/FlateDecode>>stream\n${z}\nendstream\nendobj\n` }
  extras.forEach((e, i) => { s += e.startsWith('<<') ? `${2 + i} 0 obj\n${e}\nendobj\n` : fluxo(2 + i, e) })
  paginas.forEach((p, i) => { const n = 10 + i * 3; s += `${n} 0 obj\n<</Type/Page/Contents ${n + 1} 0 R/Resources ${n + 2} 0 R/Parent 1 0 R>>\nendobj\n${fluxo(n + 1, p)}${n + 2} 0 obj\n<</Font<<${fontes}>>>>\nendobj\n` })
  return new Uint8Array(Buffer.from(s + '%%EOF', 'latin1'))
}
/** Fatura: fonte de dois bytes com tabela de letras e posições relativas, como o iText faz. */
export type Compra = [dia: string, loja: string, cidade: string, valor: string, extra?: { menos?: boolean; dolar?: string; abaixo?: string }]
export function faturaFalsa(o: { vence: string; geral?: Compra[]; cartoes: { nome: string; final: string; compras: Compra[]; subtotal?: string }[]; total: string; futuras?: string }) {
  const letras = [...new Set([...'0123456789'].concat([...JSON.stringify(o), ...'Total da fatura em real para próximas faturas R$ Vencimento Cartão XXXX Lançamentos/-Fatura Mensal']))], codigo = new Map(letras.map((l, i) => [l, i + 1]))
  const cmap = `beginbfchar\n${letras.map((l, i) => `<${(i + 1).toString(16).padStart(4, '0')}> <${l.charCodeAt(0).toString(16).padStart(4, '0')}>`).join('\n')}\nendbfchar`
  const texto = (t: string) => '(' + [...t].map(l => { const c = codigo.get(l)!; return String.fromCharCode(c >> 8, c & 255).replace(/[\\()\r\n]/g, x => `\\${({ '\r': 'r', '\n': 'n' } as Record<string, string>)[x] ?? x}`) }).join('') + ') Tj'
  const pagina = (itens: Item[]) => { let px = 0, py = 0; return `BT\n/F1 7 Tf\n${itens.map(([x, y, t]) => { const r = `${(x - px).toFixed(3)} ${(y - py).toFixed(3)} Td\n${texto(t)}`; px = x; py = y; return r }).join('\n')}\nET` }
  const p2: Item[] = [[40, 800, 'Fatura Mensal'], [45, 780, 'Lançamentos']]; let y = 760
  const compra = ([dia, loja, cidade, valor, x]: Compra) => {
    const [d, m] = dia.split('/'); p2.push([45, y, d], [52, y, '/'], [55, y, m], [67, y, loja])
    if (x?.dolar) p2.push([188, y, x.dolar])
    if (cidade) p2.push([205, y, cidade], [205, y - 7, 'CENTRO'])
    p2.push([328, y, valor]); if (x?.menos) p2.push([350, y - 1, '-'])
    if (x?.abaixo) p2.push([48, y - 8, x.abaixo])
    // A coluna da direita tem hífens e não pode virar sinal.
    p2.push([361.5, y, 'Saque - Parcelado']); y -= 15
  }
  o.geral?.forEach(compra)
  for (const c of o.cartoes) { p2.push([45, y, c.nome], [210, y, 'Cartão '], [232, y, `6516 XXXX XXXX ${c.final}`]); y -= 12; c.compras.forEach(compra); if (c.subtotal) { p2.push([45, y, `Total para ${c.nome}`], [320, y, c.subtotal]); y -= 12 } }
  p2.push([45, y, 'Total da fatura em real'], [320, y, o.total])
  if (o.futuras) p2.push([364, 750, 'Total para as próximas faturas'], [515, 750, 'R$ '], [526, 750, o.futuras])
  return montar([pagina([[480, 750, 'Vencimento'], [482, 730, o.vence]]), pagina(p2)], ['<</Type/Font/Subtype/Type0/Encoding/Identity-H/ToUnicode 3 0 R>>', cmap], '/F1 2 0 R')
}
/** Extrato: letras comuns e posições absolutas. */
export type Mov = [data: string, hist: string, detalhe: string, doc: string, cred: string, deb: string, saldo: string]
export function extratoFalso(o: { nome: string; movs: Mov[]; totais: [string, string, string] }) {
  const it: Item[] = [[200, 800, 'Bradesco Celular'], [200, 780, `Nome: ${o.nome}`], [45, 681, 'Data'], [110, 681, 'Histórico'], [305, 681, 'Docto.'], [385, 681, 'Crédito (R$)'], [452, 681, 'Débito (R$)'], [520, 681, 'Saldo (R$)']]
  let y = 650, antes = ''
  for (const [data, hist, det, doc, cred, deb, saldo] of o.movs) { if (data !== antes) it.push([46, y, data]); antes = data; it.push([109.5, y + 4.5, hist]); if (det) it.push([109.5, y - 4.5, det]); it.push([303, y, doc]); if (cred) it.push([400, y, cred]); if (deb) it.push([466, y, deb]); it.push([523, y, saldo]); y -= 30 }
  it.push([46, y, 'Total'], [392, y, o.totais[0]], [460, y, o.totais[1]], [523, y, o.totais[2]])
  return montar([it.map(([x, y, t]) => `BT\n/F2 7.99 Tf\n1 0 0 1 ${x} ${y} Tm\n(${t.replace(/[\\()]/g, '\\$&')})Tj\nET`).join('\n')], ['<</Type/Font/Subtype/Type1/BaseFont/Times-Roman/Encoding/WinAnsiEncoding>>'], '/F2 2 0 R')
}
