import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { KnowledgeStageLintError } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { lintFailureHolds, lintFailureWatch } from "../src/stage-lint-failure.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const RULE = "docs/instructions/generated/rule_b55c6d922f40eccc7a60f1c2.md";
const MANIFESTS = ".lervo/state/knowledge/current/structural/manifests";

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lint-stop-"));
  roots.push(root);
  await mkdir(resolve(root, MANIFESTS), { recursive: true });
  await writeFile(resolve(root, MANIFESTS, "a.json"), "{}");
  return root;
}

const stopped = () =>
  new KnowledgeStageLintError("Deterministic lint failed after canonical integration.", [
    { code: "publication_missing", severity: "error", path: RULE, message: "missing" },
  ]);

describe("a stage a lint finding stopped (pli_bf1f2e87)", () => {
  it("waits until the file or the knowledge list changes, then is tried once", async () => {
    const root = await repository();
    const { findings } = stopped();
    const dependency = { findings, watched: await lintFailureWatch(root, findings) };
    expect(await lintFailureHolds(root, dependency)).toBe(true);
    expect(await lintFailureHolds(root, dependency)).toBe(true);
    // A refresh writes the list again.
    await writeFile(resolve(root, MANIFESTS, "a.json"), '{"refreshed":true}');
    expect(await lintFailureHolds(root, dependency)).toBe(false);

    const again = { findings, watched: await lintFailureWatch(root, findings) };
    await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
    await writeFile(resolve(root, RULE), "# The rule is back");
    expect(await lintFailureHolds(root, again)).toBe(false);
  });

  it("is tried once when it names nothing it waits for, as one stopped before this release", async () => {
    const root = await repository();
    expect(await lintFailureHolds(root, { findings: [] })).toBe(false);
  });
});
