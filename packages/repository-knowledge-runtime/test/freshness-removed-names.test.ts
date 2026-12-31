import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  compileFoundFreshnessEvidence,
  defaultDocumentFreshnessPolicy,
  observeDocumentFreshnessFindings,
  readDocumentFreshnessAssessments,
} from "@lervo/repository-knowledge";

import { nothingLeftToRun } from "../src/freshness-cycle-observation.js";
import { buildFreshnessEvidenceBundle } from "../src/freshness-evidence-bundle.js";
import { freshnessNamedLines } from "../src/freshness-document-anchors.js";
import { freshnessRecoveryKey } from "../src/freshness-finding-work.js";
import { freshnessNameRemoval } from "../src/freshness-name-removal.js";
import { listFreshnessCandidates, readFreshnessCycleState } from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

/** AGENTS.md invariant 5: the document a test treats as Lervo-managed. */
const ownership = vi.hoisted(() => ({ managed: new Set<string>(), user: new Set<string>() }));
vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const { lervoManagedDocuments } = await import("./freshness-ownership.js");
  return lervoManagedDocuments(
    await importOriginal<typeof import("@lervo/repository-knowledge")>(),
    ownership.managed,
    ownership.user,
  );
});

const DOCUMENT = "docs/specs/stage.md";
const SOURCE = "src/stage.ts";
const NAME = "admitFinding";
const NEXT = "chooseFinding";
const LINE = `The stage calls \`${NAME}\` once.`;
const MINUTE = 60_000;
/** ADR-1100: this policy leaves `private/` out of the repository's knowledge. */
const isEvidence = compileFoundFreshnessEvidence({ exclude: ["private/**"] });

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  ownership.managed.clear();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A document that states a name its source lost: renamed in one commit, among other files. */
async function removedName(extra: Record<string, string> = {}) {
  // A no-change assessment is recorded in schema 5 events.
  const f = await freshnessFixture(5);
  fixtures.push(f);
  ownership.managed.add(DOCUMENT);
  await f.write(SOURCE, `export function ${NAME}() {}\n`);
  await f.write(DOCUMENT, `# Stage\n\n${LINE}\n`);
  for (const [path, content] of Object.entries(extra)) await f.write(path, content);
  const written = await f.commit("add the stage");
  await f.write(SOURCE, `export function ${NEXT}() {}\n`);
  for (const [path, content] of Object.entries(extra))
    await f.write(path, content.replaceAll(NAME, NEXT));
  const removedIn = await f.commit("name the choice");
  const finding = async () =>
    (
      await observeDocumentFreshnessFindings({ repositoryRoot: f.root, now: new Date(testNow()) })
    ).findings.find((item) => item.documentPath === DOCUMENT);
  return { f, written, removedIn, finding };
}

const stated = (writtenIn: string) => ({ name: NAME, line: 3, heldIn: SOURCE, writtenIn });

