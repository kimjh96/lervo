// A deferred owner-turn assessment reads none of its inputs, and an admitted one releases its
// admission even when reading them fails (pli_97862789, Orin's review of #1375).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { measureProcessCost } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { assessInstructionCapture } from "../src/instruction-capture-assessment.js";
import {
  enqueueInstructionCapture,
  listQueuedInstructionCaptures,
} from "../src/instruction-capture-queue.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import { preparePracticeCapture } from "../src/practice-capture.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";
import { fixture } from "./fixture.js";

// The real practice read, counted, so a read before admission shows (instruction-capture-inputs.ts).
vi.mock("../src/practice-capture.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/practice-capture.js")>();
  return { ...actual, preparePracticeCapture: vi.fn(actual.preparePracticeCapture) };
});

const execute = promisify(execFile);
const fixtureProvider = resolve(
  import.meta.dirname,
  "../../../scripts/distribution/fixtures/instruction-capture-claude.mjs",
);

const TURN_ONE = "Never resolve Mac/WSL conflicts by restricting work to one host.";
const TURN_TWO = "Keep runtime requirements unchanged when a test fails.";

const fixtures: Array<{ storage: { close(): Promise<void> }; directory: string }> = [];
afterEach(async () => {
  vi.mocked(preparePracticeCapture).mockClear();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function admissionFixture() {
  const base = await fixture(true);
  fixtures.push(base);
  const providerDirectory = resolve(base.directory, "capture-provider");
  await mkdir(providerDirectory, { recursive: true });
  const executable = resolve(providerDirectory, "claude");
  await copyFile(fixtureProvider, executable);
  await execute("chmod", ["0700", executable]);
  await writeFile(resolve(providerDirectory, "instruction-capture-plan.json"), "{}");
  const context = {
    storage: base.storage,
    provider: "claude" as const,
    executable,
    admissionDirectory: base.admissionDirectory,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    now: () => new Date(),
  };
  return {
    ...base,
    context,
    /** Takes the repository's one call and gives it back; fails while another holds it. */
    async admitOnce() {
      const admission = await acquireKnowledgeProviderAdmission({
        repositoryRoot: base.root,
        provider: "claude",
        directory: base.admissionDirectory,
        liveWorkPending: async () => false,
      });
      expect(admission).not.toBeNull();
      await admission!.release();
    },
    /**
     * Assesses one turn, so the provider is probed and admitted. A later call skips the probe, which
     * would otherwise take the call's slot itself and defer before the assessment asks for one.
     */
    async assessFirstTurn() {
      await this.enqueue(TURN_ONE, "msg_0000000000000000000000a1");
      await expect(runInstructionCaptureCycle(context)).resolves.toMatchObject({
        status: "completed",
        assessedCount: 1,
      });
    },
    /** Another live process waits for the repository's call, so admission gives no slot. */
    async anotherWaits() {
      await this.admitOnce();
      const db = new DatabaseSync(resolve(base.admissionDirectory, "admission.sqlite"));
      const repositoryHash = `sha256:${createHash("sha256").update(resolve(base.root)).digest("hex")}`;
      const now = Date.now();
      db.prepare(
        "INSERT INTO requests(repository_hash,owner_pid,requested_at,last_seen_at,provider) VALUES(?,?,?,?,?)",
      ).run(repositoryHash, process.ppid, now, now, "claude");
      return {
        leave() {
          db.prepare("DELETE FROM requests WHERE repository_hash = ?").run(repositoryHash);
          db.close();
        },
      };
    },
    enqueue(ownerTurn: string, messageId: string) {
      return enqueueInstructionCapture({
        repositoryRoot: base.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn,
        precedingAgentTurn: null,
        conversation: null,
        messageId,
        now: new Date(),
      });
    },
  };
}

describe("owner-turn capture inputs wait for the admitted call (pli_97862789)", () => {
  it("reads neither the catalog nor the practice state for a turn deferred for capacity", async () => {
    const f = await admissionFixture();
    await f.assessFirstTurn();
    expect(preparePracticeCapture).toHaveBeenCalledTimes(1);
    await f.enqueue(TURN_TWO, "msg_0000000000000000000000b2");
    const waiting = await f.anotherWaits();
    const deferred = await measureProcessCost(() => runInstructionCaptureCycle(f.context));
    expect(deferred.value).toMatchObject({
      status: "completed",
      assessedCount: 0,
      deferred: "knowledge_capacity_unavailable",
    });
    expect(deferred.cost.scopes.scan).toBeUndefined();
    expect(preparePracticeCapture).toHaveBeenCalledTimes(1);
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    // With a slot free, the same turn reads its inputs once and is assessed.
    waiting.leave();
    const admitted = await measureProcessCost(() => runInstructionCaptureCycle(f.context));
    expect(admitted.value).toMatchObject({ status: "completed", assessedCount: 1, deferred: null });
    expect(admitted.cost.scopes.scan?.calls).toBeGreaterThan(0);
    expect(preparePracticeCapture).toHaveBeenCalledTimes(2);
  });

  it("calls prepare only once a slot is admitted", async () => {
    const f = await admissionFixture();
    const prepare = vi.fn(async () => {
      throw new Error("prepare must not run without an admission");
    });
    await f.assessFirstTurn();
    const waiting = await f.anotherWaits();
    await expect(
      assessInstructionCapture({ context: f.context, captureId: "capture_full", prepare }),
    ).resolves.toEqual({ status: "deferred", reason: "knowledge_capacity_unavailable" });
    expect(prepare).not.toHaveBeenCalled();
    waiting.leave();
  });

  it("releases the admission when reading the inputs fails", async () => {
    const f = await admissionFixture();
    const prepare = vi.fn(async () => {
      throw new Error("catalog unreadable");
    });
    await expect(
      assessInstructionCapture({ context: f.context, captureId: "capture_failed", prepare }),
    ).rejects.toThrow("catalog unreadable");
    expect(prepare).toHaveBeenCalledTimes(1);
    // The repository's call is free again: the failed read kept no admission.
    await f.admitOnce();
  });
});
