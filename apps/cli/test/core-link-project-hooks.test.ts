import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan, resolveProjectPaths } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import { runCoreLinkProjectCommand } from "../src/core-link-project-commands.js";
import { takeEffectBackup } from "../src/effect-backup.js";
import { onboardTerminalHooks } from "../src/terminal-hooks-onboarding.js";

const CLAUDE_SETTINGS = ".claude/settings.json";
const CODEX_HOOKS = ".codex/hooks.json";
const THEIRS = `${JSON.stringify({ model: "theirs" }, null, 2)}\n`;
const roots: string[] = [];

async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), prefix));
  roots.push(root);
  return root;
}

beforeEach(async () => {
  // The registry lives here, never in the host's own state.
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", await temporary("lervo-core-link-hooks-state-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A folder that already has Lervo, with the owner's own Claude settings in it. */
async function folderWith(settings: string): Promise<string> {
  const root = await temporary("lervo-core-link-hooks-");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_core_link_hooks" }));
  await mkdir(dirname(join(root, CLAUDE_SETTINGS)), { recursive: true });
  await writeFile(join(root, CLAUDE_SETTINGS), settings);
  return root;
}

interface Added {
  projectId: string;
  root: string;
  terminalHooks: Record<string, unknown> & { backupId: string };
}

const add = async (path: string) =>
  (await runCoreLinkProjectCommand("project.add", { source: "folder", path })) as Added;

const refusal = (projectId: string, backupId: string) =>
  runCoreLinkProjectCommand("project.hooks.undo", { projectId, backupId }).then(
    () => "answered",
    (error: unknown) => (error instanceof CommandFailure ? error.code : "other"),
  );

describe("the provider hooks of a project added over the core link", () => {
  it("names the changed files, and the undo puts them back and keeps them out", async () => {
    const added = await add(await folderWith(THEIRS));
    expect(added.terminalHooks).toMatchObject({
      status: "installed",
      changedPaths: expect.arrayContaining([CLAUDE_SETTINGS, CODEX_HOOKS]),
      committedPaths: [],
      undo: expect.stringContaining(added.terminalHooks.backupId),
      unfinished: [],
    });
    expect(await readFile(join(added.root, CLAUDE_SETTINGS), "utf8")).not.toBe(THEIRS);

    const { projectId } = added;
    const { backupId } = added.terminalHooks;
    expect(await runCoreLinkProjectCommand("project.hooks.undo", { projectId, backupId })).toEqual({
      projectId,
      restoredPaths: expect.any(Number),
      ownerRelease: `lervo repository release --root ${added.root}`,
    });
    expect(await readFile(join(added.root, CLAUDE_SETTINGS), "utf8")).toBe(THEIRS);
    await expect(readFile(join(added.root, CODEX_HOOKS))).rejects.toMatchObject({ code: "ENOENT" });
    // Lervo does not add again what the owner took out.
    expect(await onboardTerminalHooks(added.root, new Date())).toMatchObject({
      status: "not_installed",
      code: "owner_restored",
    });
  }, 120_000);

  it("finishes an undo that was cut off, and never leaves the hooks out without the hold", async () => {
    const added = await add(await folderWith(THEIRS));
    const { projectId, root } = added;
    const { backupId } = added.terminalHooks;
    const settings = join(root, CLAUDE_SETTINGS);
    const merged = await readFile(settings, "utf8");
    const { data } = resolveProjectPaths(root);

    // The hold cannot be written: nothing is undone, so trying again is the whole undo.
    const hold = join(data, "held-effects.json.next");
    await mkdir(hold, { recursive: true });
    expect(await refusal(projectId, backupId)).not.toBe("answered");
    expect(await readFile(settings, "utf8")).toBe(merged);
    await rm(hold, { recursive: true });

    // Cut off between two files: one is back, the other still holds what Lervo wrote.
    await writeFile(settings, THEIRS);
    expect(await refusal(projectId, backupId)).toBe("answered");
    expect(await readFile(settings, "utf8")).toBe(THEIRS);
    await expect(readFile(join(root, CODEX_HOOKS))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await onboardTerminalHooks(root, new Date())).toMatchObject({ code: "owner_restored" });

    // A finished undo is not a changed file, and has its own code.
    expect(await refusal(projectId, backupId)).toBe("backup_already_restored");
  }, 120_000);

  it("gives the code and the file that kept the hooks out", async () => {
    const added = await add(await folderWith("{ not json"));
    expect(added.terminalHooks).toMatchObject({
      status: "not_installed",
      code: "provider_configuration_blocked",
      blockers: [{ code: expect.any(String), path: CLAUDE_SETTINGS }],
      upgrade: `lervo upgrade --root ${added.root}`,
      retry: `lervo upgrade --root ${added.root} --apply`,
    });
    expect(await readFile(join(added.root, CLAUDE_SETTINGS), "utf8")).toBe("{ not json");
  }, 120_000);

  it("refuses a backup of another effect, one that is not there, and files changed since", async () => {
    const added = await add(await folderWith(THEIRS));
    const other = await takeEffectBackup({
      repositoryRoot: added.root,
      effect: "state_reset",
      reason: "a reset",
    });
    expect(await refusal(added.projectId, other.backupId)).toBe("backup_effect_mismatch");
    expect(await refusal(added.projectId, "lbk_000000000000000000000000")).toBe("backup_missing");
    const edited = `${JSON.stringify({ model: "changed later" })}\n`;
    await writeFile(join(added.root, CLAUDE_SETTINGS), edited);
    expect(await refusal(added.projectId, added.terminalHooks.backupId)).toBe("restore_conflict");
    expect(await readFile(join(added.root, CLAUDE_SETTINGS), "utf8")).toBe(edited);
  }, 120_000);
});
