import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { agentListingSourcePaths, registerAgent, workforceSourcePaths } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("the sources an agent listing reads", () => {
  it("names the registry a hire writes and the role sources, and no assignments", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-sources-"));
    roots.push(root);
    await applyInitPlan(
      await createInitPlan({
        root,
        projectId: "prj_agent_sources",
        now: new Date("2026-11-30T00:00:00.000Z"),
      }),
    );
    // Reading the paths creates nothing: a project with no coordination home yet has none to
    // name, as its listing has none to read.
    await expect(agentListingSourcePaths(root)).rejects.toMatchObject({
      code: "coordination_home_invalid",
    });
    await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const sources = await agentListingSourcePaths(root);
    expect(sources.files.map((path) => basename(path))).toEqual(["agents.json"]);
    await access(sources.files[0]!);
    expect(sources.trees).toEqual([resolve(root, ".lervo/roles")]);
    // The same registry the workforce watch names; assignments, whose leases renew, are left out.
    const workforce = await workforceSourcePaths(root);
    expect(workforce.files).toContain(sources.files[0]);
    expect(sources.trees.some((tree) => basename(tree) === "assignments")).toBe(false);
  });
});
