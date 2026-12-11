import type { Prisma } from "@prisma/client";

export const productInclude = {
  variants: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, // id (cuid) segue a ordem de cadastro
} satisfies Prisma.ProductInclude;

export type ProductWithVariants = Prisma.ProductGetPayload<{ include: typeof productInclude }>;

/** Formato público: não expõe o estoque exato, só se tem ou não. */
export function toPublicProduct(p: ProductWithVariants) {
  const variants = p.variants.map((v) => ({ id: v.id, size: v.size, inStock: v.stock > 0 }));
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    priceCents: p.priceCents,
    imageUrl: p.imageUrl,
    tag: p.tag,
    hasSizes: variants.some((v) => v.size !== null),
    available: variants.some((v) => v.inStock),
    variants,
  };
}

export function slugify(text: string) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}
