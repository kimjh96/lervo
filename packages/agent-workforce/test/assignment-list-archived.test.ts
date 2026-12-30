import type * as FileSystem from "node:fs/promises";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAssignment, listAssignments, readAssignment } from "../src/index.js";
import { listRawAssignmentStates } from "../src/assignment-state.js";

/** What happens right after a listing named the files, or right after one file was looked at. */
const between = vi.hoisted(() => ({
  listing: null as (() => Promise<void>) | null,
  look: null as ((path: string) => Promise<void>) | null,
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof FileSystem>();
  return {
    ...actual,
    readdir: async (...input: Parameters<typeof actual.readdir>) => {
      const names = await actual.readdir(...input);
      if (String(input[0]).endsWith("assignments")) await between.listing?.();
      return names;
    },
    lstat: async (...input: Parameters<typeof actual.lstat>) => {
      const found = await actual.lstat(...input);
      await between.look?.(String(input[0]));
      return found;
    },
  };
});

let root: string;
let gone: { assignmentId: string; path: string };
let kept: string;

beforeEach(async () => {
  between.listing = null;
  between.look = null;
  root = await mkdtemp(resolve(tmpdir(), "lervo-assignment-archived-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_assignment_archived_01" }));
  const assignmentIds: string[] = [];
  for (const path of ["src/one.ts", "src/two.ts"])
    assignmentIds.push(
      (
        await createAssignment({
          repositoryRoot: root,
          taskType: "implementation",
          roleId: "developer",
          acceptanceCriteria: ["Pass the declared verification."],
          verificationSuiteIds: ["project.quick"],
          expectedPaths: [path],
        })
      ).assignmentId,
    );
  const { workforce } = await resolveRepositoryCoordinationHome(root);
  kept = assignmentIds[0]!;
  gone = {
    assignmentId: assignmentIds[1]!,
    path: resolve(workforce, "assignments", `${assignmentIds[1]!}.json`),
  };
});
afterEach(async () => {
  between.listing = null;
  between.look = null;
  await rm(root, { recursive: true, force: true });
});

const ways = {
  "after the listing": () => {
    between.listing = () => rm(gone.path, { force: true });
  },
  "between its look and its read": () => {
    between.look = async (path) => {
      if (path === gone.path) await rm(gone.path, { force: true });
    };
  },
};

it.each(Object.entries(ways))("leaves out an assignment archived %s", async (_, archive) => {
  expect(await listAssignments(root)).toHaveLength(2);
  archive();
  expect((await listAssignments(root)).map((entry) => entry.assignmentId)).toEqual([kept]);
});

it.each(Object.entries(ways))("leaves it out of the stored states too, %s", async (_, archive) => {
  archive();
  expect((await listRawAssignmentStates(root)).map((entry) => entry.value.assignmentId)).toEqual([
    kept,
  ]);
});

it("still refuses a listing with a damaged or unsafe assignment, and one asked for that is gone", async () => {
  await writeFile(gone.path, "{", { mode: 0o600 });
  await expect(listAssignments(root)).rejects.toThrow();
  await expect(listRawAssignmentStates(root)).rejects.toThrow();
  await rm(gone.path);
  await mkdir(gone.path, { mode: 0o700 });
  for (const list of [listAssignments, listRawAssignmentStates])
    await expect(list(root)).rejects.toMatchObject({ code: "workforce_state_invalid" });
  await rm(gone.path, { recursive: true });
  await expect(readAssignment(root, gone.assignmentId)).rejects.toMatchObject({
    code: "assignment_not_found",
  });
});
