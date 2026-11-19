import type { SessionUser } from "@dmitra088/nextshop-service-kit";
import type { RequestHandler, Response } from "express";
import type { ProductIdParams } from "../products/products.schema.js";
import type { AdminProductsQuery, CreateProductBody, PatchProductBody, StockBody } from "./admin.schema.js";
import type { AdminService } from "./admin.service.js";

/** The signed-in admin. requireAdmin, the admin router's first middleware, has set it before any handler runs. */
function adminOf(res: Response): SessionUser {
  const { user } = res.locals;
  if (user === undefined) throw new Error("an admin handler ran without requireAdmin in front of it");
  return user;
}

/**
 * HTTP in, HTTP out: reads what the route's checks already parsed, calls the service, sends the answer. Everything
 * here goes out with the app-wide private, no-store.
 */
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  /** GET /api/catalog/admin/products?pageSize=200 */
  list: RequestHandler = async (req, res) => {
    res.json(await this.admin.list(req.query as unknown as AdminProductsQuery));
  };

  /** POST /api/catalog/admin/products */
  create: RequestHandler = async (req, res) => {
    res.status(201).json(await this.admin.create(req.body as CreateProductBody));
  };

  /** GET /api/catalog/admin/products/:id */
  detail: RequestHandler = async (req, res) => {
    const { id } = req.params as ProductIdParams;
    res.json(await this.admin.detail(Number(id)));
  };

  /** PATCH /api/catalog/admin/products/:id */
  update: RequestHandler = async (req, res) => {
    const { id } = req.params as ProductIdParams;
    res.json(await this.admin.update(Number(id), req.body as PatchProductBody));
  };

  /** POST /api/catalog/admin/products/:id/stock, logged with the admin's id on the request's logger. */
  stock: RequestHandler = async (req, res) => {
    const { id } = req.params as ProductIdParams;
    const adjuster = { adminId: adminOf(res).id, log: req.log };
    res.json(await this.admin.adjustStock(Number(id), req.body as StockBody, adjuster));
  };

  /** GET /api/catalog/admin/stats */
  stats: RequestHandler = async (_req, res) => {
    res.json(await this.admin.stats());
  };
}
