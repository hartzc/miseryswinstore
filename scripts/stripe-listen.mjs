/**
 * Encaminha os webhooks do Stripe (sandbox) para o servidor local.
 *
 *   npm run stripe:listen          escuta e encaminha para http://localhost:PORT/api/webhooks/stripe
 *   npm run stripe:secret          grava o STRIPE_WEBHOOK_SECRET no .env (rode uma vez)
 *
 * Usa a STRIPE_SECRET_KEY do .env: não precisa de `stripe login`, e nenhuma chave é impressa.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

process.loadEnvFile(".env");
const key = process.env.STRIPE_SECRET_KEY?.trim();
if (!key?.startsWith("sk_test_")) {
  console.error("Coloque a chave de TESTE (sk_test_...) em STRIPE_SECRET_KEY no .env");
  process.exit(1);
}

const EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
].join(",");

/** Acha o stripe.exe: no PATH ou na pasta do winget (o PATH só atualiza ao reabrir o terminal). */
function findStripe() {
  try {
    execFileSync("stripe", ["version"], { stdio: "ignore" });
    return "stripe";
  } catch {}
  const base = path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Packages");
  if (existsSync(base)) {
    const dir = readdirSync(base).find((d) => d.startsWith("Stripe.StripeCli"));
    if (dir) return path.join(base, dir, "stripe.exe");
  }
  console.error("Stripe CLI não encontrada. Instale com: winget install Stripe.StripeCli");
  process.exit(1);
}

const stripe = findStripe();

if (process.argv.includes("--save-secret")) {
  const secret = execFileSync(stripe, ["listen", "--api-key", key, "--print-secret"], { encoding: "utf8" }).trim();
  if (!secret.startsWith("whsec_")) {
    console.error("Não consegui obter o segredo do webhook.");
    process.exit(1);
  }
  const env = readFileSync(".env", "utf8");
  const line = `STRIPE_WEBHOOK_SECRET=${secret}`;
  const next = /^STRIPE_WEBHOOK_SECRET=.*$/m.test(env)
    ? env.replace(/^STRIPE_WEBHOOK_SECRET=.*$/m, line)
    : `${env.trimEnd()}\n${line}\n`;
  writeFileSync(".env", next);
  console.log("STRIPE_WEBHOOK_SECRET gravado no .env. Reinicie o npm run dev.");
} else {
  const port = process.env.PORT ?? "3000";
  const child = spawn(
    stripe,
    ["listen", "--api-key", key, "--events", EVENTS, "--forward-to", `http://localhost:${port}/api/webhooks/stripe`],
    { stdio: "inherit" },
  );
  child.on("exit", (code) => process.exit(code ?? 0));
}
