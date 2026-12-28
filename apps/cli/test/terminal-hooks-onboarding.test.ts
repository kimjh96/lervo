import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { holdEffect } from "../src/held-effect-debt.js";
import { runCli } from "../src/main.js";
import { onboardTerminalHooks } from "../src/terminal-hooks-onboarding.js";
import {
  inspectTerminalIntegration,
  terminalIntegrationHoldSubject,
} from "../src/upgrade-terminal-inspection.js";

const CLAUDE_SETTINGS = ".claude/settings.json";
const CODEX_HOOKS = ".codex/hooks.json";
const NOW = new Date("2026-12-27T00:00:00Z");

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;

async function temporary(prefix: string): Promise<string> {
  const path = await mkdtemp(resolve(tmpdir(), prefix));
  roots.push(path);
  return path;
}

beforeEach(async () => {
  process.env.LERVO_USER_STATE_DIRECTORY = await temporary("lervo-hooks-onboarding-state-");
});

afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

const text = (root: string, path: string) => readFile(join(root, path), "utf8");

/** Runs `lervo init --onboard`, where no provider can cross-check the knowledge stages. */
async function start(root: string, ...args: string[]): Promise<string> {
  const output: string[] = [];
  const io = {
    cwd: root,
    stdout: (message: string) => output.push(message),
    stderr: (message: string) => output.push(message),
  };
  expect(await runCli(["init", "--onboard", ...args], io)).toBe(0);
  return output.join("");
}

