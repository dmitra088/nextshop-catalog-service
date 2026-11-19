import { hasAdminRole, lookupSession } from "@dmitra088/nextshop-service-kit";
import type { Request } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cookieFor, startAuthStub, STUB_USERS, type AuthStub } from "./support/auth-stub.js";

// The stub is what requireUser and requireAdmin talk to in the admin tests, so check it with service-kit's own lookup.

const requestWith = (headers: Record<string, string>) => ({ headers }) as unknown as Request;

describe("auth-service stub", () => {
  let stub: AuthStub;

  beforeAll(async () => {
    stub = await startAuthStub();
  });

  afterAll(async () => {
    await stub?.close();
  });

  it("signs in users A and B as customers with 32-character ids", async () => {
    for (const user of ["user-a", "user-b"] as const) {
      const lookup = await lookupSession(requestWith({ cookie: cookieFor(user) }), { authInternalUrl: stub.url });
      expect(lookup.status, user).toBe("signed-in");
      if (lookup.status !== "signed-in") continue;
      expect(lookup.session.user).toMatchObject({ id: STUB_USERS[user].id, role: "user" });
      expect(lookup.session.user.id).toMatch(/^[A-Za-z0-9]{32}$/);
      expect(hasAdminRole(lookup.session.user.role)).toBe(false);
    }
    expect(STUB_USERS["user-a"].id).not.toBe(STUB_USERS["user-b"].id);
  });

  it("signs in the admin with the admin role", async () => {
    const lookup = await lookupSession(requestWith({ cookie: `theme=dark; ${cookieFor("admin")}` }), {
      authInternalUrl: stub.url,
    });
    expect(lookup.status).toBe("signed-in");
    expect(lookup.status === "signed-in" && hasAdminRole(lookup.session.user.role)).toBe(true);
  });

  it("answers null, so signed out, for any other session cookie", async () => {
    const lookup = await lookupSession(requestWith({ cookie: "better-auth.session_token=expired.sig" }), {
      authInternalUrl: stub.url,
    });
    expect(lookup.status).toBe("signed-out");
  });

  it("records the forwarded headers of every call", async () => {
    stub.calls.length = 0;
    await lookupSession(requestWith({ cookie: cookieFor("user-a"), "x-forwarded-for": "203.0.113.7" }), {
      authInternalUrl: stub.url,
    });
    expect(stub.calls).toEqual([
      { path: "/api/auth/get-session", cookie: cookieFor("user-a"), forwardedFor: "203.0.113.7" },
    ]);
  });
});
