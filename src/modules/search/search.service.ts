import type { SearchRepository } from "./search.repository.js";
import type { Refine } from "./search.schema.js";
import { searchTerms } from "./search.terms.js";

/** Business rules for search. Talks to the repository, never to Express. */
export class SearchService {
  constructor(private readonly search: SearchRepository) {}

  /** GET /search/refine: per-department counts for q under the search term rules, filtered by q only. */
  async refine(q: string): Promise<Refine> {
    return { departments: await this.search.departmentCounts(searchTerms(q)) };
  }
}
