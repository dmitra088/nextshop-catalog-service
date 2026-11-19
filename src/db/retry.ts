import { pgErrorOf } from "@dmitra088/nextshop-service-kit";

/**
 * deadlock_detected and serialization_failure: Postgres aborted the statement or transaction as a whole, so nothing it
 * did was kept and running it again is safe. The other "busy" SQLSTATEs (lock or statement timeout) are not retried:
 * waiting as long again would rarely help, and the caller has already waited.
 */
const RETRYABLE_SQLSTATES: ReadonlySet<string> = new Set(["40P01", "40001"]);

/** Whether `error` is a deadlock or a serialization failure, bare or inside drizzle-orm's DrizzleQueryError. */
export function isRetryable(error: unknown): boolean {
  const code = pgErrorOf(error)?.code;
  return code !== undefined && RETRYABLE_SQLSTATES.has(code);
}

/**
 * Runs `attempt`, and once more when Postgres aborted it with a deadlock or a serialization failure (api.md "Postgres
 * errors": the short writes that lock rows, the admin stock delta among them, retry once). `onRetry` hears about the
 * first failure, for a log line. A second failure, like any other error, is thrown as it is: errorHandler answers
 * 40P01 and 40001 with 503 db_busy through toAppError.
 */
export async function retryOnce<T>(attempt: () => Promise<T>, onRetry?: (error: unknown) => void): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!isRetryable(error)) throw error;
    onRetry?.(error);
    return attempt();
  }
}
