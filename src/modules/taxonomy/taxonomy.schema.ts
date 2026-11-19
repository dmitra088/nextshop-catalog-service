import * as z from "zod";

// GET /api/catalog/departments takes no parameters. Its answer, api.md's DepartmentsResponse: the taxonomy tree, with
// the number of active products under each node.

const activeCount = z.number().int().min(0);

const subcategorySchema = z.object({ slug: z.string(), name: z.string(), count: activeCount });

const categorySchema = z.object({
  slug: z.string(),
  name: z.string(),
  /** Its own products plus its subcategories'. Products sit only on leaves, so one of the two is always 0. */
  count: activeCount,
  /** [] when the category has none. */
  subcategories: z.array(subcategorySchema),
});

const departmentSchema = z.object({
  slug: z.string(),
  name: z.string(),
  /** One of the six departments on the home page. */
  featured: z.boolean(),
  /** Every product under its categories. */
  count: activeCount,
  categories: z.array(categorySchema),
});

export const departmentsSchema = z.object({ departments: z.array(departmentSchema) });

export type DepartmentsResponse = z.output<typeof departmentsSchema>;
