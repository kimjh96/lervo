import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { OperatingAttentionReportV1 } from "@lervo/application-contract";
import {
  inspectTerminalIntegration,
  TERMINAL_HOOK_RUNTIME_PATH,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  terminalHookRepairCommand,
  terminalIntegrationIssues,
} from "../src/terminal-integration-repair.js";
import {
  cli,
  currentHookRepository,
  git,
  paste,
  removeCurrentHookRepositories,
} from "./current-hook-repository-fixture.js";
import { writeSelfContainedHook } from "./self-contained-hook-fixture.js";

afterEach(removeCurrentHookRepositories);

async function hookItem(checkout: string) {
  const shown = await cli(checkout, ["application", "attention", "--json"]);
  const report = JSON.parse(shown.stdout) as OperatingAttentionReportV1;
  return report.items.find(
    (item) =>
      item.kind === "knowledge_lifecycle" && item.issueCode.startsWith("terminal_integration_"),
  );
}

describe("what a checkout with an old hook is told", () => {
  it("gives a command that makes the hook current from another folder", async () => {
    const { base, main } = await currentHookRepository();
    expect((await inspectTerminalIntegration(main)).status).toBe("current");
    await writeSelfContainedHook(main);
    const item = await hookItem(main);
    expect(item).toMatchObject({
      issueCode: "terminal_integration_stale",
      attribution: { actor: "agent" },
      requiresUserAction: false,
      recordedInstruction: terminalHookRepairCommand(main),
    });
    expect(item!.instruction).toContain(terminalHookRepairCommand(main));

    await paste(item!.recordedInstruction!, base);
    expect((await inspectTerminalIntegration(main)).status).toBe("current");
    expect(await hookItem(main)).toBeUndefined();
  }, 120_000);

  it("names the linked worktree that holds the old hook, and its command repairs that one", async () => {
    const { base, main } = await currentHookRepository();
    const worktree = resolve(base, "old work");
    await git(main, "worktree", "add", "-q", "-b", "work", worktree);
    await writeSelfContainedHook(worktree);
    const kept = await readFile(resolve(main, TERMINAL_HOOK_RUNTIME_PATH), "utf8");

    const item = await hookItem(worktree);
    expect(item?.recordedInstruction).toBe(terminalHookRepairCommand(worktree));
    await paste(item!.recordedInstruction!, base);
    expect((await inspectTerminalIntegration(worktree)).status).toBe("current");
    expect(await readFile(resolve(main, TERMINAL_HOOK_RUNTIME_PATH), "utf8")).toBe(kept);
  }, 120_000);

  it("repairs a runtime whose bytes match no manifest by the same command", async () => {
    const { base, main } = await currentHookRepository();
    await writeFile(resolve(main, TERMINAL_HOOK_RUNTIME_PATH), "#!/usr/bin/env node\n// cut");
    const item = await hookItem(main);
    expect(item).toMatchObject({
      issueCode: "terminal_integration_stale",
      attribution: { actor: "agent" },
    });
    await paste(item!.recordedInstruction!, base);
    expect((await inspectTerminalIntegration(main)).status).toBe("current");
  }, 120_000);

  it("names the file and the code an upgrade cannot write over", async () => {
    const { main } = await currentHookRepository();
    await writeSelfContainedHook(main);
    await writeFile(resolve(main, ".claude/settings.json"), "{ not json");
    const inspected = await inspectTerminalIntegration(main);
    expect(inspected.status).toBe("blocked");
    const [issue, ...more] = terminalIntegrationIssues(inspected, main);
    expect(more).toEqual([]);
    expect(issue?.code).toBe("terminal_integration_blocked");
    expect(issue?.detail).toContain(".claude/settings.json (invalid_json)");
    expect(await hookItem(main)).toMatchObject({
      issueCode: "terminal_integration_blocked",
      attribution: { actor: "agent" },
      recordedInstruction: terminalHookRepairCommand(main),
    });
    expect(await readFile(resolve(main, ".claude/settings.json"), "utf8")).toBe("{ not json");
  }, 120_000);
});
