// The checkout's one knowledge observer slot, at the module it moved to (pli_376ccf8b).
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { acquireKnowledgeObserver } from "../src/terminal-knowledge-observer-lock.js";
import { knowledgeDeliveryStateDirectory } from "../src/terminal-knowledge-session.js";

const lockPath = async (root: string) =>
  resolve((await knowledgeDeliveryStateDirectory(root, true))!, "observer.lock");

describe("the knowledge observer slot", () => {
  it("lets one observer hold the slot until it releases it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-observer-lock-"));
    const release = await acquireKnowledgeObserver(root);
    expect(release).not.toBeNull();
    expect(JSON.parse(await readFile(await lockPath(root), "utf8"))).toEqual({
      processId: process.pid,
    });
    expect(await acquireKnowledgeObserver(root)).toBeNull();
    await release!();
    expect(await acquireKnowledgeObserver(root)).not.toBeNull();
  });

  it("takes over a slot whose lock names a process that is gone", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-observer-lock-"));
    // A process that ran and exited: its ID names no live process.
    const exited = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]);
    await writeFile(
      await lockPath(root),
      `${JSON.stringify({ processId: Number(exited.stdout.toString()) })}\n`,
    );
    expect(await acquireKnowledgeObserver(root)).not.toBeNull();
    expect(JSON.parse(await readFile(await lockPath(root), "utf8"))).toEqual({
      processId: process.pid,
    });
  });

  it("leaves a slot whose lock names no holder yet, as one an observer is still writing", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-observer-lock-"));
    await writeFile(await lockPath(root), "");
    expect(await acquireKnowledgeObserver(root)).toBeNull();
    expect(await readFile(await lockPath(root), "utf8")).toBe("");
  });
});
