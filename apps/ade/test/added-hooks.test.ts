import type { ApplicationResults } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { addFolder } from "../src/features/projects/model/add";
import { removeProject } from "../src/features/projects/model/changes";
import { useAddedHooks } from "../src/features/projects/model/added-hooks";
import { hooksUndoRefusal, undoAddedHooks } from "../src/features/start/model/hooks-undo";
import { type ApplicationCommands, RequestFailure } from "../src/ports";
import installed from "../../../packages/session-host-contract/test/fixtures/core-link/results/project-add-hooks-installed.json";
import refused from "../../../packages/session-host-contract/test/fixtures/core-link/results/project-add-hooks-not-installed.json";
import undone from "../../../packages/session-host-contract/test/fixtures/core-link/results/project-hooks-undo.json";

// What adding a project did with its provider hooks (pli_429ac7d8): the start screen keeps the
// core's answer, undoes it through the core, and keeps what an undo or its refusal left.

type Added = ApplicationResults["project.add"];
const INSTALLED = installed as Added;
const REFUSED = refused as Added;

/** Commands whose undo answers through `undo`, recording what it was asked. */
function core(undo: () => Promise<unknown> = () => Promise.resolve(undone)) {
  const run = vi.fn((command: string, _arguments?: Record<string, unknown>) =>
    command === "project.hooks.undo" ? undo() : Promise.reject(new Error(`unexpected ${command}`)),
  );
  return { run, commands: { run } as unknown as ApplicationCommands };
}

/** Adds a folder to a core that answers `answer`. */
async function add(answer: Added | Error): Promise<void> {
  const run = (command: string) => {
    if (command === "project.add")
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    return Promise.resolve({ workspaces: [], commands: [], repositories: [] });
  };
  const dependencies = {
    commands: { run },
    lists: { load: () => null, save: () => undefined },
    memory: { selected: () => null, select: () => undefined },
  } as unknown as Parameters<typeof addFolder>[0];
  await addFolder(dependencies, "/work/web");
}

const state = () => useAddedHooks.getState();
const undoCode = async (failure: unknown) =>
  (await undoAddedHooks(core(() => Promise.reject(failure)).commands)).failure;

beforeEach(() => state().dismiss());

describe("the hooks of an added project (pli_429ac7d8)", () => {
  it("keeps what the core changed, and why it changed nothing", async () => {
    await add(INSTALLED);
    expect(state().added).toEqual({
      projectId: INSTALLED.projectId,
      name: INSTALLED.displayName,
      root: INSTALLED.root,
      hooks: INSTALLED.terminalHooks,
    });
    await add(REFUSED);
    expect(state().added?.hooks).toEqual(REFUSED.terminalHooks);
  });

  it("says nothing for hooks already there or a core that does not tell", async () => {
    const { terminalHooks: _, ...silent } = INSTALLED;
    for (const answer of [{ ...INSTALLED, terminalHooks: { status: "current" } }, silent]) {
      await add(INSTALLED);
      await add(answer as Added);
      expect(state().added).toBeNull();
    }
  });

  it("keeps the last notice when an add fails", async () => {
    await add(INSTALLED);
    await add(new RequestFailure("application_failed"));
    expect(state().added?.projectId).toBe(INSTALLED.projectId);
  });

  it("goes with its own project once the core removed it, and stays otherwise", async () => {
    const remove = (projectId: string, unregister: () => Promise<unknown>) =>
      removeProject(
        {
          commands: {
            run: (command: string) =>
              command === "project.unregister"
                ? unregister()
                : Promise.resolve({ workspaces: [], commands: [], repositories: [] }),
          },
          lists: { load: () => null, save: () => undefined },
        } as unknown as Parameters<typeof removeProject>[0],
        projectId,
      );
    await add(INSTALLED);
    await remove("prj_other", () => Promise.resolve({}));
    await remove(INSTALLED.projectId, () => Promise.reject(new RequestFailure("busy")));
    expect(state().added?.projectId).toBe(INSTALLED.projectId);
    await remove(INSTALLED.projectId, () => Promise.resolve({}));
    expect(state().added).toBeNull();
  });

  it("undoes the hooks by their backup, once, and keeps how to allow them again", async () => {
    await add(INSTALLED);
    const { run, commands } = core();
    const [ended, second] = await Promise.all([undoAddedHooks(commands), undoAddedHooks(commands)]);
    const hooks = INSTALLED.terminalHooks;
    expect(run.mock.calls).toEqual([
      [
        "project.hooks.undo",
        {
          projectId: INSTALLED.projectId,
          backupId: hooks?.status === "installed" ? hooks.backupId : "not installed",
        },
      ],
    ]);
    expect(ended).toEqual({ undoing: false, ownerRelease: undone.ownerRelease, failure: null });
    expect(second.undoing).toBe(true);
  });

  it("asks nothing when no hooks were added", async () => {
    await add(REFUSED);
    const { run, commands } = core();
    await undoAddedHooks(commands);
    expect(run).not.toHaveBeenCalled();
  });

  it("names the core's own code for a refused undo, or the link's", async () => {
    await add(INSTALLED);
    expect(
      await undoCode(new RequestFailure("application_failed", { coreCode: "restore_conflict" })),
    ).toBe("restore_conflict");
    expect(await undoCode(new RequestFailure("application_timeout"))).toBe("application_timeout");
  });

  it("offers another try only for a refusal that can pass", () => {
    expect(hooksUndoRefusal("application_timeout")).toBe("retryable");
    expect(hooksUndoRefusal("restore_conflict")).toBe("conflict");
    expect(hooksUndoRefusal("backup_already_restored")).toBe("finished");
    for (const code of ["backup_missing", "backup_damaged", "backup_effect_mismatch"])
      expect(hooksUndoRefusal(code)).toBe("impossible");
  });

  it("keeps an undo to its own project once another was added", async () => {
    await add(INSTALLED);
    let settle: (value: unknown) => void = () => undefined;
    const undoing = undoAddedHooks(core(() => new Promise((done) => (settle = done))).commands);
    await add(INSTALLED);
    let settleNext: (value: unknown) => void = () => undefined;
    const next = core(() => new Promise((done) => (settleNext = done)));
    const nextUndoing = undoAddedHooks(next.commands);
    settle(undone);
    await undoing;
    // The second project's undo still runs, so pressing again asks nothing more.
    expect((await undoAddedHooks(next.commands)).undoing).toBe(true);
    expect(next.run).toHaveBeenCalledTimes(1);
    settleNext(undone);
    await nextUndoing;
  });
});
