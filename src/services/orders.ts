import type Stripe from "stripe";
import { prisma } from "../db.js";
import { env } from "../env.js";
import { ACCESS_CODE_RE, newAccessCode } from "../lib/access-code.js";
import { HttpError } from "../lib/errors.js";
import { orderNumber } from "../lib/format.js";
import { payments, stripe } from "../lib/stripe.js";
import { queueOrderConfirmation } from "./notifications.js";

export const ORDER_STATUSES = ["PENDING", "PAID", "SHIPPED", "DELIVERED", "CANCELED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export { ACCESS_CODE_RE };

export type CartLine = { variantId: string; quantity: number };

const CHECKOUT_TTL_SECONDS = 30 * 60; // mínimo aceito pelo Stripe


/** Junta linhas repetidas da mesma variante. */
function mergeLines(lines: CartLine[]) {
  const map = new Map<string, number>();
  for (const l of lines) map.set(l.variantId, (map.get(l.variantId) ?? 0) + l.quantity);
  return [...map].map(([variantId, quantity]) => ({ variantId, quantity }));
}

/**
 * Cria o pedido PENDING e reserva o estoque numa única transação.
 * O preço vem sempre do banco, nunca do navegador.
 */
export async function createPendingOrder(rawLines: CartLine[]) {
  const lines = mergeLines(rawLines);

  return prisma.$transaction(async (tx) => {
    const variants = await tx.variant.findMany({
      where: { id: { in: lines.map((l) => l.variantId) } },
      include: { product: true },
    });

    const items = lines.map((line) => {
      const v = variants.find((x) => x.id === line.variantId);
      if (!v || !v.product.active) throw new HttpError(400, "Produto indisponível", { variantId: line.variantId });
      return {
        variantId: v.id,
        productName: v.product.name,
        size: v.size,
        unitPriceCents: v.product.priceCents,
        quantity: line.quantity,
        imageUrl: v.product.imageUrl,
      };
    });

    // reserva: só decrementa se ainda houver estoque suficiente
    for (const item of items) {
      const { count } = await tx.variant.updateMany({
        where: { id: item.variantId, stock: { gte: item.quantity } },
        data: { stock: { decrement: item.quantity } },
      });
      if (count === 0) {
        const label = item.size ? `${item.productName} (${item.size})` : item.productName;
        throw new HttpError(409, `Sem estoque suficiente: ${label}`, { variantId: item.variantId });
      }
    }

    const order = await tx.order.create({
      data: {
        accessCode: newAccessCode(),
        totalCents: items.reduce((s, i) => s + i.unitPriceCents * i.quantity, 0),
        items: {
          create: items.map(({ imageUrl: _img, ...i }) => i),
        },
      },
      include: { items: true },
    });

    return { order, items };
  });
}

/** Devolve o estoque dos itens do pedido. */
async function restoreStock(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], orderId: string) {
  const items = await tx.orderItem.findMany({ where: { orderId } });
  for (const item of items) {
    if (!item.variantId) continue;
    await tx.variant.update({
      where: { id: item.variantId },
      data: { stock: { increment: item.quantity } },
    });
  }
}

/** Cancela um pedido PENDING e libera o estoque. Idempotente. */
export async function cancelPendingOrder(orderId: string) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, status: "PENDING" },
      data: { status: "CANCELED" },
    });
    if (count > 0) await restoreStock(tx, orderId);
    return count > 0;
  });
}

/** Mudança de status pelo admin. Cancelar um pedido pago também devolve o estoque. */
export async function setOrderStatus(orderId: string, status: OrderStatus) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) throw new HttpError(404, "Pedido não encontrado");
    if (order.status === status) return order;
    if (order.status === "CANCELED") throw new HttpError(409, "Pedido cancelado não pode ser reaberto");

    if (status === "CANCELED") await restoreStock(tx, orderId);
    return tx.order.update({
      where: { id: orderId },
      data: { status, ...(status === "PAID" && !order.paidAt ? { paidAt: new Date() } : {}) },
    });
  });
}

