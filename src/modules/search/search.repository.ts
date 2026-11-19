import { and, asc, count, eq } from "drizzle-orm";
import type { Database } from "../../db/client.js";
import { departments, productSearch } from "../../db/schema.js";
import { termConditions } from "./search.terms.js";
import type { Refine } from "./search.schema.js";

/** Data access for search. Only this layer talks to Drizzle. */
export class SearchRepository {
  constructor(private readonly db: Database) {}

  /**
   * Active products matching every term, counted per department, with no other filter. Only departments with a match
   * come back (an inner join and GROUP BY), in taxonomy order. Grouping by the department's primary key lets the
   * query select its slug and name and sort by its position.
   */
  departmentCounts(terms: readonly string[]): Promise<Refine["departments"]> {
    return this.db
      .select({ slug: departments.slug, name: departments.name, count: count() })
      .from(productSearch)
      .innerJoin(departments, eq(departments.id, productSearch.departmentId))
      .where(and(eq(productSearch.status, "active"), ...termConditions(terms)))
      .groupBy(departments.id)
      .orderBy(asc(departments.position), asc(departments.id));
  }
}
