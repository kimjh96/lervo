// `lervo upgrade --apply` cut off in a linked worktree while it changes the hook files. The apply's
// own checkpoints cut it, as a kill at that moment would: nothing puts the files back, and the
// transaction stays open. What the repository then shows and tells is read through the CLI.
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type {
  LinkedWorktreeHooksOutdatedAttentionItemV1,
  OperatingAttentionReportV1,
} from "@lervo/application-contract";
import {
  applyTerminalIntegrationPlan,
  describeKnowledgeMaterializationOwner,
  inspectTerminalIntegration,
  type KnowledgeMaterializationCheckpoint,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  linkedWorktreeHookAttentionItems,
  linkedWorktreeHookSummary,
  MAXIMUM_NAMED_WORKTREES,
  readLinkedWorktreeHooks,
} from "../src/linked-worktree-hook-attention.js";
import {
  outdatedWorktreeHookLine,
  outdatedWorktreeHooks,
} from "../src/linked-worktree-hook-line.js";
import { interruptedHookRepairCommand } from "../src/terminal-integration-repair.js";
import { planTerminalIntegrationStage } from "../src/terminal-integration-stage.js";
import {
  cli,
  currentHookRepository,
  git,
  paste,
  removeCurrentHookRepositories,
} from "./current-hook-repository-fixture.js";
import { writeSelfContainedHook } from "./self-contained-hook-fixture.js";

const TRANSACTION = ".lervo/state/knowledge/materialization-transaction";
const CLAUDE_SETTINGS = ".claude/settings.json";
const CODEX_HOOKS = ".codex/hooks.json";

afterEach(removeCurrentHookRepositories);

/** A linked worktree of an older Lervo: its runtime and both provider files wait for an upgrade. */
async function oldWorktree(main: string, base: string, name = "old work"): Promise<string> {
  const path = resolve(base, name);
  await git(main, "worktree", "add", "-q", "-b", name.replaceAll(" ", "-"), path);
  await writeSelfContainedHook(path);
  await writeFile(resolve(path, CLAUDE_SETTINGS), "{}\n");
  await writeFile(resolve(path, CODEX_HOOKS), "{}\n");
  return path;
}

/** Upgrades the worktree's hooks and cuts the apply off at one checkpoint; returns the paths. */
async function cutUpgrade(root: string, at: KnowledgeMaterializationCheckpoint): Promise<string[]> {
  const { plan, runtimeContent, runtimeAssets } = await planTerminalIntegrationStage(root);
  await expect(
    applyTerminalIntegrationPlan({
      plan,
      runtimeContent,
      runtimeAssets,
      now: new Date("2026-12-28T00:00:00Z"),
      recordApplied: () => undefined,
      failureInjector: (checkpoint) => (checkpoint === at ? "interrupt" : undefined),
    }),
  ).rejects.toMatchObject({ code: "knowledge_recovery_required" });
  expect(await describeKnowledgeMaterializationOwner({ repositoryRoot: root })).toEqual({
    state: "interrupted",
    journal: "readable",
  });
  return plan.operations.map(({ path }) => path);
}

async function shownItem(root: string) {
  const shown = await cli(root, ["application", "attention", "--json"]);
  const report = JSON.parse(shown.stdout) as OperatingAttentionReportV1;
  return report.items.find(
    (item): item is LinkedWorktreeHooksOutdatedAttentionItemV1 =>
      item.kind === "linked_worktree_hooks_outdated",
  );
}

/** Runs the steps of a command one at a time: `paste` hands exactly one command to the CLI. */
async function pasteSteps(command: string, folder: string): Promise<void> {
  for (const step of command.split(" && ")) await paste(step, folder);
}

/** Each moment at which a kill leaves the hook files old, missing, or of two versions. */
const CUTS: KnowledgeMaterializationCheckpoint[] = [
  "staged",
  "original_moved:0",
  "published:0",
  "original_moved:1",
  "published:1",
  "original_moved:2",
  "published:2",
  "original_moved:3",
];

