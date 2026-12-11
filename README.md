# MiserySwin · site e loja de merch

Site oficial e loja de merch do MiserySwin, artista do underground brasileiro. O projeto é fullstack: uma página com a estética do artista, um carrinho, checkout com Stripe e um painel para o artista gerenciar produtos, estoque e pedidos.

## Telas

![Início: MISERY SWIN com a foto do artista](docs/screenshots/home.png)

| Merch | Produto |
|---|---|
| ![Vitrine da merch com a camiseta e a pelúcia](docs/screenshots/merch.png) | ![Detalhe do produto com tamanhos e quantidade](docs/screenshots/produto.png) |

![Página do pedido depois da compra, com status e detalhes](docs/screenshots/pedido.png)

## Stack

| Camada | Tecnologia |
| --- | --- |
| Front | HTML, CSS e JavaScript puros (sem framework), responsivo |
| API | Node.js, Express 5, TypeScript |
| Banco | Prisma ORM, SQLite no desenvolvimento (PostgreSQL em produção) |
| Pagamento | Stripe Checkout (cartão e Pix) com webhooks |
| Auth admin | JWT em cookie `httpOnly`, senha com bcrypt, rate limit no login |
| Validação | Zod em toda entrada da API e nas variáveis de ambiente |
| Testes | Vitest + Supertest, banco de teste isolado |

## Decisões que valem a pena olhar

- **O preço vem do banco, nunca do navegador.** O carrinho manda só `variantId` e quantidade. O servidor recalcula tudo.
- **Estoque reservado no checkout.** Ao criar a sessão do Stripe, o estoque é decrementado numa transação com `UPDATE ... WHERE stock >= qtd`. Isso evita vender a mesma última peça duas vezes. Se o pagamento expira (30 min), falha ou o cliente volta sem pagar, o estoque é devolvido. Ver [`src/services/orders.ts`](src/services/orders.ts).
- **Webhook idempotente.** O Stripe pode reenviar eventos. Marcar como pago e cancelar só agem sobre pedidos `PENDING`, então repetir não causa efeito duplo.
- **Pix e pagamentos assíncronos.** `checkout.session.completed` só confirma se `payment_status = paid`. Pix confirma depois, via `async_payment_succeeded`.
- **Variantes com estoque próprio.** Cada tamanho (P, M, G…) é uma linha com seu estoque. Produto sem tamanho tem uma variante só.
- **Snapshot no pedido.** O item do pedido guarda nome, tamanho e preço da hora da compra. Editar ou excluir o produto depois não altera o histórico.
- **Catálogo público não expõe o estoque exato**, só se tem ou não.

## Segurança

Cobertas por testes automatizados em [`tests/security.test.ts`](tests/security.test.ts):

- **Cartões nunca passam pelo servidor.** O pagamento acontece na página do Stripe, então o site não vê nem guarda número de cartão.
- **Senhas** com bcrypt (custo 12). O login tem limite de 10 tentativas a cada 15 min por IP. O IP não pode ser forjado via `X-Forwarded-For`: o app só confia no cabeçalho quando `TRUST_PROXY` diz que há um proxy na frente.
- **Sem enumeração de e-mail:** o login demora o mesmo tempo para e-mail existente e inexistente, e a mensagem de erro é a mesma.
- **Sessão do admin** em JWT (HS256, algoritmo fixo) dentro de um cookie `httpOnly` + `SameSite=Strict` + `Secure` em produção. Cada requisição confere no banco a versão da sessão, então logout e troca de senha derrubam tokens copiados.
- **CSRF:** além do `SameSite=Strict`, toda requisição que altera dados e vem de um navegador precisa ter `Origin` igual ao do site.
- **XSS:** CSP sem scripts inline (`script-src 'self'`), todo texto dinâmico é escapado antes de virar HTML, e a imagem de produto só aceita caminhos do próprio site.
- **Uploads** só de imagens, com o conteúdo binário conferido (não basta o tipo que o navegador declara), nome gerado pelo servidor e no máximo 5 MB.
- **IDs de pedido** são UUID v4 aleatórios, não dá para adivinhar o pedido de outra pessoa.
- **Estoque** protegido contra reserva em massa por limite de checkouts por IP.
- **Erros** nunca devolvem stack trace ou mensagem interna.
- **Configuração:** em produção o servidor se recusa a subir com `JWT_SECRET` fraco, `APP_URL` sem https ou Stripe sem segredo de webhook.
- `npm audit`: 0 vulnerabilidades (dependências do Prisma CLI fixadas em versões corrigidas via `overrides`).

