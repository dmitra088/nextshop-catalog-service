import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emptyDatabase, type TestDatabase } from "./support/db.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

type LogLine = { level: string; msg: string; migrations?: string[]; port?: number };

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Resolves once the service logs that it listens; rejects with its output if it exits first. */
function listening(child: ChildProcess, lines: LogLine[], output: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let buffered = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      output.push(chunk);
      buffered += chunk;
      const complete = buffered.split("\n");
      buffered = complete.pop() ?? "";
      for (const text of complete.filter((line) => line.startsWith("{"))) {
        const line = JSON.parse(text) as LogLine;
        lines.push(line);
        if (line.msg === "catalog-service listening") resolve();
      }
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => output.push(chunk));
    child.once("exit", (code) => reject(new Error(`catalog-service exited with ${code}:\n${output.join("")}`)));
  });
}

describe("catalog-service startup", () => {
  let database: TestDatabase;
  let child: ChildProcess | undefined;
  let base = "";
  const lines: LogLine[] = [];
  const output: string[] = [];

  beforeAll(async () => {
    database = await emptyDatabase();
    const port = await freePort();
    const { NODE_OPTIONS: _nodeOptions, ...inherited } = process.env;
    // src/index.ts as `npm run dev` runs it, but with the production environment: every variable is required there.
    child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: ROOT,
      env: {
        ...inherited,
        NODE_ENV: "production",
        PORT: String(port),
        DATABASE_URL: database.url,
        AUTH_INTERNAL_URL: "http://127.0.0.1:9",
        PUBLIC_URL: "http://localhost:3000",
        INTERNAL_API_TOKEN: "startup-test-token-".padEnd(40, "x"),
        GIT_SHA: "startup-test",
        LOG_LEVEL: "info",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await listening(child, lines, output);
    base = `http://127.0.0.1:${port}`;
  }, 60_000);

  afterAll(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child?.once("exit", resolve));
      child.kill();
      await exited;
    }
    await database?.drop();
  });

  it("migrates and seeds an empty database before it listens", async () => {
    const messages = lines.map((line) => line.msg);
    expect(lines.find((line) => line.msg === "applying migrations")?.migrations).toEqual([
      "0000_init",
      "0001_seed-catalog",
    ]);
    expect(messages.indexOf("migrations applied")).toBeGreaterThanOrEqual(0);
    expect(messages.indexOf("migrations applied")).toBeLessThan(messages.indexOf("catalog-service listening"));
    const { rows } = await database.pool.query<{ n: string }>("SELECT count(*) AS n FROM products");
    expect(Number(rows[0]?.n)).toBe(72);
  });

  it("is ready once it listens", async () => {
    const response = await fetch(`${base}/readyz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, service: "catalog-service", sha: "startup-test" });
  });
});
