import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { withWorkstreamBindingsLock } from "@lervo/repository-knowledge";

import { runCli } from "../src/main.js";
import {
  bindCheckedOutBranch,
  selectBranchWorkstream,
} from "../src/workstream-branch-selection.js";
import {
  bindConversationWorkstream,
  unbindRetiredConversations,
} from "../src/workstream-conversation-scope.js";

const execute = promisify(execFile);
const roots: string[] = [];
const bindingsPath = ".lervo/state/workstreams/bindings.json";
const currentPath = ".lervo/state/workstreams/current.json";
const conversationBindingsPath = ".lervo/state/workstreams/conversation-bindings.json";
const conversationId = `wsp_${"a".repeat(24)}`;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, ...args: string[]): Promise<string> {
  return (await execute("git", ["-C", root, ...args])).stdout.trim();
}

async function gitRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-cli-workstream-branches-"));
  roots.push(root);
  expect(
    await runCli(["init"], { cwd: root, stdout: () => undefined, stderr: () => undefined }),
  ).toBe(0);
  await git(root, "init", "-q", "-b", "main");
  await git(root, "config", "user.email", "lervo-test@example.invalid");
  await git(root, "config", "user.name", "Lervo Test");
  await writeFile(resolve(root, "README.md"), "# Branch fixture\n");
  await git(root, "add", "README.md");
  await git(root, "commit", "-q", "-m", "fixture");
  return root;
}

async function run(root: string, args: string[], stdin?: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(args, {
    cwd: root,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
    ...(stdin === undefined ? {} : { stdin: async () => stdin }),
  });
  return { code, stdout: stdout.join(""), stderr: stderr.join("") };
}

const agent = ["--actor", "agent", "--provider", "claude"];

function draft(title: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    status: "active",
    title,
    objective: `Continue ${title}.`,
    nextActions: [`Advance ${title}.`],
    blockers: [],
    notes: [],
    references: [],
  });
}

async function start(root: string, title: string): Promise<string> {
  const result = await run(
    root,
    ["workstream", "start", ...agent, "--stdin", "--apply-now", "--json"],
    draft(title),
  );
  expect(result.code, result.stderr).toBe(0);
  return (JSON.parse(result.stdout) as { workstreamId: string }).workstreamId;
}

async function current(root: string): Promise<{ workstreamId: string; revision: number } | null> {
  const result = await run(root, ["workstream", "current", "--json"]);
  expect(result.code, result.stderr).toBe(0);
  return (
    JSON.parse(result.stdout) as { workstream: { workstreamId: string; revision: number } | null }
  ).workstream;
}

async function bindings(root: string) {
  return JSON.parse(await readFile(resolve(root, bindingsPath), "utf8")) as {
    defaultBranch: string;
    bindings: Record<string, string>;
  };
}

