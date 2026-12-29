import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, expect, it } from "vitest";

import { runtimeBuildBytes } from "../src/runtime-build.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("names an installed build by the inventory of all its files, and a lone module by itself", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-runtime-build-"));
  roots.push(root);
  const module = join(root, "repository-runtime-part.js");
  const url = pathToFileURL(module).href;
  await writeFile(module, "part");
  expect(runtimeBuildBytes(url).toString()).toBe("part");
  // Another file of the build changed: this module's bytes are the same, and the build is not.
  await writeFile(join(root, "repository-runtime.json"), "inventory one");
  expect(runtimeBuildBytes(url).toString()).toBe("inventory one");
  await writeFile(join(root, "repository-runtime.json"), "inventory two");
  expect(runtimeBuildBytes(url).toString()).toBe("inventory two");
});
