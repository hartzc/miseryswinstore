import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db.js";
import { mailer } from "../src/lib/mailer.js";
import { payments, stripe } from "../src/lib/stripe.js";
import { retryUnsentConfirmations, sendOrderConfirmation, settleEmails } from "../src/services/notifications.js";
import { app, loginAgent, resetDb, seed } from "./helpers.js";

let data: Awaited<ReturnType<typeof seed>>;

const payer = {
  name: "Maria <b>Silva</b>",
  email: "maria@exemplo.com",
  address: { line1: "Rua Augusta, 1000", line2: "ap 12", city: "São Paulo", state: "sp", postal_code: "01304-001" },
};

beforeEach(async () => {
  await resetDb();
  data = await seed();
  payments.mode = "demo";
});
afterEach(() => {
  payments.mode = "stripe";
  vi.restoreAllMocks();
});

async function paidDemoOrder() {
  const { body } = await request(app)
    .post("/api/checkout")
    .send({ items: [{ variantId: data.teeP.id, quantity: 2 }, { variantId: data.plushV.id, quantity: 1 }] })
    .expect(201);
  await request(app).post(`/api/checkout/demo/${body.orderId}/pay`).send(payer).expect(200);
  await settleEmails();
  return prisma.order.findUniqueOrThrow({ where: { id: body.orderId } });
}

describe("e-mail de confirmação", () => {
  it("todo pedido nasce com um código secreto e único", async () => {
    const { body: a } = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    const { body: b } = await request(app).post("/api/checkout").send({ items: [{ variantId: data.teeP.id, quantity: 1 }] });
    const [oa, ob] = await Promise.all([a.orderId, b.orderId].map((id) => prisma.order.findUniqueOrThrow({ where: { id } })));
    expect(oa!.accessCode).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(oa!.accessCode).not.toBe(ob!.accessCode);
  });

  it("é enviado ao pagar, com link permanente, itens, totais e endereço", async () => {
    const order = await paidDemoOrder();
    expect(mailer.outbox).toHaveLength(1);
    const mail = mailer.outbox[0]!;
    const num = order.id.slice(0, 8).toUpperCase();

    expect(mail.to).toBe("maria@exemplo.com");
    expect(mail.subject).toContain(`#${num}`);
    for (const body of [mail.html, mail.text]) {
      expect(body).toContain(`http://localhost:3000/pedido?c=${order.accessCode}`);
      expect(body).toContain(order.accessCode!);
      expect(body).toContain("Camiseta");
      expect(body).toContain("Rua Augusta, 1000");
      expect(body).toContain("01304-001");
    }
    expect(mail.text).toMatch(/Total: R\$ \d/);
    expect(order.confirmationSentAt).not.toBeNull();
  });

  it("escapa o que o cliente digitou (sem HTML injetado no e-mail)", async () => {
    await paidDemoOrder();
    const { html } = mailer.outbox[0]!;
    expect(html).not.toContain("<b>Silva</b>");
    expect(html).toContain("Maria &lt;b&gt;Silva&lt;/b&gt;");
  });

  it("não envia duas vezes (pagar de novo, webhook repetido, faxina)", async () => {
    const order = await paidDemoOrder();
    await request(app).post(`/api/checkout/demo/${order.id}/pay`).send(payer).expect(200);
    await sendOrderConfirmation(order.id);
    await retryUnsentConfirmations();
    await settleEmails();
    expect(mailer.outbox).toHaveLength(1);
  });

  it("não envia para pedido pendente ou cancelado", async () => {
    const { body } = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    expect(await sendOrderConfirmation(body.orderId)).toBe(false);
    await request(app).post(`/api/checkout/${body.orderId}/cancel`).expect(200);
    expect(await sendOrderConfirmation(body.orderId)).toBe(false);
    expect(mailer.outbox).toHaveLength(0);
  });

  it("se o envio falhar, o pagamento continua confirmado e a faxina tenta de novo", async () => {
    const spy = vi.spyOn(mailer.outbox, "push").mockImplementationOnce(() => {
      throw new Error("SMTP fora do ar");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const order = await paidDemoOrder();
    expect(order.status).toBe("PAID");
    expect(order.confirmationSentAt).toBeNull();
    spy.mockRestore();

    await prisma.order.update({ where: { id: order.id }, data: { paidAt: new Date(Date.now() - 5 * 60_000) } });
    expect(await retryUnsentConfirmations()).toBe(1);
    expect(mailer.outbox).toHaveLength(1);
  });

  it("o webhook do Stripe também dispara o e-mail", async () => {
    payments.mode = "stripe";
    vi.spyOn(stripe!.checkout.sessions, "create").mockResolvedValue({ id: "cs_mail", url: "https://checkout.stripe.com/x" } as never);
    const { body } = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    const payload = JSON.stringify({
      id: "evt_mail",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_mail",
          object: "checkout.session",
          payment_status: "paid",
          metadata: { orderId: body.orderId },
          amount_total: 6000,
          customer_details: { email: "fa@exemplo.com", name: "Fã" },
          collected_information: { shipping_details: { name: "Fã", address: { city: "Recife", state: "PE" } } },
        },
      },
    });
    const header = stripe!.webhooks.generateTestHeaderString({ payload, secret: "whsec_test_fake" });
    await request(app).post("/api/webhooks/stripe").set("stripe-signature", header).set("content-type", "application/json").send(payload).expect(200);
    await settleEmails();
    expect(mailer.outbox.map((m) => m.to)).toEqual(["fa@exemplo.com"]);
    expect(mailer.outbox[0]!.html).toContain("Cartão / Pix via Stripe");
  });
});

