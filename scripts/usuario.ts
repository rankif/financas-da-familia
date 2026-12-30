// Cria um usuário ou refaz o acesso de quem perdeu tudo. Mostra um link de ativação válido por 24 horas.
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { hashToken, novoToken } from '../src/auth.ts'

const sair = (m: string): never => { console.error(m); process.exit(1) }
const { positionals: [acao, login = '', nome = ''], values } = parseArgs({ allowPositionals: true, options: { remoto: { type: 'boolean' }, url: { type: 'string' } } })
if (!['criar', 'redefinir'].includes(acao) || (acao === 'criar' && !nome.trim()))
  sair('Uso:\n  npm run usuario -- criar <login> "<Nome>"\n  npm run usuario -- redefinir <login>\nNo app publicado, acrescente: --remoto --url https://endereco-do-app')
if (!/^[a-z0-9._-]{3,30}$/.test(login)) sair('O login deve ter de 3 a 30 letras minúsculas, números, ponto, hífen ou sublinhado.')
if (!values.remoto !== !values.url) sair('Use --remoto e --url juntos: o primeiro escolhe o banco publicado, o segundo monta o link.')

const rodar = (sql: string) => {
  const r = spawnSync('npx', ['wrangler', 'd1', 'execute', 'financas', values.remoto ? '--remote' : '--local', '--json', '--command', sql], { encoding: 'utf8' })
  if (r.status !== 0) sair(/UNIQUE/.test(r.stdout + r.stderr) ? 'Esse login já existe.' : r.stderr || r.stdout)
  return JSON.parse(r.stdout) as { results: { id: number }[] }[]
}
const t = Math.floor(Date.now() / 1000), token = novoToken(), quem = `(SELECT id FROM users WHERE login = '${login}')`

if (acao === 'criar') rodar(`INSERT INTO users (name, login, created_at) VALUES ('${nome.trim().replaceAll("'", "''")}', '${login}', ${t})`)
else if (!rodar(`SELECT id FROM users WHERE login = '${login}'`)[0].results.length) sair('Não encontrei esse login.')

rodar([
  `UPDATE users SET password_hash = NULL, totp_secret_enc = NULL, activated_at = NULL WHERE login = '${login}'`,
  `DELETE FROM sessions WHERE user_id = ${quem}`,
  `DELETE FROM recovery_codes WHERE user_id = ${quem}`,
  `DELETE FROM activations WHERE user_id = ${quem}`,
  `UPDATE api_keys SET revoked_at = ${t} WHERE user_id = ${quem} AND revoked_at IS NULL`,
  `INSERT INTO activations (token_hash, user_id, expires_at) VALUES ('${hashToken(token)}', ${quem}, ${t + 86400})`,
].join('; '))
console.log(`Link de ativação de ${login}, válido por 24 horas e de uso único:\n${values.url?.replace(/\/$/, '') ?? 'http://localhost:8787'}/ativar/${token}`)
