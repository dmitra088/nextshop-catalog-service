import { asc, count, eq } from "drizzle-orm";
import type { Database } from "../../db/client.js";
import { categories, departments, productSearch } from "../../db/schema.js";

export type DepartmentRow = { id: number; slug: string; name: string; featured: boolean };
export type CategoryRow = { id: number; departmentId: number; parentId: number | null; slug: string; name: string };

/** Data access for the taxonomy. Its tables change only through migrations; the counts change with every edit. */
export class TaxonomyRepository {
  constructor(private readonly db: Database) {}

  /** Every department, in taxonomy order (database.md: ORDER BY position, id). */
  departments(): Promise<DepartmentRow[]> {
    return this.db
      .select({ id: departments.id, slug: departments.slug, name: departments.name, featured: departments.featured })
      .from(departments)
      .orderBy(asc(departments.position), asc(departments.id));
  }

  /** Every category and subcategory. position orders siblings, so ordering by it keeps each list in taxonomy order. */
  categories(): Promise<CategoryRow[]> {
    return this.db
      .select({
        id: categories.id,
        departmentId: categories.departmentId,
        parentId: categories.parentId,
        slug: categories.slug,
        name: categories.name,
      })
      .from(categories)
      .orderBy(asc(categories.position), asc(categories.id));
  }

  /**
   * Active products per leaf: a product's category_id is the leaf it sits on, a subcategory or a category without
   * subcategories. The service adds these up to the category and department levels.
   */
  async activeCountsByLeaf(): Promise<Map<number, number>> {
    const rows = await this.db
      .select({ categoryId: productSearch.categoryId, count: count() })
      .from(productSearch)
      .where(eq(productSearch.status, "active"))
      .groupBy(productSearch.categoryId);
    return new Map(rows.map((row) => [row.categoryId, row.count]));
  }
}
