import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { payments, stripe } from "../src/lib/stripe.js";
import { prisma } from "../src/db.js";
import { sweepStaleOrders } from "../src/services/orders.js";
import { app, loginAgent, resetDb, seed, stock } from "./helpers.js";

let data: Awaited<ReturnType<typeof seed>>;

beforeEach(async () => {
  await resetDb();
  data = await seed();
});
afterEach(() => vi.restoreAllMocks());

/** Simula o Stripe Checkout sem rede. */
function mockStripeSession(id = "cs_test_123") {
  return vi
    .spyOn(stripe!.checkout.sessions, "create")
    .mockResolvedValue({ id, url: `https://checkout.stripe.com/c/pay/${id}` } as never);
}

/** Envia um evento ao webhook com assinatura válida. */
function sendWebhook(event: object) {
  const payload = JSON.stringify(event);
  const header = stripe!.webhooks.generateTestHeaderString({ payload, secret: "whsec_test_fake" });
  return request(app).post("/api/webhooks/stripe").set("stripe-signature", header).set("content-type", "application/json").send(payload);
}

describe("catálogo público", () => {
  it("lista só produtos ativos e esconde o estoque exato", async () => {
    const res = await request(app).get("/api/products").expect(200);
    expect(res.body.map((p: { slug: string }) => p.slug)).toEqual(["camiseta", "pelucia"]);
    const tee = res.body[0];
    expect(tee.hasSizes).toBe(true);
    expect(tee.variants).toEqual([
      { id: data.teeP.id, size: "P", inStock: true },
      { id: data.teeM.id, size: "M", inStock: false },
    ]);
    expect(JSON.stringify(res.body)).not.toContain("stock\":");
  });

  it("404 para produto oculto", async () => {
    await request(app).get("/api/products/oculto").expect(404);
  });
});

describe("checkout", () => {
  it("valida o corpo", async () => {
    const res = await request(app).post("/api/checkout").send({ items: [] }).expect(400);
    expect(res.body.error).toBe("Dados inválidos");
  });

  it("cria pedido com preço do banco, reserva estoque e devolve URL do Stripe", async () => {
    const create = mockStripeSession();
    const res = await request(app)
      .post("/api/checkout")
      .send({ items: [{ variantId: data.teeP.id, quantity: 1 }, { variantId: data.teeP.id, quantity: 1 }] })
      .expect(201);

    expect(res.body.url).toContain("checkout.stripe.com");
    expect(await stock(data.teeP.id)).toBe(0); // 2 reservadas

    const order = await prisma.order.findUniqueOrThrow({ where: { id: res.body.orderId }, include: { items: true } });
    expect(order.status).toBe("PENDING");
    expect(order.totalCents).toBe(2 * 11990);
    expect(order.items).toHaveLength(1); // linhas repetidas são unidas
    expect(order.stripeSessionId).toBe("cs_test_123");

    const params = create.mock.calls[0]![0]!;
    expect(params.line_items![0]!.price_data!.unit_amount).toBe(11990);
    expect(params.metadata).toEqual({ orderId: order.id });
    expect(params.success_url).toBe("http://localhost:3000/pedido?session_id={CHECKOUT_SESSION_ID}");
  });

  it("409 sem estoque e não reserva nada", async () => {
    mockStripeSession();
    await request(app)
      .post("/api/checkout")
      .send({ items: [{ variantId: data.plushV.id, quantity: 1 }, { variantId: data.teeM.id, quantity: 1 }] })
      .expect(409);
    expect(await stock(data.plushV.id)).toBe(1); // transação desfeita
    expect(await prisma.order.count()).toBe(0);
  });

  it("recusa produto oculto", async () => {
    await request(app).post("/api/checkout").send({ items: [{ variantId: data.hiddenV.id, quantity: 1 }] }).expect(400);
  });

  it("se o Stripe falhar, cancela o pedido e devolve o estoque", async () => {
    vi.spyOn(stripe!.checkout.sessions, "create").mockRejectedValue(new Error("stripe fora do ar"));
    await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] }).expect(500);
    expect(await stock(data.plushV.id)).toBe(1);
    expect((await prisma.order.findFirstOrThrow()).status).toBe("CANCELED");
  });
});

