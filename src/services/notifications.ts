import { prisma } from "../db.js";
import { orderConfirmationEmail } from "../emails/order-confirmation.js";
import { orderLinkEmail } from "../emails/order-link.js";
import { env } from "../env.js";
import { newAccessCode } from "../lib/access-code.js";
import { HttpError } from "../lib/errors.js";
import { sendMail } from "../lib/mailer.js";

const inFlight = new Set<Promise<void>>();

/**
 * Dispara o e-mail de confirmação em segundo plano. O webhook responde ao Stripe na hora;
 * se o SMTP estiver lento ou fora do ar, o pagamento continua confirmado do mesmo jeito.
 */
export function queueOrderConfirmation(orderId: string) {
  track(sendOrderConfirmation(orderId), orderId);
}

function track(task: Promise<unknown>, orderId: string) {
  const p = task
    .then(() => undefined)
    .catch((err) => console.error(`E-mail do pedido ${orderId}: falha inesperada`, err));
  inFlight.add(p);
  void p.finally(() => inFlight.delete(p));
}

/** Espera os envios em andamento (testes e desligamento do servidor). */
export async function settleEmails() {
  while (inFlight.size) await Promise.allSettled([...inFlight]);
}

/**
 * Envia a confirmação no máximo uma vez: "reserva" o envio marcando confirmationSentAt
 * numa atualização condicional (webhook + página + faxina podem chegar juntos).
 * Se o envio falhar, desfaz a marca para a faxina tentar de novo.
 */
export async function sendOrderConfirmation(orderId: string) {
  const { count } = await prisma.order.updateMany({
    where: { id: orderId, status: "PAID", confirmationSentAt: null, email: { not: null }, accessCode: { not: null } },
    data: { confirmationSentAt: new Date() },
  });
  if (count === 0) return false;

  try {
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: { include: { variant: { select: { product: { select: { imageUrl: true } } } } } } },
    });
    const mail = orderConfirmationEmail({
      orderId: order.id,
      accessCode: order.accessCode!,
      appUrl: env.APP_URL,
      customerName: order.customerName,
      email: order.email!,
      paidAt: order.paidAt ?? new Date(),
      totalCents: order.totalCents,
      demo: order.stripeSessionId?.startsWith("demo_") ?? false,
      address: order.shippingAddress ? JSON.parse(order.shippingAddress) : null,
      items: order.items.map((i) => ({
        name: i.productName,
        size: i.size,
        quantity: i.quantity,
        unitPriceCents: i.unitPriceCents,
        imageUrl: i.variant?.product.imageUrl ?? null,
      })),
    });
    await sendMail({ to: order.email!, ...mail });
    return true;
  } catch (err) {
    await prisma.order.update({ where: { id: orderId }, data: { confirmationSentAt: null } });
    console.error(`E-mail do pedido ${orderId} não foi enviado (nova tentativa na próxima faxina):`, (err as Error).message);
    return false;
  }
}

/** Faxina: pedidos pagos nas últimas 48h cujo e-mail falhou ganham nova tentativa. */
export async function retryUnsentConfirmations() {
  const pending = await prisma.order.findMany({
    where: {
      status: "PAID",
      confirmationSentAt: null,
      email: { not: null },
      accessCode: { not: null },
      paidAt: { gt: new Date(Date.now() - 48 * 3600_000), lt: new Date(Date.now() - 60_000) },
    },
    select: { id: true },
  });
  let sent = 0;
  for (const o of pending) if (await sendOrderConfirmation(o.id)) sent++;
  return sent;
}

/* =========================================================
   "PERDI O LINK DO MEU PEDIDO"
   ========================================================= */

/** Intervalo mínimo entre dois reenvios pedidos pelo cliente, por pedido (evita usar a loja para lotar a caixa de alguém). */
export const LINK_RESEND_COOLDOWN_MS = 10 * 60_000;
const RECOVERABLE = ["PAID", "SHIPPED", "DELIVERED"];

async function deliverOrderLink(orderId: string) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } });
  const mail = orderLinkEmail({
    orderId: order.id,
    accessCode: order.accessCode!,
    appUrl: env.APP_URL,
    status: order.status,
    totalCents: order.totalCents,
    items: order.items.map((i) => ({ name: i.productName, size: i.size, quantity: i.quantity })),
  });
  await sendMail({ to: order.email!, ...mail });
}

/**
 * Pedido do cliente: e-mail + número do pedido. Se baterem, o link vai para o e-mail DA COMPRA,
 * nunca é mostrado na tela. Quem chama sempre recebe a mesma resposta, exista o pedido ou não,
 * e o envio roda em segundo plano: nem o texto nem o tempo de resposta revelam quem comprou.
 */
export async function requestOrderLink(email: string, numberPrefix: string) {
  const wanted = email.trim().toLowerCase();
  const candidates = await prisma.order.findMany({
    where: { id: { startsWith: numberPrefix.toLowerCase() }, status: { in: RECOVERABLE }, accessCode: { not: null } },
    select: { id: true, email: true },
  });
  const match = candidates.find((o) => o.email?.trim().toLowerCase() === wanted);
  if (!match) return;

  // reserva atômica do reenvio: no máximo um a cada 10 min por pedido
  const { count } = await prisma.order.updateMany({
    where: {
      id: match.id,
      OR: [{ linkSentAt: null }, { linkSentAt: { lt: new Date(Date.now() - LINK_RESEND_COOLDOWN_MS) } }],
    },
    data: { linkSentAt: new Date() },
  });
  if (count === 0) return;

  track(
    deliverOrderLink(match.id).catch((err) =>
      console.error(`Link do pedido ${match.id} não foi reenviado:`, (err as Error).message),
    ),
    match.id,
  );
}

/**
 * Reenvio pelo painel (suporte). Sem limite de frequência, e cria o código para pedidos
 * antigos que ainda não tinham link permanente. Sempre para o e-mail da compra.
 */
export async function adminResendOrderLink(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, email: true, accessCode: true, status: true } });
  if (!order) throw new HttpError(404, "Pedido não encontrado");
  if (!order.email) throw new HttpError(409, "Este pedido não tem e-mail (o pagamento não foi concluído)");
  if (order.status === "PENDING" || order.status === "CANCELED") throw new HttpError(409, "Só pedidos pagos têm link para acompanhar");
  if (!order.accessCode) await prisma.order.update({ where: { id: orderId }, data: { accessCode: newAccessCode() } });

  try {
    await deliverOrderLink(orderId);
  } catch (err) {
    console.error(`Reenvio do link do pedido ${orderId} falhou:`, (err as Error).message);
    throw new HttpError(502, "Não foi possível enviar o e-mail agora. Confira a configuração SMTP.");
  }
  return { sentTo: order.email };
}
