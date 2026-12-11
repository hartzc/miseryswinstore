import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../db.js";
import { adminResendOrderLink } from "../../services/notifications.js";
import { ORDER_STATUSES, setOrderStatus } from "../../services/orders.js";

export const adminOrdersRouter = Router();

adminOrdersRouter.get("/", async (req, res) => {
  const { status } = z.object({ status: z.enum(ORDER_STATUSES).optional() }).parse(req.query);
  const orders = await prisma.order.findMany({
    where: status ? { status } : {},
    include: { items: true },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  res.json(orders.map((o) => ({ ...o, shippingAddress: o.shippingAddress ? JSON.parse(o.shippingAddress) : null })));
});

adminOrdersRouter.patch("/:id", async (req, res) => {
  const { status } = z.object({ status: z.enum(ORDER_STATUSES) }).parse(req.body);
  res.json(await setOrderStatus(req.params.id, status));
});

/** Suporte: reenvia o link permanente para o e-mail da compra. */
adminOrdersRouter.post("/:id/resend-link", async (req, res) => {
  res.json(await adminResendOrderLink(req.params.id));
});

export const adminStatsRouter = Router();

adminStatsRouter.get("/", async (_req, res) => {
  const paidStatuses = ["PAID", "SHIPPED", "DELIVERED"];
  const [revenue, byStatus, lowStock] = await Promise.all([
    prisma.order.aggregate({ where: { status: { in: paidStatuses } }, _sum: { totalCents: true }, _count: true }),
    prisma.order.groupBy({ by: ["status"], _count: true }),
    prisma.variant.findMany({
      where: { stock: { lte: 3 }, product: { active: true } },
      include: { product: { select: { name: true } } },
      orderBy: { stock: "asc" },
    }),
  ]);
  res.json({
    revenueCents: revenue._sum.totalCents ?? 0,
    paidOrders: revenue._count,
    byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count])),
    lowStock: lowStock.map((v) => ({ product: v.product.name, size: v.size, stock: v.stock })),
  });
});
