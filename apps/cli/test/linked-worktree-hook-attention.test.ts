import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { OperatingAttentionReportV1 } from "@lervo/application-contract";
import {
  inspectTerminalIntegration,
  TERMINAL_HOOK_RUNTIME_PATH,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  linkedWorktreeHookAttentionItems,
  MAXIMUM_NAMED_WORKTREES,
  readLinkedWorktreeHooks,
} from "../src/linked-worktree-hook-attention.js";
import {
  outdatedWorktreeHookLine,
  outdatedWorktreeHooks,
} from "../src/linked-worktree-hook-line.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { MAXIMUM_HEALTH_SECTION_BYTES } from "../src/repository-health-format.js";
import { prefetchRepositoryHealth } from "../src/repository-health-prefetch.js";
import { validHealthProjection } from "../src/repository-health-validation.js";
import {
  assembleCompactTerminalContext,
  formatCompactTerminalPreamble,
} from "../src/terminal-compact-format.js";
import { MAXIMUM_COMPACT_CONTEXT_BYTES } from "../src/terminal-context-budget.js";
import { terminalHookRepairCommand } from "../src/terminal-integration-repair.js";
import { prefetchTerminalPromptContext } from "../src/terminal-knowledge-snapshot.js";
import {
  cli,
  currentHookRepository,
  git,
  paste,
  removeCurrentHookRepositories,
} from "./current-hook-repository-fixture.js";
import { healthNow, healthyProjection } from "./repository-health-fixture.js";
import { writeSelfContainedHook } from "./self-contained-hook-fixture.js";

afterEach(removeCurrentHookRepositories);

/** A linked worktree of the repository on its own branch, with the old hook when asked. */
async function linked(main: string, base: string, name: string, old = true): Promise<string> {
  const path = resolve(base, name);
  await git(main, "worktree", "add", "-q", "-b", name.replaceAll(" ", "-"), path);
  if (old) await writeSelfContainedHook(path);
  return path;
}

async function worktreeItem(root: string) {
  const shown = await cli(root, ["application", "attention", "--json"]);
  const report = JSON.parse(shown.stdout) as OperatingAttentionReportV1;
  return report.items.find((item) => item.kind === "linked_worktree_hooks_outdated");
}

/** What a session that opens in the repository is told with its first prompt. */
async function promptContext(root: string, turn: string): Promise<string> {
  const answered = await cli(
    root,
    ["terminal", "hook", "--provider", "claude", "--contract", "2"],
    JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      session_id: "registered-session",
      turn_id: turn,
      prompt: "Rename the value in main.ts.",
    }),
  );
  const { hookSpecificOutput } = JSON.parse(answered.stdout) as {
    hookSpecificOutput: { additionalContext: string };
  };
  return hookSpecificOutput.additionalContext;
}

describe("a linked worktree that still holds a self-contained hook", () => {
  it("is named with its command to a session of the repository that asked nothing", async () => {
    const { base, main } = await currentHookRepository();
    const old = await linked(main, base, "old work");
    await linked(main, base, "new work", false);
    await writeFile(resolve(old, "main.ts"), "export const value = 'not committed';\n");
    const hook = await readFile(resolve(old, TERMINAL_HOOK_RUNTIME_PATH), "utf8");
    const command = terminalHookRepairCommand(old);

    await prefetchTerminalPromptContext(main);
    await prefetchRepositoryHealth(main);
    const told = await promptContext(main, "turn-1");
    expect(told).toContain(command);
    expect(Buffer.byteLength(told)).toBeLessThanOrEqual(MAXIMUM_COMPACT_CONTEXT_BYTES);
    // Telling changes nothing in the worktree.
    expect(await readFile(resolve(old, TERMINAL_HOOK_RUNTIME_PATH), "utf8")).toBe(hook);
    expect(await readFile(resolve(old, "main.ts"), "utf8")).toContain("not committed");

    // The command it names ends it at once, before the next projection, and keeps the user's file.
    await paste(command, base);
    expect((await inspectTerminalIntegration(old)).status).toBe("current");
    expect(await readFile(resolve(old, "main.ts"), "utf8")).toContain("not committed");
    expect(await promptContext(main, "turn-2")).not.toContain(command);
  }, 120_000);

  it("stands in the attention report, for an agent and never the owner", async () => {
    const { base, main } = await currentHookRepository();
    expect(await worktreeItem(main)).toBeUndefined();
    const old = await linked(main, base, "old work");
    expect(await worktreeItem(main)).toMatchObject({
      worktrees: [{ path: old, state: "outdated", command: terminalHookRepairCommand(old) }],
      outdated: 1,
      unreadable: 0,
      requiresUserAction: false,
      attribution: { actor: "agent" },
    });
    const shown = (await cli(main, ["application", "attention"])).stdout;
    expect(shown).toContain("linked_worktree_hooks_outdated");
    expect(shown).toContain(terminalHookRepairCommand(old));
  }, 120_000);
});

