import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  applyDurableKnowledgeOperations,
  recoverKnowledgeMaterialization,
  sha256,
} from "../src/index.js";

/** Stops the process, as far as the code can tell, before the file step with this number. */
const cut = vi.hoisted(() => ({ before: Infinity, steps: 0, active: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const step = async () => {
    if (!cut.active) return;
    cut.steps += 1;
    if (cut.steps >= cut.before) throw new Error("killed");
  };
  /** Deletes one file at a time in the order the folder lists them, so a cut can fall between. */
  const removeInSteps = async (path: string): Promise<void> => {
    for (const entry of await real.readdir(path, { withFileTypes: true })) {
      const child = resolve(path, entry.name);
      if (entry.isDirectory()) await removeInSteps(child);
      else {
        await step();
        await real.rm(child);
      }
    }
    await step();
    await real.rmdir(path);
  };
  return {
    ...real,
    mkdtemp: async (prefix: string) => (await step(), real.mkdtemp(prefix)),
    rename: async (from: string, to: string) => (await step(), real.rename(from, to)),
    rm: (path: string, options?: { recursive?: boolean; force?: boolean }) =>
      cut.active && options?.recursive === true ? removeInSteps(path) : real.rm(path, options),
  };
});

const PAGE = ".lervo/knowledge/person/page.txt";
let root: string;
const state = () => resolve(root, ".lervo/state/knowledge");

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-transaction-disposal-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_transactiondisposal" }));
  await mkdir(dirname(resolve(root, PAGE)), { recursive: true });
  await writeFile(resolve(root, PAGE), "0\n");
});
afterEach(async () => {
  Object.assign(cut, { before: Infinity, steps: 0, active: false });
  await rm(root, { recursive: true, force: true });
});

/** Writes the page, and starts counting file steps where the write is recorded. */
function write(from: string, to: string) {
  return applyDurableKnowledgeOperations({
    repositoryRoot: root,
    projectId: "prj_transactiondisposal",
    planId: `ksmat_${"d".repeat(24)}`,
    operations: [
      {
        path: PAGE,
        action: "update",
        ownership: "user",
        mediaType: "text/plain",
        content: to,
        expectedCurrentHash: sha256(from),
        desiredHash: sha256(to),
      },
    ],
    receipt: { ok: true },
    recordApplied: () => undefined,
    failureInjector: (checkpoint) => {
      if (checkpoint === "event_recorded") cut.active = true;
      return Promise.resolve(undefined);
    },
  });
}

/** Recovers as Lervo does: a transaction that is already gone leaves nothing to settle. */
function recover(): Promise<string> {
  return recoverKnowledgeMaterialization({ repositoryRoot: root, eventRecorded: () => true }).then(
    ({ disposition }) => disposition,
    (error: Error & { code?: string }) => {
      if (error.code === "knowledge_recovery_not_found") return "nothing_to_recover";
      throw error;
    },
  );
}

it("lets recovery and the next write go on after a clean-up cut at any step", async () => {
  await write("0\n", "1\n");
  const steps = cut.steps;
  const outcomes = new Set<string>();
  expect(steps).toBeGreaterThan(4);
  for (let before = 1; before <= steps; before += 1) {
    Object.assign(cut, { before, steps: 0, active: false });
    const [old, next] = [`${before}\n`, `${before + 1}\n`];
    await expect(write(old, next)).rejects.toThrow();
    Object.assign(cut, { before: Infinity, active: false });
    outcomes.add(await recover());
    expect(await readFile(resolve(root, PAGE), "utf8")).toBe(next);
  }
  expect([...outcomes]).toEqual(["committed_cleanup", "nothing_to_recover"]);
  Object.assign(cut, { before: Infinity, active: false });
  await write(`${steps + 1}\n`, "last\n");
  expect(await readdir(state())).toEqual([]);
});

it("removes the folder of a write killed while preparing with the next write", async () => {
  for (const before of [2, 3, 4]) {
    Object.assign(cut, { before, steps: 0, active: true });
    await expect(write("0\n", "1\n")).rejects.toThrow();
  }
  Object.assign(cut, { before: Infinity, active: false });
  const left = await readdir(state());
  expect(left).toHaveLength(3);
  expect(left.every((name) => name.startsWith(".materialization-preparing-"))).toBe(true);
  await write("0\n", "1\n");
  expect(await readdir(state())).toEqual([]);
});
