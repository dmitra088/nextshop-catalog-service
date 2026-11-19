import { describe, expect, it } from "vitest";
import { isRetryable, retryOnce } from "../src/db/retry.js";

// The rule behind the admin stock delta's retry (and, next, reserve's and release's): one more attempt after a
// deadlock or a serialization failure, never after anything else. test/admin-stock.test.ts checks it over HTTP.

/** pg's DatabaseError, as far as service-kit's pgErrorOf looks: an Error whose code is the SQLSTATE. */
const pgError = (code: string) => Object.assign(new Error(`SQLSTATE ${code}`), { code });

/** drizzle-orm 0.45's DrizzleQueryError: the SQLSTATE sits on its cause. */
const drizzleError = (code: string) =>
  Object.assign(new Error("Failed query: update products …\nparams: 1"), {
    query: "update products …",
    params: [1],
    cause: pgError(code),
  });

/** An attempt that fails with `failures`, in order, and then succeeds; `calls` counts the attempts. */
function attempts(...failures: Error[]) {
  let calls = 0;
  const attempt = () => {
    calls += 1;
    const failure = failures.shift();
    return failure === undefined ? Promise.resolve("done") : Promise.reject(failure);
  };
  return { attempt, calls: () => calls };
}

describe("isRetryable", () => {
  it("is true for a deadlock and a serialization failure, bare or wrapped by Drizzle", () => {
    for (const code of ["40P01", "40001"]) {
      expect(isRetryable(pgError(code)), code).toBe(true);
      expect(isRetryable(drizzleError(code)), code).toBe(true);
    }
  });

  it("is false for the other busy SQLSTATEs, other Postgres errors and anything else", () => {
    for (const code of ["55P03", "57014", "23505", "23514", "08006"]) {
      expect(isRetryable(drizzleError(code)), code).toBe(false);
    }
    expect(isRetryable(new Error("connect ECONNREFUSED"))).toBe(false);
    expect(isRetryable(undefined)).toBe(false);
  });
});

describe("retryOnce", () => {
  it("returns the first attempt's result without retrying", async () => {
    const { attempt, calls } = attempts();
    const retried: unknown[] = [];
    await expect(retryOnce(attempt, (error) => retried.push(error))).resolves.toBe("done");
    expect(calls()).toBe(1);
    expect(retried).toEqual([]);
  });

  it("tries once more after a deadlock or a serialization failure, and tells onRetry", async () => {
    for (const code of ["40P01", "40001"]) {
      const failure = drizzleError(code);
      const { attempt, calls } = attempts(failure);
      const retried: unknown[] = [];
      await expect(retryOnce(attempt, (error) => retried.push(error))).resolves.toBe("done");
      expect(calls(), code).toBe(2);
      expect(retried, code).toEqual([failure]);
    }
  });

  it("throws the second failure as it is: errorHandler answers it 503 db_busy", async () => {
    const second = drizzleError("40P01");
    const { attempt, calls } = attempts(drizzleError("40P01"), second);
    await expect(retryOnce(attempt)).rejects.toBe(second);
    expect(calls()).toBe(2);
  });

  it("never retries any other error", async () => {
    for (const failure of [drizzleError("57014"), drizzleError("23514"), new Error("socket hang up")]) {
      const { attempt, calls } = attempts(failure);
      await expect(retryOnce(attempt)).rejects.toBe(failure);
      expect(calls()).toBe(1);
    }
  });
});
