import path from "node:path";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { env, isProd } from "./env.js";
import { requireAdmin, sameOriginOnly } from "./lib/auth.js";
import { errorHandler, notFound } from "./lib/errors.js";
import { adminAuthRouter } from "./routes/admin/auth.js";
import { adminOrdersRouter, adminStatsRouter } from "./routes/admin/orders.js";
import { adminProductsRouter } from "./routes/admin/products.js";
import { checkoutRouter } from "./routes/checkout.js";
import { productsRouter } from "./routes/products.js";
import { webhooksRouter } from "./routes/webhooks.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  // só confia em X-Forwarded-For se houver proxy de verdade na frente (senão o IP pode ser forjado)
  app.set("trust proxy", env.TRUST_PROXY);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          "default-src": ["'self'"],
          "script-src": ["'self'"],
          "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
          "font-src": ["'self'", "https://fonts.gstatic.com"],
          "img-src": ["'self'", "data:", "blob:"],
          "connect-src": ["'self'"],
          // em dev (http) não força https, senão quebra o acesso pela rede local
          "upgrade-insecure-requests": isProd ? [] : null,
        },
      },
      strictTransportSecurity: isProd,
    }),
  );

  // webhook precisa do corpo cru: vem antes do express.json()
  app.use("/api/webhooks", webhooksRouter);

  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use("/api", sameOriginOnly);

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api/products", productsRouter);
  app.use("/api", checkoutRouter);

  app.use("/api/admin", adminAuthRouter);
  app.use("/api/admin/products", requireAdmin, adminProductsRouter);
  app.use("/api/admin/orders", requireAdmin, adminOrdersRouter);
  app.use("/api/admin/stats", requireAdmin, adminStatsRouter);

  app.use("/api", notFound);

  app.use(express.static(path.resolve("public"), { extensions: ["html"] }));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
