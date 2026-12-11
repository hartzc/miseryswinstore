/* =========================================================
   MISERYSWIN: interações
   ========================================================= */

/* ---------------------------------------------------------
   API: único ponto de contato com o backend
   --------------------------------------------------------- */
class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

async function request(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body?.error || "Algo deu errado", body?.details);
  return body;
}

const API = {
  getProducts: () => request("/api/products"),
  checkout: (items) => request("/api/checkout", { method: "POST", body: JSON.stringify({ items }) }),
  cancelOrder: (orderId) => request(`/api/checkout/${encodeURIComponent(orderId)}/cancel`, { method: "POST" }),
};

/* ---------- utilidades ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const brl = (cents) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MAX_QTY = 10;

/* espiral de Arquimedes em SVG */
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

function mountSpirals(root = document) {
  $$("[data-spiral]", root).forEach((el) => {
    if (!el.firstElementChild) el.innerHTML = spiralSVG(+el.dataset.turns || 4);
  });
}

/* ---------- toast ---------- */
let toastTimer;
function toast(msg, ms = 2800) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("is-on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("is-on"), ms);
}

/* =========================================================
   CATÁLOGO
   ========================================================= */
let products = [];
const findProduct = (id) => products.find((p) => p.id === id);
function findVariant(variantId) {
  for (const p of products) {
    const v = p.variants.find((x) => x.id === variantId);
    if (v) return { product: p, variant: v };
  }
  return null;
}

function renderProducts() {
  const grid = $("#productGrid");
  if (!products.length) {
    grid.innerHTML = `<p class="grid__msg">nada por aqui ainda. volta logo ✺</p>`;
    return;
  }
  grid.innerHTML = products
    .map((p) => {
      const tag = p.available ? p.tag : "esgotado";
      const tagClass = !p.available ? "card__tag--soon" : /mão/.test(p.tag || "") ? "card__tag--hand" : "";
      const media = p.imageUrl
        ? `<img src="${esc(p.imageUrl)}" alt="${esc(p.name)}" loading="lazy">`
        : `<div class="card__placeholder"><div class="spiral-ph" data-spiral data-turns="5"></div></div>`;
      return `
      <article class="card reveal ${p.available ? "" : "is-soon"}" data-id="${esc(p.id)}" tabindex="0" role="button" aria-label="Ver ${esc(p.name)}">
        <div class="card__media">
          ${tag ? `<span class="card__tag ${tagClass}">${esc(tag)}</span>` : ""}
          ${media}
          ${p.available ? `<span class="card__quick">ver produto</span>` : ""}
        </div>
        <div class="card__info">
          <h3 class="card__name">${esc(p.name)}</h3>
          <span class="card__price">${brl(p.priceCents)}</span>
        </div>
      </article>`;
    })
    .join("");
  mountSpirals(grid);
}

/* =========================================================
   SACOLA (localStorage; o backend valida preço e estoque)
   item = { variantId, qty }
   ========================================================= */
const CART_KEY = "miseryswin:cart:v2";
const Cart = {
  items: (() => {
    // o localStorage pode ter sido adulterado: só aceita { variantId: texto, qty: inteiro 1..10 }
    try {
      const raw = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
      return (Array.isArray(raw) ? raw : [])
        .filter((i) => i && typeof i.variantId === "string" && Number.isInteger(i.qty) && i.qty > 0)
        .map((i) => ({ variantId: i.variantId.slice(0, 64), qty: Math.min(MAX_QTY, i.qty) }));
    } catch {
      return [];
    }
  })(),
  save() {
    localStorage.setItem(CART_KEY, JSON.stringify(this.items));
    renderCart();
  },
  add(variantId, qty = 1) {
    const found = this.items.find((i) => i.variantId === variantId);
    if (found) found.qty = Math.min(MAX_QTY, found.qty + qty);
    else this.items.push({ variantId, qty: Math.min(MAX_QTY, qty) });
    this.save();
  },
  setQty(variantId, qty) {
    const it = this.items.find((i) => i.variantId === variantId);
    if (!it) return;
    it.qty = Math.min(MAX_QTY, qty);
    if (it.qty <= 0) this.items = this.items.filter((i) => i.variantId !== variantId);
    this.save();
  },
  remove(variantId) {
    this.items = this.items.filter((i) => i.variantId !== variantId);
    this.save();
  },
  clear() {
    this.items = [];
    this.save();
  },
  count() {
    return this.items.reduce((a, i) => a + i.qty, 0);
  },
  total() {
    return this.items.reduce((a, i) => a + (findVariant(i.variantId)?.product.priceCents || 0) * i.qty, 0);
  },
};

