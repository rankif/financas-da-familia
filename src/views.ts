import { html, raw } from 'hono/html'
import type { Sessao } from './auth.ts'
import { arquivo, temaAtual } from './comum.ts'

export const APP = 'Finanças'
export type H = ReturnType<typeof html> | ''

const desenhos = {
  inicio: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  lancamentos: '<path d="M5 6h14M5 12h14M5 18h9"/>',
  novo: '<path d="M12 5v14M5 12h14"/>',
  cartoes: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18M7 15h3"/>',
  previsao: '<path d="M4 18l5-6 4 3 7-9M15 6h5v5"/>',
  contas: '<path d="M4 9l8-5 8 5M5 9v9M10 9v9M14 9v9M19 9v9M3 20h18"/>',
  recorrencias: '<path d="M4 11a8 8 0 0114-5l2 2M20 4v4h-4M20 13a8 8 0 01-14 5l-2-2M4 20v-4h4"/>',
  seguranca: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>',
}
const icone = (n: keyof typeof desenhos) => raw(`<svg viewBox="0 0 24 24" aria-hidden="true">${desenhos[n]}</svg>`)

const pagina = (titulo: string, classe: string, corpo: H, usuario = 0) => { const tema = temaAtual(); return html`<!DOCTYPE html>
<html lang="pt-BR" ${tema === 'auto' ? '' : raw(`data-tema="${tema}"`)}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${titulo} · ${APP}</title>
${tema === 'auto' ? raw('<meta name="theme-color" content="#f5f6f5" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#141917" media="(prefers-color-scheme:dark)">') : raw(`<meta name="theme-color" content="${tema === 'claro' ? '#f5f6f5' : '#141917'}">`)}
<link rel="preload" href="/figtree.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${arquivo('/acesso.css')}">${usuario ? raw(`<link rel="stylesheet" href="${arquivo('/app.css')}">`) : ''}
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icone-192.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<script src="${arquivo('/acesso.js')}" defer></script>${usuario ? raw(`<script src="${arquivo('/app.js')}" defer></script>`) : ''}
</head>
<body class="${classe}" ${usuario ? raw(`data-usuario="${usuario}"`) : ''}>${corpo}</body>
</html>` }

/** Telas sem menu: entrar, código e ativação. */
export const telaAcesso = (titulo: string, corpo: H) => pagina(titulo, 'acesso', html`<main><p class="marca">${APP}</p><h1>${titulo}</h1>${corpo}</main>`)

const itens = [['/', 'inicio', 'Início'], ['/lancamentos', 'lancamentos', 'Lançamentos'], ['/novo', 'novo', 'Novo lançamento'], ['/cartoes', 'cartoes', 'Cartões'], ['/previsao', 'previsao', 'Previsão'], ['/contas', 'contas', 'Contas'], ['/recorrencias', 'recorrencias', 'Recorrências'], ['/seguranca', 'seguranca', 'Segurança']] as const

export const tela = (s: Sessao, titulo: string, rota: string, corpo: H) => pagina(titulo, 'app', html`
<nav aria-label="Principal"><p class="marca">${APP}</p>${itens.map(([href, id, nome]) => html`<a href="${href}" class="${id}" ${rota === href ? raw('aria-current="page"') : ''}>${icone(id)}<span>${nome}</span></a>`)}</nav>
<main><header><h1>${titulo}</h1><a class="quem" href="/menu" aria-label="Menu de ${s.name}">${[...s.name][0]}</a></header><div id="pendentes"></div>${corpo}</main>`, s.user_id)

export const aviso = (texto: string | undefined, tipo: 'erro' | 'certo' = 'erro') => texto ? html`<p class="aviso ${tipo}" role="${tipo === 'erro' ? 'alert' : 'status'}">${texto}</p>` : ''

