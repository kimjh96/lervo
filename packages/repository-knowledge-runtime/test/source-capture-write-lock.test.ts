import { execFileSync } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";

import { inspectAutonomousKnowledgeStatus } from "../src/status.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";
import { lyingSourceObservation } from "./lying-source-observation.js";

/** SQLite's result code for a lock another connection holds. */
const SQLITE_BUSY = 5;

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/**
 * A capture reads the whole repository and can take many seconds. Taken inside a write transaction,
 * it stops every other process that writes to the store, a turn's end among them.
 */
it(
  "takes no capture of a full convergence while it holds the store's write lock",
  { timeout: 900_000 },
  async () => {
    const f = await fixture(true, true);
    fixtures.push(f);
    await writeFile(
      resolve(f.root, "src/runtime.ts"),
      "export const maximumBackgroundCalls = 3;\n",
    );
    const head = () => execFileSync("git", ["-C", f.root, "rev-parse", "HEAD"]).toString();
    const before = head();
    const other = new DatabaseSync(f.events.path);
    const locked: string[] = [];
    const settled: string[] = [];
    const asksForLock = (site: string) => {
      if (site.startsWith("host.ts")) settled.push(site);
      try {
        other.exec("BEGIN IMMEDIATE; ROLLBACK;");
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== SQLITE_BUSY) throw error;
        locked.push(site);
      }
    };
    try {
      const observation = lyingSourceObservation(f.root, {
        beforeExact: asksForLock,
        beforeCurrent: asksForLock,
      });
      for (let cycle = 0; cycle < 60; cycle++) {
        await runAutonomousKnowledgeWorker({
          storage: f.storage,
          workerId: `lock-${cycle}`,
          provider: "claude",
          executable: f.executable,
          admissionDirectory: f.admissionDirectory,
          sourceObservation: observation,
        });
        if (
          head() !== before &&
          (await inspectAutonomousKnowledgeStatus(f.storage)).baselineCurrent
        )
          break;
      }
    } finally {
      other.close();
    }
    expect(head()).not.toBe(before);
    expect(settled.length).toBeGreaterThan(0);
    expect(locked).toEqual([]);
  },
);
