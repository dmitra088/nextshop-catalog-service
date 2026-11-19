import * as z from "zod";

/** GET /api/catalog/search/refine: q is required, 1 to 100 characters once trimmed. */
export const refineQuery = z.strictObject({ q: z.string().trim().min(1).max(100) });

export type RefineQuery = z.output<typeof refineQuery>;

/** The "Refine within" rail: departments with at least one match, in taxonomy order. [] when nothing matched. */
export const refineSchema = z.object({
  departments: z.array(z.object({ slug: z.string(), name: z.string(), count: z.number().int().min(1) })),
});

export type Refine = z.output<typeof refineSchema>;
