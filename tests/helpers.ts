import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { mailer } from "../src/lib/mailer.js";
import { settleEmails } from "../src/services/notifications.js";

export const app = createApp();
export const ADMIN = { email: "admin@test.com", password: "senha-de-teste-123" };

export async function resetDb() {
  await settleEmails(); // nenhum e-mail do teste anterior chega atrasado
  mailer.outbox.length = 0;
  await prisma.orderItem.deleteMany();
  await prisma.order.deleteMany();
  await prisma.variant.deleteMany();
  await prisma.product.deleteMany();
  await prisma.adminUser.deleteMany();
}

export async function seed() {
  const tee = await prisma.product.create({
    data: {
      slug: "camiseta",
      name: "Camiseta",
      description: "",
      priceCents: 11990,
      variants: { create: [{ size: "P", stock: 2 }, { size: "M", stock: 0 }] },
    },
    include: { variants: true },
  });
  const plush = await prisma.product.create({
    data: { slug: "pelucia", name: "Pelúcia", description: "", priceCents: 6000, variants: { create: [{ size: null, stock: 1 }] } },
    include: { variants: true },
  });
  const hidden = await prisma.product.create({
    data: { slug: "oculto", name: "Oculto", description: "", priceCents: 100, active: false, variants: { create: [{ stock: 5 }] } },
    include: { variants: true },
  });
  await prisma.adminUser.create({ data: { email: ADMIN.email, passwordHash: await bcrypt.hash(ADMIN.password, 4) } });

  const v = (p: typeof tee, size: string | null) => p.variants.find((x) => x.size === size)!;
  return { tee, plush, hidden, teeP: v(tee, "P"), teeM: v(tee, "M"), plushV: v(plush, null), hiddenV: v(hidden, null) };
}

export async function loginAgent() {
  const agent = request.agent(app);
  await agent.post("/api/admin/login").send(ADMIN).expect(200);
  return agent;
}

export const stock = async (variantId: string) => (await prisma.variant.findUniqueOrThrow({ where: { id: variantId } })).stock;