describe("ADR-1094 the evidence for a removed path", () => {
  const body = Array.from({ length: 20 }, (_, i) => `export const part${i} = ${i};\n`).join("");
  /** A document that states a path, and the commit that then moves its files. */
  async function removedPath(path: string, moves: Record<string, string>) {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    ownership.managed.add(DOCUMENT);
    for (const from of Object.keys(moves)) await f.write(from, `// ${from}\n${body}`);
    await f.write(DOCUMENT, `# Stage\n\nSee \`${path}\`.\n`);
    const writtenIn = await f.commit("add the stage");
    for (const [from, to] of Object.entries(moves)) {
      await rm(join(f.root, from));
      if (to !== "") await f.write(to, `// ${from}\n${body}`);
    }
    const head = await f.commit("move the stage");
    const removal = await freshnessNameRemoval(
      f.root,
      head,
      { name: path, line: 3, heldIn: path, writtenIn },
      4_096,
      isEvidence,
    );
    return { f, head, writtenIn, removal };
  }

  it("is the commit that deleted it and where its file went", async () => {
    const { head, writtenIn, removal } = await removedPath("src/stage.ts", {
      "src/stage.ts": "src/parts/stage.ts",
    });
    expect(removal.entry.removals).toEqual([
      {
        ...{ commit: head, subject: "move the stage" },
        diff: "src/stage.ts was renamed to src/parts/stage.ts",
      },
    ]);
    expect(removal.text).toContain(
      `src/stage.ts does not exist at ${head}; it did at ${writtenIn}, which wrote line 3 of the document.\nFiles with its name now: src/parts/stage.ts.`,
    );
  });

  it("names five moved files of a folder and counts the rest, but no possible secret", async () => {
    const { removal } = await removedPath("src/stage", {
      ...Object.fromEntries(
        Array.from({ length: 7 }, (_, i) => [`src/stage/${i}.ts`, `src/parts/${i}.ts`]),
      ),
      "src/stage/credentials.ts": "src/parts/credentials.ts",
    });
    const [moved] = removal.entry.removals;
    expect(moved!.diff.split("\n")).toHaveLength(6);
    expect(moved!.diff).toContain("and 2 more files of it were renamed");
    expect(removal.text).not.toContain("credentials");
  });

  it("does not say where a file went when the policy leaves that place out", async () => {
    const { head, removal } = await removedPath("src/stage.ts", {
      "src/stage.ts": "private/acme/stage.ts",
    });
    expect(removal.entry.removals).toMatchObject([{ commit: head, diff: "" }]);
    expect(removal.text).toContain(`src/stage.ts does not exist at ${head}`);
    expect(removal.text).not.toContain("private");
  });

  it("names the commit alone for a file that went nowhere", async () => {
    const { head, removal } = await removedPath("src/stage.ts", { "src/stage.ts": "" });
    expect(removal.entry.removals).toMatchObject([{ commit: head, diff: "" }]);
    expect(removal.text).not.toContain("Files with its name");
  });

  it("is in the finding and its bundle, and covers the question", async () => {
    const { f } = await removedPath("src/stage.ts", { "src/stage.ts": "src/parts/stage.ts" });
    const { findings } = await observeDocumentFreshnessFindings({
      ...{ repositoryRoot: f.root, now: new Date(testNow()) },
    });
    const finding = findings.find((item) => item.documentPath === DOCUMENT)!;
    expect(finding.reasons).toContain("code_name_removed");
    const { bundle } = await buildFreshnessEvidenceBundle({
      ...{ repositoryRoot: f.root, finding, content: Buffer.from(await f.read(DOCUMENT)) },
    });
    expect(bundle.removedNames).toMatchObject([{ name: "src/stage.ts", heldIn: "src/stage.ts" }]);
    expect(bundle.withoutEvidence).toBeUndefined();
    expect(bundle.coverage.status).toBe("ready");
  });
});

