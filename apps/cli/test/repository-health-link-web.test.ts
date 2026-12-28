import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readLinkWeb } from "../src/link-web-projection.js";
import { prefetchRepositoryHealth } from "../src/repository-health-prefetch.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-health-link-web-"));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

it("gives the link web its repository snapshot, so an unchanged repository is looked at once", async () => {
  execFileSync("git", ["-C", root, "init", "-q"]);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_healthlinkweb" }));
  await (await openProjectStorage(root)).close();
  await mkdir(join(root, "docs"), { recursive: true });
  await writeFile(join(root, "docs/guide.md"), "# Guide\n\n[gone](gone.md)\n");
  // A minute later, the files' stamps are old enough to say that nothing was written since.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  await prefetchRepositoryHealth(root);
  expect(await readLinkWeb(root)).not.toHaveProperty("snapshotDigest");
  await prefetchRepositoryHealth(root);
  const settled = await readLinkWeb(root);
  expect(settled).toMatchObject({ brokenCount: 1, snapshotDigest: expect.any(String) });
  await writeFile(join(root, "docs/guide.md"), "# Guide\n");
  await prefetchRepositoryHealth(root);
  expect(await readLinkWeb(root)).toMatchObject({ brokenCount: 0 });
});
