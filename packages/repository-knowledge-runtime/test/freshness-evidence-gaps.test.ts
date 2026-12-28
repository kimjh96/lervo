import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultDocumentFreshnessPolicy,
  lintRepositoryKnowledge,
  MAXIMUM_FRESHNESS_DEPENDENCY_PATHS,
  observeDocumentFreshnessFindings,
  readDocumentFreshnessAssessments,
  REPOSITORY_KNOWLEDGE_POLICY_PATH,
} from "@lervo/repository-knowledge";

import { admitRequest } from "../src/freshness-candidate-request.js";
import {
  captureFreshnessDependencies,
  freshnessDependenciesCurrent,
} from "../src/freshness-dependencies.js";
import { expandFreshnessPathChanges } from "../src/freshness-directory-evidence.js";
import { buildFreshnessEvidenceBundle } from "../src/freshness-evidence-bundle.js";
import { inspectDocumentFreshnessStatus } from "../src/freshness-review.js";
import { listFreshnessCandidates, readFreshnessCycleState } from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

// The fixture repository stands in for the store's view; the route is tested with the store.
vi.mock("../src/knowledge-write-route.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-write-route.js")>()),
  readKnowledgeOwnerWriteRoute: async () => ({ route: "view" }),
}));

const GUIDE = "docs/specs/runtime.md";
const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

/** A document that names `src/`, or the folder given, and what it says besides. */
async function documented(
  options: { folder?: string; says?: string; files?: Record<string, string> } = {},
) {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  const folder = options.folder ?? "src";
  await f.write("src/runtime.ts", "export const alive = true;\n");
  for (const [path, content] of Object.entries(options.files ?? {})) await f.write(path, content);
  await f.write(GUIDE, `# Runtime\n\nThe parts are in \`${folder}/\`.\n\n${options.says ?? ""}\n`);
  await f.commit("document the runtime");
  return f;
}

async function findingOf(f: FreshnessFixture, target: string, via: string | null) {
  await f.queueSuspicion(GUIDE, target, via);
  const observed = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  if (observed.status !== "observed") throw new Error("Finding observation unavailable");
  return observed.findings.find((item) => item.documentPath === GUIDE)!;
}

/** The finding about the whole folder, as an observation without the changed file gives it. */
async function folderFinding(f: FreshnessFixture, folder: string, changed: string) {
  const finding = await findingOf(f, folder, changed);
  const [change] = finding.connectedPathChanges;
  return { ...finding, connectedPathChanges: [{ ...change!, path: folder }] };
}

