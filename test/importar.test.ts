import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generico, limparNome, categoriaPeloHistorico } from '../src/domain/categorize.ts'
import { colunas, dataDaCompra, lerArquivo, ordemDe, separarParcela, valorDe, type Arquivo, type Formato, type Pedido } from '../src/domain/importar.ts'
import { extratoFalso, faturaFalsa, type Compra } from './pdf-falso.ts'

const bytes = (s: string, enc: BufferEncoding = 'utf8') => new Uint8Array(Buffer.from(s, enc))
const ler = (b: Uint8Array | string, p: Partial<Pedido> = {}) => lerArquivo({ bytes: typeof b === 'string' ? bytes(b) : b, cartao: false, ref: '2027-01-20', ...p }) as Arquivo & { erro?: string; resumo?: string; ambigua?: boolean; palpite: Formato }
const F: Formato = { separador: ';', data: 0, valor: 2, descricao: 1, id: -1, ordem: 'dma', inverter: 0 }

test('LE-01: OFX antigo e novo dão as mesmas linhas', () => {
  const velho = 'OFXHEADER:100\nDATA:OFXSGML\n\n<OFX><BANKMSGSRSV1><BANKTRANLIST>\n<STMTTRN>\n<TRNTYPE>DEBIT\n<DTPOSTED>20270110120000[-3:BRT]\n<TRNAMT>-45.90\n<FITID>a1\n<MEMO>MERCADO &amp; CIA\n</STMTTRN>\n<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20270111<TRNAMT>1000.00<FITID>a2<NAME>SALARIO</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>1954.10<DTASOF>20270112</LEDGERBAL></BANKMSGSRSV1></OFX>'
  const novo = '<?xml version="1.0"?><OFX><BANKMSGSRSV1><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20270110</DTPOSTED><TRNAMT>-45.90</TRNAMT><FITID>a1</FITID><MEMO>MERCADO &amp; CIA</MEMO></STMTTRN><STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20270111</DTPOSTED><TRNAMT>1000.00</TRNAMT><FITID>a2</FITID><NAME>SALARIO</NAME></STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>1954.10</BALAMT><DTASOF>20270112</DTASOF></LEDGERBAL></BANKMSGSRSV1></OFX>'
  const a = ler(velho), b = ler(novo)
  assert.deepEqual(a, b)
  assert.deepEqual([a.linhas.map(l => [l.data, l.valor, l.desc]), a.total], [[['2027-01-10', -4590, 'MERCADO & CIA'], ['2027-01-11', 100000, 'SALARIO']], 195410])
})
test('LE-02: valores nos dois jeitos', () => {
  assert.deepEqual(['1.234,56', '1,234.56', '1234.56', '1234,56', 'R$ 1.234,56', '1.234,56-', '(1.234,56)', '−10', '1.234'].map(valorDe), [123456, 123456, 123456, 123456, 123456, -123456, -123456, -1000, 123400])
  for (const x of ['', 'abc', '1,2,3', '1.23.4', '12/01']) assert.equal(valorDe(x), undefined, x)
  assert.equal(ler('Data;Hist;Valor\n10/01/2027;Loja;1.234,56', { formato: F }).linhas[0].valor, 123456)
  assert.equal(ler('Data,Hist,Valor\n10/01/2027,"Loja, a boa","1,234.56"', { formato: { ...F, separador: ',' } }).linhas[0].valor, 123456)
  assert.deepEqual(colunas('a;"b;""c""";d\r\n\r\n;;\n', ';'), [['a', 'b;"c"', 'd']])
})
test('LE-03 e NB-02: acentos pelo conteúdo, não pela declaração', () => {
  const t = 'Data;Hist;Valor\n10/01/2027;Açougue;-10,00'
  assert.deepEqual([ler(bytes(t), { formato: F }).linhas[0].desc, ler(bytes(t, 'latin1'), { formato: F }).linhas[0].desc, ler('\ufeff' + t, { formato: F }).linhas[0].desc], ['Açougue', 'Açougue', 'Açougue'])
  const ofx = 'OFXHEADER:100\nCHARSET:1252\n<OFX><CREDITCARDMSGSRSV1><STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20270110</DTPOSTED><TRNAMT>5.00</TRNAMT><FITID>x</FITID><MEMO>Crédito de "Loja Pão" (Loja Pão)</MEMO></STMTTRN></CREDITCARDMSGSRSV1></OFX>'
  assert.deepEqual(ler(ofx, { cartao: true }).linhas.map(l => [l.desc, l.valor]), [['Loja Pão', 500]])
})
test('LE-04: data ambígua pergunta; com um dia maior que 12, não', () => {
  assert.deepEqual([ordemDe(['03/04/2027', '05/04/2027']), ordemDe(['03/04/2027', '25/04/2027']), ordemDe(['04/25/2027']), ordemDe(['2027-04-03'])], [undefined, 'dma', 'mda', 'amd'])
  assert.equal(ler('Data;Hist;Valor\n03/04/2027;A loja;1,00').ambigua, true)
  const r = ler('Data;Hist;Valor\n03/04/2027;A loja;1,00\n25/04/2027;B loja;2,00')
  assert.deepEqual([r.ambigua, r.palpite], [false, { ...F, inverter: 1 }])
})
test('LE-06: colar texto, com o que não foi reconhecido à vista', () => {
  const r = ler('12/01 MERCADO X 45,90\nSubtotal 45,90\n\n15 NOV Padaria 3/10 R$ 1.200,00\n16/01 Estorno Loja 10,00 -', { cartao: true, colado: true, ref: '2027-02-10' })
  assert.deepEqual(r.linhas.map(l => [l.data, l.valor, l.desc, l.parcela]), [['2027-01-12', -4590, 'MERCADO X', undefined], ['2026-11-15', -120000, 'Padaria', [3, 10]], ['2027-01-16', 1000, 'Estorno Loja', undefined]])
  assert.deepEqual(r.naoLidas, ['Subtotal 45,90'])
  assert.deepEqual(ler('12/01 Pix 45,90\n13/01 Luz 10,00 D\n14/01 Venda +5,00', { colado: true }).linhas.map(l => [l.valor, l.tipo]), [[-4590, 'sem_sinal'], [-1000, undefined], [500, undefined]])
})
test('LE-07 e PD-07: vazio, cortado, grande, de outro tipo ou de outro banco é recusado', () => {
  const pdf = faturaFalsa({ vence: '10/01/2027', cartoes: [], total: '0,00' }), ruins: [Uint8Array | string, RegExp][] = [
    ['', /vazio/], ['<OFX><STMTTRN>', /cortado/], [new Uint8Array(1024 * 1024 + 1), /1 MB/], [new Uint8Array([80, 75, 3, 4, 0, 0, 0, 1]), /não é aceito/], ['só um texto qualquer', /Não reconheci/], ['a;b\nc;d', /Não achei/],
    ['%PDF-1.4 nada', /Não consegui ler/], [Buffer.concat([pdf, Buffer.from('/Encrypt 9 0 R')]), /senha/], [pdf.slice(0, 200), /cortado/],
  ]
  for (const [b, r] of ruins) assert.match(ler(b).erro ?? 'aceitou', r)
  assert.match(ler('CC 123;Fulano de Tal\nx;y').resumo!, /^2 linhas, 2 colunas separadas por ponto e vírgula\nx 000;x x x\nx;x$/)
  assert.match(ler(Array.from({ length: 5001 }, (_, i) => `10/01/2027;Loja ${i};1,00`).join('\n'), { formato: F }).erro!, /5\.000/)
})
test('PD-07: PDF que se expande demais é recusado, sem travar', async () => {
  const { deflateSync } = await import('node:zlib'), z = deflateSync(Buffer.alloc(50_000_000, 32)).toString('latin1')
  const s = `%PDF-1.4\n1 0 obj\n<</Type/Pages/Kids[2 0 R]>>\nendobj\n2 0 obj\n<</Type/Page/Contents 3 0 R>>\nendobj\n3 0 obj\n<</Filter/FlateDecode>>stream\n${z}\nendstream\nendobj\n`, t = performance.now()
  assert.match(ler(bytes(s, 'latin1')).erro!, /Não consegui/)
  assert.ok(performance.now() - t < 1000)
})
test('LE-08: 28/12 em fatura que vence em janeiro é do ano anterior', () => {
  assert.equal(ler('28/12 LOJA 10,00\n05/01 LOJA 20,00', { cartao: true, colado: true, ref: '2027-01-10' }).linhas.map(l => l.data).join(), '2026-12-28,2027-01-05')
  assert.equal(ler('28/12 LOJA 10,00 D', { colado: true, ref: '2027-01-03' }).linhas[0].data, '2026-12-28')
})

