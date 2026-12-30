// Não dizem qual é a loja: a cidade (também cortada, como vem na fatura) e quem só intermedeia o pagamento.
const CIDADE = /\bcampo gran(de)?\b/g, INTERMEDIARIO = /\b(paypal|nupay|mercado ?pago?|pagseguro|hotmart|htm|infpay|vindi|ifd|dl|boleto)\b/g
/** Nome limpo: sem acentos, números, códigos, cidade, intermediários e palavras de até 2 letras. */
export const limparNome = (s: string) => {
  const palavras = s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    // "PIX0312 Maria": o número colado não pode levar a sigla junto.
    .replace(/(^|[^a-z0-9])(pix|ted|doc)(?=\d)/g, '$1$2 ').split(/[^a-z0-9]+/).filter(p => p.length > 1 && !/\d/.test(p)).join(' ')
  const curtas = (x: string) => x.split(' ').filter(p => p.length > 2).join(' ')
  return curtas(palavras.replace(CIDADE, ' ').replace(INTERMEDIARIO, ' ')) || curtas(palavras)
}

/** Traz nome de pessoa: metade igual ("Pix", o sobrenome) não diz nada sobre o gasto. */
const TRANSFERENCIA = /(^| )(pix|ted |ted$|doc |doc$|transf)/
const SEM_NOME = new Set(['pix', 'ted', 'doc', 'transf', 'transferencia', 'transferencias', 'enviado', 'enviada', 'recebido', 'recebida', 'code', 'qrcode', 'dinamico', 'estatico', 'eletronica', 'conta', 'contas', 'corrente', 'entre', 'compra', 'pagamento', 'debito', 'credito', 'cartao', 'boleto'])
/** Texto do banco que não diz de quem é ("PIX ENVIADO"): um não ensina a categoria do outro. */
export const generico = (nome: string) => nome.split(' ').every(p => SEM_NOME.has(p))
const proprias = (nome: string) => nome.split(' ').filter(p => p && !SEM_NOME.has(p))
/** Os dois nomes são da mesma loja ou pessoa: mais da metade das palavras do menor aparece no outro. Entre pessoas, o primeiro nome tem de ser igual. */
export const combina = (a: string, b: string) => {
  const x = proprias(a), y = new Set(proprias(b)), menor = Math.min(new Set(x).size, y.size)
  return menor > 0 && new Set(x.filter(p => y.has(p))).size * 2 > menor && (!(TRANSFERENCIA.test(a) && TRANSFERENCIA.test(b)) || x[0] === [...y][0])
}

export type Exemplo = { name_key: string; category_id: number }
/** `historico` vem do mais recente para o mais antigo e só com escolhas feitas por alguém. Preparado uma vez, serve a muitos nomes. */
export function classificador(historico: Exemplo[]) {
  const iguais = new Map<string, number>(), porPalavra = new Map<string, { id: number; palavras: Set<string> }[]>(), feitos = new Map<string, number | null>()
  for (const h of historico) {
    if (iguais.has(h.name_key)) { if (iguais.get(h.name_key) === h.category_id) continue } else iguais.set(h.name_key, h.category_id)
    if (TRANSFERENCIA.test(h.name_key)) continue
    const x = { id: h.category_id, palavras: new Set(h.name_key.split(' ').filter(Boolean)) }
    for (const p of x.palavras) { const l = porPalavra.get(p); if (l) l.push(x); else porPalavra.set(p, [x]) }
  }
  const achar = (nome: string) => {
    if (!nome || generico(nome)) return null
    const igual = iguais.get(nome)
    if (igual !== undefined) return igual
    if (TRANSFERENCIA.test(nome)) return null
    const palavras = new Set(nome.split(' ')), pontos = new Map<number, number>()
    for (const h of new Set([...palavras].flatMap(p => porPalavra.get(p) ?? []))) {
      const nota = [...palavras].filter(p => h.palavras.has(p)).length / Math.max(palavras.size, h.palavras.size)
      if (nota >= 0.5) pontos.set(h.id, Math.max(nota, pontos.get(h.id) ?? 0))
    }
    const [melhor, segundo] = [...pontos].sort((a, b) => b[1] - a[1])
    return melhor && melhor[1] >= 2 * (segundo?.[1] ?? 0) ? melhor[0] : null
  }
  return (nome: string) => { if (!feitos.has(nome)) feitos.set(nome, achar(nome)); return feitos.get(nome)! }
}
export const categoriaPeloHistorico = (nome: string, historico: Exemplo[]) => classificador(historico)(nome)