describe("the changes of a folder (ADR-1070)", () => {
  async function manyChanges(count: number) {
    const f = await documented();
    for (let index = 0; index < count; index += 1)
      await f.write(`src/part${index}.ts`, `export const part = ${index};\n`);
    await f.commit("add the parts");
    return expandFreshnessPathChanges({
      repositoryRoot: f.root,
      finding: await folderFinding(f, "src", "src/part0.ts"),
    });
  }

  it("lists as many files as one witness binds", async () => {
    const { changes, directories, gaps } = await manyChanges(256);
    expect(gaps).toEqual([]);
    expect(changes).toHaveLength(256);
    expect(directories).toMatchObject([{ examined: 256, omitted: 0, nextCursor: null }]);
    expect(changes[0]).toMatchObject({ disposition: "added", beforeHash: null });
    expect(changes.every((change) => change.afterHash !== null)).toBe(true);
  });

  it("names a folder with more changes than that", async () => {
    const { changes, gaps } = await manyChanges(257);
    expect(changes).toEqual([]);
    expect(gaps).toEqual([{ reason: "too_many_changed_paths", path: "src" }]);
  });

  it("reads the policy below .lervo and leaves the store's records out", async () => {
    const folder = ".lervo/knowledge";
    const f = await documented({ folder });
    const policy = resolve(f.root, folder, "policy.yaml");
    await writeFile(policy, `${await readFile(policy, "utf8")}\n`);
    await f.commit("change the policy");
    const finding = await folderFinding(f, folder, `${folder}/policy.yaml`);
    const head = async () => (await f.git(["rev-parse", "HEAD"])).trim();
    const read = async (verifiedRevision: string | null) =>
      expandFreshnessPathChanges({
        repositoryRoot: f.root,
        finding: { ...finding, verifiedRevision, currentRevision: await head() },
      });

    const withPolicy = await head();
    // More records than one witness binds, which do not count: none of them is ever evidence.
    for (let index = 0; index <= MAXIMUM_FRESHNESS_DEPENDENCY_PATHS; index += 1)
      await f.write(`${folder}/source-lineage/${index}.json`, "{}\n");
    await f.commit("add the store's records");
    const both = await read(finding.verifiedRevision);
    expect(both.changes.map((change) => change.path)).toEqual([`${folder}/policy.yaml`]);
    expect(both.gaps).toEqual([]);
    expect(await read(withPolicy)).toMatchObject({
      changes: [],
      gaps: [{ reason: "changed_path_not_readable", path: folder }],
    });
  });

  it("leaves out a file whose new name may not be read", async () => {
    const settings = "export const settings = { retries: 3, timeout: 200, verbose: false };\n";
    const f = await documented({ files: { "src/settings.ts": settings } });
    await f.write("src/runtime.ts", "export const alive = false;\n");
    await f.remove("src/settings.ts");
    await f.write("src/.lervo/settings.ts", settings);
    await f.commit("move the settings");
    const { changes, gaps } = await expandFreshnessPathChanges({
      repositoryRoot: f.root,
      finding: await folderFinding(f, "src", "src/runtime.ts"),
    });
    expect(changes.map((change) => change.path)).toEqual(["src/runtime.ts"]);
    expect(gaps).toEqual([]);
  });

  it("keeps each change whole when many share one bundle", async () => {
    const f = await documented();
    const lines = (index: number) =>
      Array.from(
        { length: 30 },
        (_, line) => `export const part${index}x${line} = "${"y".repeat(50)}";`,
      );
    for (let index = 0; index < 40; index += 1)
      await f.write(`src/part${index}.ts`, `${lines(index).join("\n")}\n`);
    await f.commit("add the parts");
    const finding = await folderFinding(f, "src", "src/part0.ts");
    const { bundle } = await buildFreshnessEvidenceBundle({
      repositoryRoot: f.root,
      finding,
      content: await readFile(resolve(f.root, GUIDE)),
    });
    expect(bundle.changedPaths).toHaveLength(40);
    expect(bundle.changedPaths.filter((change) => change.diff === null)).toEqual([]);
    expect(bundle.evidenceTruncated).toBe(false);
  });
});

describe("a request no judgment could be bound to (ADR-1070)", () => {
  it("is not sent, and says which path left it without a witness", async () => {
    const f = await documented();
    const finding = await findingOf(f, "src", "src/runtime.ts");
    const { bundle } = await buildFreshnessEvidenceBundle({
      repositoryRoot: f.root,
      finding,
      content: await readFile(resolve(f.root, GUIDE)),
    });
    const gap = { reason: "too_many_dependency_paths", path: null } as const;
    expect(
      await admitRequest({
        root: f.root,
        bundle: { ...bundle, coverage: { ...bundle.coverage, status: "ready" } },
        dependencies: { witness: null, gap },
        receiptHash: "receipt",
        estimatedTokens: 1,
        policy: defaultDocumentFreshnessPolicy,
        tokensAvailable: defaultDocumentFreshnessPolicy.maximumTokensPerDay,
      }),
    ).toEqual({
      withheld: {
        status: "evidence_deferred",
        reason: "freshness_evidence_unavailable",
        receiptHash: "receipt",
        nextCursor: null,
        gaps: [gap],
      },
    });
  });
});