describe("ADR-1066 the evidence for a removed code name", () => {
  it("is the commit that took the name out, with the lines around it", async () => {
    const { f, written, removedIn } = await removedName();
    const removal = await freshnessNameRemoval(
      f.root,
      removedIn,
      stated(written),
      4_096,
      isEvidence,
    );
    expect(removal.truncated).toBe(false);
    expect(removal.entry.removals).toEqual([
      {
        commit: removedIn,
        subject: "name the choice",
        diff: `${SOURCE}\n-export function ${NAME}() {}\n+export function ${NEXT}() {}`,
      },
    ]);
  });

  it("never sends the lines of a file that may hold secrets", async () => {
    const { f, written, removedIn } = await removedName({ ".env": `${NAME}=hidden\n` });
    const removal = await freshnessNameRemoval(
      f.root,
      removedIn,
      stated(written),
      4_096,
      isEvidence,
    );
    expect(removal.text).toContain(`-export function ${NAME}() {}`);
    expect(removal.text).not.toContain("hidden");
    expect(removal.text).not.toContain(".env");
  });

  it("never sends them when the commit renames a source to such a file", async () => {
    const { f, written } = await removedName();
    const body = Array.from({ length: 20 }, (_, i) => `export const setting${i} = ${i};\n`);
    await f.write("src/settings.ts", [...body, `export const ${NAME} = "";\n`].join(""));
    const held = await f.commit("add the settings");
    await rm(join(f.root, "src/settings.ts"));
    await f.write("src/credentials.ts", [...body, 'export const token = "hidden";\n'].join(""));
    const head = await f.commit("move the settings");
    const removal = await freshnessNameRemoval(
      f.root,
      head,
      { ...stated(held), heldIn: "src/settings.ts" },
      4_096,
      isEvidence,
    );
    expect(removal.entry.removals).toMatchObject([{ commit: head, diff: "" }]);
    expect(removal.text).not.toContain("hidden");
    expect(written).not.toBe(held);
  });

  it.each([
    { from: "src/credentials.ts", sent: false },
    { from: "private/settings.ts", sent: false },
    { from: "src/settings.ts", sent: true },
  ])("sends a renamed source's lines by both of its names: $from", async ({ from, sent }) => {
    const { f, written, removedIn } = await removedName();
    const body = Array.from({ length: 20 }, (_, i) => `export const setting${i} = ${i};\n`);
    await f.write(from, [...body, `export const ${NAME} = "kept";\n`].join(""));
    await f.commit("add the settings");
    await rm(join(f.root, from));
    await f.write("src/options.ts", body.join(""));
    const head = await f.commit("move the settings");
    const removal = await freshnessNameRemoval(f.root, head, stated(written), 4_096, isEvidence);
    expect(removal.entry.removals.map(({ commit }) => commit)).toEqual([removedIn, head]);
    const [, moved] = removal.entry.removals;
    if (sent) expect(moved!.diff).toContain(`${from}\n`);
    else expect(moved!.diff).toBe("");
    expect(removal.text.includes(`-export const ${NAME} = "kept";`)).toBe(sent);
  });

  it("never sends them when their path has a space, and sends the other sources of a commit", async () => {
    const { f, written, removedIn } = await removedName({
      "my dir/.env": `${NAME}=hidden\n`,
      "my dir/b.ts": `call(${NAME});\n`,
    });
    const removal = await freshnessNameRemoval(
      f.root,
      removedIn,
      stated(written),
      4_096,
      isEvidence,
    );
    expect(removal.entry.removals[0]!.diff).toBe(
      [
        `${SOURCE}\n-export function ${NAME}() {}\n+export function ${NEXT}() {}`,
        `my dir/b.ts\n-call(${NAME});\n+call(${NEXT});`,
      ].join("\n"),
    );
  });

  it("sends the lines of a deleted source", async () => {
    const { f } = await removedName();
    await f.write("src/gone.ts", `// one\nexport const ${NAME} = 1;\n`);
    const held = await f.commit("add another");
    await rm(join(f.root, "src/gone.ts"));
    const head = await f.commit("take it out");
    const gone = { ...stated(held), heldIn: "src/gone.ts" };
    const removal = await freshnessNameRemoval(f.root, head, gone, 4_096, isEvidence);
    expect(removal.entry.removals[0]!.diff).toContain(`-// one\n-export const ${NAME} = 1;`);
  });

  it("leaves the diffs out and says so when they do not fit", async () => {
    const { f, written, removedIn } = await removedName();
    const removal = await freshnessNameRemoval(f.root, removedIn, stated(written), 10, isEvidence);
    expect(removal).toMatchObject({ truncated: true, entry: { removals: [] } });
    expect(removal.text).toContain(`No source holds ${NAME}`);
  });

  it("is in the bundle, cited at the path that held the name, and covers the question", async () => {
    const { f, finding } = await removedName();
    const { bundle } = await buildFreshnessEvidenceBundle({
      repositoryRoot: f.root,
      finding: (await finding())!,
      content: Buffer.from(await f.read(DOCUMENT)),
    });
    expect(bundle.removedNames).toMatchObject([{ name: NAME, heldIn: SOURCE }]);
    expect(bundle.evidence.map((item) => item.path)).toContain(SOURCE);
    expect(bundle.coverage.status).toBe("ready");
  });

  it("does not cover the question when the evidence of one of its names does not fit", async () => {
    const { f, finding } = await removedName();
    const found = (await finding())!;
    const [first] = found.removedNames!;
    // Its text is longer than its share of the bytes, even without a diff.
    const unfit = { ...first!, name: "unfit_".repeat(100), heldIn: "src/unfit.ts" };
    const { bundle } = await buildFreshnessEvidenceBundle({
      repositoryRoot: f.root,
      finding: { ...found, removedNames: [first!, unfit] },
      content: Buffer.from(await f.read(DOCUMENT)),
      maximumEvidenceBytes: 800,
    });
    expect(bundle.evidence.map((item) => item.path)).toEqual([SOURCE]);
    expect(bundle.coverage.status).toBe("incomplete");
  });

  it("is incomplete when only another question's evidence stands at the same path", async () => {
    const { f, finding } = await removedName();
    const found = (await finding())!;
    const [first] = found.removedNames!;
    const unfit = { ...first!, name: `unfit_${"name_".repeat(100)}end` };
    const input = {
      repositoryRoot: f.root,
      content: Buffer.from(await f.read(DOCUMENT)),
      maximumEvidenceBytes: 900,
    };
    const names = await buildFreshnessEvidenceBundle({
      ...input,
      finding: { ...found, removedNames: [first!, unfit] },
    });
    expect(names.bundle).toMatchObject({
      evidence: [{ path: SOURCE }],
      withoutEvidence: { paths: [], names: [unfit.name] },
      coverage: { status: "incomplete" },
    });
    // The changed source is binary now: its removed name has evidence, and its change has none.
    await f.write(SOURCE, "\0binary\n");
    const currentRevision = await f.commit("make it binary");
    const change = {
      ...{ path: SOURCE, disposition: "modified" as const, renamedTo: null },
      ...{ beforeHash: null, afterHash: null },
    };
    const path = await buildFreshnessEvidenceBundle({
      ...{ repositoryRoot: f.root, content: input.content },
      finding: {
        ...{ ...found, currentRevision, verifiedRevision: first!.writtenIn },
        connectedPathChanges: [change],
      },
    });
    expect(path.bundle).toMatchObject({
      evidence: [{ path: SOURCE }],
      withoutEvidence: { paths: [SOURCE], names: [] },
      coverage: { status: "incomplete" },
    });
  });

  it("names the document's line, and opens an exhausted recovery again for another name", async () => {
    const { f, finding } = await removedName();
    const found = (await finding())!;
    expect(freshnessNamedLines(found, await f.read(DOCUMENT))).toEqual([3]);
    const key = (name: string) =>
      freshnessRecoveryKey(
        {
          finding: { ...found, removedNames: [{ ...found.removedNames![0]!, name }] },
        },
        defaultDocumentFreshnessPolicy,
      );
    expect(key(NAME)).toBe(key(NAME));
    expect(key(NEXT)).not.toBe(key(NAME));
  });

  it("opens an exhausted recovery again when what a reason names holds other content (ADR-1117)", async () => {
    const { finding } = await removedName();
    const found = (await finding())!;
    const key = (objectHash: string | null) =>
      freshnessRecoveryKey(
        {
          finding: { ...found, namedObjects: [{ path: "docs/linked.md", objectHash }] },
        },
        defaultDocumentFreshnessPolicy,
      );
    expect(key(found.documentHash)).toBe(key(found.documentHash));
    expect(key(null)).not.toBe(key(found.documentHash));
  });
});