describe("branch-bound workstream selection", () => {
  it("keeps one workstream per branch and re-projects it when the branch is checked out", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    expect(await bindings(root)).toEqual({
      schemaVersion: 1,
      defaultBranch: "main",
      bindings: { main: repositoryWide },
    });

    await git(root, "switch", "-q", "-c", "feature");
    expect(await current(root)).toBeNull();
    await expect(access(resolve(root, currentPath))).rejects.toThrow();
    const feature = await start(root, "Feature work");
    expect((await bindings(root)).bindings).toEqual({ main: repositoryWide, feature });

    await git(root, "switch", "-q", "main");
    expect(await current(root)).toMatchObject({ workstreamId: repositoryWide, revision: 1 });
    const update = await run(root, [
      "workstream",
      "update",
      ...agent,
      "--patch",
      JSON.stringify({ nextActions: ["Advance the program."] }),
      "--apply-now",
    ]);
    expect(update.code, update.stderr).toBe(0);
    const context = await run(root, ["workstream", "current", "--context"]);
    expect(context.stdout).toContain("Freshness: current.");

    await git(root, "switch", "-q", "feature");
    expect(await current(root)).toMatchObject({ workstreamId: feature, revision: 1 });
    expect((await run(root, ["workstream", "current", "--context"])).stdout).toContain(
      "Freshness: current.",
    );
    await git(root, "switch", "-q", "main");
    expect(await current(root)).toMatchObject({ workstreamId: repositoryWide, revision: 2 });
  }, 60_000);

  it("binds an existing single workstream to the default branch on first use", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    await rm(resolve(root, bindingsPath));
    await git(root, "switch", "-q", "-c", "feature");

    expect(await current(root)).toBeNull();
    expect((await bindings(root)).bindings).toEqual({ main: repositoryWide });
  }, 60_000);

  it("leaves the projection unscoped on a detached HEAD", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    await git(root, "switch", "-q", "--detach");

    expect(await current(root)).toMatchObject({ workstreamId: repositoryWide });
  }, 60_000);

  it("moves a branch to the successor of its settled workstream", async () => {
    const root = await gitRepository();
    const predecessor = await start(root, "Repository program");
    const successor = `wks_${"b".repeat(24)}`;

    const selection = await selectBranchWorkstream({
      root,
      projected: {
        workstreamId: successor,
        origin: {
          kind: "successor",
          predecessorWorkstreamId: predecessor,
          predecessorSnapshotContentHash: `sha256:${"c".repeat(64)}`,
        } as never,
      },
    });

    expect(selection).toMatchObject({ kind: "bound", branch: "main", workstreamId: successor });
    expect((await bindings(root)).bindings).toEqual({ main: successor });
  }, 60_000);

  it("moves a conversation and its branch to the successor of its settled workstream", async () => {
    const root = await gitRepository();
    const predecessor = await start(root, "Conversation work");
    await bindCheckedOutBranch(root, predecessor, root, conversationId);
    await git(root, "switch", "-q", "-c", "second");
    const successor = `wks_${"b".repeat(24)}`;

    const selection = await selectBranchWorkstream({
      root,
      conversationId,
      projected: {
        workstreamId: successor,
        origin: {
          kind: "successor",
          predecessorWorkstreamId: predecessor,
          predecessorSnapshotContentHash: `sha256:${"c".repeat(64)}`,
        } as never,
      },
    });

    expect(selection).toMatchObject({ kind: "bound", branch: "second", workstreamId: successor });
    expect((await bindings(root)).bindings).toEqual({ main: predecessor, second: successor });
    expect(JSON.parse(await readFile(resolve(root, conversationBindingsPath), "utf8"))).toEqual({
      schemaVersion: 1,
      bindings: [{ conversationId, workstreamId: successor }],
    });
  }, 60_000);

  it("selects by branch and keeps an unreadable conversation file as it is", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    await mkdir(resolve(root, ".lervo/state/workstreams"), { recursive: true });
    await writeFile(resolve(root, conversationBindingsPath), "not json");
    await git(root, "switch", "-q", "-c", "feature");

    const selection = await selectBranchWorkstream({ root, conversationId, projected: null });

    expect(selection).toMatchObject({ kind: "unbound", branch: "feature" });
    expect((await bindings(root)).bindings).toEqual({ main: repositoryWide });
    expect(await readFile(resolve(root, conversationBindingsPath), "utf8")).toBe("not json");
  }, 60_000);

  it("never moves or adopts the default branch's workstream for a conversation", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    const conversationWork = `wks_${"d".repeat(24)}`;

    expect(await selectBranchWorkstream({ root, conversationId, projected: null })).toMatchObject({
      kind: "bound",
      workstreamId: repositoryWide,
    });
    await expect(access(resolve(root, conversationBindingsPath))).rejects.toThrow();

    await git(root, "switch", "-q", "-c", "feature");
    await bindCheckedOutBranch(root, conversationWork, root, conversationId);
    await git(root, "switch", "-q", "main");
    expect(await selectBranchWorkstream({ root, conversationId, projected: null })).toMatchObject({
      kind: "bound",
      workstreamId: conversationWork,
    });
    expect((await bindings(root)).bindings).toEqual({
      main: repositoryWide,
      feature: conversationWork,
    });
  }, 60_000);

  it("keeps the branch bindings within their bound by dropping branches Git no longer has", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    const conversationWork = `wks_${"e".repeat(24)}`;
    const gone = Object.fromEntries(
      Array.from({ length: 255 }, (_, index) => [`gone-${index}`, conversationWork]),
    );
    const full = {
      schemaVersion: 1,
      defaultBranch: "main",
      bindings: { main: repositoryWide, ...gone },
    };
    await writeFile(resolve(root, bindingsPath), JSON.stringify(full));
    await writeFile(
      resolve(root, conversationBindingsPath),
      JSON.stringify({
        schemaVersion: 1,
        bindings: [{ conversationId, workstreamId: conversationWork }],
      }),
    );
    await git(root, "switch", "-q", "-c", "next");

    expect(await selectBranchWorkstream({ root, conversationId, projected: null })).toMatchObject({
      kind: "bound",
      workstreamId: conversationWork,
    });
    expect((await bindings(root)).bindings).toEqual({
      main: repositoryWide,
      next: conversationWork,
    });
  }, 60_000);

  it("skips a conversation's mirror when every bound branch is still in use", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    const conversationWork = `wks_${"e".repeat(24)}`;
    // Work the default branch does not hold, so no binding is free.
    const tree = await git(root, "rev-parse", "HEAD^{tree}");
    const head = await git(root, "commit-tree", tree, "-p", "HEAD", "-m", "unmerged");
    const names = Array.from({ length: 255 }, (_, index) => `kept-${index}`);
    for (const name of names) await git(root, "update-ref", `refs/heads/${name}`, head);
    const full = {
      schemaVersion: 1,
      defaultBranch: "main",
      bindings: {
        main: repositoryWide,
        ...Object.fromEntries(names.map((name) => [name, conversationWork])),
      },
    };
    await writeFile(resolve(root, bindingsPath), JSON.stringify(full));
    await mkdir(resolve(root, ".lervo/state/workstreams"), { recursive: true });
    await writeFile(
      resolve(root, conversationBindingsPath),
      JSON.stringify({
        schemaVersion: 1,
        bindings: [{ conversationId, workstreamId: conversationWork }],
      }),
    );
    await git(root, "switch", "-q", "-c", "one-more");

    expect(await selectBranchWorkstream({ root, conversationId, projected: null })).toMatchObject({
      kind: "bound",
      workstreamId: conversationWork,
    });
    expect(Object.keys((await bindings(root)).bindings)).toHaveLength(256);
    await expect(bindCheckedOutBranch(root, `wks_${"f".repeat(24)}`, root)).rejects.toMatchObject({
      code: "knowledge_reconciliation_conflict",
    });
  }, 60_000);

  it("binds again once the full file's branches have all landed and no worktree uses them", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    const landed = `wks_${"e".repeat(24)}`;
    const head = await git(root, "rev-parse", "HEAD");
    const names = Array.from({ length: 255 }, (_, index) => `landed-${index}`);
    for (const name of names) await git(root, "update-ref", `refs/heads/${name}`, head);
    const full = {
      schemaVersion: 1,
      defaultBranch: "main",
      bindings: {
        main: repositoryWide,
        ...Object.fromEntries(names.map((name) => [name, landed])),
      },
    };
    await writeFile(resolve(root, bindingsPath), JSON.stringify(full));
    await git(root, "switch", "-q", "-c", "next-work");
    const next = `wks_${"f".repeat(24)}`;
    await bindCheckedOutBranch(root, next, root);
    expect((await bindings(root)).bindings).toEqual({ main: repositoryWide, "next-work": next });
  }, 60_000);

  it("loses no binding when many conversations bind and retire at once", async () => {
    const root = await gitRepository();
    await start(root, "Repository program");
    const id = (prefix: string, index: number) =>
      `${prefix}_${index.toString(16).padStart(24, "0")}`;
    await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        bindConversationWorkstream(root, id("wsp", index), id("wks", index)),
      ),
    );
    await Promise.all([
      unbindRetiredConversations(root, [id("wsp", 0)]),
      unbindRetiredConversations(root, [id("wsp", 1)]),
      bindConversationWorkstream(root, id("wsp", 99), id("wks", 99)),
    ]);

    const stored = JSON.parse(await readFile(resolve(root, conversationBindingsPath), "utf8")) as {
      bindings: Array<{ conversationId: string }>;
    };
    expect(stored.bindings.map((binding) => binding.conversationId).sort()).toEqual(
      [...Array.from({ length: 14 }, (_, index) => id("wsp", index + 2)), id("wsp", 99)].sort(),
    );
  }, 60_000);

  it("answers while the bindings lock stays busy, and a blocked start names its recovery", async () => {
    const root = await gitRepository();
    const repositoryWide = await start(root, "Repository program");
    await git(root, "switch", "-q", "-c", "feature");
    const feature = `wks_${"9".repeat(24)}`;
    await bindCheckedOutBranch(root, feature, root);
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve_) => (release = resolve_));
    const locked = new Promise<void>((resolve_) => (acquired = resolve_));
    const holder = withWorkstreamBindingsLock(root, async () => {
      acquired();
      await held;
    });
    await locked;
    let startedId: string;
    try {
      // The conversation's first selection needs a write; it answers without one.
      expect(await selectBranchWorkstream({ root, conversationId, projected: null })).toMatchObject(
        {
          kind: "bound",
          workstreamId: feature,
        },
      );
      await expect(access(resolve(root, conversationBindingsPath))).rejects.toThrow();

      await git(root, "switch", "-q", "-c", "second");
      const blocked = await run(
        root,
        ["workstream", "start", ...agent, "--stdin", "--apply-now"],
        draft("Second"),
      );
      expect(blocked.code).toBe(1);
      expect(blocked.stderr).toContain("Do not run `lervo workstream start` again");
      expect(blocked.stderr).toContain("`lervo workstream current`");
      startedId = /Workstream (wks_[a-f0-9]{24}) started, but/u.exec(blocked.stderr)![1]!;
    } finally {
      release();
      await holder;
    }
    expect((await bindings(root)).bindings).toEqual({ main: repositoryWide, feature });

    // The recovery binds the branch to the started workstream; nothing starts a second one.
    expect(await current(root)).toMatchObject({ workstreamId: startedId, revision: 1 });
    expect((await bindings(root)).bindings).toEqual({
      main: repositoryWide,
      feature,
      second: startedId,
    });
    await git(root, "switch", "-q", "main");
    expect(await current(root)).toMatchObject({ workstreamId: repositoryWide });
    await git(root, "switch", "-q", "second");
    expect(await current(root)).toMatchObject({ workstreamId: startedId });
  }, 90_000);
});
