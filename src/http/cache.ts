import type { RequestHandler, Response } from "express";

// api.md "Caching". Health and readiness send their own `no-store` and are mounted before `noStore`.

/** Admin, internal, and every error, public reads' errors included. */
export const PRIVATE_NO_STORE = "private, no-store";

/** A public read's 200 (departments, products, batch, product, refine), set just before it is sent. */
export const PUBLIC_READ = "public, max-age=30, stale-while-revalidate=60";

/**
 * Mounted before the routers, so nothing they answer is cached unless a public read overrides it for its 200. Errors
 * thrown on the way (a 404, a 400, a 503) keep this value, because the override comes only right before a success.
 */
export const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", PRIVATE_NO_STORE);
  next();
};

/**
 * Sends a public read's 200. The only place PUBLIC_READ replaces the app-wide private, no-store: it runs once the body
 * is built, so anything thrown on the way (a 404, a 503) still goes out uncacheable.
 */
export function sendPublicRead(res: Response, body: unknown): void {
  res.set("Cache-Control", PUBLIC_READ);
  res.status(200).json(body);
}