/** Cria a sessão do Stripe Checkout para um carrinho. */
export async function startCheckout(lines: CartLine[]) {
  if (payments.mode === "demo") return startDemoCheckout(lines);
  if (!stripe) throw new HttpError(503, "Pagamento ainda não configurado");

  const { order, items } = await createPendingOrder(lines);
  const canShowImages = env.APP_URL.startsWith("https://");

  try {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      locale: "pt-BR",
      client_reference_id: order.id,
      metadata: { orderId: order.id },
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_TTL_SECONDS,
      shipping_address_collection: { allowed_countries: ["BR"] },
      phone_number_collection: { enabled: true },
      line_items: items.map((i) => ({
        quantity: i.quantity,
        price_data: {
          currency: "brl",
          unit_amount: i.unitPriceCents,
          product_data: {
            name: i.size ? `${i.productName} (${i.size})` : i.productName,
            ...(canShowImages && i.imageUrl ? { images: [new URL(i.imageUrl, env.APP_URL).href] } : {}),
          },
        },
      })),
      success_url: `${env.APP_URL}/pedido?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${env.APP_URL}/?pedido=cancelado&order=${order.id}`,
    });

    await prisma.order.update({ where: { id: order.id }, data: { stripeSessionId: session.id } });
    return { orderId: order.id, url: session.url };
  } catch (err) {
    await cancelPendingOrder(order.id);
    throw err;
  }
}

type PaymentInfo = {
  email: string | null;
  customerName: string | null;
  shippingAddress: object | null;
  totalCents?: number;
  stripePaymentId: string | null;
};

/** PENDING -> PAID com os dados do cliente. Idempotente: pedido já pago/cancelado não muda. */
async function applyPayment(orderId: string, info: PaymentInfo, extraWhere: { stripeSessionId?: { startsWith: string } } = {}) {
  const { count } = await prisma.order.updateMany({
    where: { id: orderId, status: "PENDING", ...extraWhere },
    data: {
      status: "PAID",
      paidAt: new Date(),
      email: info.email,
      customerName: info.customerName,
      shippingAddress: info.shippingAddress ? JSON.stringify(info.shippingAddress) : null,
      totalCents: info.totalCents,
      stripePaymentId: info.stripePaymentId,
    },
  });
  if (count > 0) queueOrderConfirmation(orderId); // em segundo plano: e-mail nunca atrasa nem derruba o webhook
  return count > 0;
}

/** Marca o pedido como pago a partir da sessão do Stripe. Idempotente. */
export async function markOrderPaid(session: Stripe.Checkout.Session) {
  const orderId = session.metadata?.orderId ?? session.client_reference_id;
  if (!orderId) return false;

  const shipping = session.collected_information?.shipping_details ?? null;
  return applyPayment(orderId, {
    email: session.customer_details?.email ?? null,
    customerName: shipping?.name ?? session.customer_details?.name ?? null,
    shippingAddress: shipping?.address ?? null,
    totalCents: session.amount_total ?? undefined,
    stripePaymentId: typeof session.payment_intent === "string" ? session.payment_intent : null,
  });
}

/* =========================================================
   MODO DEMO: pagamento simulado, sem Stripe
   ========================================================= */
export const DEMO_PREFIX = "demo_";

async function startDemoCheckout(lines: CartLine[]) {
  const { order } = await createPendingOrder(lines);
  await prisma.order.update({ where: { id: order.id }, data: { stripeSessionId: `${DEMO_PREFIX}${order.id}` } });
  return { orderId: order.id, url: `/checkout-demo?order=${order.id}`, demo: true };
}

export async function getDemoOrder(orderId: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, stripeSessionId: { startsWith: DEMO_PREFIX } },
    select: {
      id: true,
      status: true,
      totalCents: true,
      stripeSessionId: true,
      items: { select: { productName: true, size: true, quantity: true, unitPriceCents: true } },
    },
  });
  if (!order) throw new HttpError(404, "Pedido não encontrado");
  return order;
}

export type DemoPayer = {
  name: string;
  email: string;
  address: { line1: string; line2?: string | undefined; city: string; state: string; postal_code: string };
};

export async function payDemoOrder(orderId: string, payer: DemoPayer) {
  const order = await getDemoOrder(orderId);
  const paid = await applyPayment(
    orderId,
    {
      email: payer.email,
      customerName: payer.name,
      shippingAddress: { ...payer.address, country: "BR" },
      stripePaymentId: `demo_pay_${Date.now()}`,
    },
    { stripeSessionId: { startsWith: DEMO_PREFIX } },
  );
  if (!paid && order.status !== "PAID") throw new HttpError(409, "Este pedido expirou ou foi cancelado");
  return { sessionId: order.stripeSessionId! };
}

