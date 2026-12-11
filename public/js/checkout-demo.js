/* Página de pagamento simulado (modo demo). */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const brl = (cents) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const orderId = new URLSearchParams(location.search).get("order") || "";
const backUrl = `/?pedido=cancelado&order=${encodeURIComponent(orderId)}`;

async function request(path, body) {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const fields = data?.details?.fieldErrors;
    const first = fields && Object.values(fields).find((v) => v?.length);
    throw new Error(first?.[0] || data?.error || "Algo deu errado");
  }
  return data;
}

function showState(text) {
  $("#content").hidden = true;
  $("#state").hidden = false;
  $("#state").textContent = text;
}

/* dados de exemplo para agilizar a demonstração */
function prefill() {
  const f = $("#payForm");
  f.name.value = "Fã do Misery";
  f.email.value = "fa@exemplo.com";
  f.line1.value = "Rua Augusta, 1000";
  f.city.value = "São Paulo";
  f.state.value = "SP";
  f.postal_code.value = "01304-001";
}

async function load() {
  $("#backLink").href = backUrl;
  let order;
  try {
    order = await request(`/api/checkout/demo/${encodeURIComponent(orderId)}`);
  } catch {
    showState("pedido não encontrado.");
    return;
  }
  if (order.status !== "PENDING") {
    showState(order.status === "CANCELED" ? "este pedido expirou ou foi cancelado." : "este pedido já foi pago ✺");
    return;
  }

  $("#items").innerHTML = order.items
    .map(
      (i) => `<li><span>${i.quantity}× ${esc(i.productName)}<small>${i.size ? `tamanho ${esc(i.size)}` : "tamanho único"}</small></span><span>${brl(i.unitPriceCents * i.quantity)}</span></li>`
    )
    .join("");
  $("#total").textContent = brl(order.totalCents);
  $("#payBtn").textContent = `pagar ${brl(order.totalCents)}`;
  prefill();
  $("#state").hidden = true;
  $("#content").hidden = false;
}

$("#payForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const btn = $("#payBtn");
  const label = btn.textContent;
  $("#error").textContent = "";
  btn.disabled = true;
  btn.textContent = "processando…";
  try {
    const { sessionId } = await request(`/api/checkout/demo/${encodeURIComponent(orderId)}/pay`, {
      name: f.name.value,
      email: f.email.value,
      address: {
        line1: f.line1.value,
        line2: f.line2.value || undefined,
        city: f.city.value,
        state: f.state.value,
        postal_code: f.postal_code.value,
      },
    });
    location.href = `/pedido?session_id=${encodeURIComponent(sessionId)}`;
  } catch (err) {
    $("#error").textContent = err.message;
    btn.disabled = false;
    btn.textContent = label;
  }
});

$("#cancelBtn").addEventListener("click", () => (location.href = backUrl));

load();