describe("ADR-1066 a cycle over a removed code name", () => {
  it("applies an edit that cites what removed the name, and then asks nothing", async () => {
    const { f, finding } = await removedName();
    await f.plan({
      [DOCUMENT]: {
        operation: "edit",
        hunks: [{ before: LINE, after: LINE.replace(NAME, NEXT), evidencePaths: [SOURCE] }],
      },
    });
    for (let cycle = 0; cycle < 3; cycle += 1) await f.cycle(new Date(testNow() + cycle * MINUTE));
    expect(await listFreshnessCandidates(f.root)).toMatchObject([
      { documentPath: DOCUMENT, state: "applied" },
    ]);
    expect(await f.read(DOCUMENT)).toBe(`# Stage\n\n${LINE.replace(NAME, NEXT)}\n`);
    expect((await f.providerCalls())[0]?.sourceFields).toContain("removedNames");
    expect(await finding()).toBeUndefined();
  });

  it("keeps a no-change answer for the names it was asked about, and stops asking", async () => {
    const { f, finding } = await removedName();
    await f.plan({
      [DOCUMENT]: { operation: "no_change_needed", explanation: "The line tells of the past." },
    });
    for (let cycle = 0; cycle < 2; cycle += 1) await f.cycle(new Date(testNow() + cycle * MINUTE));
    expect(await readDocumentFreshnessAssessments(f.root)).toMatchObject([
      { assessment: { documentPath: DOCUMENT, answeredNames: [NAME] } },
    ]);
    expect(await finding()).toBeUndefined();
    const { codeNames } = await readFreshnessCycleState(f.root);
    expect(codeNames).toEqual({ status: "read", waitingDocuments: 0, undatedNames: 0 });
  });
});

