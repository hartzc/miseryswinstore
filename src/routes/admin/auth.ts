import bcrypt from "bcryptjs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { prisma } from "../../db.js";
import { env } from "../../env.js";
import { AUTH_COOKIE, BCRYPT_COST, clearAuthCookie, requireAdmin, setAuthCookie } from "../../lib/auth.js";
import { HttpError } from "../../lib/errors.js";

export const adminAuthRouter = Router();

/** 10 tentativas a cada 15 min por IP. O IP real depende de TRUST_PROXY estar certo (ver env.ts). */
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Muitas tentativas. Tente de novo em alguns minutos." },
});

/**
 * Hash usado quando o e-mail não existe, com o MESMO custo dos hashes reais.
 * Assim o tempo de resposta é igual e não dá para descobrir qual e-mail é de admin.
 */
const DUMMY_HASH = bcrypt.hashSync("nao-existe", BCRYPT_COST);

const loginSchema = z.object({ email: z.email().max(200), password: z.string().min(1).max(200) });

adminAuthRouter.post("/login", loginLimiter, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const admin = await prisma.adminUser.findUnique({ where: { email: email.toLowerCase() } });
  const ok = await bcrypt.compare(password, admin?.passwordHash ?? DUMMY_HASH);
  if (!admin || !ok) throw new HttpError(401, "E-mail ou senha incorretos");
  setAuthCookie(res, admin);
  res.json({ email: admin.email });
});

/** Logout encerra a sessão no servidor: o token antigo deixa de valer mesmo se alguém tiver copiado. */
adminAuthRouter.post("/logout", async (req, res) => {
  const token: unknown = req.cookies?.[AUTH_COOKIE];
  if (typeof token === "string") {
    try {
      const { sub, ver } = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] }) as { sub: string; ver: number };
      await prisma.adminUser.updateMany({ where: { id: sub, sessionVersion: ver }, data: { sessionVersion: { increment: 1 } } });
    } catch {
      // token inválido/expirado: só limpa o cookie
    }
  }
  clearAuthCookie(res);
  res.status(204).end();
});

adminAuthRouter.get("/me", requireAdmin, (req, res) => {
  res.json({ email: req.admin!.email });
});
