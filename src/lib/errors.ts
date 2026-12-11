import type { ErrorRequestHandler, RequestHandler } from "express";
import multer from "multer";
import { ZodError, z } from "zod";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new HttpError(404, "Rota não encontrada"));
};

const MULTER_MESSAGES: Record<string, string> = {
  LIMIT_FILE_SIZE: "Imagem muito grande (máximo 5 MB)",
  LIMIT_FILE_COUNT: "Envie uma imagem por vez",
  LIMIT_UNEXPECTED_FILE: "Campo de arquivo inesperado",
};

/** Nunca devolve stack trace nem mensagem interna: o detalhe fica só no log do servidor. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: "Dados inválidos", details: z.flattenError(err) });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, details: err.details });
    return;
  }
  if (err instanceof multer.MulterError) {
    res.status(400).json({ error: MULTER_MESSAGES[err.code] ?? "Upload inválido" });
    return;
  }
  // erros do body-parser (JSON malformado, corpo grande demais...)
  const status = (err as { status?: number; type?: string }).status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    res.status(status).json({ error: status === 413 ? "Corpo da requisição grande demais" : "Requisição inválida" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Erro interno" });
};