describe("an upgrade cut off while it changes a linked worktree's hooks", () => {
  it.each(CUTS)(
    "is shown at %s, and the command it names repairs it",
    async (at) => {
      const { base, main } = await currentHookRepository();
      const cut = await oldWorktree(main, base);
      await writeFile(resolve(cut, "main.ts"), "export const value = 'not committed';\n");
      expect(await cutUpgrade(cut, at)).toHaveLength(4);
      expect((await inspectTerminalIntegration(cut)).status).toMatch(/^(?:stale|blocked)$/u);

      const command = interruptedHookRepairCommand(cut);
      const item = await shownItem(main);
      expect(item).toMatchObject({
        worktrees: [{ path: cut, state: "interrupted", command }],
        interrupted: 1,
        outdated: 0,
        unreadable: 0,
        requiresUserAction: false,
      });
      const screen = (await cli(main, ["application", "attention"])).stdout;
      expect(screen).toContain(linkedWorktreeHookSummary(item!));
      expect(screen).toContain(command);
      expect(await outdatedWorktreeHookLine({ count: 1, paths: [cut] })).not.toBeNull();

      await pasteSteps(command, base);
      expect((await inspectTerminalIntegration(cut)).status).toBe("current");
      expect(await readFile(resolve(cut, "main.ts"), "utf8")).toContain("not committed");
      expect(await shownItem(main)).toBeUndefined();
      expect(await outdatedWorktreeHookLine({ count: 1, paths: [cut] })).toBeNull();
    },
    120_000,
  );

  it("is no hook to repair once every hook file is written", async () => {
    const { base, main } = await currentHookRepository();
    const cut = await oldWorktree(main, base);
    await cutUpgrade(cut, "published:3");
    expect((await inspectTerminalIntegration(cut)).status).toBe("current");
    expect(await shownItem(main)).toBeUndefined();
  }, 120_000);

  it("is left to settle while its process still runs", async () => {
    const { base, main } = await currentHookRepository();
    const cut = await oldWorktree(main, base);
    await cutUpgrade(cut, "published:0");
    const journal = resolve(cut, TRANSACTION, "journal.json");
    const open = JSON.parse(await readFile(journal, "utf8")) as { ownerPid: number };
    await writeFile(journal, `${JSON.stringify({ ...open, ownerPid: process.ppid })}\n`);
    expect(await shownItem(main)).toBeUndefined();
  }, 120_000);

  it("is unreadable, not cut off, when its marker or a hook file cannot be read", async () => {
    const { base, main } = await currentHookRepository();
    const cut = await oldWorktree(main, base);
    await mkdir(resolve(cut, ".lervo/state/knowledge"), { recursive: true });
    await symlink(base, resolve(cut, TRANSACTION));
    expect(await readLinkedWorktreeHooks(main)).toMatchObject({
      interrupted: [],
      unreadable: [cut],
    });

    await rm(resolve(cut, TRANSACTION));
    await cutUpgrade(cut, "published:0");
    await rm(resolve(cut, CLAUDE_SETTINGS));
    await mkdir(resolve(cut, CLAUDE_SETTINGS));
    expect(await readLinkedWorktreeHooks(main)).toMatchObject({
      interrupted: [],
      unreadable: [cut],
    });
  }, 120_000);
});

describe("a cut-off write whose record cannot be read", () => {
  const damage: [string, (journal: string) => Promise<unknown>][] = [
    ["is half written", async (path) => writeFile(path, (await readFile(path)).subarray(0, 200))],
    ["is gone", (path) => rm(path)],
    ["may not be read", (path) => chmod(path, 0)],
  ];

  it.each(damage)(
    "is shown as unreadable, without a command, when the record %s",
    async (_, damaged) => {
      const { base, main } = await currentHookRepository();
      const cut = await oldWorktree(main, base);
      await cutUpgrade(cut, "published:0");
      await damaged(resolve(cut, TRANSACTION, "journal.json"));

      // The first step of the command for an interrupted worktree would stop here.
      const recovery = await cli(cut, ["knowledge", "materialize", "--recover"]);
      expect(recovery.code).toBe(1);
      expect(await shownItem(main)).toMatchObject({
        worktrees: [{ path: cut, state: "unreadable", command: null }],
        interrupted: 0,
        unreadable: 1,
      });
      expect((await cli(main, ["application", "attention"])).stdout).toContain(TRANSACTION);
    },
    120_000,
  );
});

describe("cut-off and old hooks together", () => {
  const listed = (interrupted: string[], outdated: string[]) =>
    linkedWorktreeHookAttentionItems({ status: "listed", interrupted, outdated, unreadable: [] });

  it("counts both, names the cut-off ones first, and passes both to a session", () => {
    const outdated = Array.from({ length: MAXIMUM_NAMED_WORKTREES }, (_, i) => `/w/${i}`);
    const items = listed(["/w/cut"], outdated);
    expect(items[0]).toMatchObject({ interrupted: 1, outdated: outdated.length });
    expect(items[0]!.worktrees[0]).toMatchObject({ path: "/w/cut", state: "interrupted" });
    expect(outdatedWorktreeHooks({ items } as never)).toEqual({
      outdatedWorktreeHooks: {
        count: outdated.length + 1,
        paths: ["/w/cut", ...outdated.slice(0, MAXIMUM_NAMED_WORKTREES - 1)],
      },
    });
  });
});
