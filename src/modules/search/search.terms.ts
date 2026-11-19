import { sql, type SQL } from "drizzle-orm";
import { productSearch } from "../../db/schema.js";
import { containsNul } from "../../db/text.js";

// api.md's search term rules, shared by GET /products (q) and GET /search/refine. They reproduce web-kit 0.1.0's
// matchesQuery, which test/parity.test.ts checks against the fixture web-kit itself computed.

/**
 * The terms of `q`: trimmed, lower-cased with JavaScript's toLowerCase() (as web-kit does, so SQL's locale never
 * decides) and split on whitespace. A blank `q` has no terms, so it filters nothing.
 */
export const searchTerms = (q: string): string[] => q.trim().toLowerCase().split(/\s+/).filter(Boolean);

/**
 * One condition per term, to AND together: the term appears in product_search.search_text as typed, or with one
 * trailing "s" removed ("headphones" also tries "headphone"). strpos has no wildcards, so "%" and "_" match only
 * themselves. A term that is just "s" strips to "", which strpos finds at position 1 in any text, just as web-kit's
 * includes("") matches every product.
 */
export function termConditions(terms: readonly string[]): SQL[] {
  return terms.map((term) => {
    // No search_text can hold a NUL, so such a term matches nothing, as web-kit's includes() finds nothing. Bound as a
    // parameter it would fail the query instead.
    if (containsNul(term)) return sql`false`;
    const typed = sql`strpos(${productSearch.searchText}, ${term}) > 0`;
    const singular = term.replace(/s$/, "");
    return singular === term ? typed : sql`(${typed} OR strpos(${productSearch.searchText}, ${singular}) > 0)`;
  });
}
