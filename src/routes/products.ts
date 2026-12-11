import { Router } from "express";
import { prisma } from "../db.js";
import { HttpError } from "../lib/errors.js";
import { productInclude, toPublicProduct } from "../services/products.js";

export const productsRouter = Router();

productsRouter.get("/", async (_req, res) => {
  const products = await prisma.product.findMany({
    where: { active: true },
    include: productInclude,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  res.json(products.map(toPublicProduct));
});

productsRouter.get("/:slug", async (req, res) => {
  const product = await prisma.product.findFirst({
    where: { slug: req.params.slug, active: true },
    include: productInclude,
  });
  if (!product) throw new HttpError(404, "Produto não encontrado");
  res.json(toPublicProduct(product));
});
