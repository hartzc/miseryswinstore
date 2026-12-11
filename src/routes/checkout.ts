import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../db.js";
import { env } from "../env.js";
import { ORDER_NUMBER_RE } from "../lib/access-code.js";
import { HttpError } from "../lib/errors.js";
import { payments, stripe } from "../lib/stripe.js";
import { ACCESS_CODE_RE, cancelPendingOrder, getDemoOrder, getOrderSummary, payDemoOrder, startCheckout } from "../services/orders.js";
import { requestOrderLink } from "../services/notifications.js";

export const checkoutRouter = Router();

/**
 * Cada checkout reserva estoque por 30 min. Sem limite, alguém poderia criar pedidos
 * em massa e "travar" todo o estoque da loja. 15 ações por IP a cada 15 min sobra para um cliente real.
 */
const checkoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Muitas tentativas de compra. Espere alguns minutos." },
  skip: () => env.NODE_ENV === "test", // a suíte faz dezenas de checkouts seguidos
});

const checkoutSchema = z.object({
  items: z
    .array(z.object({ variantId: z.string().min(1), quantity: z.number().int().min(1).max(10) }))
    .min(1, "Sacola vazia")
    .max(20),
});

/** Cria o pedido e devolve a URL do Stripe Checkout. */
checkoutRouter.post("/checkout", checkoutLimiter, async (req, res) => {
  const { items } = checkoutSchema.parse(req.body);
  const result = await startCheckout(items);
  res.status(201).json(result);
});

/** Cliente voltou do Stripe sem pagar: libera o estoque na hora em vez de esperar expirar. */
checkoutRouter.post("/checkout/:orderId/cancel", async (req, res) => {
  const order = await prisma.order.findUnique({ where: { id: req.params.orderId } });
  if (!order) throw new HttpError(404, "Pedido não encontrado");
  if (order.status !== "PENDING") {
    res.json({ canceled: false, status: order.status });
    return;
  }
  if (stripe && order.stripeSessionId && !order.stripeSessionId.startsWith("demo_")) {
    // se a sessão já foi paga, o Stripe recusa expirar: aí não cancelamos
    try {
      await stripe.checkout.sessions.expire(order.stripeSessionId);
    } catch {
      res.json({ canceled: false, status: order.status });
      return;
    }
  }
  const canceled = await cancelPendingOrder(order.id);
  res.json({ canceled, status: canceled ? "CANCELED" : order.status });
});

/** Página /pedido: resumo do pedido pela sessão do checkout (sem dados pessoais completos). */
checkoutRouter.get("/orders/by-session/:sessionId", async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(await getOrderSummary({ stripeSessionId: req.params.sessionId }));
});

/** "Perdi o link": no máximo 5 pedidos de reenvio por IP a cada 15 min. */
const recoverLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: () => env.NODE_ENV === "test" && !process.env.TEST_RATE_LIMIT,
  message: { error: "Muitas tentativas. Espere alguns minutos e tente de novo." },
});

const recoverSchema = z.object({
  email: z.string().trim().max(254).pipe(z.email()),
  number: z.string().trim().regex(ORDER_NUMBER_RE, "Número do pedido inválido"),
});

/** Resposta idêntica para pedido existente ou não: o link só sai pelo e-mail da compra. */
checkoutRouter.post("/orders/recover", recoverLimiter, async (req, res) => {
  const { email, number } = recoverSchema.parse(req.body);
  await requestOrderLink(email, ORDER_NUMBER_RE.exec(number)![1]!);
  res.status(202).json({ ok: true, message: "Se existir um pedido pago com esses dados, enviamos o link para o e-mail da compra." });
});

/** Link permanente enviado por e-mail: /pedido?c=<código> */
checkoutRouter.get("/orders/by-code/:code", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!ACCESS_CODE_RE.test(req.params.code)) throw new HttpError(404, "Pedido não encontrado");
  res.json(await getOrderSummary({ accessCode: req.params.code }));
});

/* ---------- modo demo (só existe quando CHECKOUT_MODE = demo) ---------- */
const demoPayerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email(),
  address: z.object({
    line1: z.string().trim().min(3).max(200),
    line2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(2).max(100),
    state: z.string().trim().length(2).toUpperCase(),
    postal_code: z.string().trim().regex(/^\d{5}-?\d{3}$/, "CEP inválido"),
  }),
});

checkoutRouter.use("/checkout/demo", (_req, _res, next) => {
  if (payments.mode !== "demo") throw new HttpError(404, "Rota não encontrada");
  next();
});

checkoutRouter.get("/checkout/demo/:orderId", async (req, res) => {
  const { stripeSessionId: _s, ...order } = await getDemoOrder(req.params.orderId);
  res.json(order);
});

checkoutRouter.post("/checkout/demo/:orderId/pay", checkoutLimiter, async (req, res) => {
  const payer = demoPayerSchema.parse(req.body);
  res.json(await payDemoOrder(req.params.orderId, payer));
});
