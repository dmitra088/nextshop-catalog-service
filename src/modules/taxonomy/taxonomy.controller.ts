import type { RequestHandler } from "express";
import { sendPublicRead } from "../../http/cache.js";
import type { TaxonomyService } from "./taxonomy.service.js";

/** HTTP in, HTTP out. The 200 is a public read; an error thrown on the way keeps the app-wide private, no-store. */
export class TaxonomyController {
  constructor(private readonly taxonomy: TaxonomyService) {}

  /** GET /api/catalog/departments */
  departments: RequestHandler = async (_req, res) => {
    sendPublicRead(res, await this.taxonomy.departments());
  };
}
