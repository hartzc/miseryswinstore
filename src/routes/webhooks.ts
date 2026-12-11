import express, { Router } from "express";
import type Stripe from "stripe";
import { env } from "../env.js";
import { HttpError } from "../lib/errors.js";
import { stripe } from "../lib/stripe.js";
import { cancelPendingOrder, markOrderPaid } from "../services/orders.js";

export const webhooksRouter = Router();

/**
 * Webhook do Stripe. Precisa do corpo cru (Buffer) para validar a assinatura,
 * por isso é montado antes do express.json().
 */
webhooksRouter.post("/stripe", express.raw({ type: "application/json" }), async (req, res) => {
  if (!stripe || !env.STRIPE_WEBHOOK_SECRET) throw new HttpError(503, "Webhook não configurado");

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.header("stripe-signature") ?? "", env.STRIPE_WEBHOOK_SECRET);
  } catch {
    throw new HttpError(400, "Assinatura inválida");
  }

  switch (event.type) {
    case "checkout.session.completed":
      // cartão: já vem pago. Pix/boleto: payment_status = "unpaid" até compensar.
      if (event.data.object.payment_status === "paid") await markOrderPaid(event.data.object);
      break;
    case "checkout.session.async_payment_succeeded":
      await markOrderPaid(event.data.object);
      break;
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired": {
      const orderId = event.data.object.metadata?.orderId;
      if (orderId) await cancelPendingOrder(orderId);
      break;
    }
  }

  res.json({ received: true });
});
