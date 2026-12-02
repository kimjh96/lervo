import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { createAnchorChecker, type PlanItem } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { createAnchorProbes } from "../src/anchor-probes.js";

const REPO = "kimjh96/lervo";
let roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots = [];
});

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-anchor-probes-"));
  roots.push(root);
  return root;
}

const noPlan = () => ({ items: new Map<string, PlanItem>() });

describe("the probes the anchor check reads live state through", () => {
  it("asks no forge for a pull request", async () => {
    const probes = createAnchorProbes({
      repositoryRoot: await repository(),
      readPlanLedger: noPlan,
      git: () => Promise.reject(new Error("git was run")),
    });
    await expect(probes.pullRequest(REPO, 865)).rejects.toMatchObject({
      reason: "forge_not_asked",
    });
    const check = createAnchorChecker({ probes });
    expect(await check([{ kind: "pull_request", repository: REPO, number: 865 }])).toMatchObject([
      { verdict: "unverified", reason: "forge_not_asked" },
    ]);
  });

  it("reads a tag from the checkout, peeling an annotated one, and never from a remote", async () => {
    const asked: string[][] = [];
    const tags: Record<string, string> = {
      "refs/tags/v0.75.2":
        "f9125879b86924b673be858d7635fa55f6377333 refs/tags/v0.75.2\n" +
        "CA705FF09AF8F1E528E7F15943BAC15E5EE10419 refs/tags/v0.75.2^{}\n",
      "refs/tags/v0.74.0": "7777777000000000000000000000000000000000 refs/tags/v0.74.0\n",
    };
    const probes = createAnchorProbes({
      repositoryRoot: await repository(),
      readPlanLedger: noPlan,
      git: async (args) => {
        asked.push(args);
        const listed = tags[args.at(-1) as string];
        if (listed === undefined) throw Object.assign(new Error("no match"), { code: 1 });
        return listed;
      },
    });
    expect(await probes.tag("v0.75.2")).toBe("ca705ff09af8f1e528e7f15943bac15e5ee10419");
    // A lightweight tag has no peeled line, and names its commit itself.
    expect(await probes.tag("v0.74.0")).toBe("7777777000000000000000000000000000000000");
    expect(await probes.tag("v9.9.9")).toBeNull();
    expect(new Set(asked.map(([command]) => command))).toEqual(new Set(["show-ref"]));
  });

  it("reads a tag made in a real checkout without a remote", async () => {
    const root = await repository();
    const probes = createAnchorProbes({ repositoryRoot: root, readPlanLedger: noPlan });
    const run = (...args: string[]) =>
      promisify(execFile)("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: root,
      });
    await run("init", "-q");
    expect(await probes.tag("v1.0.0")).toBeNull();
    await run("commit", "-q", "--allow-empty", "-m", "one");
    await run("tag", "-a", "v1.0.0", "-m", "one");
    const head = (await run("rev-parse", "HEAD")).stdout.trim();
    expect(await probes.tag("v1.0.0")).toBe(head);
    expect(await probes.tag("v9.9.9")).toBeNull();
  });

  it("hashes a file in the repository and refuses one outside it", async () => {
    const root = await repository();
    await writeFile(join(root, "a.md"), "hello\n");
    const probes = createAnchorProbes({ repositoryRoot: root, readPlanLedger: noPlan });
    expect(await probes.fileSha256("a.md")).toBe(
      "5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03",
    );
    expect(await probes.fileSha256("gone.md")).toBeNull();
    await expect(probes.fileSha256("../outside.md")).rejects.toThrow("outside the repository");
  });
});