describe("webhook do Stripe", () => {
  async function pendingOrder() {
    mockStripeSession("cs_test_wh");
    const res = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    return res.body.orderId as string;
  }

  it("rejeita assinatura inválida", async () => {
    await request(app).post("/api/webhooks/stripe").set("stripe-signature", "t=1,v1=errado").send("{}").expect(400);
  });

  it("checkout.session.completed pago marca o pedido como PAID com dados do cliente", async () => {
    const orderId = await pendingOrder();
    await sendWebhook({
      id: "evt_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_wh",
          object: "checkout.session",
          payment_status: "paid",
          metadata: { orderId },
          amount_total: 8000,
          payment_intent: "pi_123",
          customer_details: { email: "fa@exemplo.com", name: "Fã" },
          collected_information: { shipping_details: { name: "Fã", address: { city: "São Paulo", state: "SP" } } },
        },
      },
    }).expect(200);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order).toMatchObject({ status: "PAID", email: "fa@exemplo.com", totalCents: 8000, stripePaymentId: "pi_123" });
    expect(JSON.parse(order.shippingAddress!)).toMatchObject({ city: "São Paulo" });
    expect(await stock(data.plushV.id)).toBe(0); // reserva vira venda
  });

  it("página do pedido confirma direto com o Stripe se o webhook ainda não chegou", async () => {
    const orderId = await pendingOrder();
    const retrieve = vi.spyOn(stripe!.checkout.sessions, "retrieve").mockResolvedValue({
      id: "cs_test_wh",
      object: "checkout.session",
      status: "complete",
      payment_status: "paid",
      metadata: { orderId },
      amount_total: 6000,
      payment_intent: "pi_rec",
      customer_details: { email: "fa@exemplo.com", name: "Fã Teste" },
      collected_information: null,
    } as never);

    const res = await request(app).get("/api/orders/by-session/cs_test_wh").expect(200);
    expect(retrieve).toHaveBeenCalledWith("cs_test_wh");
    expect(res.body).toMatchObject({ status: "PAID", firstName: "Fã", totalCents: 6000, demo: false });
    expect(res.body.items[0]).toMatchObject({ name: "Pelúcia", quantity: 1, unitPriceCents: 6000 });

    // já pago: não consulta o Stripe de novo
    await request(app).get("/api/orders/by-session/cs_test_wh").expect(200);
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it("checkout.session.expired cancela e devolve o estoque", async () => {
    const orderId = await pendingOrder();
    expect(await stock(data.plushV.id)).toBe(0);
    await sendWebhook({
      id: "evt_2",
      object: "event",
      type: "checkout.session.expired",
      data: { object: { id: "cs_test_wh", object: "checkout.session", metadata: { orderId } } },
    }).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("CANCELED");
    expect(await stock(data.plushV.id)).toBe(1);
  });
});

describe("admin", () => {
  it("bloqueia sem login e recusa senha errada", async () => {
    await request(app).get("/api/admin/orders").expect(401);
    await request(app).post("/api/admin/login").send({ email: "admin@test.com", password: "errada" }).expect(401);
  });

  it("cria e edita produto com variantes", async () => {
    const agent = await loginAgent();
    const created = await agent
      .post("/api/admin/products")
      .send({ name: "Gorro Espiral", priceCents: 15990, variants: [{ size: null, stock: 3 }] })
      .expect(201);
    expect(created.body.slug).toBe("gorro-espiral");

    const updated = await agent
      .put(`/api/admin/products/${created.body.id}`)
      .send({
        name: "Gorro Espiral",
        priceCents: 14990,
        variants: [{ id: created.body.variants[0].id, size: null, stock: 10 }],
      })
      .expect(200);
    expect(updated.body.priceCents).toBe(14990);
    expect(updated.body.variants[0].stock).toBe(10);
  });

  it("cancelar pedido pago devolve o estoque", async () => {
    mockStripeSession();
    const { body } = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    const agent = await loginAgent();
    await agent.patch(`/api/admin/orders/${body.orderId}`).send({ status: "PAID" }).expect(200);
    await agent.patch(`/api/admin/orders/${body.orderId}`).send({ status: "CANCELED" }).expect(200);
    expect(await stock(data.plushV.id)).toBe(1);
    await agent.patch(`/api/admin/orders/${body.orderId}`).send({ status: "PAID" }).expect(409);
  });
});

