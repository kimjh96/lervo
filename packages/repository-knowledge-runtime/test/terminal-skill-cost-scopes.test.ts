import { rm } from "node:fs/promises";

import { observeProcessCost, sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { runTerminalSkillObservationCycle } from "../src/terminal-skill-stage.js";
import {
  enqueueTerminalSkillTurn,
  queuedTerminalSkillTurns,
  terminalSkillQueueDueAt,
} from "../src/terminal-skill-queue.js";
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

describe("terminal skill queue drain (ADR-0727)", () => {
  it(
    "takes the whole queue in one cycle, so no due record is left for a change that may not come",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(false);
      fixtures.push(f);
      const written = new Date(Date.now() - 20 * 60_000);
      for (let index = 0; index < 40; index++)
        await enqueueTerminalSkillTurn(f.root, {
          provider: "claude",
          providerSessionDigest: sha256("session"),
          providerTurnDigest: null,
          // No such turn was recorded, so the drain removes each record without assessing it.
          contextEventId: `evt_${index.toString().padStart(24, "0")}`,
          turnEventId: `evt_${"f".repeat(24)}`,
          repositoryRevision: null,
          start: null,
          end: null,
          enqueuedAt: written.toISOString(),
        });
      // A second ahead, so the last records written are not left as written in the future.
      const now = new Date(Date.now() + 1_000);
      await runTerminalSkillObservationCycle({ storage: f.storage, now });
      // Before ADR-0727 a cycle took four records and left 36 already due.
      const left = await queuedTerminalSkillTurns(f.root, now);
      expect(left.map((turn) => turn.contextEventId)).toEqual([]);
      expect(terminalSkillQueueDueAt(f.root)).toBeNull();
    },
  );
});
