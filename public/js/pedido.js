/* =========================================================
   MISERYSWIN: página do pedido
   /pedido?session_id=...  volta do checkout
   /pedido?c=...           link permanente enviado por e-mail
   ========================================================= */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const brl = (cents) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const fmtDate = (iso) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "long", hour: "2-digit", minute: "2-digit" });

const CART_KEY = "miseryswin:cart:v2";
const params = new URLSearchParams(location.search);
const sessionId = params.get("session_id") || "";
let accessCode = params.get("c") || "";
const POLL_MS = 3000;
const POLL_MAX = 40; // ~2 min esperando a confirmação (Pix pode demorar mais)

/* espiral */
function spiralSVG(turns = 5) {
  const pts = [];
  const steps = turns * 60;
  const max = turns * Math.PI * 2;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * max;
    const r = (t / max) * 48;
    pts.push(`${(50 + r * Math.cos(t)).toFixed(2)},${(50 + r * Math.sin(t)).toFixed(2)}`);
  }
  return `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M${pts.join(" L")}"/></svg>`;
}
document.querySelectorAll("[data-spiral]").forEach((el) => (el.innerHTML = spiralSVG(+el.dataset.turns || 4)));

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("is-on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("is-on"), 2600);
}

/* textos por status */
const COPY = {
  PENDING: {
    badge: "aguardando pagamento",
    title: () => "quase lá…",
    sub: () => "Estamos esperando a confirmação do pagamento. No Pix isso pode levar alguns minutos. Esta página se atualiza sozinha.",
    step: 1,
  },
  PAID: {
    badge: "pagamento confirmado",
    title: (o) => (o.firstName ? `valeu, ${o.firstName}!` : "valeu demais!"),
    sub: (o) =>
      "Seu pedido tá confirmado. Agora é com a gente: separamos, embalamos com carinho e mandamos pra você." +
      (o.email ? ` A confirmação com o link deste pedido foi pro seu e-mail (${o.email}).` : ""),
    step: 2,
  },
  SHIPPED: {
    badge: "a caminho",
    title: () => "tá chegando",
    sub: () => "Seu pedido já saiu daqui e está a caminho.",
    step: 3,
  },
  DELIVERED: {
    badge: "entregue",
    title: () => "chegou ✺",
    sub: () => "Seu pedido foi entregue. Esperamos que você curta muito.",
    step: 4,
  },
  CANCELED: {
    badge: "não concluído",
    title: () => "pagamento não concluído",
    sub: () => "O pagamento não foi aprovado ou o tempo expirou. Nada foi cobrado, e você pode tentar de novo quando quiser.",
    step: 0,
  },
};

function showState(html) {
  $("#order").hidden = true;
  $("#recover").hidden = true;
  $("#state").hidden = false;
  $("#stateText").innerHTML = html;
}

/* ---------- perdeu o link: formulário de reenvio ---------- */
const NUMBER_RE = /^#?\s*[0-9a-f]{8}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function showRecover(lead) {
  $("#state").hidden = true;
  $("#order").hidden = true;
  $("#recover").hidden = false;
  if (lead) $("#recoverLead").textContent = lead;
  document.title = "encontrar meu pedido · MiserySwin";
}

$("#recoverForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const email = form.email.value.trim();
  const number = form.number.value.trim();
  const error = $("#recoverError");
  form.email.setAttribute("aria-invalid", String(!EMAIL_RE.test(email)));
  form.number.setAttribute("aria-invalid", String(!NUMBER_RE.test(number)));
  if (!EMAIL_RE.test(email)) return (error.textContent = "confere o e-mail: precisa ser o mesmo usado na compra.");
  if (!NUMBER_RE.test(number)) return (error.textContent = "o número do pedido tem 8 letras e números, tipo #3F9A1C2E.");
  error.textContent = "";

  const btn = $("#recoverBtn");
  btn.disabled = true;
  btn.textContent = "enviando…";
  try {
    const res = await fetch("/api/orders/recover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, number }),
    });
    if (res.status === 202) {
      form.hidden = true;
      $("#recoverDone").hidden = false;
      return;
    }
    const data = await res.json().catch(() => ({}));
    error.textContent = res.status === 429 ? data.error || "muitas tentativas. espera uns minutos." : "confere os dados e tenta de novo.";
  } catch {
    error.textContent = "sem conexão. tenta de novo.";
  } finally {
    btn.disabled = false;
    btn.textContent = "reenviar link do pedido";
  }
});