describe("the provider hooks at a project's start", () => {
  it("are installed while a knowledge stage waits for its cross-check", async () => {
    const root = await temporary("lervo-hooks-onboarding-");
    const said = await start(root);
    expect(said).toContain("Lervo debt: cross_check_unavailable");
    expect(said).toContain("terminal hooks: installed, not committed: ");
    expect(said).toContain(CLAUDE_SETTINGS);
    expect(said).toContain("Undo: lervo state restore");
    expect(said).toContain("ACTION REQUIRED ONCE FOR CODEX");
    for (const path of [CLAUDE_SETTINGS, CODEX_HOOKS])
      expect(await text(root, path)).toContain("UserPromptSubmit");

    const before = await text(root, CLAUDE_SETTINGS);
    expect(await start(root)).toContain("terminal hooks: current\n");
    expect(await text(root, CLAUDE_SETTINGS)).toBe(before);
  });

  it("keep what the user had in the provider file, with a backup to undo", async () => {
    const root = await temporary("lervo-hooks-onboarding-");
    const theirs = `${JSON.stringify({ model: "theirs", hooks: { Stop: [{ hooks: [{ type: "command", command: "echo theirs" }] }] } }, null, 2)}\n`;
    await put(root, CLAUDE_SETTINGS, theirs);
    const said = await start(root);
    const merged = await text(root, CLAUDE_SETTINGS);
    expect(JSON.parse(merged)).toMatchObject({ model: "theirs" });
    expect(merged).toContain("echo theirs");
    expect(merged).toContain("UserPromptSubmit");

    // The undo works from any folder, as someone who added the project from elsewhere runs it.
    const undo = /^Undo: lervo (?<command>.+)$/mu.exec(said)?.groups?.command;
    const silent = { cwd: tmpdir(), stdout: () => undefined, stderr: () => undefined };
    expect(await runCli(undo!.split(" "), silent)).toBe(0);
    expect(await text(root, CLAUDE_SETTINGS)).toBe(theirs);
    // The owner undid it, so another start says so and leaves the file alone.
    expect(await start(root)).toContain("terminal hooks: not installed [owner_restored]");
    expect(await text(root, CLAUDE_SETTINGS)).toBe(theirs);
  });

  it("name the provider file that cannot be merged, and leave it as it is", async () => {
    const root = await temporary("lervo-hooks-onboarding-");
    await put(root, CLAUDE_SETTINGS, "{ not json");
    const said = await start(root);
    expect(said).toContain("terminal hooks: not installed [provider_configuration_blocked]");
    expect(said).toMatch(/^ {2}\[[a-z_]+\] \.claude\/settings\.json$/mu);
    expect(said).toContain("Fix the files named above, and then lervo upgrade ");
    expect(await text(root, CLAUDE_SETTINGS)).toBe("{ not json");
    await expect(text(root, CODEX_HOOKS)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("give the failure's own code and message when a file cannot be read safely", async () => {
    const root = await temporary("lervo-hooks-onboarding-");
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_hooks_onboarding" }));
    // A file where the provider's folder belongs.
    await put(root, ".codex", "a file\n");
    expect(await onboardTerminalHooks(root, NOW)).toEqual({
      status: "not_installed",
      code: "knowledge_source_unsafe",
      detail: "A terminal integration file cannot be read safely.",
      blockers: [],
      ownerRelease: null,
      upgrade: `lervo upgrade --root ${root}`,
      retry: `lervo upgrade --root ${root} --apply`,
    });
    expect(await text(root, ".codex")).toBe("a file\n");
    await expect(text(root, CLAUDE_SETTINGS)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stay out of a repository the owner holds, and say what ends the hold", async () => {
    const root = await temporary("lervo-hooks onboarding-");
    const theirs = `${JSON.stringify({ model: "theirs" }, null, 2)}\n`;
    await put(root, CLAUDE_SETTINGS, theirs);
    const silent = { cwd: tmpdir(), stdout: () => undefined, stderr: () => undefined };
    expect(await runCli(["repository", "hold", "--root", root], silent)).toBe(0);
    const said = await start(root);
    expect(await text(root, CLAUDE_SETTINGS)).toBe(theirs);
    await expect(text(root, CODEX_HOOKS)).rejects.toMatchObject({ code: "ENOENT" });
    expect(said).toContain("terminal hooks: not installed [owner_hold]");
    expect(said).toContain(
      `lervo repository release --root '${root}' && lervo upgrade --root '${root}' --apply ends the hold`,
    );
    expect(said).toContain(
      `pending: knowledge (the owner holds it: owner_hold; lervo repository release --root '${root}' ends the hold)`,
    );
    expect(said).not.toContain("no owner action");

    expect(await runCli(["repository", "release", "--root", root], silent)).toBe(0);
    expect(await start(root)).toContain("terminal hooks: installed, not committed: ");
  });

  it("stay out while the owner's undo holds them", async () => {
    const root = await temporary("lervo-hooks-onboarding-");
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_hooks_onboarding" }));
    await holdEffect({
      repositoryRoot: root,
      effect: "upgrade_terminal_integration",
      subject: "backup",
      reasonCode: "owner_restored",
    });
    const held = await onboardTerminalHooks(root, NOW);
    expect(held).toEqual({
      status: "not_installed",
      code: "owner_restored",
      detail: null,
      blockers: [],
      ownerRelease: `lervo repository release --root ${root}`,
      upgrade: `lervo upgrade --root ${root}`,
      retry: `lervo repository release --root ${root} && lervo upgrade --root ${root} --apply`,
    });
    await expect(text(root, CLAUDE_SETTINGS)).rejects.toMatchObject({ code: "ENOENT" });

    // The retry's first command ends the hold, so the stage its second one runs can install them.
    const silent = { cwd: tmpdir(), stdout: () => undefined, stderr: () => undefined };
    const [release] = (held as { retry: string }).retry.split(" && ");
    expect(await runCli(release!.split(" ").slice(1), silent)).toBe(0);
    expect(await onboardTerminalHooks(root, NOW)).toMatchObject({ status: "installed" });
  });

  it("offer no retry while the same change is held for its failed verification", async () => {
    const root = await temporary("lervo-hooks-onboarding-");
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_hooks_onboarding" }));
    const { prepared } = await inspectTerminalIntegration(root);
    await holdEffect({
      repositoryRoot: root,
      effect: "upgrade_terminal_integration",
      subject: terminalIntegrationHoldSubject(prepared.plan),
      reasonCode: "verification_failed",
    });
    expect(await onboardTerminalHooks(root, NOW)).toMatchObject({
      status: "not_installed",
      code: "verification_failed",
      retry: null,
    });
    const said = await start(root);
    expect(said).toContain("terminal hooks: not installed [verification_failed]");
    expect(said).toContain("the same change would fail again");
    expect(said).not.toContain(`lervo upgrade --root ${root} --apply`);
    await expect(text(root, CLAUDE_SETTINGS)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
