# Finanças da família

App de finanças para dois adultos, em português: contas, cartões, faturas, recorrências e previsão de saldo. Roda em um Cloudflare Worker, com páginas prontas no servidor e banco D1. A única dependência de produção é o [Hono](https://hono.dev).

É uma cópia sem histórico de um projeto pessoal. Nomes, valores, lojas e o calendário do trabalho são fictícios.

## O que faz
- Contas, caixinhas, cartões, parcelas e faturas, com valores em centavos inteiros
- Previsão dia a dia e de 12 meses, com alerta por conta e "E se eu comprar?"
- Importação de OFX, CSV e PDF do Bradesco, que reconhece o que já foi lançado
- Lançamento por aproximação com o Apple Pay, pelo app Atalhos do iPhone
- Sugestão de categoria com o Workers AI, opcional e desligada no início
- Acesso com senha e app autenticador; sem cadastro público

## Rodar no computador
Precisa do Node.js 24 ou mais novo.

```sh
npm install
echo "CHAVE_APP=$(openssl rand -base64 32)" > .dev.vars
npm run dev                             # http://localhost:8787
npm run usuario -- criar ana "Ana"      # mostra o link de ativação
npm test
```

## Publicar
Exige o plano pago do Workers: a proteção da senha passa do limite de CPU do gratuito.

1. `npx wrangler d1 create financas` e coloque o `database_id` em `wrangler.jsonc`.
2. Configure em `wrangler.jsonc` o seu endereço (`routes`).
3. `npx wrangler secret put CHAVE_APP`
4. `npx wrangler d1 migrations apply financas --remote` e `npx wrangler deploy`
5. `npm run usuario -- criar <login> "<Nome>" --remoto --url https://seu-endereco`

O fuso é UTC−4 (`America/Manaus`) e aparece em `src/domain/dates.ts`, `src/views.ts`, `src/telas-cartoes.ts` e `public/app.js`. Os feriados locais e do trabalho são cadastrados no app.

A fonte Figtree tem licença própria, em `public/figtree-LICENSE.txt`.
