import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAXIMUM_INSTRUCTION_CATALOG_ENTRIES } from "@lervo/schemas";
import { prepareAppliedInstructionContext } from "../src/applied-instruction-context.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-applied-rules-"));
  roots.push(root);
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  return root;
}
function path(index: number) {
  return `docs/instructions/generated/rule_${index.toString(16).padStart(24, "0")}.md`;
}
function prepare(
  root: string,
  expectedPaths: string[] | null = ["src/file.ts"],
  maximumBytes = 16000,
) {
  return prepareAppliedInstructionContext({ repositoryRoot: root, expectedPaths, maximumBytes });
}

describe("applied owner rule preparation", () => {
  it("loads all rules beyond the old sixteen-rule cutoff and keeps exceptions", async () => {
    const root = await fixture();
    for (let i = 0; i < 17; i++)
      await writeFile(
        resolve(root, path(i)),
        `# Rule ${i}\nFull action ${i}.\n## Exceptions\nPreserve examples.`,
      );
    const result = await prepare(root);
    expect(result.report).toMatchObject({
      status: "complete",
      observedCount: 17,
      preparedCount: 17,
    });
    expect(result.context).toContain("Full action 16.");
    expect(result.context).toContain("Preserve examples.");
  });
  it("resolves current targets and preserves unknown scope separately", async () => {
    const root = await fixture();
    await writeFile(
      resolve(root, path(0)),
      '---\npaths: ["src/**"]\n---\n# Scoped\nApply source-only policy.',
    );
    expect((await prepare(root)).report).toMatchObject({ applicableCount: 1, unresolvedCount: 0 });
    expect((await prepare(root, ["docs/guide.md"])).report).toMatchObject({
      excludedCount: 1,
      preparedCount: 0,
    });
    const unknown = await prepare(root, null);
    expect(unknown.report).toMatchObject({
      status: "incomplete",
      unresolvedCount: 1,
      preparedCount: 1,
    });
    expect(unknown.context).toContain('paths: ["src/**"]');
    expect((await prepare(root, [])).report).toEqual(unknown.report);
  });
  // ADR-0819: the 65th rule once failed discovery of every rule; now bytes bound the delivery.
  it("delivers rule 65 and every rule after it while they fit the byte bound", async () => {
    const root = await fixture();
    for (let i = 0; i < 65; i++) await writeFile(resolve(root, path(i)), `# Rule\nBody ${i}.`);
    const result = await prepare(root);
    expect(result.report).toMatchObject({
      status: "complete",
      observedCount: 65,
      preparedCount: 65,
      omittedCount: 0,
    });
    expect(result.context).toContain("Body 64.");
  });
  it("reports rules past the byte bound as omitted, never as delivered", async () => {
    const root = await fixture();
    for (let i = 0; i < 65; i++) await writeFile(resolve(root, path(i)), `# Rule\nBody ${i}.`);
    const result = await prepare(root, ["src/file.ts"], 2048);
    expect(result.report).toMatchObject({
      status: "incomplete",
      observedCount: 65,
      reasonCodes: ["instruction_capacity_insufficient"],
    });
    expect(result.report.preparedCount + (result.report.omittedCount ?? 0)).toBe(65);
    expect(result.report.omittedCount).toBeGreaterThan(0);
  });
  it("reports a catalog past its entry bound without returning a partial successful catalog", async () => {
    const root = await fixture();
    await Promise.all(
      Array.from({ length: MAXIMUM_INSTRUCTION_CATALOG_ENTRIES + 1 }, (_, i) =>
        writeFile(resolve(root, path(i)), "# Rule\nBody."),
      ),
    );
    expect(await prepare(root)).toMatchObject({
      context: "",
      report: {
        status: "unavailable",
        observedCount: null,
        reasonCodes: ["instruction_catalog_overflow"],
      },
    });
  });
  it("does not turn malformed rules or ancestor symlinks into absent instructions", async () => {
    const root = await fixture();
    await writeFile(resolve(root, path(0)), Buffer.from([0xff]));
    expect((await prepare(root)).report.status).toBe("unavailable");
    const outside = await fixture();
    await rm(resolve(root, "docs"), { recursive: true });
    await symlink(resolve(outside, "docs"), resolve(root, "docs"), "dir");
    expect((await prepare(root)).report.status).toBe("unavailable");
  });
  it("binds every changed source and exposes complete-clause capacity limits", async () => {
    const root = await fixture();
    await writeFile(resolve(root, path(0)), "# Rule\nFirst clause.");
    const before = await prepare(root);
    await writeFile(resolve(root, path(0)), "# Rule\nOther clause.");
    const after = await prepare(root);
    expect(after.report.catalogDigest).not.toBe(before.report.catalogDigest);
    expect((await prepare(root, [], 1)).report).toMatchObject({
      status: "incomplete",
      preparedCount: 0,
      omittedCount: 1,
    });
  });
});

