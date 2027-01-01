import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { REPOSITORY_KNOWLEDGE_POLICY_PATH } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";

import {
  keepKnowledgeLifecycleRecording,
  KNOWLEDGE_LIFECYCLE_RECORDING_FAILURES,
} from "../src/knowledge-lifecycle-recording-failures.js";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { recordRepositoryKnowledgeLifecycle } from "../src/terminal-knowledge-lifecycle-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

/** A folder that a scan reads and the revision leaves out, so a capture succeeds without it. */
const LEFT_OUT = ".vercel";

let base: string;
let root: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-recording-attention-")));
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", resolve(base, "state"));
  root = resolve(base, "repository");
  mkdirSync(resolve(root, LEFT_OUT), { recursive: true });
  writeFileSync(resolve(root, "guide.md"), "# Guide\n\nHow to run it.\n");
  writeFileSync(resolve(root, LEFT_OUT, "notes.md"), "# Notes\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_recording_attention" }));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

const tellUnkept = vi.fn();
beforeEach(() => tellUnkept.mockReset());

/** One recording as the resident makes it, and what is kept of it. */
async function record() {
  const { revision } = await captureTerminalRepositorySnapshot(root);
  const recording = await recordRepositoryKnowledgeLifecycle(root, revision, () => undefined);
  await keepKnowledgeLifecycleRecording(root, recording, tellUnkept);
  return recording.status;
}

async function shown() {
  const report = await inspectOperatingAttention({ repositoryRoot: root });
  const text = formatOperatingAttention(report);
  return report.items.flatMap((item) =>
    item.kind === "knowledge_lifecycle_recording_failed" ? [{ ...item, text }] : [],
  );
}

const policy = () => resolve(root, REPOSITORY_KNOWLEDGE_POLICY_PATH);

/** What stands in the way of a recording, each undone by the function it returns. */
const CAUSES: Record<string, { readonly code: RegExp; readonly block: () => Promise<() => void> }> =
  {
    "a passed limit": {
      code: /^knowledge_source_limit_exceeded\b/u,
      block: async () => {
        const text = await readFile(policy(), "utf8");
        const held = parse(text) as { limits: Record<string, number> };
        writeFileSync(policy(), stringify({ ...held, limits: { ...held.limits, maxFiles: 1 } }));
        return () => writeFileSync(policy(), text);
      },
    },
    "a closed folder": {
      code: /^EACCES\b/u,
      block: async () => {
        chmodSync(resolve(root, LEFT_OUT), 0o000);
        return () => chmodSync(resolve(root, LEFT_OUT), 0o755);
      },
    },
    "an unread policy": {
      code: /^knowledge_source_unsafe\b.*policy/u,
      block: async () => {
        const text = await readFile(policy(), "utf8");
        rmSync(policy());
        return () => writeFileSync(policy(), text);
      },
    },
  };

it.each(Object.entries(CAUSES))(
  "shows %s as why the lifecycle was not recorded, until one is",
  async (_name, { code, block }) => {
    const undo = await block();
    let failed;
    try {
      expect(await record()).toBe("not_recorded");
      [failed] = await shown();
    } finally {
      undo();
    }
    expect(failed).toMatchObject({
      code: expect.stringMatching(code) as string,
      failures: 1,
      actionOwner: "agent",
      requiresUserAction: false,
    });
    // Both what a person reads and what a program reads say why and since when.
    for (const said of [failed!.text, failed!.recordedInstruction]) {
      expect(said).toContain(failed!.code);
      expect(said).toContain(failed!.firstAt);
    }
    expect(Object.values(CAUSES).filter((cause) => cause.code.test(failed!.code))).toHaveLength(1);

    expect(await record()).toBe("recorded");
    expect(await shown()).toEqual([]);
    expect(tellUnkept).not.toHaveBeenCalled();
  },
);

it("keeps when a failure began, and leaves it while the files only move on", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const failure = { status: "not_recorded", code: "first" } as const;
    const firstAt = new Date().toISOString();
    await keepKnowledgeLifecycleRecording(root, failure, tellUnkept);
    vi.setSystemTime(Date.now() + 60_000);
    const since = new Date().toISOString();
    await keepKnowledgeLifecycleRecording(root, { ...failure, code: "second" }, tellUnkept);
    vi.setSystemTime(Date.now() + 60_000);
    await keepKnowledgeLifecycleRecording(root, { status: "repository_changed" }, tellUnkept);

    expect(await shown()).toMatchObject([
      { code: "second", firstAt, since, failures: 2, ageSeconds: 120 },
    ]);
    expect(tellUnkept).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("tells the resident's log what it could not keep", async () => {
  const file = resolve(root, KNOWLEDGE_LIFECYCLE_RECORDING_FAILURES);
  mkdirSync(dirname(dirname(file)), { recursive: true });
  // A file stands where the record's folder has to be.
  rmSync(dirname(file), { recursive: true, force: true });
  writeFileSync(dirname(file), "");
  await keepKnowledgeLifecycleRecording(
    root,
    { status: "not_recorded", code: "knowledge_source_limit_exceeded" },
    tellUnkept,
  );
  expect(tellUnkept).toHaveBeenCalledExactlyOnceWith(
    root,
    expect.stringContaining("knowledge_source_limit_exceeded"),
  );
});