/* =========================================================
   PÁGINA PÓS-COMPRA
   ========================================================= */

/**
 * Se o webhook ainda não chegou (ou não está rodando), pergunta direto ao Stripe
 * se a sessão foi paga. Recomendação do próprio Stripe: confirmar pelo retorno E pelo webhook.
 */
async function reconcileWithStripe(order: { id: string; status: string; stripeSessionId: string | null }) {
  if (!stripe || order.status !== "PENDING" || !order.stripeSessionId || order.stripeSessionId.startsWith(DEMO_PREFIX)) return;
  try {
    const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
    if (session.payment_status === "paid") await markOrderPaid(session);
    else if (session.status === "expired") await cancelPendingOrder(order.id);
  } catch (err) {
    console.error("Falha ao consultar o Stripe:", (err as Error).message);
  }
}

/** "fa@exemplo.com" -> "f•@exemplo.com" */
function maskEmail(email: string | null) {
  if (!email) return null;
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 1)}${"•".repeat(Math.max(1, Math.min(user.length - 1, 6)))}@${domain}`;
}

/**
 * Resumo do pedido para a página pública /pedido. Quem tem o session_id (só o comprador)
 * vê o pedido, mas nunca o endereço completo nem o e-mail inteiro.
 */
export async function getOrderSummary(where: { stripeSessionId: string } | { accessCode: string }) {
  const find = () =>
    prisma.order.findUnique({
      where,
      include: { items: { include: { variant: { select: { product: { select: { imageUrl: true } } } } } } },
    });

  let order = await find();
  if (!order) throw new HttpError(404, "Pedido não encontrado");
  if (order.status === "PENDING") {
    await reconcileWithStripe(order);
    order = (await find())!;
  }

  const address = order.shippingAddress ? (JSON.parse(order.shippingAddress) as { city?: string; state?: string }) : null;
  return {
    number: orderNumber(order.id),
    code: order.accessCode,
    status: order.status,
    createdAt: order.createdAt,
    paidAt: order.paidAt,
    totalCents: order.totalCents,
    firstName: order.customerName?.split(" ")[0] ?? null,
    email: maskEmail(order.email),
    shippingTo: address?.city ? `${address.city}${address.state ? ` - ${address.state}` : ""}` : null,
    demo: order.stripeSessionId?.startsWith(DEMO_PREFIX) ?? false,
    items: order.items.map((i) => ({
      name: i.productName,
      size: i.size,
      quantity: i.quantity,
      unitPriceCents: i.unitPriceCents,
      imageUrl: i.variant?.product.imageUrl ?? null,
    })),
  };
}

/* =========================================================
   FAXINA: pedidos pendentes que passaram do prazo
   ========================================================= */

/**
 * Pedido PENDING segura estoque. Se passou do prazo do checkout (30 min) e o webhook não resolveu
 * (escuta desligada, troca de modo demo/stripe, servidor fora do ar), resolve aqui:
 * - demo ou sem sessão: cancela e devolve o estoque
 * - Stripe: pergunta ao Stripe; pago vira PAID, expirado é cancelado, aberto é expirado à força
 */
export async function sweepStaleOrders() {
  const stale = await prisma.order.findMany({
    where: { status: "PENDING", createdAt: { lt: new Date(Date.now() - (CHECKOUT_TTL_SECONDS + 120) * 1000) } },
    select: { id: true, status: true, stripeSessionId: true },
  });

  let canceled = 0;
  let paid = 0;
  for (const order of stale) {
    const sid = order.stripeSessionId;
    if (!sid || sid.startsWith(DEMO_PREFIX) || !stripe) {
      if (await cancelPendingOrder(order.id)) canceled++;
      continue;
    }
    try {
      let session = await stripe.checkout.sessions.retrieve(sid);
      if (session.payment_status === "paid") {
        if (await markOrderPaid(session)) paid++;
        continue;
      }
      if (session.status === "open") session = await stripe.checkout.sessions.expire(sid);
      if (session.status === "expired" && (await cancelPendingOrder(order.id))) canceled++;
    } catch (err) {
      console.error(`Faxina: falha ao consultar o pedido ${order.id}:`, (err as Error).message);
    }
  }
  return { checked: stale.length, canceled, paid };
}
