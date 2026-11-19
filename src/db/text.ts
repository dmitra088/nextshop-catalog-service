/**
 * Whether `value` holds U+0000. Postgres text can't store that character, so no catalog_db value contains it, and a
 * bound parameter that does fails its whole statement (SQLSTATE 22021, which toAppError doesn't name: a 500). zod's
 * string checks let it through (trim() keeps it), so it is checked before a value reaches a query: a search value with
 * one matches nothing, and an admin text field with one is refused.
 */
export const containsNul = (value: string): boolean => value.includes("\u0000");
