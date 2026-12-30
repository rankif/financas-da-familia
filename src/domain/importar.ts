import { mesmoDia } from './cards.ts'
import { dataValida, diferenca, hoje, somarDias } from './dates.ts'
import { emLinhas, lerPdf, type Trecho } from './pdf.ts'

/** `valor` com sinal: positivo entrou (ou é crédito no cartão), negativo saiu (ou é compra). */
export type Lida = {
  data: string; valor: number; desc: string; id?: string
  /** Só em cartão. `base`: data da compra; `aprox`: calculada, não informada. */
  parcela?: [k: number, n: number]; base?: string; aprox?: boolean
  final?: string; tipo?: Dica
}
export type Dica = 'pagamento' | 'sem_sinal' | 'salario' | 'taxa' | 'fatura' | 'caixinha' | 'nome' | 'generico' | 'abertura' | ''
export type Arquivo = {
  origem: 'ofx' | 'csv' | 'fatura_pdf' | 'extrato_pdf' | 'extrato_csv' | 'texto'; alvo?: 'conta' | 'cartao'; linhas: Lida[]
  /** Saldo da conta ou total da fatura que o arquivo informa. */
  total?: number; vence?: string; fecha?: string
  /** A soma ou o saldo corrido não bate: nada é criado em lote. */
  problema?: string; nota?: string; naoLidas?: string[]; titular?: string; finais?: { final: string; nome: string }[]
}
export type Formato = { separador: string; data: number; valor: number; descricao: number; id: number; ordem: 'dma' | 'mda' | 'amd'; inverter: number }
export type Recusa = { erro: string; resumo?: string }
export const MAX_ARQUIVO = 1024 * 1024, MAX_LINHAS = 5000