function renderSteps(status) {
  const step = COPY[status].step;
  const steps = $("#steps");
  steps.hidden = status === "CANCELED";
  // a barra vai até o último passo concluído (1 = recebido, 4 = entregue)
  steps.style.setProperty("--progress", String(Math.max(0, step - 1) / 3));
  steps.querySelectorAll("li").forEach((li) => {
    const n = Number(li.dataset.step);
    li.classList.toggle("is-done", n <= step);
    li.classList.toggle("is-current", n === step);
    li.classList.toggle("is-waiting", status === "PENDING" && n === 2);
  });
}

function render(o) {
  const copy = COPY[o.status] ?? COPY.PENDING;
  document.body.className = `is-${o.status.toLowerCase()}`;
  document.title = `${copy.badge} · pedido ${o.number} · MiserySwin`;

  $("#badge").textContent = o.demo ? `${copy.badge} · demonstração` : copy.badge;
  $("#title").textContent = copy.title(o);
  $("#subtitle").textContent = copy.sub(o);
  $("#number").textContent = `#${o.number}`;
  renderSteps(o.status);

  $("#items").innerHTML = o.items
    .map(
      (i) => `
      <li class="item">
        ${i.imageUrl ? `<img class="item__img" src="${esc(i.imageUrl)}" alt="">` : `<div class="item__img"></div>`}
        <div>
          <div class="item__name">${esc(i.name)}</div>
          <div class="item__meta">${i.quantity}× · ${i.size ? `tamanho ${esc(i.size)}` : "tamanho único"}</div>
        </div>
        <span class="item__price">${brl(i.unitPriceCents * i.quantity)}</span>
      </li>`
    )
    .join("");
  $("#total").textContent = brl(o.totalCents);
  document.querySelector(".total span").textContent = o.status === "PAID" || o.status === "SHIPPED" || o.status === "DELIVERED" ? "total pago" : "total";

  const rows = [
    ["feito em", fmtDate(o.createdAt)],
    o.paidAt && ["pago em", fmtDate(o.paidAt)],
    o.email && ["e-mail", o.email],
    o.shippingTo && ["entrega para", o.shippingTo],
    ["pagamento", o.demo ? "simulado (demonstração)" : "Stripe"],
  ].filter(Boolean);
  $("#details").innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");

  $("#state").hidden = true;
  $("#order").hidden = false;
}

async function fetchOrder() {
  const url = accessCode
    ? `/api/orders/by-code/${encodeURIComponent(accessCode)}`
    : `/api/orders/by-session/${encodeURIComponent(sessionId)}`;
  const res = await fetch(url, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("falha");
  return res.json();
}

async function load(attempt = 0) {
  let order;
  try {
    order = await fetchOrder();
  } catch {
    showState(`não deu pra carregar seu pedido agora. <a href="">tentar de novo</a>`);
    return;
  }
  if (!order) {
    showRecover("Não achamos esse link. Ele pode estar incompleto: informe o e-mail da compra e o número do pedido que mandamos um link novo.");
    return;
  }

  // o checkout foi concluído: a sacola já virou pedido
  if (order.status !== "CANCELED") localStorage.removeItem(CART_KEY);

  // troca o endereço pelo link curto e permanente (o mesmo do e-mail): é ele que o cliente guarda
  if (order.code && !accessCode) {
    accessCode = order.code;
    history.replaceState(null, "", `/pedido?c=${encodeURIComponent(accessCode)}`);
  }

  render(order);

  if (order.status === "PENDING" && attempt < POLL_MAX) {
    setTimeout(() => load(attempt + 1), POLL_MS);
  } else if (order.status === "PAID" && attempt > 0) {
    toast("pagamento confirmado ✺");
  }
}

$("#copyLink").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    toast("link copiado ✺");
  } catch {
    toast("não deu pra copiar. copie da barra de endereço");
  }
});

if (!sessionId && !accessCode) showRecover();
else load();
