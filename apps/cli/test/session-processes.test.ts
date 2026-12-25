import { describe, expect, it } from "vitest";

import { processNamesSession } from "../src/session-processes.js";

const session = "0b5c3f0e-2a8d-4c1e-9f1a-5d7e3b2c1a00";
const own = `${process.pid} node vitest`;

describe("processNamesSession (ADR-0821)", () => {
  it("finds a session in any process's command line", async () => {
    const table = `${own}\n  812 claude --print --resume ${session} --verbose\n`;
    expect(await processNamesSession(session, async () => table)).toBe(true);
    expect(await processNamesSession(session, async () => `${own}\n  812 claude\n`)).toBe(false);
  });

  it("does not answer from a table that is not whole", async () => {
    await expect(processNamesSession(session, async () => "")).rejects.toThrow();
  });

  it("reads this host's own table", async () => {
    expect(await processNamesSession(session)).toBe(false);
  });
});
