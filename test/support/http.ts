import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Express } from "express";

export type Served = {
  /** `http://127.0.0.1:<port>`, to prefix request paths with. */
  base: string;
  close: () => Promise<void>;
};

/** Serves `app` on a free port of 127.0.0.1, for tests that call it over real HTTP. */
export async function serve(app: Express): Promise<Served> {
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        // fetch keeps its connections alive; a request still open when the test ends mustn't hold the server.
        server.closeAllConnections();
      }),
  };
}
