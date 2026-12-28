import type * as FileSystem from "node:fs/promises";
import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyInitPlan, createInitPlan } from "../src/index.js";

/** Each runs once: around the rename that publishes `.lervo`, or before a write to a path. */
const step = vi.hoisted(() => ({
  beforePublish: null as (() => Promise<unknown>) | null,
  afterPublish: null as (() => Promise<unknown>) | null,
  beforeWrite: null as { path: string; run: () => Promise<unknown> } | null,
  keptPath: null as string | null,
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof FileSystem>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      const { beforePublish, afterPublish } = step;
      Object.assign(step, { beforePublish: null, afterPublish: null });
      await beforePublish?.();
      await actual.rename(...args);
      await afterPublish?.();
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      const { beforeWrite } = step;
      if (beforeWrite !== null && args[0] === beforeWrite.path) {
        step.beforeWrite = null;
        await beforeWrite.run();
      }
      return actual.writeFile(...args);
    },
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (args[0] === step.keptPath) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return actual.unlink(...args);
    },
  };
});

let root: string;
const plan = (projectId: string) => createInitPlan({ root, projectId });
const start = async (projectId: string) => applyInitPlan(await plan(projectId));
const read = (path: string) => readFile(join(root, path), "utf8");
const isThere = (path: string) =>
  access(join(root, path)).then(
    () => true,
    () => false,
  );

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-init-overlap-"));
});
afterEach(async () => {
  Object.assign(step, {
    beforePublish: null,
    afterPublish: null,
    beforeWrite: null,
    keptPath: null,
  });
  await rm(root, { recursive: true, force: true });
});

describe("two starts of one project that overlap", () => {
  it.each([
    ["with no .gitignore before them", null],
    ["beside the user's .gitignore", "dist/\n"],
  ])("leave the one that published first whole, %s", async (_, gitignore) => {
    if (gitignore !== null) await writeFile(join(root, ".gitignore"), gitignore);
    const second = await plan("prj_second00");
    step.beforePublish = async () => {
      await start("prj_first000");
      await writeFile(join(root, ".lervo/since.txt"), "since");
    };

    await expect(applyInitPlan(second)).rejects.toMatchObject({
      code: "plan_stale",
      message: expect.stringContaining(".lervo was created after the plan was generated"),
    });

    expect(await read(".lervo/project.yaml")).toContain("prj_first000");
    expect(await read(".lervo/since.txt")).toBe("since");
    expect(await isThere(".gitignore")).toBe(true);
    if (gitignore !== null) expect(await read(".gitignore")).toBe(gitignore);
    expect((await readdir(root)).filter((name) => name.startsWith(".lervo.init-"))).toEqual([]);
  });

  it("both finish when the second writes the .gitignore the first was about to write", async () => {
    const first = await plan("prj_first000");
    step.afterPublish = () => start("prj_second00");

    const result = await applyInitPlan(first);

    expect(result.unchanged).toEqual([".gitignore"]);
    expect(result.created).not.toContain(".gitignore");
    expect(await read(".lervo/project.yaml")).toContain("prj_first000");
    expect(await isThere(".gitignore")).toBe(true);
  });
});

describe("a start that fails after it wrote", () => {
  it("takes back its own files and keeps what others put there", async () => {
    const own = await plan("prj_own00000");
    step.afterPublish = async () => {
      await writeFile(join(root, ".lervo/theirs.txt"), "theirs");
      await writeFile(join(root, ".lervo/project.yaml"), "changed since");
      step.beforeWrite = {
        path: join(root, ".gitignore"),
        run: () => Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" })),
      };
    };

    await expect(applyInitPlan(own)).rejects.toMatchObject({ code: "ENOSPC" });

    expect((await readdir(join(root, ".lervo"))).sort()).toEqual(["project.yaml", "theirs.txt"]);
    expect(await read(".lervo/project.yaml")).toBe("changed since");
    expect(await isThere(".gitignore")).toBe(false);
  });

  it("names the file it could not take back, beside the failure that ended it", async () => {
    const own = await plan("prj_own00000");
    step.afterPublish = async () => {
      step.keptPath = join(root, ".lervo/project.yaml");
      step.beforeWrite = {
        path: join(root, ".gitignore"),
        run: () => Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" })),
      };
    };

    await expect(applyInitPlan(own)).rejects.toMatchObject({
      code: "ENOSPC",
      message: expect.stringMatching(
        /no space.*could not take back \.lervo\/project\.yaml \(EACCES\)\./,
      ),
    });

    expect(await readdir(join(root, ".lervo"))).toEqual(["project.yaml"]);
  });

  it("names the path that came since the plan, in a project that already has .lervo", async () => {
    await start("prj_own00000");
    const project = await read(".lervo/project.yaml");
    for (const path of [".lervo/.gitignore", ".lervo/project.yaml"]) await rm(join(root, path));
    const again = await plan("prj_again000");
    const created = again.operations.filter(({ action }) => action === "create");
    expect(created).toHaveLength(2);
    const [first, last] = created.map(({ path }) => path) as [string, string];
    step.beforeWrite = { path: join(root, last), run: () => writeFile(join(root, last), project) };

    await expect(applyInitPlan(again)).rejects.toMatchObject({
      code: "plan_stale",
      message: expect.stringContaining(`${last} was created after`),
    });

    expect(await read(last)).toBe(project);
    expect(await isThere(first)).toBe(false);
  });
});