describe("ADR-1066 a name removed after another was answered", () => {
  it("is the only one asked about, and its answer keeps the earlier one", async () => {
    const { f, finding } = await removedName();
    const later = "rankFinding";
    await f.write("src/rank.ts", `export function ${later}() {}\n`);
    await f.write(DOCUMENT, `# Stage\n\n${LINE}\n\nThen it calls \`${later}\`.\n`);
    await f.commit("state the ranking");
    await f.plan({ [DOCUMENT]: { operation: "no_change_needed", explanation: "Both hold." } });
    await f.cycle(new Date(testNow()));
    await f.cycle(new Date(testNow() + MINUTE));
    expect(await finding()).toBeUndefined();
    await f.write("src/rank.ts", "export const ranked = 1;\n");
    await f.commit("take the ranking out");
    expect((await finding())?.removedNames?.map((item) => item.name)).toEqual([later]);
    await f.cycle(new Date(testNow() + 2 * MINUTE));
    await f.cycle(new Date(testNow() + 3 * MINUTE));
    expect(await readDocumentFreshnessAssessments(f.root)).toMatchObject([
      { assessment: { answeredNames: [NAME, later] } },
    ]);
    expect(await finding()).toBeUndefined();
  });
});

describe("ADR-1066 a cycle whose names are not all dated", () => {
  const finished = {
    deferred: null,
    admission: { skippedForCycleLimit: 0 },
    crossChecks: { pending: false, disagreements: 0 },
    findingWork: { disagreements: 0, standbyTaken: 0, givenUp: 0 },
    closed: 0,
  };
  const waiting = (waitingDocuments: number) => ({
    codeNames: { status: "read" as const, waitingDocuments, undatedNames: 0 },
    pathHistory: null,
  });

  it("runs again while documents wait, and rests otherwise", () => {
    expect(nothingLeftToRun({ ...finished, observation: waiting(1) })).toBe(false);
    expect(nothingLeftToRun({ ...finished, observation: waiting(0) })).toBe(true);
    // The next change or day asks again; a check that cannot be made is no reason to spin.
    expect(
      nothingLeftToRun({ ...finished, observation: { codeNames: null, pathHistory: null } }),
    ).toBe(true);
  });

  it("runs again while documents wait for the rest of history (ADR-1152)", () => {
    const unread = (
      pathHistory: Parameters<typeof nothingLeftToRun>[0]["observation"]["pathHistory"],
    ) => nothingLeftToRun({ ...finished, observation: { codeNames: null, pathHistory } });
    expect(unread({ status: "reading", waitingDocuments: 1 })).toBe(false);
    expect(unread({ status: "reading", waitingDocuments: 0 })).toBe(true);
    // Git that does not answer is asked again at the next change or day, not in every turn.
    const reasonCode = "freshness_path_history_unreadable" as const;
    const failed = {
      status: "unavailable",
      reasonCode,
      detail: "128",
      waitingDocuments: 1,
    } as const;
    expect(unread(failed)).toBe(true);
  });

  it("runs again after a kept answer closed a finding, because another may take its place", () => {
    expect(nothingLeftToRun({ ...finished, closed: 1, observation: waiting(0) })).toBe(false);
  });

  it("runs again after a question was given up, because a smaller one may stand in its place", () => {
    const findingWork = { ...finished.findingWork, givenUp: 1 };
    expect(nothingLeftToRun({ ...finished, findingWork, observation: waiting(0) })).toBe(false);
  });
});