## Rodando localmente

Requisitos: Node 20+.

```bash
npm install
cp .env.example .env      # edite JWT_SECRET, ADMIN_EMAIL e ADMIN_PASSWORD
npm run setup             # cria o banco SQLite e cadastra os produtos e o admin
npm run dev               # http://localhost:3000
```

- Site: <http://localhost:3000>
- Painel: <http://localhost:3000/admin> (login com `ADMIN_EMAIL` e `ADMIN_PASSWORD` do `.env`)

Sem chaves do Stripe, tudo funciona, menos o botão "finalizar compra", que responde que o pagamento não está configurado.

### Ativando o pagamento (Stripe em modo teste)

1. Crie uma conta em <https://dashboard.stripe.com>, entre na **Sandbox** e copie a **Secret key** (`sk_test_...`) para `STRIPE_SECRET_KEY` no `.env`. Chaves `sk_live_` são recusadas fora de produção.
2. Instale a Stripe CLI (`winget install Stripe.StripeCli` no Windows, `brew install stripe/stripe-cli/stripe` no Mac).
3. Grave o segredo do webhook no `.env` (uma vez só):
   ```bash
   npm run stripe:secret
   ```
4. Em dois terminais:
   ```bash
   npm run dev
   npm run stripe:listen     # encaminha os webhooks do Stripe para o servidor local
   ```
5. Compre no site com o cartão de teste `4242 4242 4242 4242`, qualquer data futura e qualquer CVC. Depois do pagamento, o cliente cai em `/pedido`, que mostra o status e se atualiza sozinho.

Sem chave do Stripe, o checkout cai no **modo demonstração**, com uma página de pagamento simulada. Assim dá para rodar o projeto sem conta nenhuma.

### Confirmação do pagamento em três camadas

1. **Webhook** (`checkout.session.completed` e afins): o caminho principal.
2. **Retorno do cliente**: a página `/pedido` consulta o Stripe direto se o webhook ainda não chegou.
3. **Faxina** a cada 5 min: pedidos pendentes há mais de 30 min são conferidos no Stripe. Os pagos viram pagos, e os abandonados são expirados, com o estoque devolvido.

### E-mail de confirmação do pedido

Assim que o pagamento é confirmado (por qualquer uma das três camadas), o cliente recebe um e-mail com o número do pedido, os itens, os totais, a forma de pagamento, o endereço de entrega e um **link permanente** `/pedido?c=<código>`, que serve para acompanhar o pedido depois.

- O código tem 128 bits aleatórios, é único por pedido e impossível de adivinhar. A página que ele abre mostra só o resumo, com o e-mail mascarado e apenas a cidade.
- O envio acontece **no máximo uma vez**: uma atualização condicional em `confirmationSentAt` "reserva" o envio, mesmo que o webhook, a página e a faxina cheguem juntos.
- O envio roda em segundo plano: SMTP lento ou fora do ar nunca atrasa o webhook. Se falhar, a faxina tenta de novo por até 48 h.
- Tudo o que o cliente digitou é escapado no HTML do e-mail.
- **Perdeu o link?** Em `/pedido` (link "meu pedido" no topo do site), o cliente informa o e-mail da compra e o número do pedido. Se baterem, o link é **reenviado para o e-mail da compra**, nunca mostrado na tela. A resposta é idêntica exista o pedido ou não, e o envio roda em segundo plano, então nem o texto nem o tempo de resposta revelam quem comprou. Limites: 5 tentativas por IP a cada 15 min e 1 reenvio por pedido a cada 10 min.
- **Suporte pelo painel:** no detalhe do pedido, o botão "reenviar link para o cliente" manda o link para o e-mail da compra. Pedidos antigos, de antes do link permanente, ganham um código na hora.
- **Sem SMTP configurado**, o e-mail é salvo em `tmp/emails/` para você abrir no navegador. Para enviar de verdade, preencha `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` e `MAIL_FROM` no `.env` (Gmail com senha de app, Brevo, Resend, Outlook...). A conexão exige TLS.

