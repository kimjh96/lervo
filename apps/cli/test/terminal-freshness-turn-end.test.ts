import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { confirmDocumentFreshnessSuspicion } from "../../../packages/repository-knowledge/src/document-freshness-confirmation.js";
import { refreshRelationWeb } from "../../../packages/repository-knowledge/src/relation-web-refresh.js";
import { WorkDeadlineExceededError } from "../../../packages/repository-knowledge/src/work-deadline.js";

import {
  freshnessBlockAtStop,
  freshnessConfirmationTurn,
  freshnessOpenAtDeclaration,
  freshnessTurnChange,
  settleFreshnessAtReenteredStop,
} from "../src/terminal-freshness-turn-end.js";
import { prepareTerminalPromptContext } from "../src/terminal-prompt-context.js";
import {
  readPreparedRepositorySnapshot,
  writePreparedRepositorySnapshot,
} from "../src/terminal-prepared-snapshot.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

let turns = 0;

/** Starts a turn as the prompt hook does: its time and the checkout's bytes then. */
async function startTurn(root: string): Promise<{ observationId: string; turnStartedAt: Date }> {
  // A second's gap keeps the reflog's whole-second times of earlier commits outside the turn.
  await new Promise((done) => setTimeout(done, 1100));
  const observationId = `tobs_freshnessturn${String((turns += 1)).padStart(3, "0")}`;
  await writePreparedRepositorySnapshot(root, {
    schemaVersion: 1,
    observationId,
    ...(await captureTerminalRepositorySnapshot(root)),
  });
  return { observationId, turnStartedAt: new Date() };
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-end-cli-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_turnendcli" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  await write("src/runtime.ts", "export const alive = true;\n");
  await write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  expect((await refreshRelationWeb(root, { commands: [], now: new Date() })).status).toBe(
    "current",
  );
  return { root, git, write };
}

describe("ADR-0716 turn change at Stop", () => {
  it("lists the commits the turn made and every path it wrote, but nothing a merge brought", async () => {
    const repo = await repository();
    const start = repo.git("rev-parse", "HEAD");
    repo.git("checkout", "-q", "-b", "other");
    await repo.write("other/elsewhere.txt", "other work\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "other work");
    repo.git("checkout", "-q", "main");
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const code = repo.git("rev-parse", "HEAD");
    repo.git("merge", "-q", "--no-ff", "-m", "merge other work", "other");
    await repo.write("notes.txt", "not yet committed\n");
    const prepared = await readPreparedRepositorySnapshot(repo.root, turn.observationId);
    const change = await freshnessTurnChange(repo.root, turn.turnStartedAt, prepared!);
    expect(change).toMatchObject({
      baseRevision: start,
      authoredPaths: ["notes.txt", "src/runtime.ts"],
    });
    expect(change?.createdCommits).toContain(code);
    expect(change?.authoredPaths).not.toContain("other/elsewhere.txt");
  });

  it("reads no more of the turn's change once its deadline passed (pli_0112a7d7)", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const prepared = await readPreparedRepositorySnapshot(repo.root, turn.observationId);
    await expect(
      freshnessTurnChange(repo.root, turn.turnStartedAt, prepared!, performance.now() - 1),
    ).rejects.toBeInstanceOf(WorkDeadlineExceededError);
  });

  it("names the living documents the turn leaves suspect for the declaration, writing nothing", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    expect(
      await freshnessOpenAtDeclaration({ workingDirectory: repo.root, ...turn, now: new Date() }),
    ).toEqual({ documents: ["docs/specs/runtime.md"], unchecked: null });
  });

  it("lets a confirmation answer a suspicion the declaration found before any Stop recorded it (pli_1cef0c26)", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const declare = () =>
      freshnessOpenAtDeclaration({ workingDirectory: repo.root, ...turn, now: new Date() });
    expect((await declare()).documents).toEqual(["docs/specs/runtime.md"]);
    const confirm = (confirmationTurn?: Awaited<ReturnType<typeof freshnessConfirmationTurn>>) =>
      confirmDocumentFreshnessSuspicion({
        root: repo.root,
        documentPath: "docs/specs/runtime.md",
        sessionDigest: "sha256:session-1",
        ...(typeof confirmationTurn === "object" && confirmationTurn !== null
          ? { turn: confirmationTurn }
          : {}),
        now: new Date(),
      });
    // Nothing recorded the turn's suspicion, so only the turn can answer it.
    expect(await confirm()).toEqual({ status: "not_suspect" });
    const confirmationTurn = await freshnessConfirmationTurn({
      workingDirectory: repo.root,
      ...turn,
    });
    expect(confirmationTurn).toMatchObject({ turnStartedAt: turn.turnStartedAt });
    expect(await confirm(confirmationTurn)).toMatchObject({ status: "confirmed" });
    expect(await declare()).toEqual({ documents: [], unchecked: null });
    expect(
      await freshnessBlockAtStop({
        workingDirectory: repo.root,
        providerSessionId: "session-1",
        ...turn,
        now: new Date(),
      }),
    ).toBeNull();
  });

  it("never holds a later turn to a change an earlier turn left uncommitted", async () => {
    const repo = await repository();
    // Turn 1 changes the runtime and leaves it uncommitted.
    await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    // Turn 2 starts here and writes nothing.
    const turn = await startTurn(repo.root);
    expect(
      await freshnessOpenAtDeclaration({ workingDirectory: repo.root, ...turn, now: new Date() }),
    ).toEqual({ documents: [], unchecked: null });
    expect(
      await freshnessBlockAtStop({
        workingDirectory: repo.root,
        providerSessionId: "session-2",
        ...turn,
        now: new Date(),
      }),
    ).toBeNull();
  });

  it("tells the session's next turn which documents its last turn left suspect", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const stop = { workingDirectory: repo.root, providerSessionId: "session-1", now: new Date() };
    expect(await freshnessBlockAtStop({ ...stop, ...turn })).toContain("docs/specs/runtime.md");
    await settleFreshnessAtReenteredStop(stop);
    const next = (providerSessionId: string) =>
      prepareTerminalPromptContext({
        root: repo.root,
        provider: "claude",
        prompt: "Continue",
        observationId: "tobs_freshnessnextturn",
        providerSessionId,
        workspaceBinding: null,
        timing: {
          measure: async (_id, run) => run(),
          measureChild: async (_id, _parent, run) => run(),
          finalize: () => null,
        },
        recordQuality: false,
      });
    expect((await next("session-1")).additionalContext).toContain(
      "Lervo: docs/specs/runtime.md is still suspect (names src/runtime.ts); update it in this work or run lervo knowledge freshness confirm docs/specs/runtime.md.",
    );
    expect((await next("session-2")).additionalContext).not.toContain("still suspect");
  });
});
