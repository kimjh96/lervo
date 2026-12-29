import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { applyInitPlan, createInitPlan, readEffectNotices } from "@lervo/project";
import { applyTerminalIntegrationPlan } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { effectBackupUndoCommand } from "../src/effect-backup.js";
import { backupsRoot } from "../src/effect-backup-manifest.js";
import { holdEffect, readHeldEffects } from "../src/held-effect-debt.js";
import { recoverMaterialization } from "../src/knowledge-materialization-recovery.js";
import { runCli } from "../src/main.js";
import { onboardTerminalHooks } from "../src/terminal-hooks-onboarding.js";
import {
  applyTerminalIntegrationStage,
  planTerminalIntegrationStage,
} from "../src/terminal-integration-stage.js";
import { withIsolatedUpgradeHost } from "./upgrade-host-isolation.js";

const fault = vi.hoisted(() => ({
  seal: false,
  release: false,
  undo: false,
  verify: false,
  /** Runs once, after the backup is taken and before the write begins. */
  beforeWrite: null as (() => Promise<void>) | null,
  /** Runs once, after the write and before its check reads the files. */
  beforeCheck: null as (() => Promise<void>) | null,
  afterCheck: null as (() => Promise<void>) | null,
  /** Runs once, after an interrupted write was found and before its recovery begins. */
  beforeRecovery: null as (() => Promise<unknown>) | null,
}));
const planted = vi.hoisted(
  () => (message: string) => Object.assign(new Error(message), { code: "ENOSPC" }),
);
vi.mock("../src/effect-backup.js", async (original) => {
  const actual = await original<typeof import("../src/effect-backup.js")>();
  return {
    ...actual,
    takeEffectBackup: async (...args: Parameters<typeof actual.takeEffectBackup>) => {
      const backup = await actual.takeEffectBackup(...args);
      const between = fault.beforeWrite;
      fault.beforeWrite = null;
      await between?.();
      return backup;
    },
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
      const between = fault.beforeCheck;
      fault.beforeCheck = null;
      await between?.();
      const inspection = await actual.inspectTerminalIntegration(...args);
      const then = fault.afterCheck;
      fault.afterCheck = null;
      await then?.();
      return fault.verify ? { ...inspection, status: "drifted" as const } : inspection;
    },
    recoverKnowledgeMaterialization: async (
      ...args: Parameters<typeof actual.recoverKnowledgeMaterialization>
    ) => {
      const between = fault.beforeRecovery;
      fault.beforeRecovery = null;
      await between?.();
      return actual.recoverKnowledgeMaterialization(...args);
    },
  };
});

const CLAUDE_SETTINGS = ".claude/settings.json";
const CODEX_HOOKS = ".codex/hooks.json";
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
  Object.assign(fault, {
    seal: false,
    release: false,
    undo: false,
    verify: false,
    beforeWrite: null,
    beforeCheck: null,
    afterCheck: null,
    beforeRecovery: null,
  });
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

const RECOVER = "lervo knowledge materialize --recover";
const TRANSACTION = ".lervo/state/knowledge/materialization-transaction";

describe("two starts at once", () => {
  it("leave the hooks of the one that wrote them, and no hold", async () => {
    const first: Array<Awaited<ReturnType<typeof onboardTerminalHooks>>> = [];
    fault.beforeWrite = async () => {
      first.push(await onboardTerminalHooks(root, NOW));
    };
    const second = await onboardTerminalHooks(root, NOW);
    expect(first).toMatchObject([{ status: "installed" }]);
    expect(second).toMatchObject({ status: "not_installed", code: "knowledge_plan_stale" });
    expect(await settings()).toContain("UserPromptSubmit");
    expect(await readHeldEffects(root)).toEqual([]);
    // Only the first start's backup covers a write, so only it stays.
    const backups = await readdir(backupsRoot(root));
    expect(first).toMatchObject(backups.map((backupId) => ({ backupId })));
    expect(backups).toHaveLength(1);
    expect(await onboardTerminalHooks(root, NOW)).toEqual({ status: "current" });
  });

  it.each(["init", "upgrade"])(
    "hold nothing when the files changed during the check, so the next %s installs",
    async (next) => {
      fault.beforeCheck = () => writeFile(join(root, CLAUDE_SETTINGS), THEIRS);
      const cut = await onboardTerminalHooks(root, NOW);
      expect(cut).toMatchObject({
        status: "not_installed",
        code: "changed_during_verification",
        retry: `lervo upgrade --root ${root} --apply`,
      });
      expect((cut as { detail: string }).detail).toContain("changed while Lervo checked them");
      expect(await settings()).toBe(THEIRS);
      // The hook file nobody else changed is put back too.
      await expect(access(join(root, CODEX_HOOKS))).rejects.toThrow("ENOENT");
      expect(await readHeldEffects(root)).toEqual([]);
      if (next === "init") await said(runCli, "init", "--onboard");
      else await said(withIsolatedUpgradeHost(runCli), "upgrade", "--apply");
      expect(await settings()).toContain("UserPromptSubmit");
    },
  );

  it("tell a hook file that cannot be read after the check, undo the rest, and hold nothing", async () => {
    fault.verify = true;
    fault.afterCheck = async () => {
      // A link to itself fails to read with another error than a missing file.
      await rm(join(root, CLAUDE_SETTINGS));
      await symlink("settings.json", join(root, CLAUDE_SETTINGS));
    };
    const result = await onboardTerminalHooks(root, NOW);
    expect(result).toMatchObject({ status: "not_installed", code: "ELOOP" });
    await expect(access(join(root, CODEX_HOOKS))).rejects.toThrow("ENOENT");
    expect(await readHeldEffects(root)).toEqual([]);
  });

  it.each([
    ["the check", "beforeCheck"],
    ["the write", "beforeWrite"],
  ] as const)(
    "keep a save made before %s and name the backup of the earlier file",
    async (_step, moment) => {
      const theirSave = `${JSON.stringify({ model: "saved meanwhile" })}\n`;
      fault[moment] = () => writeFile(join(root, CLAUDE_SETTINGS), theirSave);
      const { detail } = (await onboardTerminalHooks(root, NOW)) as { detail: string };
      expect(await settings()).toBe(theirSave);
      const [backupId, ...others] = await readdir(backupsRoot(root));
      expect(others).toEqual([]);
      const undo = effectBackupUndoCommand(backupId!, root);
      expect(detail).toContain(undo);
      await rm(join(root, CLAUDE_SETTINGS));
      expect(await runCli(undo.split(" ").slice(1), { cwd: root, ...silent })).toBe(0);
      expect(await settings()).toBe(THEIRS);
    },
  );

  it("an earlier version held are tried again once by this one", async () => {
    const { plan } = await planTerminalIntegrationStage(root);
    const operations: ReadonlyArray<{ path: string; ownership?: string; desiredHash?: string }> =
      plan.operations;
    const hooks = operations
      .filter((operation) => operation.ownership === "user")
      .map((operation) => `${operation.path}\0${operation.desiredHash}`)
      .sort();
    // The subject 0.106.7 wrote, without its version.
    await holdEffect({
      repositoryRoot: root,
      effect: "upgrade_terminal_integration",
      subject: `hooks:${createHash("sha256").update(hooks.join("\n")).digest("hex")}`,
      reasonCode: "verification_failed",
    });
    expect(await onboardTerminalHooks(root, NOW)).toMatchObject({ status: "installed" });
    expect(await readHeldEffects(root)).toEqual([]);
  });
});

