import type { RequestHandler } from "express";
import { sendPublicRead } from "../../http/cache.js";
import type { RefineQuery } from "./search.schema.js";
import type { SearchService } from "./search.service.js";

/** HTTP in, HTTP out. The 200 is a public read; an error thrown on the way keeps the app-wide private, no-store. */
export class SearchController {
  constructor(private readonly search: SearchService) {}

  /** GET /api/catalog/search/refine?q=headphone */
  refine: RequestHandler = async (req, res) => {
    const { q } = req.query as unknown as RefineQuery;
    sendPublicRead(res, await this.search.refine(q));
  };
}