it("preserves exact BOM-prefixed source bytes in the prepared clause", async () => {
  const root = await fixture();
  const source = '\uFEFF---\npaths: ["src/**"]\n---\n# Rule\nBody.';
  await writeFile(resolve(root, path(0)), source);
  expect((await prepare(root)).context).toContain(source);
  expect((await prepare(root, ["docs/guide.md"])).report.preparedCount).toBe(0);
});

describe("applied owner rules the Lervo store holds (pli_6b330fb9)", () => {
  const rule = (index: number) => ({
    ruleId: `rule_${index.toString(16).padStart(24, "0")}`,
    bytes: new TextEncoder().encode(`# Rule ${index}\nFull action ${index}.`),
  });

  it("counts the store's rules where the rule folder is gone, and names none by that folder", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-applied-store-"));
    roots.push(root);
    const result = await prepareAppliedInstructionContext({
      repositoryRoot: root,
      expectedPaths: ["src/file.ts"],
      maximumBytes: 16000,
      storeRules: async () => [rule(1), rule(2)],
    });
    expect(result.report).toMatchObject({ status: "complete", observedCount: 2, preparedCount: 2 });
    expect(result.preparedPaths).toEqual([
      "lervo:owner_rule/rule_000000000000000000000001.md",
      "lervo:owner_rule/rule_000000000000000000000002.md",
    ]);
    expect(result.context).toContain("Full action 1.");
    expect(result.context).not.toContain("docs/instructions/generated");
  });

  // The Mac's store held 67 active rules on 2026-12-10; every count past 64 used to be refused.
  it("delivers the store's rules past 64", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-applied-store-"));
    roots.push(root);
    const result = await prepareAppliedInstructionContext({
      repositoryRoot: root,
      expectedPaths: null,
      maximumBytes: 16000,
      storeRules: async () => Array.from({ length: 67 }, (_, index) => rule(index)),
    });
    expect(result.report).toMatchObject({
      status: "complete",
      observedCount: 67,
      preparedCount: 67,
    });
  });

  it("refuses a store catalog past its entry bound as an overflow", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-applied-store-"));
    roots.push(root);
    const result = await prepareAppliedInstructionContext({
      repositoryRoot: root,
      expectedPaths: null,
      maximumBytes: 16000,
      storeRules: async () =>
        Array.from({ length: MAXIMUM_INSTRUCTION_CATALOG_ENTRIES + 1 }, (_, index) => rule(index)),
    });
    expect(result.report).toMatchObject({
      status: "unavailable",
      reasonCodes: ["instruction_catalog_overflow"],
    });
  });

  it("reports unavailable, never complete with no rule, when the store cannot say", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-applied-store-"));
    roots.push(root);
    const result = await prepareAppliedInstructionContext({
      repositoryRoot: root,
      expectedPaths: null,
      maximumBytes: 16000,
      storeRules: async () => {
        throw new Error("store unreadable");
      },
    });
    expect(result.report).toMatchObject({
      status: "unavailable",
      reasonCodes: ["instruction_source_unavailable"],
    });
  });

  it("reads the rule folder as before while the repository holds its rules", async () => {
    const root = await fixture();
    await writeFile(resolve(root, path(3)), "# Rule 3\nFull action 3.");
    const result = await prepareAppliedInstructionContext({
      repositoryRoot: root,
      expectedPaths: null,
      maximumBytes: 16000,
      storeRules: async () => null,
    });
    expect(result.preparedPaths).toEqual([path(3)]);
  });
});
