import Stripe from "stripe";
import { env } from "../env.js";

/** null quando STRIPE_SECRET_KEY não está configurada. */
export const stripe = env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : null;

/**
 * Modo do checkout. Objeto mutável para os testes poderem alternar.
 * - stripe: Stripe Checkout de verdade (precisa de STRIPE_SECRET_KEY)
 * - demo: página de pagamento simulada, nenhuma cobrança
 */
export const payments: { mode: "stripe" | "demo" } = {
  mode: env.CHECKOUT_MODE ?? (stripe ? "stripe" : "demo"),
};
