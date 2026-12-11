/* =========================================================
   MISERYSWIN: painel admin
   ========================================================= */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const brl = (cents) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const fmtDate = (iso) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

const STATUS = {
  PENDING: "aguardando pagamento",
  PAID: "pago",
  SHIPPED: "enviado",
  DELIVERED: "entregue",
  CANCELED: "cancelado",
};

/* ---------- api ---------- */
class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

async function api(path, { method = "GET", body, form } = {}) {
  const res = await fetch(`/api/admin${path}`, {
    method,
    credentials: "same-origin",
    headers: form ? undefined : { "Content-Type": "application/json" },
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401 && path !== "/login") {
    showLogin();
    throw new ApiError(401, "Faça login");
  }
  if (!res.ok) throw new ApiError(res.status, data?.error || "Erro", data?.details);
  return data;
}

/** Transforma o erro de validação do zod numa frase legível. */
function errorText(err) {
  const fe = err.details?.fieldErrors;
  if (fe) {
    const first = Object.entries(fe).find(([, v]) => v?.length);
    if (first) return `${first[0]}: ${first[1][0]}`;
  }
  return err.details?.formErrors?.[0] || err.message;
}

/* ---------- ui util ---------- */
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
$$("[data-spiral]").forEach((el) => (el.innerHTML = spiralSVG(+el.dataset.turns || 4)));

let toastTimer;
function toast(msg, isError = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("is-error", isError);
  t.classList.add("is-on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("is-on"), 3200);
}

/* =========================================================
   AUTH
   ========================================================= */
function showLogin() {
  $("#appView").hidden = true;
  $("#loginView").hidden = false;
  $("#loginForm [name=email]").focus();
}

function showApp(email) {
  $("#loginView").hidden = true;
  $("#appView").hidden = false;
  $("#userEmail").textContent = email;
  loadStats();
  loadOrders();
  loadProducts();
}

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $("#loginError").textContent = "";
  try {
    const { email } = await api("/login", { method: "POST", body: { email: f.get("email"), password: f.get("password") } });
    e.target.reset();
    showApp(email);
  } catch (err) {
    $("#loginError").textContent = err.message;
  }
});

$("#logoutBtn").addEventListener("click", async () => {
  await api("/logout", { method: "POST" }).catch(() => {});
  showLogin();
});

/* =========================================================
   ABAS
   ========================================================= */
$$(".tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    $$(".tab").forEach((t) => t.classList.toggle("is-active", t === tab));
    $("#ordersPanel").hidden = tab.dataset.tab !== "orders";
    $("#productsPanel").hidden = tab.dataset.tab !== "products";
  })
);

/* =========================================================
   STATS
   ========================================================= */
async function loadStats() {
  const s = await api("/stats");
  const low = s.lowStock.length
    ? `<ul class="stat__list">${s.lowStock
        .slice(0, 4)
        .map((v) => `<li><span>${esc(v.product)}${v.size ? ` ${esc(v.size)}` : ""}</span><b>${v.stock}</b></li>`)
        .join("")}</ul>`
    : `<div class="stat__value">ok</div>`;
  $("#stats").innerHTML = `
    <div class="stat"><div class="stat__label">faturamento</div><div class="stat__value">${brl(s.revenueCents)}</div></div>
    <div class="stat"><div class="stat__label">pedidos pagos</div><div class="stat__value">${s.paidOrders}</div></div>
    <div class="stat"><div class="stat__label">a enviar</div><div class="stat__value">${s.byStatus.PAID || 0}</div></div>
    <div class="stat ${s.lowStock.length ? "stat--warn" : ""}"><div class="stat__label">estoque baixo (≤ 3)</div>${low}</div>`;
}

/* =========================================================
   PEDIDOS
   ========================================================= */
async function loadOrders() {
  const status = $("#statusFilter").value;
  const orders = await api(`/orders${status ? `?status=${status}` : ""}`);
  const list = $("#ordersList");
  if (!orders.length) {
    list.innerHTML = `<div class="empty">nenhum pedido ${status ? `com status "${STATUS[status]}"` : "ainda"}.</div>`;
    return;
  }
  list.innerHTML = orders.map(orderHTML).join("");
}

function addressHTML(a) {
  if (!a) return "—";
  return [a.line1, a.line2, `${a.city ?? ""} - ${a.state ?? ""}`, a.postal_code].filter(Boolean).map(esc).join("<br>");
}

