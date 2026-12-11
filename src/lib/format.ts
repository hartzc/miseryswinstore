/** Número curto mostrado ao cliente: 8 primeiros caracteres do uuid. */
export const orderNumber = (id: string) => id.slice(0, 8).toUpperCase();

export const brl = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/ /g, " ");

export const dateTimeBR = (d: Date) =>
  d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "long", timeStyle: "short" });

/** Escapa texto que vai dentro de HTML (nome, endereço... vêm do cliente). */
export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
