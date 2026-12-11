import { brl, escapeHtml as e, orderNumber } from "../lib/format.js";

export type OrderLinkData = {
  orderId: string;
  accessCode: string;
  appUrl: string;
  status: string;
  totalCents: number;
  items: { name: string; size: string | null; quantity: number }[];
};

const STATUS_PT: Record<string, string> = {
  PENDING: "aguardando pagamento",
  PAID: "pagamento confirmado",
  SHIPPED: "a caminho",
  DELIVERED: "entregue",
  CANCELED: "cancelado",
};

const C = { bg: "#07080b", card: "#0e1016", ink: "#efece4", dim: "#8b8a86", line: "#23252c", blue: "#2b5cff" };
const MONO = "'JetBrains Mono',Consolas,'Courier New',monospace";
const SANS = "Helvetica,Arial,sans-serif";

/** "Aqui está o link do seu pedido": enviado quando o cliente perde o link (ou o admin reenvia). */
export function orderLinkEmail(d: OrderLinkData) {
  const num = orderNumber(d.orderId);
  const link = `${d.appUrl}/pedido?c=${d.accessCode}`;
  const status = STATUS_PT[d.status] ?? d.status;
  const items = d.items.map((i) => `${i.quantity}× ${i.name}${i.size ? ` (${i.size})` : ""}`);
  const subject = `Link do seu pedido #${num} ✺ MiserySwin`;

  const text = [
    `Aqui está o link do seu pedido #${num}:`,
    link,
    "",
    `Status: ${status}`,
    `Itens: ${items.join(", ")}`,
    `Total: ${brl(d.totalCents)}`,
    "",
    "Recebeu sem ter pedido? Pode ignorar: o link só é enviado para o e-mail usado na compra.",
    "MiserySwin",
  ].join("\n");

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${e(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">O link para acompanhar o pedido #${num}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
  <tr><td style="padding:0 0 24px;font:bold 22px ${SANS};letter-spacing:4px;color:${C.ink}">MISERY<span style="color:${C.blue}">SWIN</span></td></tr>
  <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:8px;padding:32px 28px">
    <p style="margin:0 0 6px;font:12px ${MONO};letter-spacing:2px;color:${C.blue}">PEDIDO #${num} · ${e(status.toUpperCase())}</p>
    <h1 style="margin:0 0 12px;font:bold 26px/1.2 ${SANS};color:${C.ink}">Aqui está o link do seu pedido</h1>
    <p style="margin:0 0 24px;font:15px/1.6 ${SANS};color:${C.dim}">Você pediu para recuperar o acesso ao pedido. É só clicar abaixo e, desta vez, guardar este e-mail.</p>
    <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:${C.blue};border-radius:4px">
      <a href="${e(link)}" style="display:inline-block;padding:13px 22px;font:bold 14px ${SANS};color:#ffffff;text-decoration:none">Ver meu pedido →</a>
    </td></tr></table>
    <p style="margin:16px 0 24px;font:12px/1.6 ${MONO};color:${C.dim}">código do pedido<br><span style="color:${C.ink};word-break:break-all">${e(d.accessCode)}</span></p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid ${C.line}">
      <tr><td style="padding:16px 0 4px;font:13px/1.6 ${SANS};color:${C.ink}">${items.map(e).join("<br>")}</td>
      <td align="right" valign="top" style="padding:16px 0 4px;font:bold 14px ${MONO};color:${C.ink};white-space:nowrap">${brl(d.totalCents)}</td></tr>
    </table>
  </td></tr>
  <tr><td style="padding:24px 4px;font:12px/1.7 ${SANS};color:${C.dim}">
    Recebeu sem ter pedido? Pode ignorar: o link só é enviado para o e-mail usado na compra, e ninguém mais recebeu.<br>
    Não compartilhe o link: quem tiver ele consegue ver o status da compra.
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject, html, text };
}
