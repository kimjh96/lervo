import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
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

describe("ADR-1066 the evidence for a removed code name", () => {
  it("is the commit that took the name out, with the lines around it", async () => {
    const { f, written, removedIn } = await removedName();
    const removal = await freshnessNameRemoval(f.root, removedIn, stated(written), 4_096);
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
    const removal = await freshnessNameRemoval(f.root, removedIn, stated(written), 4_096);
    expect(removal.text).toContain(`-export function ${NAME}() {}`);
    expect(removal.text).not.toContain("hidden");
    expect(removal.text).not.toContain(".env");
  });

  it("leaves the diffs out and says so when they do not fit", async () => {
    const { f, written, removedIn } = await removedName();
    const removal = await freshnessNameRemoval(f.root, removedIn, stated(written), 10);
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

  it("names the document's line, and opens an exhausted recovery again for another name", async () => {
    const { f, finding } = await removedName();
    const found = (await finding())!;
    expect(freshnessNamedLines(found, await f.read(DOCUMENT))).toEqual([3]);
    const key = (name: string) =>
      freshnessRecoveryKey(
        {
          finding: { ...found, removedNames: [{ ...found.removedNames![0]!, name }] },
          priorityClass: "canonical",
        },
        defaultDocumentFreshnessPolicy,
      );
    expect(key(NAME)).toBe(key(NAME));
    expect(key(NEXT)).not.toBe(key(NAME));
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
    findingWork: { disagreements: 0 },
  };
  const waiting = (waitingDocuments: number) => ({
    codeNames: { status: "read" as const, waitingDocuments, undatedNames: 0 },
  });

  it("runs again while documents wait, and rests otherwise", () => {
    expect(nothingLeftToRun({ ...finished, observation: waiting(1) })).toBe(false);
    expect(nothingLeftToRun({ ...finished, observation: waiting(0) })).toBe(true);
    // The next change or day asks again; a check that cannot be made is no reason to spin.
    expect(nothingLeftToRun({ ...finished, observation: { codeNames: null } })).toBe(true);
  });
});
