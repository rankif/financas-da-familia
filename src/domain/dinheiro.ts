export const MAXIMO = 999_999_999
/** "R$ 1.234,56", "1234,5" ou "1234.56" em centavos; undefined se não entender. */
export function centavos(s: string, aceitaNegativo = false) {
  const m = /^([-−]?)(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(s.replace(/R\$|\s/g, '').replace(/^([-−]?\d+)\.(\d{2})$/, '$1,$2'))
  if (!m || (m[1] && !aceitaNegativo)) return
  const v = +m[2].replaceAll('.', '') * 100 + +(m[3] ?? '').padEnd(2, '0')
  return v > MAXIMO ? undefined : m[1] ? 0 - v : v
}
/** O teclado numérico do iPhone não tem o sinal de menos; por isso existe a opção "Está negativo". */
export function saldo(texto: string, negativo: boolean) {
  const v = centavos(texto, true)
  return v !== undefined && negativo ? 0 - Math.abs(v) : v
}
export const numero = (c: number) => (Math.abs(c) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })
export const reais = (c: number) => `${c < 0 ? '−\u00a0' : ''}R$\u00a0${numero(c)}`