describe("what a judgment is bound to (ADR-1070)", () => {
  const LINKED = "docs/specs/linked.md";

  async function linkedWitness(says: string, files: Record<string, string> = {}) {
    const f = await documented({ says, files });
    await f.write("src/runtime.ts", "export const alive = true;\nexport const count = 2;\n");
    await f.commit("add a counter");
    const finding = await findingOf(f, "src", "src/runtime.ts");
    return {
      f,
      captured: await captureFreshnessDependencies({ root: f.root, finding, evidence: [] }),
    };
  }

  it("holds while a linked file is edited, and ends when it is no file any more", async () => {
    const { f, captured } = await linkedWitness("See [the linked document](linked.md).", {
      [LINKED]: "# Linked\n",
    });
    const witness = captured.witness!;
    expect(witness.references?.map((item) => item.path)).toEqual([LINKED]);
    expect(witness.objects.map((item) => item.path)).not.toContain(LINKED);

    await f.write(LINKED, "# Linked\n\nNew words.\n");
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(true);
    await f.commit("edit the linked document");
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(true);

    await f.remove(LINKED);
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
    await f.write(`${LINKED}/inner.md`, "# Inner\n");
    await f.commit("put a folder where the file was");
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
    // A file put back only in the working tree does not bring the committed one back.
    await rm(resolve(f.root, LINKED), { recursive: true });
    await f.write(LINKED, "# Linked\n");
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
  });

  it("binds a changed file to its bytes although the document links it too", async () => {
    const { f } = await linkedWitness("See [the runtime](../../src/runtime.ts).");
    const finding = await findingOf(f, "src/runtime.ts", null);
    expect(finding.connectedPathChanges.map((item) => item.path)).toEqual(["src/runtime.ts"]);
    expect(finding.references.map((item) => item.target)).toContain("src/runtime.ts");
    const { witness } = await captureFreshnessDependencies({ root: f.root, finding, evidence: [] });
    expect(witness!.objects.map((item) => item.path)).toEqual(["src/runtime.ts"]);
    expect(witness!.references?.map((item) => item.path) ?? []).not.toContain("src/runtime.ts");
    await f.write("src/runtime.ts", "export const alive = false;\n");
    expect(await freshnessDependenciesCurrent(f.root, witness!)).toBe(false);
  });

  it("binds nothing when changed, cited, and linked paths are over the bound", async () => {
    const f = await documented();
    const finding = await findingOf(f, "src", "src/runtime.ts");
    const [reference] = finding.references;
    const linking = (count: number) => ({
      ...finding,
      references: Array.from({ length: count }, (_, index) => ({
        ...reference!,
        target: `docs/linked-${index}.md`,
      })),
    });
    const bound = async (count: number) =>
      (await captureFreshnessDependencies({ root: f.root, finding: linking(count), evidence: [] }))
        .gap;
    const changed = new Set(finding.connectedPathChanges.map((item) => item.path)).size;
    expect(await bound(MAXIMUM_FRESHNESS_DEPENDENCY_PATHS - changed)).toBeNull();
    expect(await bound(MAXIMUM_FRESHNESS_DEPENDENCY_PATHS - changed + 1)).toEqual({
      reason: "too_many_dependency_paths",
      path: null,
    });
  });

  it("names a linked path that may not be read, and binds the rest", async () => {
    const { captured } = await linkedWitness("Its state is in `.lervo/state/`.");
    expect(captured.gap).toBeNull();
    expect(captured.witness!.unread).toEqual([".lervo/state"]);
  });

  it("says which changed path left it without a witness", async () => {
    const { f } = await linkedWitness("");
    const finding = await findingOf(f, "src", "src/runtime.ts");
    const [change] = finding.connectedPathChanges;
    expect(
      await captureFreshnessDependencies({
        root: f.root,
        finding: {
          ...finding,
          connectedPathChanges: [{ ...change!, path: ".lervo/state/knowledge/x.json" }],
        },
        evidence: [],
      }),
    ).toEqual({
      witness: null,
      gap: { reason: "changed_path_not_readable", path: ".lervo/state/knowledge/x.json" },
    });
  });

  it("tells a link, an unread policy, and a Git that did not answer apart", async () => {
    const f = await documented();
    const observed = await findingOf(f, "src", "src/runtime.ts");
    const [change] = observed.connectedPathChanges;
    const finding = { ...observed, connectedPathChanges: [{ ...change!, path: "src/runtime.ts" }] };
    const reasonFor = async (currentRevision: string) =>
      (
        await captureFreshnessDependencies({
          root: f.root,
          finding: { ...finding, currentRevision },
          evidence: [],
        })
      ).gap?.reason;
    const unknownRevision = "0".repeat(40);
    expect(await reasonFor(unknownRevision)).toBe("dependencies_unreadable");
    const { gaps } = await expandFreshnessPathChanges({
      repositoryRoot: f.root,
      finding: { ...finding, currentRevision: unknownRevision },
    });
    expect(gaps.map((gap) => gap.reason)).toEqual(["changed_path_unreadable"]);
    await rm(resolve(f.root, "src/runtime.ts"));
    await symlink("../docs", resolve(f.root, "src/runtime.ts"));
    await f.commit("put a link where the file was");
    const head = (await f.git(["rev-parse", "HEAD"])).trim();
    expect(await reasonFor(head)).toBe("dependency_not_file_or_directory");
    await writeFile(resolve(f.root, REPOSITORY_KNOWLEDGE_POLICY_PATH), "{");
    expect(await reasonFor(head)).toBe("knowledge_policy_unreadable");
  });

  it("settles no staleness report about a linked file that changed after the answer", async () => {
    const { f } = await linkedWitness("See [the linked document](linked.md).", {
      [LINKED]: "# Linked\n",
    });
    const stale = async () =>
      (await lintRepositoryKnowledge(f.root, { documentStaleness: "evaluate" })).issues.some(
        (issue) => issue.path === GUIDE && issue.code === "document_stale",
      );
    await f.plan({ [GUIDE]: { operation: "no_change_needed" } });
    await f.cycle();
    await f.cycle();
    expect(await readDocumentFreshnessAssessments(f.root)).toHaveLength(1);
    expect(await stale()).toBe(false);
    await f.write(LINKED, "# Linked\n\nNew words.\n");
    expect(await stale()).toBe(true);
    await f.commit("edit the linked document");
    expect(await stale()).toBe(true);
  });
});

