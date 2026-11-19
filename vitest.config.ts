import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Creates the catalog_test role and migrates one template database per run; each test file clones it
    // (test/support/db.ts). Without Postgres the run fails and says to start it with `npm run gateway:up`.
    globalSetup: ["test/support/global-setup.ts"],
    // Each file holds a pool of up to 3 connections to its clone: capping the workers keeps the shared dev Postgres
    // (100 connections, the dev servers' pools included) far from running out.
    maxWorkers: 4,
  },
});
