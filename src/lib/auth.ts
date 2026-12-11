import type { RequestHandler, Response } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../db.js";
import { env, isProd } from "../env.js";
import { HttpError } from "./errors.js";

export const AUTH_COOKIE = "ms_admin";
/** Custo do bcrypt: usado no seed e no hash "falso" do login (precisam ser iguais). */
export const BCRYPT_COST = 12;
const MAX_AGE_S = 60 * 60 * 8; // 8h

type AdminToken = { sub: string; ver: number };

export function setAuthCookie(res: Response, admin: { id: string; sessionVersion: number }) {
  const token = jwt.sign({ ver: admin.sessionVersion }, env.JWT_SECRET, {
    algorithm: "HS256",
    subject: admin.id,
    expiresIn: MAX_AGE_S,
  });
  res.cookie(AUTH_COOKIE, token, {
    httpOnly: true, // JavaScript da página não consegue ler o cookie
    sameSite: "strict", // o navegador não manda o cookie em requisições vindas de outros sites
    secure: isProd, // só trafega por HTTPS em produção
    maxAge: MAX_AGE_S * 1000,
    path: "/",
  });
}

export function clearAuthCookie(res: Response) {
  res.clearCookie(AUTH_COOKIE, { path: "/", httpOnly: true, sameSite: "strict", secure: isProd });
}

declare global {
  namespace Express {
    interface Request {
      admin?: { id: string; email: string };
    }
  }
}

/**
 * Bloqueia a rota para quem não tem uma sessão de admin válida.
 * Além da assinatura, confere no banco se o admin existe e se a sessão não foi encerrada
 * (logout ou troca de senha incrementam sessionVersion e derrubam tokens antigos).
 */
export const requireAdmin: RequestHandler = async (req, _res, next) => {
  const token: unknown = req.cookies?.[AUTH_COOKIE];
  if (typeof token !== "string") throw new HttpError(401, "Faça login");

  let payload: AdminToken;
  try {
    payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] }) as AdminToken;
  } catch {
    throw new HttpError(401, "Sessão expirada, faça login de novo");
  }

  const admin = await prisma.adminUser.findUnique({ where: { id: payload.sub } });
  if (!admin || admin.sessionVersion !== payload.ver) throw new HttpError(401, "Sessão encerrada, faça login de novo");

  req.admin = { id: admin.id, email: admin.email };
  next();
};

/**
 * Proteção extra contra CSRF: requisições que mudam dados (POST/PUT/PATCH/DELETE)
 * vindas de navegador precisam ter Origin igual ao do site.
 */
export const sameOriginOnly: RequestHandler = (req, _res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (!origin) return next(); // clientes que não são navegador (curl, testes) não mandam Origin
  const allowed = new Set([new URL(env.APP_URL).origin, `${req.protocol}://${req.get("host")}`]);
  if (!allowed.has(origin)) throw new HttpError(403, "Origem não permitida");
  next();
};
