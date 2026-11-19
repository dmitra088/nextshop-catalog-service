import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { AuthSession, SessionUser } from "@dmitra088/nextshop-service-kit";

// Stands in for auth-service's GET /api/auth/get-session, which requireUser and requireAdmin call with the caller's
// Cookie: a session for the three fixed cookies below, null for any other, as Better Auth answers a stale cookie.

export const SESSION_COOKIE_NAME = "better-auth.session_token";

/** The users behind the three cookies. Better Auth's ids are 32 characters from [A-Za-z0-9]. */
export const STUB_USERS = {
  "user-a": { id: "userA".padEnd(32, "0"), name: "User A", email: "user-a@example.com", role: "user" },
  "user-b": { id: "userB".padEnd(32, "0"), name: "User B", email: "user-b@example.com", role: "user" },
  admin: { id: "admin".padEnd(32, "0"), name: "Shop Admin", email: "admin@example.com", role: "admin" },
} as const;

export type StubUser = keyof typeof STUB_USERS;

/** The Cookie header that signs a request in as `user`. */
export const cookieFor = (user: StubUser): string => `${SESSION_COOKIE_NAME}=${user}`;

export type AuthStubCall = { path: string; cookie: string | undefined; forwardedFor: string | undefined };

export type AuthStub = {
  /** auth-service's base URL, for AUTH_INTERNAL_URL. */
  url: string;
  /** Every request the stub received, with the headers the guards forward. */
  calls: AuthStubCall[];
  close: () => Promise<void>;
};

const isStubUser = (token: string | undefined): token is StubUser =>
  token !== undefined && Object.hasOwn(STUB_USERS, token);

/** The session token from a Cookie header, if it carries Better Auth's cookie. */
function sessionToken(cookie: string | undefined): string | undefined {
  for (const part of cookie?.split(";") ?? []) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE_NAME) return value.join("=");
  }
  return undefined;
}

function sessionFor(user: StubUser): AuthSession {
  const { id, name, email, role } = STUB_USERS[user];
  const sessionUser: SessionUser = {
    id,
    name,
    email,
    emailVerified: true,
    image: null,
    role,
    banned: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  return { user: sessionUser, session: { id: `session-${user}`, userId: id, expiresAt: "2099-01-01T00:00:00.000Z" } };
}

/** Starts the stub on a free port of 127.0.0.1. */
export async function startAuthStub(): Promise<AuthStub> {
  const calls: AuthStubCall[] = [];
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?", 1)[0] ?? "/";
    const forwardedFor = req.headers["x-forwarded-for"];
    calls.push({
      path,
      cookie: req.headers.cookie,
      forwardedFor: typeof forwardedFor === "string" ? forwardedFor : undefined,
    });
    if (req.method !== "GET" || path !== "/api/auth/get-session") {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ message: "Not found" }));
      return;
    }
    const token = sessionToken(req.headers.cookie);
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(isStubUser(token) ? sessionFor(token) : null));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}