describe("página do pedido pelo código do e-mail", () => {
  it("abre pelo código e mostra o mesmo resumo (sem dados sensíveis)", async () => {
    const order = await paidDemoOrder();
    const res = await request(app).get(`/api/orders/by-code/${order.accessCode}`).expect(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({ status: "PAID", code: order.accessCode, shippingTo: "São Paulo - SP" });
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain("maria@exemplo.com");
    expect(raw).not.toContain("Rua Augusta");
  });

  it("a volta do checkout (session_id) entrega o código para a página trocar o link", async () => {
    const order = await paidDemoOrder();
    const res = await request(app).get(`/api/orders/by-session/${order.stripeSessionId}`).expect(200);
    expect(res.body.code).toBe(order.accessCode);
  });

  it("404 para código inválido ou inexistente", async () => {
    await request(app).get("/api/orders/by-code/curto").expect(404);
    await request(app).get(`/api/orders/by-code/${"A".repeat(22)}`).expect(404);
    await request(app).get(`/api/orders/by-code/${"A".repeat(21)}'`).expect(404);
  });
});

describe("perdi o link do pedido", () => {
  const recover = (body: object) => request(app).post("/api/orders/recover").send(body);
  const numberOf = (id: string) => `#${id.slice(0, 8).toUpperCase()}`;
  const linkMails = () => mailer.outbox.filter((m) => m.subject.startsWith("Link do seu pedido"));

  it("e-mail + número certos: reenvia o link para o e-mail da compra (sem mostrar nada na tela)", async () => {
    const order = await paidDemoOrder();
    const res = await recover({ email: "  MARIA@Exemplo.com ", number: numberOf(order.id).toLowerCase() }).expect(202);
    expect(JSON.stringify(res.body)).not.toContain(order.accessCode!);
    await settleEmails();

    expect(linkMails()).toHaveLength(1);
    const mail = linkMails()[0]!;
    expect(mail.to).toBe("maria@exemplo.com");
    expect(mail.subject).toContain(numberOf(order.id));
    expect(mail.html).toContain(`/pedido?c=${order.accessCode}`);
    expect(mail.text).toContain(`/pedido?c=${order.accessCode}`);
  });

  it("dados errados recebem exatamente a mesma resposta e nenhum e-mail sai", async () => {
    const order = await paidDemoOrder();
    const ok = await recover({ email: "maria@exemplo.com", number: numberOf(order.id) }).expect(202);
    await prisma.order.update({ where: { id: order.id }, data: { linkSentAt: null } });
    const wrongEmail = await recover({ email: "outra@exemplo.com", number: numberOf(order.id) }).expect(202);
    const wrongNumber = await recover({ email: "maria@exemplo.com", number: "#00000000" }).expect(202);
    await settleEmails();

    expect(wrongEmail.body).toEqual(ok.body);
    expect(wrongNumber.body).toEqual(ok.body);
    expect(linkMails()).toHaveLength(1);
  });

  it("não reenvia para pedido pendente ou cancelado", async () => {
    const { body } = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    await prisma.order.update({ where: { id: body.orderId }, data: { email: "maria@exemplo.com" } });
    await recover({ email: "maria@exemplo.com", number: numberOf(body.orderId) }).expect(202);
    await settleEmails();
    expect(linkMails()).toHaveLength(0);
  });

  it("no máximo um reenvio a cada 10 minutos por pedido", async () => {
    const order = await paidDemoOrder();
    const body = { email: "maria@exemplo.com", number: numberOf(order.id) };
    await recover(body).expect(202);
    await recover(body).expect(202);
    await settleEmails();
    expect(linkMails()).toHaveLength(1);

    await prisma.order.update({ where: { id: order.id }, data: { linkSentAt: new Date(Date.now() - 11 * 60_000) } });
    await recover(body).expect(202);
    await settleEmails();
    expect(linkMails()).toHaveLength(2);
  });

  it("valida o formato", async () => {
    await recover({ email: "maria@exemplo.com", number: "123" }).expect(400);
    await recover({ email: "não é email", number: "#3F9A1C2E" }).expect(400);
    await recover({ email: "maria@exemplo.com", number: "%' OR 1=1" }).expect(400);
  });

  it("admin reenvia pelo painel, e pedido antigo sem link ganha um", async () => {
    await request(app).post("/api/admin/orders/x/resend-link").expect(401);

    const order = await paidDemoOrder();
    await prisma.order.update({ where: { id: order.id }, data: { accessCode: null } });
    const admin = await loginAgent();
    const res = await admin.post(`/api/admin/orders/${order.id}/resend-link`).set("Origin", "http://localhost:3000").expect(200);
    expect(res.body.sentTo).toBe("maria@exemplo.com");

    const updated = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(updated.accessCode).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(linkMails().at(-1)!.html).toContain(`/pedido?c=${updated.accessCode}`);
  });

  it("admin não reenvia link de pedido pendente", async () => {
    const { body } = await request(app).post("/api/checkout").send({ items: [{ variantId: data.plushV.id, quantity: 1 }] });
    const admin = await loginAgent();
    await admin.post(`/api/admin/orders/${body.orderId}/resend-link`).expect(409);
    await admin.post("/api/admin/orders/nao-existe/resend-link").expect(404);
  });

  it("limita tentativas por IP (5 a cada 15 min)", async () => {
    process.env.TEST_RATE_LIMIT = "1";
    try {
      const body = { email: "maria@exemplo.com", number: "#00000000" };
      for (let i = 0; i < 5; i++) await recover(body).expect(202);
      await recover(body).expect(429);
    } finally {
      delete process.env.TEST_RATE_LIMIT;
    }
  });
});
