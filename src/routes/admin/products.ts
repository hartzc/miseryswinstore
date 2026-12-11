import crypto from "node:crypto";
import { open, unlink } from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { prisma } from "../../db.js";
import { HttpError } from "../../lib/errors.js";
import { productInclude, slugify } from "../../services/products.js";

export const adminProductsRouter = Router();

const variantSchema = z.object({
  id: z.string().optional(),
  size: z.string().trim().min(1).max(10).nullable(),
  stock: z.number().int().min(0).max(100000),
});

const productSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().max(120).optional(),
  description: z.string().trim().max(2000).default(""),
  priceCents: z.number().int().min(0).max(10_000_000),
  // só imagens do próprio site: /uploads/... ou /assets/...
  imageUrl: z
    .string()
    .trim()
    .max(500)
    .regex(/^\/(uploads|assets)\/[\w./-]+$/, "Use uma imagem enviada pelo painel")
    .refine((u) => !u.includes(".."), "Caminho inválido")
    .nullable()
    .default(null),
  tag: z.string().trim().max(30).nullable().default(null),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  variants: z
    .array(variantSchema)
    .min(1, "Cadastre pelo menos uma variante (use tamanho vazio para tamanho único)")
    .refine((vs) => new Set(vs.map((v) => v.size ?? "")).size === vs.length, "Tamanhos repetidos"),
});

adminProductsRouter.get("/", async (_req, res) => {
  const products = await prisma.product.findMany({
    include: productInclude,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  res.json(products);
});

adminProductsRouter.post("/", async (req, res) => {
  const data = productSchema.parse(req.body);
  const slug = slugify(data.slug || data.name);
  if (await prisma.product.findUnique({ where: { slug } })) throw new HttpError(409, "Já existe produto com esse slug");

  const product = await prisma.product.create({
    data: {
      ...data,
      slug,
      variants: { create: data.variants.map((v, i) => ({ size: v.size, stock: v.stock, sortOrder: i })) },
    },
    include: productInclude,
  });
  res.status(201).json(product);
});

adminProductsRouter.put("/:id", async (req, res) => {
  const data = productSchema.parse(req.body);
  const id = req.params.id;
  const existing = await prisma.product.findUnique({ where: { id }, include: { variants: true } });
  if (!existing) throw new HttpError(404, "Produto não encontrado");

  const slug = slugify(data.slug || data.name);
  const clash = await prisma.product.findUnique({ where: { slug } });
  if (clash && clash.id !== id) throw new HttpError(409, "Já existe produto com esse slug");

  const product = await prisma.$transaction(async (tx) => {
    const keepIds = data.variants.flatMap((v) => (v.id ? [v.id] : []));
    // variantes removidas: o histórico de pedidos guarda nome/tamanho, então pode apagar
    await tx.variant.deleteMany({ where: { productId: id, id: { notIn: keepIds } } });

    for (const [i, v] of data.variants.entries()) {
      const owned = v.id && existing.variants.some((x) => x.id === v.id);
      if (owned) {
        await tx.variant.update({ where: { id: v.id }, data: { size: v.size, stock: v.stock, sortOrder: i } });
      } else {
        await tx.variant.create({ data: { productId: id, size: v.size, stock: v.stock, sortOrder: i } });
      }
    }

    const { variants: _v, ...fields } = data;
    return tx.product.update({ where: { id }, data: { ...fields, slug }, include: productInclude });
  });
  res.json(product);
});

adminProductsRouter.delete("/:id", async (req, res) => {
  const { count } = await prisma.product.deleteMany({ where: { id: req.params.id } });
  if (!count) throw new HttpError(404, "Produto não encontrado");
  res.status(204).end();
});

/* ---------- upload de imagem ---------- */
const UPLOAD_DIR = path.resolve("public/uploads");
const ALLOWED = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
  ["image/avif", ".avif"],
  ["image/gif", ".gif"],
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ALLOWED.get(file.mimetype)}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED.has(file.mimetype)) cb(null, true);
    else cb(new HttpError(400, "Formato de imagem não suportado (use JPG, PNG, WEBP, AVIF ou GIF)"));
  },
});

/** Confere a "assinatura" binária do arquivo: o tipo declarado pelo navegador pode ser falsificado. */
async function looksLikeImage(filePath: string, mimetype: string) {
  const fh = await open(filePath, "r");
  try {
    const { buffer } = await fh.read(Buffer.alloc(16), 0, 16, 0);
    const hex = buffer.toString("hex");
    const ascii = buffer.toString("latin1");
    switch (mimetype) {
      case "image/jpeg":
        return hex.startsWith("ffd8ff");
      case "image/png":
        return hex.startsWith("89504e470d0a1a0a");
      case "image/gif":
        return ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a");
      case "image/webp":
        return ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP";
      case "image/avif":
        return ascii.slice(4, 8) === "ftyp" && /avi[fs]/.test(ascii.slice(8, 16));
      default:
        return false;
    }
  } finally {
    await fh.close();
  }
}

adminProductsRouter.post("/upload", upload.single("image"), async (req, res) => {
  if (!req.file) throw new HttpError(400, "Envie uma imagem no campo 'image'");
  if (!(await looksLikeImage(req.file.path, req.file.mimetype))) {
    await unlink(req.file.path).catch(() => {});
    throw new HttpError(400, "O arquivo não é uma imagem válida");
  }
  res.status(201).json({ url: `/uploads/${req.file.filename}` });
});
