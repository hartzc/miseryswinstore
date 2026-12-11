import { z } from "zod";

const optionalString = <T extends z.ZodType>(schema: T) => schema.optional().or(z.literal("").transform(() => undefined));

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    // dev: só aceita conexões da própria máquina. Produção: todas (o proxy/plataforma fica na frente).
    HOST: optionalString(z.string()),
    APP_URL: z.url().default("http://localhost:3000"),
    /**
     * Quantos proxies confiáveis ficam na frente do app (ex.: 1 no Render/Railway/Heroku/Nginx).
     * Com 0, o cabeçalho X-Forwarded-For é ignorado: ninguém consegue forjar o IP para burlar o rate limit.
     */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    DATABASE_URL: z.string().min(1),
    JWT_SECRET: z.string().min(16, "JWT_SECRET precisa ter pelo menos 16 caracteres"),
    ADMIN_EMAIL: optionalString(z.email()),
    ADMIN_PASSWORD: optionalString(z.string().min(8)),
    // Stripe é opcional: sem chave, o checkout cai no modo demo.
    STRIPE_SECRET_KEY: optionalString(z.string().startsWith("sk_")),
    // "stripe" = pagamento real; "demo" = pagamento simulado. Sem valor: stripe se houver chave, senão demo.
    CHECKOUT_MODE: optionalString(z.enum(["stripe", "demo"])),
    STRIPE_WEBHOOK_SECRET: optionalString(z.string().startsWith("whsec_")),
    // E-mail (SMTP). Sem SMTP_HOST, os e-mails são salvos em tmp/emails para pré-visualização.
    SMTP_HOST: optionalString(z.string()),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: optionalString(z.string()),
    SMTP_PASS: optionalString(z.string()),
    MAIL_FROM: z.string().default("MiserySwin <loja@miseryswin.com>"),
  })
  .superRefine((e, ctx) => {
    // fora de produção, só chave de teste: evita cobrar dinheiro de verdade sem querer
    if (e.NODE_ENV !== "production" && e.STRIPE_SECRET_KEY?.startsWith("sk_live_"))
      ctx.addIssue({
        code: "custom",
        path: ["STRIPE_SECRET_KEY"],
        message: "chave REAL (sk_live_) em desenvolvimento. Use a chave de teste (sk_test_) da sandbox",
      });
    if (e.NODE_ENV !== "production") return;
    // em produção, recusa subir com configuração fraca
    if (e.JWT_SECRET.length < 32 || /troque/i.test(e.JWT_SECRET))
      ctx.addIssue({ code: "custom", path: ["JWT_SECRET"], message: "em produção use 32+ caracteres aleatórios" });
    if (!e.APP_URL.startsWith("https://"))
      ctx.addIssue({ code: "custom", path: ["APP_URL"], message: "em produção a URL precisa ser https://" });
    if (e.STRIPE_SECRET_KEY && !e.STRIPE_WEBHOOK_SECRET)
      ctx.addIssue({ code: "custom", path: ["STRIPE_WEBHOOK_SECRET"], message: "obrigatório quando o Stripe está ativo" });
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Variáveis de ambiente inválidas:\n", z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === "production";
