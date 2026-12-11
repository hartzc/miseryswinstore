import { prisma } from "./db.js";
import { createApp } from "./app.js";
import { env, isProd } from "./env.js";
import { mailer } from "./lib/mailer.js";
import { payments } from "./lib/stripe.js";
import { retryUnsentConfirmations, settleEmails } from "./services/notifications.js";
import { sweepStaleOrders } from "./services/orders.js";

const app = createApp();

// dev: só a própria máquina acessa. Produção: todas as interfaces (a plataforma fica na frente).
const host = env.HOST ?? (isProd ? "0.0.0.0" : "127.0.0.1");

const server = app.listen(env.PORT, host, () => {
  console.log(`MiserySwin rodando em ${env.APP_URL}`);
  console.log(`Painel admin em ${env.APP_URL}/admin`);
  if (payments.mode === "demo") console.warn("Checkout em MODO DEMO: pagamentos simulados, nada é cobrado.");
  if (mailer.mode === "preview") console.log("E-mails: SMTP não configurado, salvando pré-visualizações em tmp/emails/");
});

/** Faxina de pedidos abandonados: ao subir e a cada 5 min. */
async function sweep() {
  try {
    const r = await sweepStaleOrders();
    if (r.canceled || r.paid) console.log(`Faxina: ${r.canceled} pedido(s) expirado(s), ${r.paid} confirmado(s) como pago(s).`);
    const resent = await retryUnsentConfirmations();
    if (resent) console.log(`Faxina: ${resent} e-mail(s) de confirmação reenviado(s).`);
  } catch (err) {
    console.error("Faxina falhou:", err);
  }
}
void sweep();
const sweeper = setInterval(sweep, 5 * 60 * 1000);
sweeper.unref();

async function shutdown() {
  clearInterval(sweeper);
  server.close();
  await settleEmails();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
