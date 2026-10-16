import { validate } from "@dmitra088/nextshop-service-kit";
import express, { type Router } from "express";
import type { Database } from "../../db/client.js";
import { ProductsController } from "./products.controller.js";
import { ProductsRepository } from "./products.repository.js";
import { listProductsQuery } from "./products.schema.js";
import { ProductsService } from "./products.service.js";

/** Mounted at /api/catalog. Browsing is public; admin writes will add requireAdmin in Phase 2. */
export function productsRouter(db: Database): Router {
  const controller = new ProductsController(new ProductsService(new ProductsRepository(db)));
  const router = express.Router();
  router.get("/products", validate({ query: listProductsQuery }), controller.list);
  return router;
}
