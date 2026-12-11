import { unlink } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { app, ADMIN, loginAgent, resetDb, seed } from "./helpers.js";

let data: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => {
  await resetDb();
  data = await seed();
});

const PNG_1PX = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6300010000050001" + "0d0a2db40000000049454e44ae426082",
  "hex",
);

describe("sessão do admin", () => {
  it("logout invalida o token no servidor (cookie copiado não serve mais)", async () => {
    const login = await request(app).post("/api/admin/login").send(ADMIN).expect(200);
    const cookie = login.headers["set-cookie"]![0]!.split(";")[0]!;
    await request(app).get("/api/admin/me").set("Cookie", cookie).expect(200);
    await request(app).post("/api/admin/logout").set("Cookie", cookie).expect(204);
    await request(app).get("/api/admin/me").set("Cookie", cookie).expect(401);
  });

  it("cookie é httpOnly e SameSite=Strict", async () => {
    const login = await request(app).post("/api/admin/login").send(ADMIN).expect(200);
    const cookie = login.headers["set-cookie"]![0]!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
  });

  it("token forjado com alg none ou assinatura errada é recusado", async () => {
    const admin = await prisma.adminUser.findFirstOrThrow();
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const none = `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: admin.id, ver: 0 })}.`;
    await request(app).get("/api/admin/orders").set("Cookie", `ms_admin=${none}`).expect(401);
    const bad = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: admin.id, ver: 0 })}.assinatura-falsa`;
    await request(app).get("/api/admin/orders").set("Cookie", `ms_admin=${bad}`).expect(401);
  });
});

describe("CSRF / origem", () => {
  it("bloqueia POST de outro site", async () => {
    await request(app)
      .post("/api/checkout")
      .set("Origin", "https://site-malicioso.example")
      .send({ items: [{ variantId: data.plushV.id, quantity: 1 }] })
      .expect(403);
  });

  it("bloqueia ação de admin vinda de outro site mesmo com cookie válido", async () => {
    const agent = await loginAgent();
    await agent.delete(`/api/admin/products/${data.plush.id}`).set("Origin", "https://site-malicioso.example").expect(403);
    expect(await prisma.product.count({ where: { id: data.plush.id } })).toBe(1);
  });

  it("aceita a própria origem", async () => {
    await request(app).post("/api/checkout").set("Origin", "http://localhost:3000").send({ items: [] }).expect(400);
  });
});

describe("entrada maliciosa", () => {
  it("JSON malformado responde 400, não 500", async () => {
    await request(app).post("/api/checkout").set("content-type", "application/json").send("{oops").expect(400);
  });

  it("upload recusa arquivo que finge ser imagem", async () => {
    const agent = await loginAgent();
    const res = await agent
      .post("/api/admin/products/upload")
      .attach("image", Buffer.from("<script>alert(1)</script>"), { filename: "x.png", contentType: "image/png" })
      .expect(400);
    expect(res.body.error).toMatch(/não é uma imagem/);
  });

  it("upload aceita PNG de verdade", async () => {
    const agent = await loginAgent();
    const res = await agent
      .post("/api/admin/products/upload")
      .attach("image", PNG_1PX, { filename: "ok.png", contentType: "image/png" })
      .expect(201);
    expect(res.body.url).toMatch(/^\/uploads\/[\w-]+\.png$/);
    await unlink(path.resolve("public", res.body.url.slice(1)));
  });

  it("imagem do produto não pode apontar para fora do site", async () => {
    const agent = await loginAgent();
    for (const imageUrl of ["https://evil.example/x.png", "javascript:alert(1)", "/uploads/../../.env"]) {
      await agent
        .post("/api/admin/products")
        .send({ name: "X", priceCents: 100, imageUrl, variants: [{ size: null, stock: 1 }] })
        .expect(400);
    }
  });

  it("id do pedido é uuid aleatório", async () => {
    const order = await prisma.order.create({ data: { totalCents: 1 } });
    expect(order.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("dados sensíveis", () => {
  it("página do pedido não vaza endereço, e-mail completo nem sobrenome", async () => {
    await prisma.order.create({
      data: {
        totalCents: 1,
        status: "PAID",
        email: "maria.silva@x.com",
        customerName: "Maria Silva",
        shippingAddress: JSON.stringify({ line1: "Rua Secreta, 123", city: "Recife", state: "PE", postal_code: "50000-000" }),
        stripeSessionId: "cs_x",
      },
    });
    const res = await request(app).get("/api/orders/by-session/cs_x").expect(200);
    const body = JSON.stringify(res.body);
    expect(body).not.toMatch(/maria\.silva@|Silva|Rua Secreta|50000/);
    expect(res.body).toMatchObject({ firstName: "Maria", shippingTo: "Recife - PE", email: "m••••••@x.com" });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("rotas de admin exigem login", async () => {
    for (const [m, url] of [
      ["get", "/api/admin/orders"],
      ["get", "/api/admin/stats"],
      ["get", "/api/admin/products"],
      ["post", "/api/admin/products"],
      ["post", "/api/admin/products/upload"],
    ] as const) {
      await request(app)[m](url).expect(401);
    }
  });

  it("arquivos do servidor não são acessíveis pela web", async () => {
    for (const url of ["/.env", "/../.env", "/%2e%2e/.env", "/prisma/dev.db", "/package.json", "/src/env.ts"]) {
      const res = await request(app).get(url);
      expect(res.status, url).toBe(404);
    }
  });
});

// por último: estes testes consomem o limite de login do IP da suíte
describe("força bruta no login", () => {
  it("forjar X-Forwarded-For não burla o limite de tentativas", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await request(app)
        .post("/api/admin/login")
        .set("X-Forwarded-For", `10.0.0.${i}`)
        .send({ email: ADMIN.email, password: `chute-${i}` });
      codes.push(res.status);
    }
    expect(codes).toContain(429);
  });
});