function renderCart() {
  // descarta variantes que sumiram do catálogo
  Cart.items = Cart.items.filter((i) => findVariant(i.variantId));

  const count = $("#cartCount");
  const n = Cart.count();
  if (count.textContent !== String(n)) {
    count.textContent = n;
    count.classList.remove("bump");
    void count.offsetWidth;
    count.classList.add("bump");
  }

  const ul = $("#cartItems");
  if (!Cart.items.length) {
    ul.innerHTML = `<li class="cart__empty"><div class="spiral-ph" data-spiral data-turns="4"></div>sua sacola tá vazia.</li>`;
    mountSpirals(ul);
  } else {
    ul.innerHTML = Cart.items
      .map((i) => {
        const { product: p, variant: v } = findVariant(i.variantId);
        const id = esc(i.variantId);
        return `
        <li class="ci">
          ${p.imageUrl ? `<img class="ci__img" src="${esc(p.imageUrl)}" alt="">` : `<div class="ci__img"></div>`}
          <div>
            <div class="ci__name">${esc(p.name)}</div>
            <div class="ci__meta">${v.size ? `tamanho ${esc(v.size)}` : "tamanho único"}${v.inStock ? "" : " · esgotado"}</div>
            <div class="ci__qty">
              <button data-dec="${id}" aria-label="Diminuir">−</button>
              <span>${i.qty}</span>
              <button data-inc="${id}" aria-label="Aumentar">+</button>
            </div>
          </div>
          <div class="ci__right">
            <span>${brl(p.priceCents * i.qty)}</span>
            <button class="ci__remove" data-remove="${id}">remover</button>
          </div>
        </li>`;
      })
      .join("");
  }

  $("#cartTotal").textContent = brl(Cart.total());
  $("#checkoutBtn").disabled = !Cart.items.length;
}

function openCart() {
  $("#cart").classList.add("is-open");
  $("#cart").setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}
function closeCart() {
  $("#cart").classList.remove("is-open");
  $("#cart").setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

async function checkout() {
  const btn = $("#checkoutBtn");
  btn.disabled = true;
  btn.textContent = "abrindo pagamento…";
  try {
    const { url } = await API.checkout(Cart.items.map((i) => ({ variantId: i.variantId, quantity: i.qty })));
    window.location.href = url;
    return;
  } catch (err) {
    if (err.status === 409) {
      toast(`${err.message}. Atualizei o estoque pra você.`, 4000);
      await loadProducts();
    } else if (err.status === 503) {
      toast("pagamento ainda não tá ativo. volta daqui a pouco ✺", 4000);
    } else {
      toast(err.message || "não deu pra abrir o pagamento", 4000);
    }
  }
  btn.textContent = "finalizar compra";
  btn.disabled = !Cart.items.length;
}

/* =========================================================
   MODAL DE PRODUTO
   ========================================================= */
const modalState = { product: null, variantId: null, qty: 1 };

function openModal(id) {
  const p = findProduct(id);
  if (!p) return;
  // tamanho único: já seleciona a única variante
  const single = !p.hasSizes ? p.variants[0] : null;
  Object.assign(modalState, { product: p, variantId: single?.inStock ? single.id : null, qty: 1 });

  $("#modalMedia").innerHTML = p.imageUrl
    ? `<img src="${esc(p.imageUrl)}" alt="${esc(p.name)}">`
    : `<div class="card__placeholder"><div class="spiral-ph" data-spiral data-turns="6"></div></div>`;
  mountSpirals($("#modalMedia"));

  $("#modalTag").textContent = p.tag || "";
  $("#modalTag").style.display = p.tag ? "" : "none";
  $("#modalTitle").textContent = p.name;
  $("#modalPrice").textContent = brl(p.priceCents);
  $("#modalDesc").textContent = p.description;
  $("#qtyVal").textContent = "1";

  $("#modalSizes").innerHTML = p.hasSizes
    ? p.variants
        .map(
          (v) =>
            `<button class="size" data-variant="${esc(v.id)}" ${v.inStock ? "" : `disabled title="esgotado"`}>${esc(v.size)}</button>`
        )
        .join("")
    : "";

  const add = $("#modalAdd");
  add.disabled = !p.available;
  add.textContent = p.available ? "colocar na sacola" : "esgotado";
  $(".qty").style.display = p.available ? "" : "none";

  $("#modal").classList.add("is-open");
  $("#modal").setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
  $(".modal__close").focus();
}

function closeModal() {
  $("#modal").classList.remove("is-open");
  $("#modal").setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

/* =========================================================
   EFEITOS
   ========================================================= */
function splitHeroLetters() {
  let delay = 0.15;
  $$(".hero__line").forEach((line) => {
    line.innerHTML = [...line.textContent]
      .map((ch) => {
        delay += 0.05;
        return `<span style="animation-delay:${delay.toFixed(2)}s">${ch}</span>`;
      })
      .join("");
  });
}

let revealObserver;
function setupReveal(root = document) {
  revealObserver ??= new IntersectionObserver(
    (entries) =>
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add("is-in");
          revealObserver.unobserve(e.target);
        }
      }),
    { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
  );
  $$(".reveal:not(.is-in)", root).forEach((el, i) => {
    el.style.transitionDelay = `${(i % 4) * 70}ms`;
    revealObserver.observe(el);
  });
}

