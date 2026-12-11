import { randomBytes } from "node:crypto";

/** Código do link permanente /pedido?c=... (128 bits aleatórios: impossível de adivinhar). */
export const ACCESS_CODE_RE = /^[A-Za-z0-9_-]{22}$/;
export const newAccessCode = () => randomBytes(16).toString("base64url");

/** Número do pedido digitado pelo cliente: "#3F9A1C2E", "3f9a1c2e"... */
export const ORDER_NUMBER_RE = /^#?\s*([0-9a-fA-F]{8})$/;
