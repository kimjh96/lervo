import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { roleCatalog } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("the roles a repository offers", () => {
  it("holds the built-in roles, and a role file that does not resolve hides none of them", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-role-catalog-"));
    roots.push(root);
    const before = await roleCatalog(root);
    expect(before.names.get("developer")).toBe(
      before.roles.find((role) => role.roleId === "developer")?.name,
    );
    // A template role can be hired before the project has it.
    expect(before.names.has("product-owner")).toBe(true);
    await mkdir(resolve(root, ".lervo/roles"), { recursive: true });
    await writeFile(resolve(root, ".lervo/roles/broken.json"), "{");
    const { failures, ...listed } = await roleCatalog(root);
    expect(listed).toEqual({ roles: before.roles, names: before.names });
    // The role that does not resolve is told from one the project does not have.
    expect([...before.failures.keys()]).toEqual([]);
    expect([...failures.keys()]).toEqual(["broken"]);
  });
});
