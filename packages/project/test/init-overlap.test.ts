import type * as FileSystem from "node:fs/promises";
import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyInitPlan, createInitPlan } from "../src/index.js";

/** Each runs once: around the rename that publishes `.lervo`, or before a path is written or removed. */
const step = vi.hoisted(() => ({
  beforePublish: null as (() => Promise<unknown>) | null,
  afterPublish: null as (() => Promise<unknown>) | null,
  beforeWrite: null as { path: string; run: () => Promise<unknown> } | null,
  beforeUnlink: null as { path: string; run: () => Promise<unknown> } | null,
  keptStaging: false,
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
      const { beforeUnlink } = step;
      if (beforeUnlink !== null && args[0] === beforeUnlink.path) {
        step.beforeUnlink = null;
        await beforeUnlink.run();
      }
      return actual.unlink(...args);
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (step.keptStaging && String(args[0]).includes(".lervo.init-"))
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return actual.rm(...args);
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
    beforeUnlink: null,
    keptStaging: false,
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

const diskFull = () => Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" }));
const denied = () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" }));

describe("a start that fails after it published .lervo", () => {
  it("leaves the project of a start that finished on it", async () => {
    const first = await plan("prj_first000");
    let second: Awaited<ReturnType<typeof start>> | null = null;
    step.afterPublish = async () => {
      step.beforeWrite = {
        path: join(root, ".gitignore"),
        run: async () => {
          second = await start("prj_second00");
          return diskFull();
        },
      };
    };

    await expect(applyInitPlan(first)).rejects.toMatchObject({
      code: "ENOSPC",
      message: expect.stringMatching(/no space \.lervo is set up, .*Run lervo init again\./),
    });

    expect(second).toMatchObject({ projectManifest: { projectId: "prj_first000" } });
    expect((await plan("prj_third000")).operations.map(({ action }) => action)).not.toContain(
      "create",
    );
  });

  it("lets the next start write a .gitignore that was cut off", async () => {
    const first = await plan("prj_first000");
    const path = join(root, ".gitignore");
    step.beforeWrite = {
      path,
      run: async () => {
        await writeFile(path, "");
        return diskFull();
      },
    };

    await expect(applyInitPlan(first)).rejects.toMatchObject({ code: "ENOSPC" });

    expect(await isThere(".gitignore")).toBe(false);
    expect((await start("prj_second00")).created).toEqual([".gitignore"]);
    expect(await read(".lervo/project.yaml")).toContain("prj_first000");
  });

  it("names a cut-off .gitignore that it could not remove, beside its own reason", async () => {
    const first = await plan("prj_first000");
    const path = join(root, ".gitignore");
    step.beforeWrite = {
      path,
      run: async () => {
        await writeFile(path, "");
        step.beforeUnlink = { path, run: denied };
        return diskFull();
      },
    };

    await expect(applyInitPlan(first)).rejects.toMatchObject({
      code: "ENOSPC",
      message: expect.stringMatching(/no space .*could not take back \.gitignore \(EACCES\)\./),
    });

    expect(await read(".gitignore")).toBe("");
  });

  it("keeps a .gitignore that a person wrote while its own write failed", async () => {
    const first = await plan("prj_first000");
    const path = join(root, ".gitignore");
    step.beforeWrite = {
      path,
      run: async () => {
        await writeFile(path, "dist/\n");
        return diskFull();
      },
    };

    await expect(applyInitPlan(first)).rejects.toMatchObject({ code: "ENOSPC" });

    expect(await read(".gitignore")).toBe("dist/\n");
  });
});

describe("a start that fails before it published .lervo", () => {
  it("says why it lost, and names the temporary tree it could not remove", async () => {
    const second = await plan("prj_second00");
    step.beforePublish = () => start("prj_first000");
    step.keptStaging = true;

    await expect(applyInitPlan(second)).rejects.toMatchObject({
      code: "plan_stale",
      message: expect.stringMatching(
        /\.lervo was created after the plan .*could not take back \.lervo\.init-[\w-]+ \(EBUSY\)\./,
      ),
    });

    step.keptStaging = false;
    expect(await read(".lervo/project.yaml")).toContain("prj_first000");
  });
});

describe("a start that fails in a project that already has .lervo", () => {
  /** A plan that creates two files again, and stops at the second one. */
  const stoppedAtSecond = async (before: (first: string) => Promise<unknown>) => {
    await start("prj_own00000");
    for (const path of [".lervo/.gitignore", ".lervo/project.yaml"]) await rm(join(root, path));
    const again = await plan("prj_again000");
    const [first, last] = again.operations
      .filter(({ action }) => action === "create")
      .map(({ path }) => path) as [string, string];
    step.beforeWrite = {
      path: join(root, last),
      run: async () => {
        await before(first);
        return diskFull();
      },
    };
    return { again, first, last };
  };

  it("takes back its own file", async () => {
    const { again, first, last } = await stoppedAtSecond(async () => undefined);

    await expect(applyInitPlan(again)).rejects.toMatchObject({ code: "ENOSPC" });

    expect([await isThere(first), await isThere(last)]).toEqual([false, false]);
  });

  it("keeps its file when others changed it since", async () => {
    const { again, first } = await stoppedAtSecond((path) =>
      writeFile(join(root, path), "changed since"),
    );

    await expect(applyInitPlan(again)).rejects.toMatchObject({ code: "ENOSPC" });

    expect(await read(first)).toBe("changed since");
  });

  it("names the file it could not take back, beside the failure that ended it", async () => {
    const { again, first } = await stoppedAtSecond(async (path) => {
      step.beforeUnlink = { path: join(root, path), run: denied };
    });

    await expect(applyInitPlan(again)).rejects.toMatchObject({
      code: "ENOSPC",
      message: expect.stringContaining(`could not take back ${first} (EACCES).`),
    });

    expect(await isThere(first)).toBe(true);
  });

  it("does not name a file that somebody removed first", async () => {
    const { again, first } = await stoppedAtSecond(async (path) => {
      const file = join(root, path);
      step.beforeUnlink = { path: file, run: () => rm(file) };
    });

    await expect(applyInitPlan(again)).rejects.toMatchObject({
      code: "ENOSPC",
      message: "no space",
    });

    expect(await isThere(first)).toBe(false);
  });

  it("names the path that came since the plan", async () => {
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