const base = (x: Partial<Parameters<typeof faturaFalsa>[0]> = {}) => faturaFalsa({
  vence: '03/01/2027', geral: [['03/12', 'PAGTO. POR DEB EM C/C', '', '500,00', { menos: true }], ['21/12', 'CUSTO TRANS. EXTERIOR-IOF', '', '2,00']],
  cartoes: [
    { nome: 'ANA SOUZA', final: '1111', subtotal: '142,00', compras: [['29/11', 'LOJA A01/10', 'CAMPO', '100,00'], ['18/12', 'ANUIDADE DIFERENCIADA', '', '40,00', { abaixo: '08/12' }]] },
    { nome: 'ANA SOUZA', final: '2222', subtotal: '59,00', compras: [['25/06', 'MERCADO VIRTUAL06/10', 'OSASCO', '10,00'], ['23/11', 'SERVICO* FORA', 'SITE', '50,00', { dolar: '9,00' }], ['17/12', 'CLUBE', 'OSASCO', '1,00', { menos: true }]] },
    { nome: 'BRUNO SOUZA', final: '3333', subtotal: '1.200,00', compras: [['20/12', 'GELADEIRA', 'CAMPO', '1.200,00']] },
  ], total: '1.401,00', futuras: '1.100,00', ...x,
})
test('PD-01, PD-03 e PD-04: a fatura do Bradesco, com somas iguais às impressas', () => {
  const r = ler(base(), { cartao: true })
  assert.deepEqual([r.erro, r.problema, r.nota, r.total, r.vence], [undefined, undefined, undefined, 140100, '2027-01-03'])
  assert.deepEqual(r.linhas.map(l => [l.final, l.data, l.desc, l.valor, l.parcela?.join('/'), l.tipo]), [
    ['1111', '2026-12-03', 'PAGTO. POR DEB EM C/C', 50000, undefined, 'pagamento'], ['1111', '2026-12-21', 'CUSTO TRANS. EXTERIOR-IOF', -200, undefined, undefined],
    ['1111', '2026-11-29', 'LOJA A', -10000, '1/10', undefined], ['1111', '2026-12-18', 'ANUIDADE DIFERENCIADA', -4000, '8/12', undefined],
    ['2222', '2026-06-25', 'MERCADO VIRTUAL', -1000, '6/10', undefined], ['2222', '2026-11-23', 'SERVICO* FORA', -5000, undefined, undefined], ['2222', '2026-12-17', 'CLUBE', 100, undefined, undefined],
    ['3333', '2026-12-20', 'GELADEIRA', -120000, undefined, undefined]])
  assert.equal(r.linhas[3].base, '2026-05-18')
  assert.deepEqual(r.finais, [{ final: '1111', nome: 'ANA SOUZA' }, { final: '2222', nome: 'ANA SOUZA' }, { final: '3333', nome: 'BRUNO SOUZA' }])
})
test('PD-02: total ou subtotal diferente da soma é apontado', () => {
  assert.match(ler(base({ total: '1.411,00' }), { cartao: true }).problema!, /somam R\$ 1\.401,00, e a fatura diz R\$ 1\.411,00\. Diferença de R\$ 10,00/)
  const cartoes = [{ nome: 'ANA', final: '1111', subtotal: '11,00', compras: [['20/12', 'A LOJA', '', '10,00']] as Compra[] }, { nome: 'ANA', final: '2222', subtotal: '10,00', compras: [['20/12', 'B LOJA', '', '11,00']] as Compra[] }]
  assert.match(ler(faturaFalsa({ vence: '03/01/2027', cartoes, total: '21,00' }), { cartao: true }).problema!, /final 1111/)
  assert.match(ler(base({ futuras: '1,00' }), { cartao: true }).nota!, /parcelas que faltam/)
  assert.match(ler(base()).erro!, /é de um cartão/)
})
const MOVS: Parameters<typeof extratoFalso>[0]['movs'] = [['25/11/2026', 'TED C SAL P/ C CORRENTE', 'REMET.ANA SOUZA DA SI', '0100003', '1.000,00', '', '1.100,00'], ['25/11/2026', 'PIX ENVIADO', 'DES: Ana Souza da Sil 25/11', '0100001', '', '300,00', '800,00'], ['03/12/2026', 'GASTOS CARTAO DE CREDITO', '', '0100002', '', '500,00', '300,00'], ['07/12/2026', 'CONTA DE LUZ', 'ENERGIA/XX-00010203040', '0100004', '', '50,00', '250,00']]
test('Extrato do Bradesco: PDF e CSV dão as mesmas linhas, e só o PDF tem os nomes', () => {
  const p = ler(extratoFalso({ nome: 'ANA SOUZA', movs: MOVS, totais: ['1.000,00', '850,00', '250,00'] }))
  const c = ler(`\ufeffExtrato de: Ag: 1 | Conta: 2;;;;;\nData;Histórico;Docto.;Crédito (R$);Débito (R$);Saldo (R$)\n${MOVS.map(m => [m[0], m[1], +m[3], m[4] || ' ', m[5] || ' ', m[6]].join(';')).join('\n')}\n;;;;;\nOs dados acima;;;;;\nData;Histórico;Docto.;Crédito (R$);Débito (R$);\n01/02/2027;OUTRA COISA;1;9,00; ;\n`)
  assert.deepEqual([p.erro, p.problema, c.problema, p.titular, p.total, c.total], [undefined, undefined, undefined, 'ANA SOUZA', 25000, 25000])
  const x = (a: Arquivo) => a.linhas.map(l => [l.data, l.valor, l.id])
  assert.deepEqual(x(p), x(c))
  assert.deepEqual(p.linhas.map(l => l.desc), ['TED C SAL P/ C CORRENTE: ANA SOUZA DA SI', 'PIX ENVIADO: Ana Souza da Sil', 'GASTOS CARTAO DE CREDITO', 'CONTA DE LUZ: ENERGIA/XX'])
  assert.match(c.nota!, /não diz para quem/)
})
test('EX-02: saldo que não segue o anterior mostra onde quebrou', () => {
  const movs = MOVS.with(2, [...MOVS[2].slice(0, 6), '301,00'] as never)
  assert.match(ler(extratoFalso({ nome: 'ANA', movs, totais: ['1.000,00', '850,00', '250,00'] })).problema!, /linha de 03\/12\/2026/)
  assert.match(ler(extratoFalso({ nome: 'ANA', movs: MOVS, totais: ['1.000,00', '851,00', '250,00'] })).problema!, /totais/)
})
test('NB-03: data da compra dentro do identificador, só se combinar com a parcela', () => {
  const em = (d: string) => Math.floor(Date.parse(`${d}T12:00:00-04:00`) / 1000).toString(16) + '-aaaa'
  assert.deepEqual(dataDaCompra('2026-11-27', 5, em('2026-08-08')), { base: '2026-08-08', aprox: false })
  assert.deepEqual(dataDaCompra('2026-11-27', 5, em('2026-11-20')), { base: '2026-07-27', aprox: true })
  assert.deepEqual(dataDaCompra('2026-11-27', 5, 'abc'), { base: '2026-07-27', aprox: true })
})
test('Parcela no fim do nome', () => {
  assert.deepEqual(['LOJA A01/10', 'Loja - Parcela 5/7', 'LOJA PARC 3 de 10', 'LOJA 12/01', 'LOJA 1/1', 'Tms 12 de', '02/03'].map(x => { const r = separarParcela(x); return [r.desc, r.parcela?.join('/')] }),
    [['LOJA A', '1/10'], ['Loja', '5/7'], ['LOJA', '3/10'], ['LOJA 12/01', undefined], ['LOJA 1/1', undefined], ['Tms 12 de', undefined], ['02/03', '2/3']])
})
test('PD-06, NB-06 e EX-03: cidade, intermediário e texto genérico não ligam uma loja a outra', () => {
  const h = [['LOJA AZUL PORTO ALEGRE', 1], ['Paypal *Zeta', 2], ['PIX ENVIADO', 3], ['Porto Alegre', 4]].map(([n, category_id]) => ({ name_key: limparNome(n as string), category_id: category_id as number })), c = (n: string) => categoriaPeloHistorico(limparNome(n), h)
  assert.deepEqual(['PADARIA PORTO ALEGRE', 'LOJA AZUL PORTO ALEG', 'LOJA AZUL', 'Paypal *Omega', 'PAYPAL *ZETA', 'PIX ENVIADO', 'Pix', 'PORTO ALEGRE'].map(c), [null, 1, 1, null, 2, null, null, 4])
  assert.deepEqual(['pix enviado', 'ted', 'pix code dinamico', 'pix enviado ana', 'ted sal corrente'].map(generico), [true, true, true, false, false])
})
test('Arquivos feitos para travar terminam rápido', () => {
  const pagina = (c: string) => bytes(`%PDF-1.4\n1 0 obj\n<</Type/Pages/Kids[2 0 R]>>\nendobj\n2 0 obj\n<</Type/Page/Contents 3 0 R>>\nendobj\n3 0 obj\n<<>>stream\n${c}\nendstream\nendobj\n`, 'latin1'), n = 300_000
  const hostis: [string, Uint8Array | string, boolean?][] = [
    ['colchetes', pagina('['.repeat(n))], ['dígitos', pagina('1'.repeat(n))], ['números', pagina('1 '.repeat(n))], ['barras', pagina('/a '.repeat(n))], ['parênteses', pagina('('.repeat(n))], ['espaços', pagina('(a)' + ' '.repeat(n))], ['menores', pagina('<'.repeat(n))],
    ['objetos', '%PDF-1.4\n' + '1 0 obj '.repeat(120_000)], ['filhos', `%PDF-1.4\n1 0 obj\n<</Type/Pages/Kids[${'1 0 R '.repeat(150_000)}]>>\nendobj`], ['conteúdo repetido', pagina('x').length ? bytes(`%PDF-1.4\n1 0 obj\n<</Type/Pages/Kids[2 0 R]>>\nendobj\n2 0 obj\n<</Type/Page/Contents[${'3 0 R '.repeat(8000)}]>>\nendobj\n3 0 obj\n<<>>stream\n${'x'.repeat(200_000)}\nendstream\nendobj`) : ''],
    ['hifens', `10/01 ${'-'.repeat(n)} 5,00`, true], ['espaços colados', `10/01 ${' '.repeat(n)}x`, true], ['um a um', '1 '.repeat(n), true], ['aspas', '"'.repeat(n)], ['ofx', `<OFX>${'<STMTTRN>'.repeat(60_000)}</OFX>`], ['ofx hifens', `<OFX><CREDITCARDMSGSRSV1><STMTTRN><DTPOSTED>20270110<TRNAMT>-5.00<MEMO>${'-'.repeat(n)}</OFX>`],
  ]
  for (const [nome, x, colado] of hostis) { const t = performance.now(); ler(x, { colado, cartao: true }); const ms = performance.now() - t; assert.ok(ms < 1000, `${nome}: ${Math.round(ms)} ms`) }
})