describe("a queue where one document never rests (ADR-1070)", () => {
  it("answers the quiet document although a safety document changes before every cycle", async () => {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
    const policy = JSON.parse(await readFile(policyPath, "utf8")) as Record<string, unknown>;
    await writeFile(
      policyPath,
      JSON.stringify({ ...policy, documentFreshness: { maximumCandidatesPerCycle: 1 } }),
    );
    const documents = { busy: "docs/specs/busy.md", quiet: "docs/specs/quiet.md" };
    await f.write("src/busy.ts", "export const value = 0;\n");
    await f.write("src/quiet.ts", "export const value = 0;\n");
    await f.write(documents.busy, "# Busy\n\nNever deploy without `src/busy.ts`.\n");
    await f.write(documents.quiet, "# Quiet\n\nThe part is `src/quiet.ts`.\n");
    await f.commit("document both");
    await f.plan({
      [documents.busy]: { operation: "no_change_needed" },
      [documents.quiet]: { operation: "no_change_needed" },
    });
    await f.write("src/quiet.ts", "export const value = 1;\n");
    await f.commit("change the quiet part");
    await f.queueSuspicion(documents.quiet, "src/quiet.ts");
    for (let count = 1; count <= 3; count += 1) {
      await f.write("src/busy.ts", `export const value = ${count};\n`);
      await f.commit("change the busy part");
      await f.queueSuspicion(documents.busy, "src/busy.ts");
      await f.cycle(new Date(testNow() + count * 60_000));
    }
    const asked = (await f.providerCalls())
      .filter((call) => call.task === "document_freshness_candidate")
      .map((call) => call.document);
    expect(asked[0]).toBe(documents.busy);
    expect(asked).toContain(documents.quiet);
    const candidates = await listFreshnessCandidates(f.root);
    expect(candidates.find((item) => item.documentPath === documents.quiet)).toBeDefined();
    expect(Object.keys((await readFreshnessCycleState(f.root)).turns ?? {}).sort()).toEqual([
      documents.busy,
      documents.quiet,
    ]);
  });

  it("shows in the status what kept the evidence from being whole", async () => {
    const f = await documented();
    // Git holds a link here, which is neither a file nor a folder the evidence can read.
    await rm(resolve(f.root, "src/runtime.ts"));
    await symlink("../docs", resolve(f.root, "src/runtime.ts"));
    await f.commit("put a link where the file was");
    await f.queueSuspicion(GUIDE, "src/runtime.ts");
    await f.cycle();
    const status = await inspectDocumentFreshnessStatus(f.root, new Date(testNow()));
    expect(status.technicalRecovery?.gapCounts).toEqual({
      changed_path_not_file_or_directory: 1,
    });
    expect(await f.providerCalls()).toEqual([]);
  });
});
