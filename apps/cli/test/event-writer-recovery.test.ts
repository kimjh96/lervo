import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  applyEventWriterActivationPlan,
  applyInitPlan,
  createInitPlan,
  inspectEventWriterCoordinate,
  planEventWriterActivation,
  type EventWriterActivationCheckpoint,
} from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { registerRepository } from "@lervo/repository-registry";
import { afterEach, describe, expect, it } from "vitest";

import {
  activateLocalEventWriter,
  defaultEventWriterStagePorts,
  type EventWriterStagePorts,
} from "../src/event-writer-activation-stage.js";
import { withEventWriterLock } from "../src/event-writer-lock.js";
import { TARGET_EVENT_SCHEMA_VERSION } from "../src/event-writer-target.js";
import { collectEventReaderActivationEvidence } from "../src/event-reader-inventory.js";
import { readWorkAttention } from "../src/work-attention.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const TRANSACTION = ".lervo/data/.event-contract-activation";
const ports: EventWriterStagePorts = {
  ...defaultEventWriterStagePorts,
  collectEvidence: (input) => collectEventReaderActivationEvidence(input),
  hookReader: async () => "current",
  now: () => new Date("2026-12-02T00:00:00.000Z"),
};

/** A repository whose activation of the current target was cut off at `checkpoint`. */
async function cutOff(checkpoint: EventWriterActivationCheckpoint, from?: 21) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-writer-recovery-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_writer_recovery" }));
  await (await openProjectStorage(root)).close();
  const apply = async (target: 21 | typeof TARGET_EVENT_SCHEMA_VERSION, stop: boolean) => {
    const evidence = await collectEventReaderActivationEvidence({ repositoryRoot: root });
    const plan = await planEventWriterActivation({
      repositoryRoot: root,
      evidence,
      targetEventSchemaVersion: target,
    });
    return applyEventWriterActivationPlan({
      plan,
      approval: plan.planId,
      currentEvidence: evidence,
      ...(stop ? { failureInjector: (at) => (at === checkpoint ? "interrupt" : undefined) } : {}),
    });
  };
  if (from !== undefined) await apply(from, false);
  await expect(apply(TARGET_EVENT_SCHEMA_VERSION, true)).rejects.toMatchObject({
    code: "event_writer_recovery_required",
  });
  return root;
}
const selected = async (root: string) =>
  (await inspectEventWriterCoordinate(root)).coordinate.selectedEventSchemaVersion;
const pending = async (root: string) =>
  (await readdir(resolve(root, ".lervo/data"))).includes(".event-contract-activation");

describe("an activation that was cut off (pli_8836f6e4)", () => {
  it.each([
    ["staged", undefined],
    ["published", undefined],
    ["staged", 21],
    ["original_moved", 21],
    ["published", 21],
  ] as const)("is finished by the next one by itself: %s from %s", async (checkpoint, from) => {
    const root = await cutOff(checkpoint, from);
    await expect(openProjectStorage(root)).rejects.toThrow();
    const result = await activateLocalEventWriter(root, ports);
    expect(result.status).toBe(checkpoint === "published" ? "current" : "activated");
    expect(await selected(root)).toBe(TARGET_EVENT_SCHEMA_VERSION);
    expect(await pending(root)).toBe(false);
    await (await openProjectStorage(root)).close();
  });

  it("is left alone while another process activates, and says so", async () => {
    const root = await cutOff("original_moved", 21);
    await withEventWriterLock(root, async () => {
      expect(await activateLocalEventWriter(root, ports, { waitMs: 50 })).toEqual({
        status: "held",
        code: "event_writer_activation_running",
      });
      expect(await pending(root)).toBe(true);
    });
    expect(await activateLocalEventWriter(root, ports)).toMatchObject({ status: "activated" });
  });

  it("waits for another process that finishes, and changes nothing then", async () => {
    const root = await cutOff("published", 21);
    let finish: () => void = () => undefined;
    const other = withEventWriterLock(root, () => new Promise<void>((done) => (finish = done)));
    const waiting = activateLocalEventWriter(root, ports);
    setTimeout(() => finish(), 60);
    expect(await waiting).toEqual({ status: "current" });
    await other;
  });

  it("names the reason when it cannot be recovered, and changes nothing", async () => {
    const root = await cutOff("original_moved", 21);
    const journal = resolve(root, TRANSACTION, "journal.json");
    await writeFile(journal, "{}");
    expect(await activateLocalEventWriter(root, ports)).toEqual({
      status: "held",
      code: "event_writer_recovery_required",
    });
    expect(await pending(root)).toBe(true);
    // The owner's list names the repository with the same reason.
    const other = await mkdtemp(resolve(tmpdir(), "lervo-writer-recovery-"));
    roots.push(other);
    await applyInitPlan(await createInitPlan({ root: other, projectId: "prj_writer_other1" }));
    const registryPath = resolve(other, "repositories.json");
    await registerRepository({ registryPath, repositoryRoot: await realpath(root) });
    const storage = await openProjectStorage(other);
    try {
      const { unavailableWorkRecords } = await readWorkAttention(
        storage,
        other,
        new Date(),
        registryPath,
        resolve(other, "work-move.json"),
      );
      expect(unavailableWorkRecords).toMatchObject([
        { reason: "unreadable", code: "event_writer_recovery_required" },
      ]);
    } finally {
      await storage.close();
    }
  });

  it("activates once when two processes start together", async () => {
    const root = await cutOff("staged", 21);
    const both = await Promise.all([
      activateLocalEventWriter(root, ports),
      activateLocalEventWriter(root, ports),
    ]);
    expect(both.map(({ status }) => status).sort()).toEqual(["activated", "current"]);
    expect(await selected(root)).toBe(TARGET_EVENT_SCHEMA_VERSION);
  });
});