describe("checkout em modo demo", () => {
  const payer = {
    name: "Fã do Misery",
    email: "fa@exemplo.com",
    address: { line1: "Rua Augusta, 1000", city: "São Paulo", state: "sp", postal_code: "01304-001" },
  };

  beforeEach(() => {
    payments.mode = "demo";
  });
  afterEach(() => {
    payments.mode = "stripe";
  });

  async function demoOrder() {
    const res = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] }).expect(201);
    expect(res.body.url).toBe(`/checkout-demo?order=${res.body.orderId}`);
    return res.body.orderId as string;
  }

  it("não chama o Stripe e reserva o estoque", async () => {
    const create = vi.spyOn(stripe!.checkout.sessions, "create");
    await demoOrder();
    expect(create).not.toHaveBeenCalled();
    expect(await stock(data.plushV.id)).toBe(0);
  });

  it("pagamento simulado marca como PAID e a página de sucesso encontra o pedido", async () => {
    const orderId = await demoOrder();
    const { body } = await request(app).post(`/api/checkout/demo/${orderId}/pay`).send(payer).expect(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order).toMatchObject({ status: "PAID", email: "fa@exemplo.com", customerName: "Fã do Misery" });
    expect(JSON.parse(order.shippingAddress!)).toMatchObject({ state: "SP", country: "BR" });

    const status = await request(app).get(`/api/orders/by-session/${body.sessionId}`).expect(200);
    expect(status.body.status).toBe("PAID");

    // pagar de novo não muda nada
    await request(app).post(`/api/checkout/demo/${orderId}/pay`).send(payer).expect(200);
  });

  it("valida os dados de entrega", async () => {
    const orderId = await demoOrder();
    await request(app)
      .post(`/api/checkout/demo/${orderId}/pay`)
      .send({ ...payer, address: { ...payer.address, postal_code: "123" } })
      .expect(400);
  });

  it("não paga pedido cancelado", async () => {
    const orderId = await demoOrder();
    await request(app).post(`/api/checkout/${orderId}/cancel`).expect(200);
    expect(await stock(data.plushV.id)).toBe(1);
    await request(app).post(`/api/checkout/demo/${orderId}/pay`).send(payer).expect(409);
  });

  it("rotas demo não existem no modo stripe", async () => {
    const orderId = await demoOrder();
    payments.mode = "stripe";
    await request(app).get(`/api/checkout/demo/${orderId}`).expect(404);
  });
});

describe("faxina de pedidos abandonados", () => {
  const old = () => new Date(Date.now() - 60 * 60 * 1000);

  it("cancela pedido demo antigo e devolve o estoque, mesmo no modo stripe", async () => {
    payments.mode = "demo";
    const { body } = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    payments.mode = "stripe";
    await prisma.order.update({ where: { id: body.orderId }, data: { createdAt: old() } });

    expect(await sweepStaleOrders()).toMatchObject({ checked: 1, canceled: 1 });
    expect(await stock(data.plushV.id)).toBe(1);
  });

  it("pedido Stripe antigo que foi pago vira PAID; aberto é expirado e cancelado", async () => {
    mockStripeSession("cs_pago");
    const a = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    mockStripeSession("cs_aberto");
    const b = await request(app).post("/api/checkout").send({ items: [{ variantId: data.teeP.id, quantity: 1 }] });
    await prisma.order.updateMany({ data: { createdAt: old() } });

    vi.spyOn(stripe!.checkout.sessions, "retrieve").mockImplementation((async (id: string) =>
      id === "cs_pago"
        ? { id, payment_status: "paid", status: "complete", metadata: { orderId: a.body.orderId }, amount_total: 6000 }
        : { id, payment_status: "unpaid", status: "open", metadata: { orderId: b.body.orderId } }) as never);
    const expire = vi
      .spyOn(stripe!.checkout.sessions, "expire")
      .mockResolvedValue({ id: "cs_aberto", status: "expired", payment_status: "unpaid" } as never);

    expect(await sweepStaleOrders()).toMatchObject({ checked: 2, paid: 1, canceled: 1 });
    expect(expire).toHaveBeenCalledWith("cs_aberto");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.body.orderId } })).status).toBe("PAID");
    expect(await stock(data.teeP.id)).toBe(2); // reserva devolvida
  });

  it("não mexe em pedido pendente recente", async () => {
    mockStripeSession();
    await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    expect(await sweepStaleOrders()).toMatchObject({ checked: 0 });
  });
});