const senha = (id: string, rotulo: string, auto: string, dica = '') => html`<label for="${id}">${rotulo}</label>
<div class="senha"><input id="${id}" name="${id}" type="password" autocomplete="${auto}" maxlength="256" required ${dica ? raw(`aria-describedby="${id}-dica"`) : ''}><button type="button" data-mostrar="${id}" aria-pressed="false" hidden>Mostrar</button></div>
${dica ? html`<p class="dica" id="${id}-dica">${dica}</p>` : ''}`

const totp = (foco = false) => html`<label for="codigo">Código de 6 dígitos</label>
<input id="codigo" name="codigo" class="codigo" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required ${foco ? raw('autofocus') : ''}>`

export const entrar = (login = '', erro?: string) => telaAcesso('Entrar', html`${aviso(erro)}
<form method="post" action="/entrar">
<label for="login">Login</label><input id="login" name="login" value="${login}" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="30" required>
${senha('senha', 'Senha', 'current-password')}
<button class="botao">Entrar</button></form>`)

export const codigo = (recuperacao: boolean, erro?: string) => telaAcesso(recuperacao ? 'Código de recuperação' : 'Confirme que é você', html`
<p>${recuperacao ? 'Digite um dos 10 códigos que você guardou. Cada um vale uma vez.' : 'Abra o app autenticador e digite o código que aparece agora.'}</p>${aviso(erro)}
<form method="post" action="/codigo">
${recuperacao ? html`<label for="recuperacao">Código</label><input id="recuperacao" name="recuperacao" class="codigo" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="14" required autofocus>` : totp(true)}
<button class="botao">Continuar</button></form>
<p><a href="${recuperacao ? '/codigo' : '/codigo?recuperacao=1'}">${recuperacao ? 'Usar o app autenticador' : 'Usar código de recuperação'}</a></p><p><a href="/entrar">Voltar</a></p>`)

const DICA_SENHA = 'Pelo menos 12 caracteres, sem conter o seu login. Uma frase curta funciona bem.'

export const ativarSenha = (nome: string, login: string, token: string, erro?: string) => telaAcesso(`Olá, ${nome}`, html`
<p class="passo">Passo 1 de 3</p><p>Crie a sua senha. Seu login é <strong>${login}</strong>.</p>${aviso(erro)}
<form method="post" action="/ativar/${token}"><input type="hidden" name="username" autocomplete="username" value="${login}">
${senha('senha', 'Senha', 'new-password', DICA_SENHA)}<button class="botao">Continuar</button></form>`)