describe("a start after one that stopped while it wrote", () => {
  /** Leaves the files and the journal as a process that ended at this point does. */
  async function stopAt(checkpoint: string): Promise<void> {
    await expect(
      applyTerminalIntegrationPlan({
        ...(await planTerminalIntegrationStage(root)),
        now: NOW,
        recordApplied: () => undefined,
        failureInjector: (reached) => (reached.startsWith(checkpoint) ? "interrupt" : undefined),
      }),
    ).rejects.toMatchObject({ code: "knowledge_recovery_required" });
  }
  const marker = () => access(join(root, TRANSACTION));

  it.each(["staged", "published:0", "original_moved", "published:1"] as const)(
    "settles that write and installs the hooks (%s)",
    async (checkpoint) => {
      await stopAt(checkpoint);
      const result = await onboardTerminalHooks(root, NOW);
      expect(result).toMatchObject({ status: "installed", unfinished: [] });
      await expect(marker()).rejects.toMatchObject({ code: "ENOENT" });
      expect(await settings()).toContain("UserPromptSubmit");
      // The undo gives back what the user had before the write that stopped.
      const undo = (result as { undo: string }).undo.split(" ").slice(1);
      expect(await runCli(undo, { cwd: root, ...silent })).toBe(0);
      expect(await settings()).toBe(THEIRS);
      expect(await readEffectNotices(root)).toContainEqual(
        expect.objectContaining({ effect: "knowledge_materialization_recovery" }),
      );
    },
  );

  it("leaves it while the owner holds the repository, and names commands that work", async () => {
    await stopAt("published:0");
    expect(await runCli(["repository", "hold", "--root", root], { cwd: root, ...silent })).toBe(0);
    const held = await onboardTerminalHooks(root, NOW);
    await expect(marker()).resolves.toBeUndefined();
    const retry = (held as { retry: string }).retry;
    expect(retry.split(" && ")).toEqual([
      `lervo repository release --root ${root}`,
      `${RECOVER} --root ${root}`,
      `lervo upgrade --root ${root} --apply`,
    ]);
    const upgrade = withIsolatedUpgradeHost(runCli);
    for (const command of retry.split(" && "))
      expect(await upgrade(command.split(" ").slice(1), { cwd: root, ...silent }), command).toBe(0);
    expect(await settings()).toContain("UserPromptSubmit");
  });

  it("installs the hooks when another start settled that write first", async () => {
    await stopAt("published:0");
    fault.beforeRecovery = () => recoverMaterialization(root);
    expect(await onboardTerminalHooks(root, NOW)).toMatchObject({ status: "installed" });
    await expect(marker()).rejects.toMatchObject({ code: "ENOENT" });
    expect(await settings()).toContain("UserPromptSubmit");
  });

  it("tells why the recovery failed while that write is still half done", async () => {
    await stopAt("published:0");
    fault.beforeRecovery = () => Promise.reject(planted("no space to recover"));
    const result = await onboardTerminalHooks(root, NOW);
    expect(result).toMatchObject({ status: "not_installed", code: "ENOSPC" });
    expect((result as { detail: string }).detail).toContain("no space to recover");
    await expect(marker()).resolves.toBeUndefined();
  });

  it("names the recovery first when it could not settle the write", async () => {
    await stopAt("published:0");
    await writeFile(join(root, TRANSACTION, "journal.json"), "{ cut");
    const result = await onboardTerminalHooks(root, NOW);
    expect(result).toMatchObject({
      status: "not_installed",
      retry: `${RECOVER} --root ${root} && lervo upgrade --root ${root} --apply`,
    });
    await expect(marker()).resolves.toBeUndefined();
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
