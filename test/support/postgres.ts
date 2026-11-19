import { fileURLToPath } from "node:url";
import { pgErrorOf } from "@dmitra088/nextshop-service-kit";
import { Client } from "pg";

// Shared by the global setup (the role and the template) and db.ts (the clones). Every database these helpers create
// or drop is named <TEST_DATABASE_PREFIX><run id>_…, so the dev container's own auth_db, catalog_db and order_db are
// never touched.

/**
 * A superuser connection to create and drop the test databases through: the dev container that `npm run gateway:up`
 * starts, unless TEST_DATABASE_ADMIN_URL points elsewhere (CI sets it to the job's Postgres service container).
 */
export const ADMIN_URL =
  process.env.TEST_DATABASE_ADMIN_URL || "postgres://postgres:postgres@127.0.0.1:55432/postgres";

/**
 * The app under test connects as this role: LOGIN, not a superuser, and the owner of its databases, as catalog_user is
 * in production, so a privilege the service lacks there fails here too.
 */
export const TEST_ROLE = "catalog_test";
// Dev container and CI only, like the dev roles' passwords in dev/postgres/initdb.
const TEST_ROLE_PASSWORD = "catalog_test_password";

export const TEST_DATABASE_PREFIX = "catalog_test_";

/** The same folder src/index.ts migrates from, seen from test/support. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../migrations", import.meta.url));

/** The URL without its password, for error messages. */
function displayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return "(TEST_DATABASE_ADMIN_URL is not a valid URL)";
  }
}

// An AggregateError (IPv4 and IPv6 both refused) has an empty message; its members say what happened.
const reasonOf = (error: unknown): string =>
  error instanceof AggregateError && error.errors.length > 0
    ? error.errors.map(reasonOf).join("; ")
    : error instanceof Error
      ? error.message || error.name
      : String(error);

/** Connects as the admin. Without Postgres it fails and says how to start it: the tests never skip. */
export async function connectAdmin(): Promise<Client> {
  const admin = new Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 5_000 });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Can't connect to the test Postgres at ${displayUrl(ADMIN_URL)} (${reasonOf(error)}). Start it with ` +
        "`npm run gateway:up` from the workspace root, or point TEST_DATABASE_ADMIN_URL at a Postgres 17 superuser.",
      { cause: error }
    );
  }
  return admin;
}

/** Runs `use` on a fresh admin connection and closes it, whatever happens. */
export async function withAdmin<T>(use: (admin: Client) => Promise<T>): Promise<T> {
  const admin = await connectAdmin();
  try {
    return await use(admin);
  } finally {
    await admin.end();
  }
}

/** True for a Postgres error with one of these SQLSTATEs. */
export const hasSqlState = (error: unknown, ...codes: string[]): boolean => {
  const code = pgErrorOf(error)?.code;
  return code !== undefined && codes.includes(code);
};

/**
 * Creates TEST_ROLE unless it exists. Another run may create it at the same moment, which is fine: Postgres answers
 * 42710 (duplicate_object) when the role was already committed, and 23505 when both inserts raced on pg_authid.
 */
export async function ensureTestRole(admin: Client): Promise<void> {
  const { rows } = await admin.query<{ rolcanlogin: boolean; rolsuper: boolean }>(
    "SELECT rolcanlogin, rolsuper FROM pg_roles WHERE rolname = $1",
    [TEST_ROLE]
  );
  const role = rows[0];
  if (role) {
    // Someone made the role by hand: a superuser would hide missing privileges, and NOLOGIN can't connect at all.
    if (role.rolsuper || !role.rolcanlogin) {
      throw new Error(`the role ${TEST_ROLE} must be LOGIN and not a superuser; drop it and the tests recreate it`);
    }
    return;
  }
  try {
    await admin.query(
      `CREATE ROLE ${admin.escapeIdentifier(TEST_ROLE)} LOGIN PASSWORD ${admin.escapeLiteral(TEST_ROLE_PASSWORD)}`
    );
  } catch (error) {
    if (!hasSqlState(error, "42710", "23505")) throw error;
  }
}

/** The URL the app under test uses for database `name`: the admin's server, as TEST_ROLE. */
export function testDatabaseUrl(name: string): string {
  const url = new URL(ADMIN_URL);
  url.username = TEST_ROLE;
  url.password = TEST_ROLE_PASSWORD;
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * The superuser's URL for one of this run's databases, for the few things TEST_ROLE may not do there, such as raising
 * its own deadlock_timeout. Never for the app under test, which must run with production's privileges.
 */
export function adminDatabaseUrl(name: string): string {
  if (!name.startsWith(TEST_DATABASE_PREFIX)) throw new Error(`${name} isn't one of the test databases`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * Drops every database whose name starts with `prefix`, which must be one run's own (`catalog_test_<run id>_`).
 * starts_with, not LIKE, because "_" is a LIKE wildcard. FORCE ends any session a failed test left behind.
 */
export async function dropDatabasesWithPrefix(admin: Client, prefix: string): Promise<void> {
  if (!prefix.startsWith(TEST_DATABASE_PREFIX) || prefix.length <= TEST_DATABASE_PREFIX.length) {
    throw new Error(`refusing to drop databases under "${prefix}": it isn't one test run's prefix`);
  }
  const { rows } = await admin.query<{ datname: string }>(
    "SELECT datname FROM pg_database WHERE starts_with(datname, $1)",
    [prefix]
  );
  for (const { datname } of rows) {
    await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(datname)} WITH (FORCE)`);
  }
}
