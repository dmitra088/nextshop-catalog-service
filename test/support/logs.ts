import { createLogger, type Logger } from "@dmitra088/nextshop-service-kit";

/** One JSON line as service-kit's logger writes it. */
export type LogLine = { level: string; msg: string; [field: string]: unknown };

export type CapturedLogs = { logger: Logger; lines: LogLine[] };

/** A logger whose lines land in `lines` (createLogger's destination), for tests that assert on what was logged. */
export function captureLogs(level = "info"): CapturedLogs {
  const lines: LogLine[] = [];
  const logger = createLogger("catalog-service", {
    level,
    destination: {
      write(line: string) {
        lines.push(JSON.parse(line) as LogLine);
      },
    },
  });
  return { logger, lines };
}
