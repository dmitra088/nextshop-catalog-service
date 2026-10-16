import { defineConfig } from "drizzle-kit";

// `npm run db:generate` writes SQL migrations for src/db/schema.ts into migrations/ (Phase 2).
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./migrations",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://catalog_user:catalog_dev_password@127.0.0.1:55432/catalog_db",
  },
  strict: true,
  verbose: true,
});
