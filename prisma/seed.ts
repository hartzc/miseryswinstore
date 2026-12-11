import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const products = [
  {
    slug: "camiseta-all-blue",
    name: "Camiseta ALL BLUE",
    description:
      "Camiseta branca 100% algodão com a arte do ALL BLUE estampada nas costas. shaarksz + miseryswin ^^",
    priceCents: 11990,
    imageUrl: "/assets/img/allblueshirt.jpg",
    tag: "drop novo",
    sortOrder: 0,
    variants: [
      { size: "P", stock: 10 },
      { size: "M", stock: 15 },
      { size: "G", stock: 15 },
      { size: "GG", stock: 8 },
    ],
  },
  {
    slug: "pelucia-misery",
    name: "Pelúcia Misery",
    description:
      "Pelúcia de crochê feita à mão, peça por peça. Gorro de espiral, moletom azul, calça verde e um chaveirinho de cogumelo. Tiragem pequena: cada uma sai um pouco diferente.",
    priceCents: 6000,
    imageUrl: "/assets/img/pelucinha.webp",
    tag: "feita à mão",
    sortOrder: 1,
    variants: [{ size: null, stock: 5 }],
  },
];

async function main() {
  for (const { variants, ...p } of products) {
    const exists = await prisma.product.findUnique({ where: { slug: p.slug } });
    if (exists) continue; // não sobrescreve o que o admin já editou
    await prisma.product.create({
      data: { ...p, variants: { create: variants.map((v, i) => ({ ...v, sortOrder: i })) } },
    });
    console.log(`produto criado: ${p.name}`);
  }

  const email = process.env.ADMIN_EMAIL?.toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (email && password) {
    const existing = await prisma.adminUser.findUnique({ where: { email } });
    if (!existing) {
      await prisma.adminUser.create({ data: { email, passwordHash: await bcrypt.hash(password, 12) } });
    } else if (!(await bcrypt.compare(password, existing.passwordHash))) {
      // senha trocada no .env: atualiza e derruba todas as sessões abertas
      await prisma.adminUser.update({
        where: { email },
        data: { passwordHash: await bcrypt.hash(password, 12), sessionVersion: { increment: 1 } },
      });
    }
    console.log(`admin pronto: ${email}`);
  } else {
    console.warn("ADMIN_EMAIL/ADMIN_PASSWORD não definidos: nenhum admin criado.");
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