function orderHTML(o) {
  const items = o.items.map((i) => `${i.quantity}× ${esc(i.productName)}${i.size ? ` (${esc(i.size)})` : ""}`).join(", ");
  const options = Object.entries(STATUS)
    .map(([k, label]) => `<option value="${k}" ${k === o.status ? "selected" : ""}>${label}</option>`)
    .join("");
  return `
  <article class="order" data-id="${esc(o.id)}">
    <div class="order__row">
      <span class="order__date">${fmtDate(o.createdAt)}</span>
      <span class="order__who">${esc(o.customerName || "—")}<small>${esc(o.email || "sem e-mail ainda")}</small></span>
      <span class="order__items">${items}</span>
      <span class="order__total">${brl(o.totalCents)}</span>
      <select class="s-${o.status}" data-status ${o.status === "CANCELED" ? "disabled" : ""} aria-label="Status do pedido">${options}</select>
    </div>
    <div class="order__detail">
      <div><h4>endereço de entrega</h4>${addressHTML(o.shippingAddress)}</div>
      <div>
        <h4>pagamento</h4>
        pedido ${esc(o.id)}<br>
        ${o.paidAt ? `pago em ${fmtDate(o.paidAt)}<br>` : ""}
        ${o.stripePaymentId ? `stripe: ${esc(o.stripePaymentId)}` : ""}
      </div>
      ${
        o.email && !["PENDING", "CANCELED"].includes(o.status)
          ? `<div>
        <h4>link do pedido</h4>
        nº #${esc(o.id.slice(0, 8).toUpperCase())}<br>
        ${o.accessCode ? "o cliente recebeu o link por e-mail" : "pedido antigo, ainda sem link permanente"}<br>
        <button class="btn btn--ghost btn--sm" type="button" data-resend>reenviar link para o cliente</button>
      </div>`
          : ""
      }
    </div>
  </article>`;
}

$("#statusFilter").addEventListener("change", loadOrders);

$("#ordersList").addEventListener("click", async (e) => {
  const resend = e.target.closest("[data-resend]");
  if (resend) {
    const id = resend.closest(".order").dataset.id;
    resend.disabled = true;
    try {
      const { sentTo } = await api(`/orders/${id}/resend-link`, { method: "POST" });
      toast(`link reenviado para ${sentTo}`);
      loadOrders();
    } catch (err) {
      toast(err.message, true);
      resend.disabled = false;
    }
    return;
  }
  if (e.target.closest("select")) return;
  e.target.closest(".order__row")?.parentElement.classList.toggle("is-open");
});

$("#ordersList").addEventListener("change", async (e) => {
  const sel = e.target.closest("[data-status]");
  if (!sel) return;
  const id = sel.closest(".order").dataset.id;
  const status = sel.value;
  if (status === "CANCELED" && !confirm("Cancelar este pedido? O estoque dos itens volta para a loja. O reembolso no Stripe é feito à parte.")) {
    loadOrders();
    return;
  }
  try {
    await api(`/orders/${id}`, { method: "PATCH", body: { status } });
    toast(`pedido marcado como ${STATUS[status]}`);
    loadStats();
    loadOrders();
    if (status === "CANCELED") loadProducts();
  } catch (err) {
    toast(err.message, true);
    loadOrders();
  }
});

/* =========================================================
   PRODUTOS
   ========================================================= */
let products = [];