// ---------- peças ----------
/** O conteúdo decide o padrão de acentos: há banco que declara um e usa outro. */
export function decodificar(b: Uint8Array) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { return new TextDecoder('windows-1252').decode(b) }
}
/** 1.234,56, 1,234.56, 1234.56, 1234,5; sinal na frente ou atrás; parênteses. Centavos, ou undefined. */
export function valorDe(texto: string) {
  const s = texto.replace(/R\$|BRL|[\s\u00a0\u202f]/gi, '').replace(/−/g, '-'), m = /^(\()?([-+]?)(\d{1,3}(?:([.,])\d{3})+|\d+)(?:([.,])(\d{1,2}))?([-+]?)(\))?$/.exec(s)
  if (!m || (m[4] && m[4] === m[5])) return
  const v = +m[3].replace(/[.,]/g, '') * 100 + +(m[6] ?? '').padEnd(2, '0')
  return v > 999_999_999_99 ? undefined : m[1] || m[2] === '-' || m[7] === '-' ? 0 - v : v
}
const iso = (a: number, m: number, d: number) => { const x = `${a < 100 ? 2000 + a : a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; return dataValida(x) ? x : undefined }
export function dataDe(texto: string, ordem: Formato['ordem']) {
  const m = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:[ T].*)?$/.exec(texto.trim()) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(texto.trim())
  return m ? (m[1].length === 4 ? iso(+m[1], +m[2], +m[3]) : ordem === 'mda' ? iso(+m[3], +m[1], +m[2]) : iso(+m[3], +m[2], +m[1])) : undefined
}
/** Data sem ano: a mais próxima de `ref`. */
function semAno(dia: number, mes: number, ref: string) {
  const a = +ref.slice(0, 4), l = [a - 2, a - 1, a, a + 1].flatMap(y => iso(y, mes, dia) ?? [])
  return l.sort((p, q) => Math.abs(diferenca(p, ref)) - Math.abs(diferenca(q, ref)))[0]
}
/** Compra de uma fatura que vence em `vence`: nunca depois dela. Com parcela, o ano combina com o número da parcela. */
function dataNaFatura(dia: number, mes: number, vence: string, k = 1) {
  if (k > 1) return semAno(dia, mes, mesmoDia(somarDias(vence, -20), 1 - k))
  const a = +vence.slice(0, 4), l = [a, a - 1].flatMap(y => iso(y, mes, dia) ?? [])
  return l.find(d => d <= vence)
}
const PARCELA = /[\s-]*(?:\bparc(?:ela)?\.?\s*)?(\d{1,2})(?:\/|\s+de\s+)(\d{1,2})$/i
export function separarParcela(texto: string): { desc: string; parcela?: [number, number] } {
  const desc = texto.slice(0, 200)
  const m = PARCELA.exec(desc), k = m ? +m[1] : 0, n = m ? +m[2] : 0
  return m && k >= 1 && n >= 2 && k <= n ? { desc: desc.slice(0, m.index).trim() || desc, parcela: [k, n] } : { desc }
}
const limpo = (s: string) => s.slice(0, 2000).replace(/[\p{Cc}\s]+/gu, ' ').trim()
/** Só a estrutura: cada palavra vira "x" e cada número vira zeros. */
export function resumir(texto: string) {
  const l = texto.split(/\r?\n/).filter(x => x.trim()), sep = separadorDe(texto)
  return [`${l.length} linhas${sep ? `, ${l[Math.min(1, l.length - 1)]?.split(sep).length ?? 0} colunas separadas por ${{ ';': 'ponto e vírgula', ',': 'vírgula', '\t': 'tabulação' }[sep]}` : ''}`, ...l.slice(0, 8).map(x => x.slice(0, 160).replace(/\p{L}+/gu, 'x').replace(/\d/g, '0'))].join('\n')
}

/**
 * Conta do Nubank: "Transferência enviada pelo Pix - Fulano - •••.000.000-•• - BANCO (0000) Agência: 1 Conta: 2".
 * Ficam o tipo e o nome; documento, banco e conta da outra pessoa não entram no app.
 */
function nomeNubank(texto: string) {
  const [tipo, nome] = limpo(texto).split(/\s+-\s+/), t = limpo((nome ?? '').replace(/\((Transferência|Pix)[^)]*\)\s*$/i, ''))
  return !t || !/^(Transferência|Pagamento|Compra|Pix|Dep[óo]sito|Estorno|Reembolso)/i.test(tipo) ? limpo(texto) : `${/^Pagamento de boleto/i.test(tipo) ? 'Boleto' : tipo}: ${t}`
}

// ---------- OFX ----------
const entidades = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,5});/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' } as Record<string, string>)[e] ?? String.fromCharCode(+e.slice(1)))
function lerOfx(texto: string): Arquivo | Recusa {
  if (!/<\/OFX>/i.test(texto)) return { erro: 'O arquivo OFX parece cortado. Baixe de novo no site do banco.' }
  const campo = (x: string, k: string) => limpo(entidades(new RegExp(`<${k}>([^<\\r\\n]*)`, 'i').exec(x)?.[1] ?? '')), data = (x: string) => dataDe(x.slice(0, 8), 'amd')
  const cartao = /<CREDITCARDMSGSRSV1>/i.test(texto), linhas: Lida[] = []
  for (const x of texto.split(/<STMTTRN>/i).slice(1)) {
    const t = x.split(/<\/(?:STMTTRN|BANKTRANLIST)>/i)[0], tipo = campo(t, 'TRNTYPE').toUpperCase(), v = valorDe(campo(t, 'TRNAMT')), d = data(campo(t, 'DTPOSTED')), id = campo(t, 'FITID'), texto = campo(t, 'MEMO') || campo(t, 'NAME')
    if (v === undefined || !d) return { erro: 'Há uma linha sem data ou valor no arquivo. Nada foi importado.' }
    if (!v) continue
    const valor = tipo === 'DEBIT' ? -Math.abs(v) : tipo === 'CREDIT' ? Math.abs(v) : v, l: Lida = { data: d, valor, desc: texto, id }
    if (cartao) {
      // Nubank: Crédito de "Loja" (Loja).
      const estorno = /^Cr[eé]dito de "(.+?)"/i.exec(texto), { desc, parcela } = separarParcela(estorno ? estorno[1] : texto)
      l.desc = desc
      if (valor > 0 && /pagamento (recebido|efetuado)|^pagamento\b|pagto/i.test(texto)) l.tipo = 'pagamento'
      else if (parcela) { l.parcela = parcela; Object.assign(l, dataDaCompra(d, parcela[0], id)) }
    }
    else l.desc = nomeNubank(texto)
    linhas.push(l)
  }
  const saldo = valorDe(campo(/<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|<AVAILBAL>|$)/i.exec(texto)?.[1] ?? '', 'BALAMT')), fim = data(campo(/<LEDGERBAL>([\s\S]*)/i.exec(texto)?.[1] ?? '', 'DTASOF'))
  return { origem: 'ofx', alvo: cartao ? 'cartao' : 'conta', linhas, total: saldo === undefined ? undefined : cartao ? 0 - saldo : saldo, fecha: fim }
}
/**
 * Data da compra a partir da linha da parcela `k`, que vem com a data da fatura. O Nubank embute a data original no
 * começo do identificador; como não é documentado, só vale se combinar com o número da parcela.
 */
export function dataDaCompra(data: string, k: number, id: string): { base: string; aprox: boolean } {
  const conta = mesmoDia(data, 1 - k), t = /^[0-9a-f]{8}-/.test(id) ? parseInt(id.slice(0, 8), 16) * 1000 : 0, embutida = t ? hoje(t) : ''
  const longe = embutida ? diferenca(embutida, conta) : NaN
  return longe >= -5 && longe <= 35 ? { base: embutida, aprox: false } : { base: conta, aprox: k > 1 }
}

// ---------- CSV ----------
export function separadorDe(texto: string): ';' | ',' | '\t' | undefined {
  const l = texto.split(/\r?\n/).filter(x => x.trim()).slice(0, 30), conta = (s: string) => l.filter(x => x.replace(/"[^"]*"/g, '').includes(s)).length
  return (['\t', ';', ','] as const).find(s => conta(s) > l.length / 2)
}
export function colunas(texto: string, sep: string) {
  const r: string[][] = []; let l: string[] = [], c = '', aspas = false
  for (let i = 0; i < texto.length; i++) {
    const x = texto[i]
    if (aspas) { if (x !== '"') c += x; else if (texto[i + 1] === '"') { c += '"'; i++ } else aspas = false }
    else if (x === '"' && !c.trim()) { aspas = true; c = '' }
    else if (x === sep) { l.push(c); c = '' }
    else if (x === '\n') { l.push(c); r.push(l); l = []; c = '' }
    else if (x !== '\r') c += x
  }
  if (c || l.length) { l.push(c); r.push(l) }
  return r.map(l => l.map(limpo)).filter(l => l.some(Boolean))
}
const DATA = /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}/
/** Ordem de dia e mês, se o arquivo deixar claro; `undefined` quando toda data serve dos dois jeitos. */
export function ordemDe(datas: string[]): Formato['ordem'] | undefined {
  const p = datas.map(d => d.split(/[/.\- T]/).map(Number))
  return datas.every(d => /^\d{4}/.test(d)) ? 'amd' : p.some(x => x[0] > 12) ? 'dma' : p.some(x => x[1] > 12) ? 'mda' : undefined
}
/** Palpite para a tela de colunas. */
export function palpite(linhas: string[][], separador: string, cartao: boolean): Formato {
  const dados = linhas.filter(l => l.some(c => DATA.test(c))), n = Math.max(0, ...linhas.map(l => l.length)), quantos = (f: (c: string) => boolean, i: number) => dados.filter(l => f(l[i] ?? '')).length
  const melhor = (f: (c: string) => boolean, fora: number[] = []) => { let m = -1, q = 0; for (let i = 0; i < n; i++) { const x = fora.includes(i) ? 0 : quantos(f, i); if (x > q) { q = x; m = i } } return m }
  const data = melhor(c => DATA.test(c)), valor = melhor(c => /[.,]\d{2}\D?$/.test(c) && valorDe(c) !== undefined, [data])
  let descricao = -1, maior = 0
  for (let i = 0; i < n; i++) if (i !== data && i !== valor) { const x = dados.reduce((t, l) => t + (l[i] ?? '').replace(/[^\p{L}]/gu, '').length, 0); if (x > maior) { maior = x; descricao = i } }
  // Sem nenhum valor negativo, ou num cartão com mais positivos, o gasto vem positivo.
  const vs = dados.map(l => valorDe(l[valor] ?? '') ?? 0), mais = vs.filter(v => v > 0).length, menos = vs.filter(v => v < 0).length
  return { separador, data, valor, descricao, id: -1, ordem: ordemDe(dados.map(l => l[data] ?? '')) ?? 'dma', inverter: mais && (!menos || (cartao && mais > menos)) ? 1 : 0 }
}
export function lerCsv(linhas: string[][], f: Formato, cartao: boolean): Arquivo | Recusa {
  const r: Lida[] = [], naoLidas: string[] = [], tem = linhas.filter(l => DATA.test(l[f.data] ?? ''))
  if (!tem.length) return { erro: 'A coluna escolhida para a data não tem datas.' }
  for (const l of linhas) {
    const d = dataDe(l[f.data] ?? '', f.ordem), v = valorDe(l[f.valor] ?? '')
    if (!d || v === undefined) { if (DATA.test(l[f.data] ?? '')) return { erro: `A coluna escolhida para ${d ? 'o valor não tem valores válidos' : 'a data tem datas que não existem. Confira se o dia vem antes do mês'}.` }; naoLidas.push(l.filter(Boolean).join(' · ')); continue }
    if (!v) continue
    const valor = f.inverter ? 0 - v : v, texto = l[f.descricao] ?? '', { desc, parcela } = cartao ? separarParcela(texto) : { desc: texto, parcela: undefined }
    r.push({ data: d, valor, desc, id: f.id >= 0 ? l[f.id] || undefined : undefined, ...(parcela ? { parcela, ...dataDaCompra(d, parcela[0], '') } : {}), ...(cartao && valor > 0 && /pagamento|pagto/i.test(texto) ? { tipo: 'pagamento' as const } : {}) })
  }
  return { origem: 'csv', linhas: r, naoLidas: linhas[0]?.some(c => /\d/.test(c)) ? naoLidas : naoLidas.slice(1) }
}

// ---------- Bradesco ----------
/** "PIX ENVIADO" + "DES: Fulano da Sil 25/11" */
const juntar = (hist: string, det: string) => { const d = limpo(limpo(det).slice(0, 200).replace(/^(DES|REM|REMET|DEST)\s*[:.]\s*/i, '').replace(/\s+\d{2}\/\d{2}$/, '').replace(/[-\s]*\d{6,}$/, '')); return limpo(d ? `${hist}: ${d}` : hist) }
function provarSaldo(l: { data: string; valor: number; saldo: number }[]) {
  const i = l.findIndex((x, i) => i > 0 && l[i - 1].saldo + x.valor !== x.saldo)
  return i < 0 ? undefined : `O saldo não fecha na linha de ${l[i].data.split('-').reverse().join('/')}. O arquivo pode estar incompleto.`
}
function extratoCsv(linhas: string[][]): Arquivo | undefined {
  const i = linhas.findIndex(l => /^data$/i.test(l[0]) && /^hist/i.test(l[1] ?? '') && /^docto/i.test(l[2] ?? '') && /^cr/i.test(l[3] ?? '') && /^d/i.test(l[4] ?? '') && /^saldo/i.test(l[5] ?? ''))
  if (i < 0) return
  const r = [], naoLidas: string[] = []
  for (const l of linhas.slice(i + 1)) {
    const data = dataDe(l[0], 'dma'), saldo = valorDe(l[5] ?? '')
    // Depois do extrato vêm avisos e outra tabela, de lançamentos futuros.
    if (!data) { if (r.length) break; continue }
    const valor = l[3] ? valorDe(l[3]) : l[4] ? 0 - Math.abs(valorDe(l[4]) ?? NaN) : 0
    if (valor === 0) continue // "SALDO ANTERIOR": sem movimento
    if (!valor || saldo === undefined) { naoLidas.push(l.filter(Boolean).join(' · ')); continue }
    r.push({ data, valor, saldo, desc: l[1], id: String(+l[2] || l[2]) })
  }
  return { origem: 'extrato_csv', alvo: 'conta', linhas: r.map(({ saldo: _, ...x }) => x), total: r.at(-1)?.saldo, problema: provarSaldo(r), naoLidas, nota: r.some(x => /PIX|TED|TRANSF/i.test(x.desc)) ? 'O CSV do Bradesco não diz para quem foi cada Pix. O PDF do mesmo extrato diz: importe também, que ele completa os nomes sem duplicar nada.' : undefined }
}
function contaNubank(linhas: string[][]): Arquivo | undefined {
  if (!/^data,valor,identificador,descri/i.test(linhas[0]?.join(',') ?? '')) return
  const a = lerCsv(linhas, { separador: ',', data: 0, valor: 1, descricao: 3, id: 2, ordem: 'dma', inverter: 0 }, false)
  return 'erro' in a ? undefined : { ...a, alvo: 'conta', linhas: a.linhas.map(l => ({ ...l, desc: nomeNubank(l.desc) })) }
}
function extratoPdf(paginas: Trecho[][]): Arquivo | Recusa {
  const r: { data: string; valor: number; saldo: number; desc: string; id: string }[] = [], tudo = paginas.flat().map(t => t.t.trim())
  let data = '', totais: number[] | undefined
  for (const p of paginas) {
    const cab = p.find(t => /^Docto/.test(t.t.trim())), cred = p.find(t => /^Cr[ée]dito/.test(t.t.trim())), deb = p.find(t => /^D[ée]bito/.test(t.t.trim()))
    if (!cab || !cred || !deb) continue
    const divisa = (cred.x + deb.x) / 2 + 25, numeros = (y: number) => p.filter(t => t.x > cab.x + 40 && Math.abs(t.y - y) < 2).sort((a, b) => a.x - b.x)
    for (const doc of p.filter(t => Math.abs(t.x - cab.x) < 6 && t.y < cab.y && /^\d+$/.test(t.t.trim())).sort((a, b) => b.y - a.y)) {
      const v = numeros(doc.y), textos = p.filter(t => t.x > 60 && t.x < cab.x - 20 && Math.abs(t.y - doc.y) < 6).sort((a, b) => b.y - a.y).map(t => limpo(t.t))
      const dia = p.find(t => t.x < 100 && Math.abs(t.y - doc.y) < 2 && DATA.test(t.t.trim()))
      data = dia ? dataDe(dia.t, 'dma') ?? data : data
      const quanto = valorDe(v[0]?.t ?? ''), saldo = valorDe(v.at(-1)?.t ?? ''), hist = textos.filter(t => !DATA.test(t) || t.length > 10)
      if (v.length !== 2 || quanto === undefined || saldo === undefined || !data || !hist[0]) return { erro: 'O desenho do extrato do Bradesco mudou, e uma linha não pôde ser lida. Nada foi importado.' }
      r.push({ data, saldo, valor: v[0].x < divisa ? Math.abs(quanto) : -Math.abs(quanto), desc: juntar(hist[0], hist.slice(1).join(' ')), id: String(+doc.t) })
    }
    const total = p.find(t => t.t.trim() === 'Total')
    if (total) totais = numeros(total.y).map(t => valorDe(t.t) ?? NaN)
  }
  const soma = (f: (v: number) => boolean) => Math.abs(r.reduce((t, x) => t + (f(x.valor) ? x.valor : 0), 0))
  const problema = provarSaldo(r) ?? (totais?.length === 3 && (totais[0] !== soma(v => v > 0) || Math.abs(totais[1]) !== soma(v => v < 0) || totais[2] !== r.at(-1)?.saldo) ? 'Os totais do extrato não batem com as linhas lidas.' : undefined)
  return { origem: 'extrato_pdf', alvo: 'conta', linhas: r.map(({ saldo: _, ...x }) => x), total: r.at(-1)?.saldo, problema, titular: tudo.map(t => /^Nome:\s*(.+)/.exec(t)?.[1]).find(Boolean) }
}
const br = (c: number) => (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })
function faturaPdf(paginas: Trecho[][]): Arquivo | Recusa {
  const rotulo = paginas[0].find(t => t.t.trim() === 'Vencimento'), abaixo = rotulo && paginas[0].filter(t => /^\d{2}\/\d{2}\/\d{4}$/.test(t.t.trim()) && t.y < rotulo.y && Math.abs(t.x - rotulo.x) < 60).sort((a, b) => b.y - a.y)[0]
  const vence = abaixo && dataDe(abaixo.t, 'dma'), linhas: Lida[] = [], finais: { final: string; nome: string }[] = [], subtotais = new Map<string, number>()
  if (!vence) return { erro: 'O desenho da fatura do Bradesco mudou: não achei o vencimento. Nada foi importado.' }
  let final = '', total: number | undefined, futuras: number | undefined, ultima: Lida | undefined
  for (const p of paginas.slice(1)) for (const l of emLinhas(p)) {
    const inteira = limpo(l.map(t => t.t).join(' ')), esquerda = l.filter(t => t.x < 356), coluna = (a: number, z: number) => esquerda.filter(t => t.x >= a && t.x < z).map(t => t.t.trim()).join('')
    const prox = /Total para as próximas faturas\s*R\$\s*([\d.]+,\d{2})/.exec(inteira)
    if (prox) futuras = valorDe(prox[1])
    const texto = limpo(esquerda.map(t => t.t).join(' ')), cartao = /^(.*?)\s*Cartão\s+\d{4}\s+X{4}\s+X{4}\s+(\d{4})$/.exec(texto), dia = /^(\d{2})\/(\d{2})$/.exec(coluna(38, 66).replace(/\s/g, '')), valor = valorDe(coluna(300, 356))
    if (/^Total da fatura em real/.test(texto)) total = valorDe(/([\d.]+,\d{2}\s*-?)$/.exec(texto)?.[1] ?? '')
    else if (/^Total para /.test(texto)) { const v = valorDe(/([\d.]+,\d{2}\s*-?)$/.exec(texto)?.[1] ?? ''); if (v !== undefined && final) subtotais.set(final, v); ultima = undefined }
    else if (cartao && !/^Número/.test(texto)) { final = cartao[2]; if (!finais.some(f => f.final === final)) finais.push({ final, nome: cartao[1] }); ultima = undefined }
    else if (dia && valor !== undefined) {
      const { desc, parcela } = separarParcela(limpo(esquerda.filter(t => t.x >= 66 && t.x < 150).map(t => t.t).join(' '))), data = dataNaFatura(+dia[1], +dia[2], vence, parcela?.[0])
      if (!data || !desc) return { erro: 'Há uma linha que não pôde ser lida na fatura. Nada foi importado.' }
      ultima = { data, valor: 0 - valor, desc, final: final || undefined, ...(parcela ? { parcela, base: data } : {}), ...(valor < 0 && /^PAG(TO|AMENTO)/i.test(desc) ? { tipo: 'pagamento' as const } : {}) }
      linhas.push(ultima)
    } else if (dia && ultima && !ultima.parcela && texto.replace(/\s/g, '') === dia[0]) {
      // Anuidade: a parcela vem sozinha na linha de baixo.
      const [k, n] = [+dia[1], +dia[2]], data = k <= n && n > 1 ? dataNaFatura(+ultima.data.slice(8), +ultima.data.slice(5, 7), vence) : undefined
      if (data) { ultima.parcela = [k, n]; ultima.base = mesmoDia(data, 1 - k) }
    }
  }
  if (total === undefined) return { erro: 'O desenho da fatura do Bradesco mudou: não achei o total. Nada foi importado.' }
  // Encargos sem cartão (IOF) entram no subtotal do primeiro.
  const compras = linhas.filter(l => l.tipo !== 'pagamento'), soma = (l: Lida[]) => 0 - l.reduce((t, x) => t + x.valor, 0), geral = soma(compras), primeiro = finais[0]?.final
  const errado = [...subtotais].find(([f, v]) => soma(compras.filter(l => (l.final ?? primeiro) === f)) !== v)
  const problema = geral !== total ? `As compras lidas somam R$ ${br(geral)}, e a fatura diz R$ ${br(total)}. Diferença de R$ ${br(Math.abs(total - geral))}.` : errado ? `O subtotal do cartão final ${errado[0]} não bate com as compras lidas.` : undefined
  const resta = compras.reduce((t, l) => t + (l.parcela ? (l.parcela[1] - l.parcela[0]) * -l.valor : 0), 0)
  return { origem: 'fatura_pdf', alvo: 'cartao', linhas: linhas.map(l => ({ ...l, final: l.final ?? primeiro })), total, vence, finais, problema, nota: futuras !== undefined && futuras !== resta ? `As parcelas que faltam somam R$ ${br(resta)}, e a fatura diz R$ ${br(futuras)} para as próximas. Confira as compras parceladas.` : undefined }
}

// ---------- texto colado ----------
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const COLADA = /^(\d{1,2})\s*[/.\- ]\s*(\d{1,2}|jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?(?:\s*[/.\- ]\s*(20\d{2}|\d{2})(?=\s))?\s+(.+?)\s+((?:[-−+]\s*)?(?:R\$\s*)?(?:[-−+]\s*)?\d[\d.]*,\d{2})\s*([-−+]|[CD]\b)?$/i
export function lerTexto(texto: string, cartao: boolean, ref: string): Arquivo | Recusa {
  const linhas: Lida[] = [], naoLidas: string[] = []
  for (const cru of texto.split(/\r?\n/)) {
    const l = limpo(cru).slice(0, 400), m = COLADA.exec(l)
    if (!l) continue
    const mes = m ? MESES.indexOf(m[2].slice(0, 3).toLowerCase()) + 1 || +m[2] : 0, { desc, parcela } = m && cartao ? separarParcela(m[4]) : { desc: m?.[4] ?? '', parcela: undefined }
    const v = m ? valorDe(m[5]) : undefined, data = !m ? undefined : m[3] ? iso(+m[3], mes, +m[1]) : cartao ? dataNaFatura(+m[1], mes, ref, parcela?.[0]) : semAno(+m[1], mes, ref)
    if (!m || !data || !v) { naoLidas.push(l.slice(0, 200)); continue }
    const marca = (m[6] ?? '').toUpperCase(), explicito = /[-−+]/.test(m[5]) || !!marca, menos = v < 0 || /[-−D]/.test(marca)
    // No cartão, sem sinal é compra. Na conta, sem sinal não dá para saber: a pessoa decide.
    const valor = cartao ? (menos ? Math.abs(v) : -Math.abs(v)) : menos || !explicito ? -Math.abs(v) : Math.abs(v)
    linhas.push({ data, valor, desc, ...(parcela ? { parcela, base: data } : {}), ...(cartao && valor > 0 && /pagamento|pagto/i.test(desc) ? { tipo: 'pagamento' as const } : !cartao && !explicito ? { tipo: 'sem_sinal' as const } : {}) })
  }
  return linhas.length ? { origem: 'texto', linhas, naoLidas } : { erro: 'Nenhuma linha começa com uma data e termina com um valor. Copie as linhas da fatura ou do extrato e cole de novo.', resumo: resumir(texto) }
}

// ---------- entrada ----------
export type Pedido = { bytes: Uint8Array; colado?: boolean; formato?: Formato; cartao: boolean; ref: string }
/** `colunas`: CSV ainda sem as colunas indicadas; a tela pergunta. */
export function lerArquivo({ bytes, colado, formato, cartao, ref }: Pedido): Arquivo | Recusa | { colunas: string[][]; palpite: Formato; ambigua: boolean; texto: string } {
  if (!bytes.length) return { erro: 'O arquivo está vazio.' }
  if (bytes.length > MAX_ARQUIVO) return { erro: 'O arquivo passa de 1 MB. Baixe um período menor.' }
  const conferir = (a: Arquivo | Recusa): Arquivo | Recusa => 'erro' in a ? a : a.linhas.length > MAX_LINHAS ? { erro: 'O arquivo tem mais de 5.000 linhas. Baixe um período menor.' }
    : a.alvo && (a.alvo === 'cartao') !== cartao ? { erro: a.alvo === 'cartao' ? 'Este arquivo é de um cartão. Abra a fatura e importe por lá.' : 'Este arquivo é de uma conta. Abra a conta e importe por lá.' } : a
  if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') === '%PDF-') {
    const p = lerPdf(bytes), tudo = p?.map(x => x.map(t => t.t).join(' ')).join(' ') ?? ''
    if (!p || !tudo.trim()) return { erro: 'Não consegui ler este PDF: ele tem senha, é só imagem ou está cortado. Tente copiar o texto e usar "Colar texto".' }
    if (/Total da fatura em real/.test(tudo) && p.length > 1) return conferir(faturaPdf(p))
    if (/Bradesco Celular/.test(tudo) && /Docto/.test(tudo)) return conferir(extratoPdf(p))
    return { erro: 'Só sei abrir PDF do Bradesco. No Nubank, envie o OFX ou o CSV. Nos outros bancos, abra o PDF, copie o texto e use "Colar texto".' }
  }
  const texto = decodificar(bytes)
  if (/\u0000/.test(texto)) return { erro: 'Este tipo de arquivo não é aceito. Use OFX, CSV ou o PDF do Bradesco.' }
  if (/<OFX>/i.test(texto) || /^\s*OFXHEADER/i.test(texto)) return conferir(lerOfx(texto))
  if (colado) return conferir(lerTexto(texto, cartao, ref))
  const sep = formato?.separador ?? separadorDe(texto), linhas = sep ? colunas(texto, sep) : []
  if (!sep || linhas.length < 2) return { erro: 'Não reconheci o formato deste arquivo. Use OFX, CSV ou o PDF do Bradesco.', resumo: resumir(texto) }
  const extrato = extratoCsv(linhas) ?? contaNubank(linhas)
  if (extrato) return conferir(extrato)
  if (linhas.length > MAX_LINHAS + 20) return { erro: 'O arquivo tem mais de 5.000 linhas. Baixe um período menor.' }
  if (formato) return conferir(lerCsv(linhas, formato, cartao))
  const p = palpite(linhas, sep, cartao)
  if (p.data < 0 || p.valor < 0) return { erro: 'Não achei uma coluna de data e uma de valor neste arquivo.', resumo: resumir(texto) }
  return { colunas: linhas, palpite: p, ambigua: !ordemDe(linhas.map(l => l[p.data] ?? '').filter(x => DATA.test(x))), texto }
}