describe("which worktrees count", () => {
  it("counts every old one, and one it cannot read as unreadable", async () => {
    const { base, main } = await currentHookRepository();
    const first = await linked(main, base, "a");
    const second = await linked(main, base, "b");
    const odd = await linked(main, base, "c", false);
    await rm(resolve(odd, TERMINAL_HOOK_RUNTIME_PATH));
    await mkdir(resolve(odd, TERMINAL_HOOK_RUNTIME_PATH));
    const none = await linked(main, base, "d", false);
    await rm(resolve(none, TERMINAL_HOOK_RUNTIME_PATH));
    const hooks = await readLinkedWorktreeHooks(main);
    expect(hooks).toEqual({
      status: "listed",
      interrupted: [],
      outdated: [first, second],
      unreadable: [odd],
    });
    const [item] = linkedWorktreeHookAttentionItems(hooks);
    expect(item).toMatchObject({ outdated: 2, unreadable: 1 });
    expect(item!.worktrees.at(-1)).toEqual({ path: odd, state: "unreadable", command: null });
  }, 120_000);

  it("leaves out the repository itself and Lervo's own checkouts", async () => {
    const { main } = await currentHookRepository();
    await writeSelfContainedHook(main);
    const view = resolve(main, ".lervo/state/view");
    await git(main, "worktree", "add", "-q", "--detach", view);
    await writeSelfContainedHook(view);
    expect(await readLinkedWorktreeHooks(main)).toEqual({
      status: "listed",
      interrupted: [],
      outdated: [],
      unreadable: [],
    });
  }, 120_000);

  it("finds none without Git, and says unknown when Git cannot list", async () => {
    const { base, main } = await currentHookRepository();
    const plain = resolve(base, "plain");
    await mkdir(plain);
    expect(linkedWorktreeHookAttentionItems(await readLinkedWorktreeHooks(plain))).toEqual([]);

    await writeFile(resolve(main, ".git/HEAD"), "broken\n");
    const hooks = await readLinkedWorktreeHooks(main);
    expect(hooks).toEqual({ status: "unlisted" });
    const items = linkedWorktreeHookAttentionItems(hooks);
    expect(items).toMatchObject([{ outdated: null, unreadable: null, worktrees: [] }]);
    // Unknown is no count: no session is told that a worktree is old.
    expect(outdatedWorktreeHooks({ items } as never)).toEqual({});
  }, 120_000);
});

describe("the line a prompt carries", () => {
  it("counts the worktrees past the named ones, and drops each named one once it is updated", async () => {
    const { base, main } = await currentHookRepository();
    const old = await linked(main, base, "a");
    const updated = await linked(main, base, "b", false);
    const line = await outdatedWorktreeHookLine({ count: 3, paths: [updated, old] });
    expect(line).toContain(terminalHookRepairCommand(old));
    expect(line).toMatch(/\b2\b/u);
    expect(await outdatedWorktreeHookLine({ count: 1, paths: [updated] })).toBeNull();
    expect(await outdatedWorktreeHookLine(undefined)).toBeNull();
  }, 120_000);

  it("points at the report when a command is too long for it, never at a cut command", async () => {
    const { base, main } = await currentHookRepository();
    const old = await linked(main, base, `${"d".repeat(150)}/${"e".repeat(150)}`);
    const line = await outdatedWorktreeHookLine({ count: 1, paths: [old] });
    expect(line).toContain("lervo application attention --json");
    expect(line).not.toContain("ddd");
  }, 120_000);

  it("survives whole beside the longest health section, before the workstream gives way", async () => {
    const { base, main } = await currentHookRepository();
    const old = await linked(main, base, "w".repeat(40));
    const line = (await outdatedWorktreeHookLine({ count: 1, paths: [old] }))!;
    expect(line).toContain(terminalHookRepairCommand(old));
    const preamble = formatCompactTerminalPreamble({
      publicationLanguage: "en",
      attention: createOperatingAttentionReport({
        projectId: "prj_0123456789abcdef",
        workstream: null,
        workstreamFreshness: null,
        canonicalization: { coverage: "complete", candidates: [] },
        knowledgeLifecycle: { coverage: "cached", issues: [] },
        observedAt: healthNow,
      }),
      declarationInstruction: "Declare",
      backgroundKnowledgeActive: false,
      workstreamPresent: true,
      staleWorkstreamEntryCount: 3,
      instructionCaptureLines: ["c".repeat(600), "c".repeat(600)],
      healthSection: "h".repeat(MAXIMUM_HEALTH_SECTION_BYTES),
      documentFreshnessLine: "f".repeat(200),
      worktreeHookLine: line,
    });
    const { additionalContext } = assembleCompactTerminalContext(preamble, null);
    expect(additionalContext.split("\n")).toContain(line);
  }, 120_000);

  it("names at most the bound and keeps the whole count", () => {
    const outdated = Array.from({ length: MAXIMUM_NAMED_WORKTREES + 3 }, (_, i) => `/w/${i}`);
    const items = linkedWorktreeHookAttentionItems({
      status: "listed",
      interrupted: [],
      outdated,
      unreadable: [],
    });
    const { outdatedWorktreeHooks: kept } = outdatedWorktreeHooks({ items } as never);
    expect(kept?.count).toBe(outdated.length);
    expect(kept?.paths).toEqual(outdated.slice(0, MAXIMUM_NAMED_WORKTREES));
    expect(validHealthProjection({ ...healthyProjection(), outdatedWorktreeHooks: kept })).toBe(
      true,
    );
  });

  it.each([
    ["a count below the named paths", { count: 0, paths: ["/w/a"] }],
    ["a relative path", { count: 1, paths: ["w/a"] }],
    ["no paths", { count: 1 }],
    ["more paths than the bound", { count: 99, paths: Array(99).fill("/w/a") }],
  ])("refuses a projection with %s", (_, hooks) => {
    expect(validHealthProjection(healthyProjection())).toBe(true);
    expect(validHealthProjection({ ...healthyProjection(), outdatedWorktreeHooks: hooks })).toBe(
      false,
    );
  });
});