async function loadProducts() {
  products = await api("/products");
  const list = $("#productsList");
  if (!products.length) {
    list.innerHTML = `<div class="empty">nenhum produto. clique em "novo produto".</div>`;
    return;
  }
  list.innerHTML = products
    .map((p) => {
      const total = p.variants.reduce((s, v) => s + v.stock, 0);
      const stock = p.variants
        .map((v) => {
          const cls = v.stock === 0 ? "out" : v.stock <= 3 ? "low" : "";
          return `<span class="${cls}">${v.size ? `${esc(v.size)}: ` : ""}${v.stock}</span>`;
        })
        .join(" · ");
      return `
      <button class="pcard" data-id="${esc(p.id)}">
        <div class="pcard__img">
          ${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="">` : ""}
          ${p.active ? "" : `<span class="pcard__off">oculto</span>`}
        </div>
        <div class="pcard__body">
          <span class="pcard__name">${esc(p.name)}</span>
          <span class="pcard__meta"><b>${brl(p.priceCents)}</b><span>${total} em estoque</span></span>
          <span class="pcard__stock">${stock}</span>
        </div>
      </button>`;
    })
    .join("");
}

$("#productsList").addEventListener("click", (e) => {
  const card = e.target.closest(".pcard");
  if (card) openDrawer(products.find((p) => p.id === card.dataset.id));
});
$("#newProductBtn").addEventListener("click", () => openDrawer(null));

/* ---------- drawer ---------- */
let editing = null; // produto sendo editado (null = novo)
let imageUrl = null;

function setImage(url) {
  imageUrl = url;
  $("#imgPreview").innerHTML = url ? `<img src="${esc(url)}" alt="">` : `<span>sem imagem</span>`;
  $("#imgRemove").hidden = !url;
}

function variantRow(v = { size: "", stock: 0 }) {
  const row = document.createElement("div");
  row.className = "variant";
  if (v.id) row.dataset.id = v.id;
  row.innerHTML = `
    <label>tamanho<input name="v-size" value="${esc(v.size ?? "")}" maxlength="10" placeholder="único"></label>
    <label>estoque<input name="v-stock" type="number" min="0" value="${v.stock}"></label>
    <button type="button" aria-label="Remover tamanho">✕</button>`;
  row.querySelector("button").addEventListener("click", () => row.remove());
  return row;
}

function openDrawer(p) {
  editing = p;
  const f = $("#productForm");
  f.reset();
  $("#productError").textContent = "";
  $("#drawerTitle").textContent = p ? "editar produto" : "novo produto";
  $("#deleteProductBtn").hidden = !p;

  f.name.value = p?.name ?? "";
  f.price.value = p ? (p.priceCents / 100).toFixed(2).replace(".", ",") : "";
  f.tag.value = p?.tag ?? "";
  f.description.value = p?.description ?? "";
  f.slug.value = p?.slug ?? "";
  f.sortOrder.value = p?.sortOrder ?? products.length;
  f.active.checked = p ? p.active : true;
  setImage(p?.imageUrl ?? null);

  const vl = $("#variantsList");
  vl.innerHTML = "";
  (p?.variants?.length ? p.variants : [{ size: "", stock: 0 }]).forEach((v) => vl.append(variantRow(v)));

  $("#drawer").classList.add("is-open");
  $("#drawer").setAttribute("aria-hidden", "false");
  setTimeout(() => f.name.focus(), 50);
}

function closeDrawer() {
  $("#drawer").classList.remove("is-open");
  $("#drawer").setAttribute("aria-hidden", "true");
}

$$("[data-drawer-close]").forEach((el) => el.addEventListener("click", closeDrawer));
addEventListener("keydown", (e) => e.key === "Escape" && closeDrawer());
$("#addVariantBtn").addEventListener("click", () => {
  const row = variantRow();
  $("#variantsList").append(row);
  row.querySelector("input").focus();
});

$("#imgInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const form = new FormData();
  form.append("image", file);
  $("#imgPreview").innerHTML = "<span>enviando…</span>";
  try {
    const { url } = await api("/products/upload", { method: "POST", form });
    setImage(url);
  } catch (err) {
    setImage(imageUrl);
    toast(err.message, true);
  }
  e.target.value = "";
});
$("#imgRemove").addEventListener("click", () => setImage(null));

function parsePrice(text) {
  const n = Number(String(text).replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

$("#productForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const priceCents = parsePrice(f.price.value);
  if (Number.isNaN(priceCents)) {
    $("#productError").textContent = "preço inválido";
    return;
  }
  const body = {
    name: f.name.value,
    slug: f.slug.value || undefined,
    description: f.description.value,
    priceCents,
    imageUrl,
    tag: f.tag.value.trim() || null,
    active: f.active.checked,
    sortOrder: Number(f.sortOrder.value) || 0,
    variants: $$(".variant").map((row) => ({
      ...(row.dataset.id ? { id: row.dataset.id } : {}),
      size: row.querySelector("[name=v-size]").value.trim() || null,
      stock: Number(row.querySelector("[name=v-stock]").value) || 0,
    })),
  };

  const btn = $("#saveProductBtn");
  btn.disabled = true;
  try {
    if (editing) await api(`/products/${editing.id}`, { method: "PUT", body });
    else await api("/products", { method: "POST", body });
    toast(editing ? "produto atualizado" : "produto criado");
    closeDrawer();
    loadProducts();
    loadStats();
  } catch (err) {
    $("#productError").textContent = errorText(err);
  } finally {
    btn.disabled = false;
  }
});

$("#deleteProductBtn").addEventListener("click", async () => {
  if (!editing || !confirm(`Excluir "${editing.name}"? Pedidos antigos continuam guardados. Para só esconder da loja, desmarque "visível na loja".`)) return;
  try {
    await api(`/products/${editing.id}`, { method: "DELETE" });
    toast("produto excluído");
    closeDrawer();
    loadProducts();
    loadStats();
  } catch (err) {
    toast(err.message, true);
  }
});

/* =========================================================
   INIT
   ========================================================= */
api("/me")
  .then(({ email }) => showApp(email))
  .catch(() => showLogin());
