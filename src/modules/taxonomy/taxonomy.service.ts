import type { CategoryRow, TaxonomyRepository } from "./taxonomy.repository.js";
import type { DepartmentsResponse } from "./taxonomy.schema.js";

const sum = (nodes: readonly { count: number }[]): number => nodes.reduce((total, node) => total + node.count, 0);

/** `items` grouped by `key`, each group keeping the items' order. */
function groupBy<T>(items: readonly T[], key: (item: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

/** Business rules for the taxonomy. Talks to the repository, never to Express. */
export class TaxonomyService {
  constructor(private readonly taxonomy: TaxonomyRepository) {}

  /**
   * GET /departments: every department, category and subcategory in position order, including those without products
   * (count 0), each counting the active products under it.
   */
  async departments(): Promise<DepartmentsResponse> {
    const departments = await this.taxonomy.departments();
    const categories = await this.taxonomy.categories();
    const leafCounts = await this.taxonomy.activeCountsByLeaf();
    const countOf = (id: number) => leafCounts.get(id) ?? 0;

    // A row without a parent is a category; one with a parent is a subcategory. The taxonomy is never deeper.
    const topLevel = groupBy(
      categories.filter((category) => category.parentId === null),
      (category) => category.departmentId
    );
    const children = groupBy(
      categories.filter((category): category is CategoryRow & { parentId: number } => category.parentId !== null),
      (subcategory) => subcategory.parentId
    );

    return {
      departments: departments.map(({ id, slug, name, featured }) => {
        const departmentCategories = (topLevel.get(id) ?? []).map((category) => {
          const subcategories = (children.get(category.id) ?? []).map((subcategory) => ({
            slug: subcategory.slug,
            name: subcategory.name,
            count: countOf(subcategory.id),
          }));
          return {
            slug: category.slug,
            name: category.name,
            count: countOf(category.id) + sum(subcategories),
            subcategories,
          };
        });
        return { slug, name, featured, count: sum(departmentCategories), categories: departmentCategories };
      }),
    };
  }
}