const ligar = (login: string, segredo: string) => html`<p>Toque no botão para adicionar a conta ao app autenticador (Senhas, Google Authenticator ou outro). Se nada abrir, copie a chave e cole no app.</p>
<a class="botao2" href="${`otpauth://totp/${encodeURIComponent(APP)}:${login}?secret=${segredo}&issuer=${encodeURIComponent(APP)}&algorithm=SHA1&digits=6&period=30`}">Abrir no app autenticador</a>
<div class="chave"><code id="chave">${segredo.replace(/(.{4})(?=.)/g, '$1 ')}</code><button type="button" data-copiar="chave" hidden>Copiar</button></div>`

export const ativarTotp = (login: string, token: string, segredo: string, erro?: string) => telaAcesso('Ligue o autenticador', html`
<p class="passo">Passo 2 de 3</p>${ligar(login, segredo)}${aviso(erro)}
<form method="post" action="/ativar/${token}/codigo">${totp()}<button class="botao">Continuar</button></form>`)

const listaCodigos = (codigos: string[], volta: string) => html`<p>Guarde estes códigos em um lugar seguro, fora do celular. Cada um substitui o autenticador uma vez. <strong>Eles não aparecem de novo.</strong></p>
<pre id="codigos">${codigos.join('\n')}</pre><button type="button" class="botao2" data-copiar="codigos" hidden>Copiar códigos</button>
<form method="get" action="${volta}"><label class="marcar"><input type="checkbox" required> Já guardei os códigos</label><button class="botao">Continuar</button></form>`

export const ativarCodigos = (codigos: string[]) => telaAcesso('Guarde os códigos', html`<p class="passo">Passo 3 de 3</p>${listaCodigos(codigos, '/')}`)
export const codigosNovos = (codigos: string[]) => telaAcesso('Novos códigos', html`<p>Os códigos antigos deixaram de valer.</p>${listaCodigos(codigos, '/seguranca')}`)

export const linkInvalido = () => telaAcesso('Este link não vale mais', html`<p>Ele venceu, já foi usado ou está incompleto. Peça um link novo a quem cuida do app.</p><p><a href="/entrar">Já tenho acesso</a></p>`)
export const erro = (titulo: string, texto: string) => telaAcesso(titulo, html`<p>${texto}</p><p><a href="/">Ir para o Início</a></p>`)

export const confirmar = (s: Sessao, destino: string, falha?: string) => tela(s, 'Confirme a senha', '/seguranca', html`<section class="cartao"><p>Por segurança, digite a sua senha para continuar.</p>${aviso(falha)}
<form method="post" action="/seguranca/confirmar"><input type="hidden" name="destino" value="${destino}">${senha('senha', 'Senha', 'current-password')}<button class="botao">Continuar</button></form><p><a href="/seguranca">Cancelar</a></p></section>`)

export const trocarSenha = (s: Sessao, falha?: string) => tela(s, 'Trocar senha', '/seguranca', html`<section class="cartao"><p>Os outros aparelhos serão desconectados.</p>${aviso(falha)}
<form method="post" action="/seguranca/senha"><input type="hidden" name="username" autocomplete="username" value="${s.login}">${senha('senha', 'Nova senha', 'new-password', DICA_SENHA)}<button class="botao">Trocar senha</button></form><p><a href="/seguranca">Cancelar</a></p></section>`)

export const trocarTotp = (s: Sessao, segredo: string, falha?: string) => tela(s, 'Trocar autenticador', '/seguranca', html`<section class="cartao"><p>O autenticador atual continua valendo até você confirmar o novo. Os outros aparelhos serão desconectados.</p>${ligar(s.login, segredo)}${aviso(falha)}
<form method="post" action="/seguranca/autenticador">${totp()}<button class="botao">Trocar autenticador</button></form><p><a href="/seguranca">Cancelar</a></p></section>`)

const quando = (t: number) => new Date(t * 1000).toLocaleString('pt-BR', { timeZone: 'America/Manaus', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

export const seguranca = (s: Sessao, sessoes: Sessao[], restantes: number, feito?: string) => tela(s, 'Segurança', '/seguranca', html`${aviso(feito, 'certo')}
<section class="cartao"><h2>Acesso de ${s.name}</h2><a class="linha" href="/seguranca/senha">Trocar senha</a><a class="linha" href="/seguranca/autenticador">Trocar autenticador</a><a class="linha" href="/seguranca/apple-pay">Lançar pelo Apple Pay</a></section>
<section class="cartao"><h2>Códigos de recuperação</h2><p>${restantes === 1 ? 'Resta 1 código' : `Restam ${restantes} códigos`}.${restantes < 4 ? ' Vale a pena gerar novos.' : ''}</p>
<form method="post" action="/seguranca/codigos"><button class="botao2">Gerar novos códigos</button></form></section>
<section class="cartao"><h2>Aparelhos conectados</h2><ul>${sessoes.map(x => html`<li><div>${x.device}${x.token_hash === s.token_hash ? ' (este)' : ''}<small>Último uso: ${quando(x.last_seen_at)}</small></div>
${x.token_hash === s.token_hash ? '' : html`<form method="post" action="/seguranca/encerrar"><input type="hidden" name="sessao" value="${x.token_hash}"><button class="texto" aria-label="Desconectar ${x.device}">Desconectar</button></form>`}</li>`)}</ul></section>
<form method="post" action="/sair" id="sair"><button class="botao2">Sair deste aparelho</button></form>`)