## Scripts

| Comando | O que faz |
| --- | --- |
| `npm run dev` | API + site com recarga automática |
| `npm test` | Roda os testes (cria `prisma/test.db` do zero) |
| `npm run typecheck` | Checa os tipos |
| `npm run build` / `npm start` | Compila para `dist/` e roda em produção |
| `npm run db:studio` | Abre o Prisma Studio para ver o banco |
| `npm run stripe:secret` | Grava o segredo do webhook no `.env` |
| `npm run stripe:listen` | Encaminha webhooks do Stripe para o servidor local |

## API

| Método | Rota | Descrição |
| --- | --- | --- |
| GET | `/api/products` | Produtos ativos |
| GET | `/api/products/:slug` | Um produto |
| POST | `/api/checkout` | `{ items: [{ variantId, quantity }] }` → `{ orderId, url }` |
| POST | `/api/checkout/:orderId/cancel` | Cliente desistiu: libera o estoque |
| GET | `/api/orders/by-session/:sessionId` | Resumo do pedido para a página `/pedido` (e-mail mascarado, só a cidade) |
| GET | `/api/orders/by-code/:code` | O mesmo resumo, pelo link permanente enviado por e-mail |
| POST | `/api/orders/recover` | "Perdi o link": `{ email, number }` → reenvia o link para o e-mail da compra (sempre 202) |
| POST | `/api/webhooks/stripe` | Eventos do Stripe (assinatura verificada) |
| POST | `/api/admin/login` · `/logout` · GET `/me` | Sessão do admin |
| GET/POST/PUT/DELETE | `/api/admin/products` | CRUD de produtos e variantes |
| POST | `/api/admin/products/upload` | Upload de imagem (`multipart`, campo `image`) |
| GET/PATCH | `/api/admin/orders` | Lista e muda o status dos pedidos |
| POST | `/api/admin/orders/:id/resend-link` | Reenvia o link do pedido para o e-mail da compra |
| GET | `/api/admin/stats` | Faturamento, pedidos por status, estoque baixo |

## Estrutura

```
prisma/          schema do banco e seed
src/
  app.ts         monta o Express (segurança, rotas, estáticos)
  server.ts      sobe o servidor
  env.ts         valida variáveis de ambiente
  lib/           auth, erros, cliente Stripe, envio de e-mail
  emails/        templates de e-mail (HTML + texto)
  services/      regras de negócio (pedidos, estoque, produtos, notificações)
  routes/        rotas públicas, webhook e admin
public/          site e painel (servidos pelo Express)
tests/           testes de integração da API
```

## Produção

1. No `prisma/schema.prisma`, troque `provider = "sqlite"` por `"postgresql"` e aponte `DATABASE_URL` para o banco.
2. Defina `NODE_ENV=production` e `APP_URL` com o domínio `https://`. Os cookies passam a ser `secure` e as imagens aparecem no checkout do Stripe.
3. Crie o webhook no painel do Stripe apontando para `https://seu-dominio/api/webhooks/stripe` com os eventos `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` e `checkout.session.expired`.
4. `npm run build && npx prisma db push && npm run db:seed && npm start`.

As imagens enviadas pelo painel ficam em `public/uploads/`. Em hospedagens sem disco persistente, troque por um storage como S3 ou Cloudinary.
