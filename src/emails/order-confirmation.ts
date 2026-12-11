import { brl, dateTimeBR, escapeHtml as e, orderNumber } from "../lib/format.js";

export type ConfirmationData = {
  orderId: string;
  accessCode: string;
  appUrl: string;
  customerName: string | null;
  email: string;
  paidAt: Date;
  totalCents: number;
  demo: boolean;
  address: {
    line1?: string | null;
    line2?: string | null;
    city?: string | null;
    state?: string | null;
    postal_code?: string | null;
  } | null;
  items: { name: string; size: string | null; quantity: number; unitPriceCents: number; imageUrl: string | null }[];
};

const C = { bg: "#07080b", card: "#0e1016", ink: "#efece4", dim: "#8b8a86", line: "#23252c", blue: "#2b5cff" };
const MONO = "'JetBrains Mono',Consolas,'Courier New',monospace";
const SANS = "Helvetica,Arial,sans-serif";

/** E-mail de confirmação: HTML em tabelas com estilo inline (o que Gmail/Outlook entendem) + versão texto. */
export function orderConfirmationEmail(d: ConfirmationData) {
  const num = orderNumber(d.orderId);
  const link = `${d.appUrl}/pedido?c=${d.accessCode}`;
  const firstName = d.customerName?.trim().split(/\s+/)[0] ?? null;
  const subtotal = d.items.reduce((s, i) => s + i.unitPriceCents * i.quantity, 0);
  const shipping = Math.max(0, d.totalCents - subtotal);
  const showImages = d.appUrl.startsWith("https://"); // imagem de localhost não abre no e-mail de ninguém
  const payment = d.demo ? "Pagamento simulado (modo demonstração)" : "Cartão / Pix via Stripe";
  const addressLines = d.address
    ? [
        [d.address.line1, d.address.line2].filter(Boolean).join(", "),
        [d.address.city, d.address.state].filter(Boolean).join(" - "),
        d.address.postal_code ? `CEP ${d.address.postal_code}` : "",
      ].filter(Boolean)
    : [];

  const subject = `Pedido #${num} confirmado ✺ MiserySwin`;

  /* ---------------- texto puro ---------------- */
  const text = [
    firstName ? `Valeu, ${firstName}!` : "Valeu pela compra!",
    "",
    `Seu pedido #${num} foi confirmado.`,
    "",
    "GUARDE ESTE E-MAIL: é pelo link abaixo que você acompanha o pedido.",
    link,
    `Código do pedido: ${d.accessCode}`,
    "",
    "ITENS",
    ...d.items.map((i) => `${i.quantity}x ${i.name}${i.size ? ` (${i.size})` : ""} ... ${brl(i.unitPriceCents * i.quantity)}`),
    "",
    `Subtotal: ${brl(subtotal)}`,
    `Frete: ${shipping ? brl(shipping) : "grátis"}`,
    `Total: ${brl(d.totalCents)}`,
    "",
    `Pagamento: ${payment}`,
    `Data: ${dateTimeBR(d.paidAt)}`,
    ...(addressLines.length ? ["", "ENTREGA", d.customerName ?? "", ...addressLines] : []),
    "",
    "PRÓXIMOS PASSOS",
    "1. Pagamento confirmado (agora)",
    "2. Separamos e embalamos sua merch",
    "3. Envio: o status muda no link do pedido assim que despacharmos",
    "",
    "Dúvidas? É só responder este e-mail citando o número do pedido.",
    "MiserySwin",
  ].join("\n");

  /* ---------------- HTML ---------------- */
  const itemRows = d.items
    .map((i) => {
      const img =
        showImages && i.imageUrl
          ? `<td width="56" style="padding:12px 12px 12px 0;vertical-align:top"><img src="${e(new URL(i.imageUrl, d.appUrl).href)}" width="56" height="56" alt="" style="display:block;border-radius:4px;object-fit:cover"></td>`
          : "";
      return `<tr>
  ${img}
  <td style="padding:12px 0;border-bottom:1px solid ${C.line};font:14px/1.4 ${SANS};color:${C.ink}">
    ${e(i.name)}<br>
    <span style="font:12px ${MONO};color:${C.dim}">${i.size ? `tam. ${e(i.size)} · ` : ""}${i.quantity}× ${brl(i.unitPriceCents)}</span>
  </td>
  <td align="right" style="padding:12px 0;border-bottom:1px solid ${C.line};font:14px ${MONO};color:${C.ink};white-space:nowrap">${brl(i.unitPriceCents * i.quantity)}</td>
</tr>`;
    })
    .join("");

  const cols = showImages ? 3 : 2;
  const totalRow = (label: string, value: string, strong = false) =>
    `<tr><td colspan="${cols - 1}" style="padding:6px 0;font:${strong ? "bold 15px" : "13px"} ${SANS};color:${strong ? C.ink : C.dim}">${label}</td>` +
    `<td align="right" style="padding:6px 0;font:${strong ? "bold 15px" : "13px"} ${MONO};color:${strong ? C.ink : C.dim};white-space:nowrap">${value}</td></tr>`;

  const label = (t: string) =>
    `<p style="margin:0 0 8px;font:11px ${MONO};letter-spacing:2px;text-transform:uppercase;color:${C.dim}">${t}</p>`;

  const step = (n: string, t: string, active: boolean) =>
    `<tr><td width="28" style="padding:4px 0;font:bold 12px ${MONO};color:${active ? C.blue : C.dim}">${n}</td>` +
    `<td style="padding:4px 0;font:14px ${SANS};color:${active ? C.ink : C.dim}">${t}</td></tr>`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${e(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">Guarde este e-mail: o link dele mostra o status do pedido #${num}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">

  <tr><td style="padding:0 0 24px;font:bold 22px ${SANS};letter-spacing:4px;color:${C.ink}">MISERY<span style="color:${C.blue}">SWIN</span></td></tr>

  <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:8px;padding:32px 28px">
    ${d.demo ? `<p style="margin:0 0 20px;padding:8px 12px;background:#2a2300;border-radius:4px;font:12px ${MONO};color:#ffd84a">MODO DEMONSTRAÇÃO: nenhum valor foi cobrado</p>` : ""}
    <p style="margin:0 0 6px;font:12px ${MONO};letter-spacing:2px;color:${C.blue}">PEDIDO #${num} · CONFIRMADO</p>
    <h1 style="margin:0 0 12px;font:bold 28px/1.15 ${SANS};color:${C.ink}">${firstName ? `Valeu, ${e(firstName)}!` : "Valeu pela compra!"}</h1>
    <p style="margin:0 0 24px;font:15px/1.6 ${SANS};color:${C.dim}">O pagamento foi aprovado e sua merch já está na fila para ser separada.</p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px dashed ${C.blue};border-radius:6px">
      <tr><td style="padding:20px">
        ${label("guarde este e-mail")}
        <p style="margin:0 0 16px;font:14px/1.6 ${SANS};color:${C.ink}">Este botão é o seu acesso ao pedido. Por ele você confere o status sempre que quiser.</p>
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:${C.blue};border-radius:4px">
          <a href="${e(link)}" style="display:inline-block;padding:13px 22px;font:bold 14px ${SANS};color:#ffffff;text-decoration:none">Acompanhar meu pedido →</a>
        </td></tr></table>
        <p style="margin:16px 0 0;font:12px/1.6 ${MONO};color:${C.dim}">código do pedido<br><span style="color:${C.ink};word-break:break-all">${e(d.accessCode)}</span></p>
      </td></tr>
    </table>

    <div style="height:28px"></div>
    ${label("itens")}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${itemRows}
      <tr><td colspan="${cols}" style="height:8px"></td></tr>
      ${totalRow("Subtotal", brl(subtotal))}
      ${totalRow("Frete", shipping ? brl(shipping) : "grátis")}
      ${totalRow("Total", brl(d.totalCents), true)}
    </table>

    <div style="height:28px"></div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td valign="top" width="50%" style="padding-right:12px">
        ${label("pagamento")}
        <p style="margin:0;font:13px/1.6 ${SANS};color:${C.ink}">${payment}<br><span style="color:${C.dim}">${dateTimeBR(d.paidAt)}</span></p>
      </td>
      <td valign="top" width="50%">
        ${label("entrega")}
        <p style="margin:0;font:13px/1.6 ${SANS};color:${C.ink}">${
          addressLines.length
            ? [d.customerName ? e(d.customerName) : "", ...addressLines.map(e)].filter(Boolean).join("<br>")
            : `<span style="color:${C.dim}">Endereço informado no pagamento</span>`
        }</p>
      </td>
    </tr></table>

    <div style="height:28px"></div>
    ${label("próximos passos")}
    <table role="presentation" cellpadding="0" cellspacing="0">
      ${step("01", "Pagamento confirmado", true)}
      ${step("02", "Separação e embalagem", false)}
      ${step("03", "Envio: o status muda no link do pedido", false)}
    </table>
  </td></tr>

  <tr><td style="padding:24px 4px;font:12px/1.7 ${SANS};color:${C.dim}">
    Dúvidas? Responda este e-mail citando o pedido #${num}.<br>
    Você recebeu esta mensagem porque comprou na loja oficial MiserySwin com ${e(d.email)}.<br>
    Não compartilhe o link do pedido: quem tiver ele consegue ver o status da compra.
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject, html, text };
}
