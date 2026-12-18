// The checkout's one knowledge observer slot, at the module it moved to (pli_376ccf8b).
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { acquireKnowledgeObserver } from "../src/terminal-knowledge-observer-lock.js";
import { knowledgeDeliveryStateDirectory } from "../src/terminal-knowledge-session.js";

const now = new Date("2026-12-18T09:00:00.000Z");
// The grace the module states for a lock that names no holder; the boundary under test.
const GRACE_MS = 60_000;
const lockPath = async (root: string) =>
  resolve((await knowledgeDeliveryStateDirectory(root, true))!, "observer.lock");

describe("the knowledge observer slot", () => {
  it("lets one observer hold the slot until it releases it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-observer-lock-"));
    const release = await acquireKnowledgeObserver(root, now);
    expect(release).not.toBeNull();
    expect(JSON.parse(await readFile(await lockPath(root), "utf8"))).toEqual({
      processId: process.pid,
    });
    expect(await acquireKnowledgeObserver(root, now)).toBeNull();
    await release!();
    expect(await acquireKnowledgeObserver(root, now)).not.toBeNull();
  });

  it("takes over a slot whose lock names a process that is gone", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-observer-lock-"));
    // A process that ran and exited: its ID names no live process.
    const exited = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]);
    await writeFile(
      await lockPath(root),
      `${JSON.stringify({ processId: Number(exited.stdout.toString()) })}\n`,
    );
    expect(await acquireKnowledgeObserver(root, now)).not.toBeNull();
    expect(JSON.parse(await readFile(await lockPath(root), "utf8"))).toEqual({
      processId: process.pid,
    });
  });

  it.each([
    ["is empty", ""],
    ["does not read as a holder", "{ not json"],
  ])(
    "leaves a slot whose lock %s within the grace period, then takes it over (pli_7619f36d)",
    async (_named, text) => {
      const root = await mkdtemp(resolve(tmpdir(), "lervo-observer-lock-"));
      const path = await lockPath(root);
      await writeFile(path, text);
      // Written just inside the grace period: an observer may still be writing its process ID.
      const recent = new Date(now.getTime() - GRACE_MS + 1_000);
      await utimes(path, recent, recent);
      expect(await acquireKnowledgeObserver(root, now)).toBeNull();
      expect(await readFile(path, "utf8")).toBe(text);
      // A process that stopped between creating the lock and naming itself left it this long.
      const stale = new Date(now.getTime() - GRACE_MS);
      await utimes(path, stale, stale);
      expect(await acquireKnowledgeObserver(root, now)).not.toBeNull();
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ processId: process.pid });
    },
  );
});
