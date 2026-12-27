import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { effectBackupUndoCommand } from "../src/effect-backup.js";
import { readHeldEffects } from "../src/held-effect-debt.js";
import { runCli } from "../src/main.js";
import { onboardTerminalHooks } from "../src/terminal-hooks-onboarding.js";
import {
  applyTerminalIntegrationStage,
  planTerminalIntegrationStage,
} from "../src/terminal-integration-stage.js";
import { withIsolatedUpgradeHost } from "./upgrade-host-isolation.js";

const fault = vi.hoisted(() => ({ seal: false, release: false, undo: false, verify: false }));
const planted = vi.hoisted(
  () => (message: string) => Object.assign(new Error(message), { code: "ENOSPC" }),
);
vi.mock("../src/effect-backup.js", async (original) => {
  const actual = await original<typeof import("../src/effect-backup.js")>();
  return {
    ...actual,
    sealEffectBackup: async (...args: Parameters<typeof actual.sealEffectBackup>) => {
      if (fault.seal) throw planted("no space to seal");
      return actual.sealEffectBackup(...args);
    },
  };
});
vi.mock("../src/held-effect-debt.js", async (original) => {
  const actual = await original<typeof import("../src/held-effect-debt.js")>();
  return {
    ...actual,
    releaseHeldEffects: async (...args: Parameters<typeof actual.releaseHeldEffects>) => {
      if (fault.release && args[1] === "upgrade_terminal_integration")
        throw planted("no space to release");
      return actual.releaseHeldEffects(...args);
    },
  };
});
vi.mock("../src/effect-backup-undo.js", async (original) => {
  const actual = await original<typeof import("../src/effect-backup-undo.js")>();
  return {
    ...actual,
    undoFailedEffect: async (...args: Parameters<typeof actual.undoFailedEffect>) => {
      if (fault.undo) throw planted("no space to undo");
      return actual.undoFailedEffect(...args);
    },
  };
});

vi.mock("@lervo/repository-knowledge", async (original) => {
  const actual = await original<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    inspectTerminalIntegration: async (
      ...args: Parameters<typeof actual.inspectTerminalIntegration>
    ) => {
      const inspection = await actual.inspectTerminalIntegration(...args);
      return fault.verify ? { ...inspection, status: "drifted" as const } : inspection;
    },
  };
});

const CLAUDE_SETTINGS = ".claude/settings.json";
const THEIRS = `${JSON.stringify({ model: "theirs" }, null, 2)}\n`;
const NOW = new Date("2026-12-27T00:00:00Z");

let root: string;
const roots: string[] = [];

async function temporary(prefix: string): Promise<string> {
  const path = await mkdtemp(resolve(tmpdir(), prefix));
  roots.push(path);
  return path;
}

beforeEach(async () => {
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", await temporary("lervo-hooks-faults-state-"));
  root = await temporary("lervo-hooks-faults-");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_hooks_faults" }));
  await mkdir(join(root, ".claude"));
  await writeFile(join(root, CLAUDE_SETTINGS), THEIRS);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  Object.assign(fault, { seal: false, release: false, undo: false, verify: false });
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const settings = () => readFile(join(root, CLAUDE_SETTINGS), "utf8");
const silent = { stdout: () => undefined, stderr: () => undefined };
const NOT_RELEASED = "Not finished [held_effect_not_released]";

/** Runs one command and gives what it said. */
async function said(run: typeof runCli, ...args: string[]): Promise<string> {
  const output: string[] = [];
  const say = (message: string) => output.push(message);
  expect(await run(args, { cwd: root, stdout: say, stderr: say }), output.join("")).toBe(0);
  return output.join("");
}

describe("a start whose hook step fails", () => {
  it.each([
    ["seal", "effect_backup_not_sealed", "no space to seal"],
    ["release", "held_effect_not_released", "no space to release"],
  ] as const)(
    "after the write still says what it wrote and how to undo it (%s)",
    async (step, code, message) => {
      fault[step] = true;
      const result = await onboardTerminalHooks(root, NOW);
      expect(await settings()).toContain("UserPromptSubmit");
      expect(result).toMatchObject({ status: "installed", unfinished: [{ code }] });
      if (result.status !== "installed") throw new Error("The hooks were not installed.");
      expect(result.changedPaths).toContain(CLAUDE_SETTINGS);
      expect(result.unfinished[0]!.detail).toContain(`[ENOSPC] ${message}`);
      const undo = result.undo!.split(" ").slice(1);
      expect(await runCli(undo, { cwd: root, ...silent })).toBe(0);
      expect(await settings()).toBe(THEIRS);
    },
  );

  it("in its verification puts the user's file back", async () => {
    await expect(
      applyTerminalIntegrationStage({
        repositoryRoot: root,
        prepared: await planTerminalIntegrationStage(root),
        now: NOW,
        verify: () => Promise.reject(new Error("unreadable result")),
      }),
    ).rejects.toThrow("unreadable result");
    expect(await settings()).toBe(THEIRS);
  });

  it("names the files and the undo when it could not put them back", async () => {
    fault.undo = true;
    const failure: unknown = await applyTerminalIntegrationStage({
      repositoryRoot: root,
      prepared: await planTerminalIntegrationStage(root),
      now: NOW,
      verify: () => Promise.resolve("the integration is planted"),
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "terminal_integration_undo_failed" });
    const { message } = failure as Error;
    expect(message).toContain("the integration is planted");
    expect(message).toContain("no space to undo");
    expect(message).toContain(CLAUDE_SETTINGS);
    fault.undo = false;
    const undo = /lervo (?<command>state restore \S+ --root \S+)/u.exec(message)?.groups?.command;
    expect(await runCli(undo!.split(" "), { cwd: tmpdir(), ...silent })).toBe(0);
    expect(await settings()).toBe(THEIRS);
  });

  it("prints the step that did not finish under the installed hooks", async () => {
    fault.release = true;
    const start = await said(runCli, "init", "--onboard");
    expect(start).toContain("terminal hooks: installed");
    expect(start).toContain(`\n${NOT_RELEASED}`);
    expect(start).toContain("no space to release");
  });

  it("holds hooks that did not verify, so the next start does not write them again", async () => {
    fault.verify = true;
    expect(await onboardTerminalHooks(root, NOW)).toMatchObject({
      status: "not_installed",
      code: "verification_failed_restored",
    });
    expect(await settings()).toBe(THEIRS);
    expect(await readHeldEffects(root)).toMatchObject([
      { effect: "upgrade_terminal_integration", reasonCode: "verification_failed", attempts: 1 },
    ]);
    fault.verify = false;
    expect(await onboardTerminalHooks(root, NOW)).toMatchObject({
      status: "not_installed",
      code: "verification_failed",
    });
    expect(await settings()).toBe(THEIRS);
  });
});

describe("an upgrade whose hook step does not finish", () => {
  it("names the step in its notice", async () => {
    fault.release = true;
    const upgrade = withIsolatedUpgradeHost(runCli);
    const receipt = JSON.parse(await said(upgrade, "upgrade", "--apply", "--json")) as {
      notices: Array<{ stage: string; summary: string }>;
    };
    const notice = receipt.notices.find((item) => item.stage === "terminal_integration");
    expect(notice?.summary).toContain(NOT_RELEASED);
    expect(notice?.summary).toContain("no space to release");
  });
});

describe("the undo command", () => {
  it("quotes a root that a shell would split", () => {
    expect(effectBackupUndoCommand("lbk_quoted", "/tmp/two words")).toBe(
      "lervo state restore lbk_quoted --root '/tmp/two words'",
    );
  });
});
