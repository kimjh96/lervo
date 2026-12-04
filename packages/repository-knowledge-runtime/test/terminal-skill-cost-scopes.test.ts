import { rm } from "node:fs/promises";

import { observeProcessCost } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { runTerminalSkillObservationCycle } from "../src/terminal-skill-stage.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

describe("terminal skill cost scopes (cycle-cost.md)", () => {
  it(
    "names the catalog read and the usage projection refresh of a cycle",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(false);
      fixtures.push(f);
      const observer = observeProcessCost();
      try {
        await runTerminalSkillObservationCycle({ storage: f.storage, now: new Date() });
        expect(Object.keys(observer.snapshot().scopes)).toEqual(
          expect.arrayContaining(["catalog", "usage_refresh"]),
        );
      } finally {
        observer.close();
      }
    },
  );
});
