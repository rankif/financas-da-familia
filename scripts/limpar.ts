// Apaga os dados de teste antes do uso real, depois de guardar uma cópia. Não há como desfazer sem a cópia.
import { spawnSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { LIMPEZA } from '../src/domain/limpeza.ts'

const sair = (m: string): never => { console.error(m); process.exit(1) }
const { values } = parseArgs({ options: { remoto: { type: 'boolean' }, confirmo: { type: 'string' } } })
const onde = values.remoto ? '--remote' : '--local', qual = values.remoto ? 'do servidor' : 'deste computador'
if (values.confirmo !== 'apagar tudo') sair(`Isto apaga contas, cartões, lançamentos e recorrências ${qual}.\nPara seguir: npm run limpar -- ${values.remoto ? '--remoto ' : ''}--confirmo "apagar tudo"`)
const rodar = (...args: string[]) => { const r = spawnSync('npx', ['wrangler', 'd1', ...args], { encoding: 'utf8' }); if (r.status !== 0) sair(r.stderr || r.stdout); return r.stdout }

mkdirSync('backups', { recursive: true })
const copia = `backups/antes-de-limpar-${new Date().toISOString().replace(/[:.]/g, '-')}.sql`
rodar('export', 'financas', onde, '--output', copia)
if (!statSync(copia).size) sair('A cópia saiu vazia. Nada foi apagado.')
rodar('execute', 'financas', onde, '--json', '--command', LIMPEZA.join('; '))
console.log(`Dados ${qual} apagados. Cópia de antes: ${copia}`)