function setupCursor() {
  if (!matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  const c = $(".cursor");
  let x = -100, y = -100, cx = -100, cy = -100;
  addEventListener("mousemove", (e) => { x = e.clientX; y = e.clientY; });
  (function loop() {
    cx += (x - cx) * 0.2;
    cy += (y - cy) * 0.2;
    c.style.transform = `translate(${cx}px, ${cy}px) translate(-50%, -50%)`;
    requestAnimationFrame(loop);
  })();
  document.addEventListener("mouseover", (e) => {
    c.classList.toggle("is-big", !!e.target.closest("a, button, .card"));
  });
}

function setupHeroParallax() {
  const photo = $(".hero__photo");
  const hero = $(".hero");
  if (!matchMedia("(hover: hover) and (min-width: 721px) and (min-height: 521px)").matches) return;
  hero.addEventListener("mousemove", (e) => {
    const r = hero.getBoundingClientRect();
    const dx = (e.clientX - r.width / 2) / r.width;
    const dy = (e.clientY - r.height / 2) / r.height;
    photo.style.transform = `translate(calc(-50% + ${dx * 30}px), calc(-50% + ${dy * 30}px)) rotate(${-5 + dx * 6}deg)`;
  });
  hero.addEventListener("mouseleave", () => (photo.style.transform = ""));
}

/* =========================================================
   EVENTOS
   ========================================================= */
function bindEvents() {
  // nav sólida ao rolar
  const nav = $(".nav");
  const onScroll = () => nav.classList.toggle("is-solid", scrollY > 40);
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // abrir produto
  const grid = $("#productGrid");
  grid.addEventListener("click", (e) => {
    const card = e.target.closest(".card");
    if (card) openModal(card.dataset.id);
  });
  grid.addEventListener("keydown", (e) => {
    const card = e.target.closest(".card");
    if (card && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      openModal(card.dataset.id);
    }
  });

  // modal
  $$("[data-close]").forEach((el) => el.addEventListener("click", closeModal));
  $("#modalSizes").addEventListener("click", (e) => {
    const b = e.target.closest(".size");
    if (!b || b.disabled) return;
    modalState.variantId = b.dataset.variant;
    $$(".size").forEach((s) => s.classList.toggle("is-active", s === b));
  });
  $("#qtyMinus").addEventListener("click", () => {
    modalState.qty = Math.max(1, modalState.qty - 1);
    $("#qtyVal").textContent = modalState.qty;
  });
  $("#qtyPlus").addEventListener("click", () => {
    modalState.qty = Math.min(MAX_QTY, modalState.qty + 1);
    $("#qtyVal").textContent = modalState.qty;
  });
  $("#modalAdd").addEventListener("click", () => {
    const { product, variantId, qty } = modalState;
    if (!variantId) {
      const s = $("#modalSizes");
      s.classList.remove("shake");
      void s.offsetWidth;
      s.classList.add("shake");
      toast("escolhe um tamanho primeiro");
      return;
    }
    Cart.add(variantId, qty);
    closeModal();
    toast(`${product.name} foi pra sacola ✺`);
    setTimeout(openCart, 250);
  });

  // sacola
  $("#cartBtn").addEventListener("click", openCart);
  $$("[data-cart-close]").forEach((el) => el.addEventListener("click", closeCart));
  $("#cartItems").addEventListener("click", (e) => {
    const { inc, dec, remove } = e.target.dataset;
    const qtyOf = (id) => Cart.items.find((i) => i.variantId === id)?.qty || 0;
    if (inc) Cart.setQty(inc, qtyOf(inc) + 1);
    if (dec) Cart.setQty(dec, qtyOf(dec) - 1);
    if (remove) Cart.remove(remove);
  });
  $("#checkoutBtn").addEventListener("click", checkout);

  // ESC fecha tudo
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    closeModal();
    closeCart();
  });
}

/* volta do checkout sem pagar: ?pedido=cancelado&order=...  (sucesso vai para /pedido) */
function handleCheckoutReturn() {
  const params = new URLSearchParams(location.search);
  if (params.get("pedido") !== "cancelado") return;
  history.replaceState(null, "", location.pathname + location.hash);
  const orderId = params.get("order");
  if (orderId) API.cancelOrder(orderId).catch(() => {});
  toast("pagamento cancelado. sua sacola continua aqui.", 4000);
}

async function loadProducts() {
  try {
    products = await API.getProducts();
  } catch {
    products = [];
    $("#productGrid").innerHTML = `<p class="grid__msg">não deu pra carregar a loja agora. tenta de novo daqui a pouco.</p>`;
    return;
  }
  renderProducts();
  renderCart();
  setupReveal($("#productGrid"));
}

/* =========================================================
   INIT
   ========================================================= */
(async function init() {
  splitHeroLetters();
  mountSpirals();
  bindEvents();
  setupReveal();
  setupCursor();
  setupHeroParallax();
  requestAnimationFrame(() => document.body.classList.add("is-loaded"));

  await loadProducts();
  handleCheckoutReturn();
})();
