import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  applyKnowledgeInstructionBridgePlan,
  applyKnowledgeMigrationPlan,
  applyTerminalIntegrationPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createTerminalIntegrationPlan,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { collectLocalKnowledgeSources } from "../src/knowledge-sources.js";
import { recordUnshownStops } from "../src/knowledge-stop-unshown-attention.js";
import { runCli } from "../src/main.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

vi.mock("../src/knowledge-sources.js", async (actual) => {
  const module = await actual<typeof import("../src/knowledge-sources.js")>();
  return { collectLocalKnowledgeSources: vi.fn(module.collectLocalKnowledgeSources) };
});

vi.mock("../src/terminal-repository-snapshot.js", async (actual) => {
  const module = await actual<typeof import("../src/terminal-repository-snapshot.js")>();
  return {
    ...module,
    captureTerminalRepositorySnapshot: vi.fn(module.captureTerminalRepositorySnapshot),
  };
});

const run = promisify(execFile);
const roots: string[] = [];
const runtimeContent = "#!/usr/bin/env node\nprocess.stdout.write('{}\\n');\n";
const collected = vi.mocked(collectLocalKnowledgeSources);
const captured = vi.mocked(captureTerminalRepositorySnapshot);

afterEach(async () => {
  vi.unstubAllEnvs();
  collected.mockClear();
  captured.mockClear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd });

/** A committed repository with Lervo's knowledge layout and terminal integration. */
async function repository() {
  const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-attention-")));
  roots.push(base);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", resolve(base, "state"));
  const root = resolve(base, "repository");
  await git(base, "init", "-q", "--initial-branch", "main", root);
  await writeFile(
    resolve(root, "AGENTS.md"),
    "# Agent instructions\n\nUse repository knowledge.\n",
  );
  const code = await runCli(["init"], { cwd: root, stdout: () => undefined, stderr: () => {} });
  expect(code).toBe(0);
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" }),
    new Date(),
    () => undefined,
  );
  const bridge = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan: bridge,
    approvedOperationId: bridge.operationId,
    approvedHash: bridge.approvalHash,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const terminal = await createTerminalIntegrationPlan(root, runtimeContent);
  await applyTerminalIntegrationPlan({
    plan: terminal,
    runtimeContent,
    now: new Date(),
    recordApplied: () => undefined,
  });
  await git(root, "add", "-A");
  await git(root, "commit", "-q", "-m", "base");
  return root;
}

describe("operating attention's knowledge lifecycle (pli_1f913751)", () => {
  it("reads the lifecycle recorded for its revision without traversing the event log", async () => {
    const root = await repository();

    // No entry yet: a complete inspection records its result. Nothing cites an execution event, so
    // none is read (ADR-1177).
    const first = await inspectOperatingAttention({ repositoryRoot: root });
    expect(first.coverage.knowledgeLifecycle).toBe("complete");
    expect(collected).not.toHaveBeenCalled();

    // The recorded entry for this revision is read as recorded.
    const second = await inspectOperatingAttention({ repositoryRoot: root });
    expect(second.coverage.knowledgeLifecycle).toBe("cached");
    expect(collected).not.toHaveBeenCalled();

    // A changed file moves the revision. The earlier record is shown as earlier, with its time,
    // and nothing is inspected again here (ADR-0923).
    await writeFile(resolve(root, "NOTES.md"), "# Notes\n\nA new file.\n");
    const third = await inspectOperatingAttention({ repositoryRoot: root });
    expect(third.coverage.knowledgeLifecycle).toBe("earlier");
    expect(third.status).not.toBe("current");
    expect(third.limitations.join("\n")).toMatch(/were recorded at \d{4}-\d{2}-\d{2}T/u);
    expect(collected).not.toHaveBeenCalled();
  }, 60_000);

  it("shows a linked worktree the repository's record instead of inspecting it", async () => {
    const root = await repository();
    await inspectOperatingAttention({ repositoryRoot: root });
    const worktree = resolve(root, "../linked");
    await git(root, "worktree", "add", "-q", "-b", "linked", worktree);
    collected.mockClear();
    const inWorktree = async () =>
      (await inspectOperatingAttention({ repositoryRoot: root, checkoutRoot: worktree })).coverage
        .knowledgeLifecycle;

    // The worktree holds the files the record describes, so the record is the present one there too.
    expect(await inWorktree()).toBe("cached");
    await writeFile(resolve(worktree, "NOTES.md"), "# Notes\n\nOnly in the worktree.\n");
    expect(await inWorktree()).toBe("earlier");
    expect(collected).not.toHaveBeenCalled();
  }, 60_000);

  it("walks each checkout's files once for one report (pli_751f36a6)", async () => {
    const root = await repository();
    await inspectOperatingAttention({ repositoryRoot: root });
    captured.mockClear();
    await inspectOperatingAttention({ repositoryRoot: root });
    expect(captured.mock.calls.map(([path]) => path)).toEqual([root]);

    // A linked worktree's files are its own, so its lifecycle is read against its own capture.
    const worktree = resolve(root, "../linked");
    await git(root, "worktree", "add", "-q", "-b", "linked", worktree);
    captured.mockClear();
    await inspectOperatingAttention({ repositoryRoot: root, checkoutRoot: worktree });
    expect(captured.mock.calls.map(([path]) => path).sort()).toEqual([worktree, root].sort());
  }, 60_000);

  it("fails the report when the repository cannot be captured, and shows a waiting stop in the next", async () => {
    const root = await repository();
    const observedAt = new Date("2026-10-30T00:00:00Z");
    const stop = { since: "2026-10-28T00:00:00.000Z", until: "2026-10-29T00:00:00.000Z" };
    await recordUnshownStops(root, [stop], observedAt);
    const unshown = async () =>
      (await inspectOperatingAttention({ repositoryRoot: root, observedAt })).items.filter(
        (item) => item.kind === "knowledge_stop_unshown",
      );

    // The capture fails after the reads beside it have finished.
    captured.mockImplementationOnce(async () => {
      await new Promise((settle) => setTimeout(settle, 300));
      throw new Error("repository_snapshot_failed");
    });
    await expect(unshown()).rejects.toThrow("repository_snapshot_failed");
    expect(await unshown()).toMatchObject([stop]);
    expect(await unshown()).toEqual([]);
  }, 60_000);
});
