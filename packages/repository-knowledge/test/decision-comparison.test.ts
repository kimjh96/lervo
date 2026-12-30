import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  DECISION_RECORD_TOO_LONG,
  parseDecisionConfirmation,
  parseDecisionJudgment,
  parseDecisionPick,
} from "../src/decision-comparison-contract.js";
import {
  checkoutDecisionComparisons,
  decisionDifferenceText,
  decisionRestartText,
  decisionUnknownText,
} from "../src/decision-comparison-notice.js";
import {
  decisionComparisonReport,
  reportedDecisionPaths,
} from "../src/decision-comparison-report.js";
import {
  openDecisionComparisonStore,
  type DecisionComparison,
  type DecisionPair,
  type DecisionPairState,
} from "../src/decision-comparison-store.js";
import { decisionChangeDeclared, decisionTextHash } from "../src/decision-record-text.js";

const AT = "2026-12-24T00:00:00.000Z";
const opened = { now: new Date(AT) };
const OLDER = "docs/decisions/0001-wait.md";
const NEWER = "docs/decisions/0002-limit.md";
const olderText = (header = "") =>
  `# ADR-0001: Wait\n\nStatus: \`accepted\`\n${header}\n## Decision\n\nA caller waits ten minutes.\n`;
const newerText = (header = "", decision = "A caller waits one minute.") =>
  `# ADR-0002: Limit\n\nStatus: \`proposed\`\n${header}\n## Decision\n\n${decision}\n`;

const difference = {
  verdict: "differs",
  olderQuote: "A caller waits ten minutes.",
  newQuote: "A caller waits one minute.",
  why: "Two lengths for one wait.",
};

describe("the text that names a decision (ADR-0930)", () => {
  const hash = decisionTextHash(newerText(), "0002");

  it("stays the same when only the header or the record's own number changes", () => {
    const accepted = newerText("Amends: [ADR-0001](0001-wait.md),\n  the wait\n").replace(
      "proposed",
      "accepted",
    );
    expect(decisionTextHash(accepted, "0002")).toBe(hash);
    expect(decisionTextHash(newerText().replace("ADR-0002", "ADR-0107"), "0107")).toBe(hash);
  });

  it("changes with the decision's own words", () => {
    expect(decisionTextHash(newerText("", "A caller waits two minutes."), "0002")).not.toBe(hash);
  });

  it("reads the change from either record's header, and not from a related link", () => {
    const newer = (header = "") => ({ path: NEWER, adr: "0002", content: newerText(header) });
    const older = (header = "") => ({ path: OLDER, adr: "0001", content: olderText(header) });
    expect(decisionChangeDeclared(newer(), older())).toBe(false);
    expect(decisionChangeDeclared(newer("Related: [ADR-0001](0001-wait.md)\n"), older())).toBe(
      false,
    );
    expect(decisionChangeDeclared(newer("Amends: [ADR-0001](0001-wait.md)\n"), older())).toBe(true);
    expect(decisionChangeDeclared(newer(), older("Amended by: [ADR-0002](0002-limit.md)\n"))).toBe(
      true,
    );
  });
});

describe("reading a model's answer (ADR-0930)", () => {
  const newer = { document: NEWER, text: newerText() };
  const older = { document: OLDER, text: olderText() };

  it("keeps only listed records, each once", () => {
    const answer = { schemaVersion: 1, documents: [OLDER, OLDER, "docs/decisions/invented.md"] };
    expect(parseDecisionPick(answer, new Set([OLDER]))).toEqual([OLDER]);
    expect(() => parseDecisionPick({ schemaVersion: 1 }, new Set([OLDER]))).toThrow(TypeError);
  });

  it("counts a difference it cannot quote, and a record the answer left out, as unknown", () => {
    const judged = (results: unknown[]) =>
      parseDecisionJudgment({ schemaVersion: 1, results }, newer, [older]).get(OLDER);
    expect(judged([{ document: OLDER, ...difference }])?.verdict).toBe("differs");
    expect(
      judged([{ document: OLDER, ...difference, olderQuote: "A caller never waits." }])?.verdict,
    ).toBe("unknown");
    expect(judged([{ document: OLDER, ...difference, newQuote: "" }])?.verdict).toBe("unknown");
    expect(judged([])?.verdict).toBe("unknown");
  });

  it("refuses an answer without a known verdict", () => {
    expect(() =>
      parseDecisionConfirmation(
        { schemaVersion: 1, ...difference, verdict: "maybe" },
        newer,
        older,
      ),
    ).toThrow(TypeError);
  });
});

async function evidenceRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-decision-comparison-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

const merged = (path: string, decisionHash: string | null) => ({
  path,
  blob: `blob of ${decisionHash}`,
  contentHash: "sha256:content",
  decisionHash,
});

async function comparedStore() {
  const store = openDecisionComparisonStore(await evidenceRoot(), "create", opened)!;
  onTestFinished(() => store.close());
  const record = decisionTextHash(newerText(), "0002");
  const comparison: DecisionComparison = {
    record,
    path: NEWER,
    pickedAt: AT,
    leftOut: 0,
    calls: 3,
    tokens: 900,
    unmeasuredCalls: 1,
    failures: 0,
    reason: null,
    retryAt: null,
    updatedAt: AT,
    toldAt: null,
    pickedBase: null,
  };
  const pair: DecisionPair = {
    record,
    older: OLDER,
    olderHash: decisionTextHash(olderText(), "0001"),
    state: "differs",
    olderQuote: difference.olderQuote,
    newQuote: difference.newQuote,
    why: difference.why,
    toldAt: null,
  };
  store.save(comparison, [pair]);
  store.request({ checkout: "/checkout", path: NEWER, blob: "b1", requestedAt: AT });
  return { store, comparison, pair };
}

describe("what a checkout is told (ADR-0930)", () => {
  const read = (files: Record<string, string>) => (path: string) => files[path] ?? null;
  const files: Record<string, string> = { [OLDER]: olderText(), [NEWER]: newerText() };

  it("shows an undeclared difference until it is declared, changed, or kept", async () => {
    const { store, pair } = await comparedStore();
    const found = (now: Record<string, string>, checkout = "/checkout") =>
      checkoutDecisionComparisons({ store, checkout, read: read(now) });
    const nothing = { differences: [], unknown: [], waiting: [], restartedAt: null };
    expect(found(files)).toEqual({ ...nothing, differences: [{ recordPath: NEWER, pair }] });
    expect(found(files, "/other")).toEqual(nothing);
    // Declared.
    const declared = newerText("Amends: [ADR-0001](0001-wait.md)\n");
    expect(found({ ...files, [NEWER]: declared }).differences).toEqual([]);
    // The older record no longer says it.
    const settledOlder = olderText().replace("ten minutes", "one minute");
    expect(found({ ...files, [OLDER]: settledOlder }).differences).toEqual([]);
    // A changed decision has no answer yet, so it waits instead of reading as agreeing.
    expect(found({ ...files, [NEWER]: newerText("", "A caller waits one minute. Once.") })).toEqual(
      { ...nothing, waiting: [{ path: NEWER, reason: null }] },
    );
    store.keep({ ...pair, recordPath: NEWER, reason: "two callers", keptAt: AT });
    expect(found(files).differences).toEqual([]);
  });

  it.each([
    ["a record too long to read", { reason: DECISION_RECORD_TOO_LONG }, { state: "same" }, null],
    ["older records the list had no room for", { leftOut: 2 }, { state: "same" }, null],
    ["a pair without a usable answer", {}, { state: "unknown", why: "no quote" }, OLDER],
  ] as const)("names %s as unknown, not as agreeing", async (_, comparison, pair, older) => {
    const known = await comparedStore();
    known.store.save({ ...known.comparison, ...comparison }, [{ ...known.pair, ...pair }]);
    const found = (now: Record<string, string>) =>
      checkoutDecisionComparisons({ store: known.store, checkout: "/checkout", read: read(now) });
    const { unknown, differences, waiting } = found(files);
    expect(unknown).toMatchObject([{ path: NEWER, older }]);
    expect([differences, waiting]).toEqual([[], []]);
    expect(decisionUnknownText(unknown)).toContain("[decision_comparison_unknown]");
    known.store.replaceMergedTexts([merged(NEWER, known.pair.record)], []);
    const report = decisionComparisonReport(known.store, (path) => files[path] ?? null);
    expect(report).toMatchObject({ compared: 0, unanswered: 1, unknown: [{ path: NEWER }] });
    // A declared change needs no answer about its pair.
    const declared = newerText("Amends: [ADR-0001](0001-wait.md)\n");
    if (older !== null) expect(found({ ...files, [NEWER]: declared }).unknown).toEqual([]);
  });

  it("names a difference whose older record the checkout lacks as unknown", async () => {
    const { store } = await comparedStore();
    const found = checkoutDecisionComparisons({
      store,
      checkout: "/checkout",
      read: read({ [NEWER]: newerText() }),
    });
    expect(found).toMatchObject({ differences: [], unknown: [{ path: NEWER, older: OLDER }] });
  });

  it("names both statements, and says that the answers can be wrong", async () => {
    const { pair } = await comparedStore();
    const text = decisionDifferenceText([{ recordPath: NEWER, pair }])!;
    expect(text).toContain(difference.olderQuote);
    expect(text).toContain(difference.newQuote);
    expect(text).toContain("they can be wrong");
    expect(decisionDifferenceText([])).toBeNull();
    expect(decisionRestartText(AT)).toContain(`${AT} [decision_comparison_restarted]`);
  });
});

const UNREADABLE = "not a database, but long enough to be read as one ".repeat(40);
const storePath = (root: string) => join(root, ".lervo/state/decision-comparisons.sqlite");
async function unreadableStore() {
  const root = await evidenceRoot();
  await mkdir(join(root, ".lervo/state"), { recursive: true });
  await writeFile(storePath(root), UNREADABLE);
  return { root, path: storePath(root) };
}

describe("the comparison store (ADR-0930)", () => {
  it("tells one pair once, and again after the older record changed", async () => {
    const { store, pair } = await comparedStore();
    expect(store.tell(pair.record, pair.older, AT)).toBe(true);
    expect(store.tell(pair.record, pair.older, AT)).toBe(false);
    expect(store.settledRecords()).toEqual(new Set([pair.record]));
    store.reopen(pair, "sha256:changed");
    expect(store.settledRecords()).toEqual(new Set());
    expect(store.tell(pair.record, pair.older, AT)).toBe(true);
  });

  it("forgets an old draft's answers, and keeps a merged record's", async () => {
    const { store, pair } = await comparedStore();
    store.forgetDrafts(AT);
    expect(store.pairs(pair.record)).toHaveLength(1);
    store.replaceMergedTexts([merged(NEWER, pair.record)], []);
    store.forgetDrafts("2027-02-01T00:00:00.000Z");
    expect(store.pairs(pair.record)).toHaveLength(1);
    // A document without a decision keeps no draft either.
    store.replaceMergedTexts([merged("docs/notes.md", null)], [NEWER]);
    store.forgetDrafts("2027-02-01T00:00:00.000Z");
    expect(store.comparison(pair.record)).toBeNull();
    expect(store.pairs(pair.record)).toEqual([]);
  });

  it.each([
    ["picked", false],
    ["differs_once", true],
    ["differs", true],
    ["same", true],
    ["unrelated", true],
    ["unknown", true],
  ] as [DecisionPairState, boolean][])(
    "finds a pair %s whose older record changed: %s",
    async (state, found) => {
      const { store, comparison, pair } = await comparedStore();
      store.save(comparison, [{ ...pair, state }]);
      const changed = () => store.changedPairs().map(({ olderHash }) => olderHash);
      expect(changed()).toEqual([]);
      store.replaceMergedTexts([merged(OLDER, pair.olderHash)], []);
      expect(changed()).toEqual([]);
      store.replaceMergedTexts([merged(OLDER, null)], []);
      expect(changed()).toEqual([]);
      store.replaceMergedTexts([merged(OLDER, "sha256:changed")], []);
      expect(changed()).toEqual(found ? ["sha256:changed"] : []);
    },
  );

  it("lists a draft with its base only once it is merged", async () => {
    const { store, comparison, pair } = await comparedStore();
    store.replaceMergedTexts([merged(NEWER, pair.record)], []);
    expect(store.mergedDrafts()).toEqual([]);
    store.save({ ...comparison, pickedBase: "c1" });
    expect(store.mergedDrafts()).toMatchObject([{ record: pair.record, pickedBase: "c1" }]);
    store.replaceMergedTexts([], [NEWER]);
    expect(store.mergedDrafts()).toEqual([]);
  });

  it("restores a checkout's requests once, and says what it lost once", async () => {
    const store = openDecisionComparisonStore(await evidenceRoot(), "create", opened)!;
    onTestFinished(() => store.close());
    const entry = (checkout: string, path: string, blob = "b1") => ({
      checkout,
      path,
      blob,
      requestedAt: AT,
    });
    // A commit that could not list the records asked about one of them first.
    store.request(entry("/checkout", NEWER, "newer"));
    expect(store.lostRequests("/checkout")).toBeNull();
    const entries = [entry("/checkout", NEWER), entry("/checkout", OLDER)];
    expect(store.restore("/checkout", entries, new Set([NEWER]))).toBe(1);
    expect(
      store
        .requests("/checkout")
        .map(({ blob }) => blob)
        .sort(),
    ).toEqual(["b1", "newer"]);
    store.settleRequest(entry("/checkout", OLDER));
    expect(store.restore("/checkout", entries, new Set([NEWER]))).toBe(1);
    expect(store.requests("/checkout")).toHaveLength(1);
    expect([store.tellRestart("/checkout", AT), store.tellRestart("/checkout", AT)]).toEqual([
      true,
      false,
    ]);
    expect(store.restore("/other", [])).toBe(0);
    expect(store.restore("/third", [entry("/third", NEWER), entry("/third", OLDER)])).toBe(2);
    expect(store.unlistedHead("/checkout")).toBeNull();
    store.noteUnlisted("/checkout", "c1");
    store.noteUnlisted("/checkout", "c2");
    expect([store.unlistedHead("/checkout"), store.unlistedHead("/other")]).toEqual(["c1", null]);
    expect(store.tellRestart("/other", AT)).toBe(false);
  });

  it("keeps a request replaced while its older version was being settled", async () => {
    const { store } = await comparedStore();
    const [first] = store.requests("/checkout");
    store.request({ ...first!, blob: "b2" });
    store.settleRequest(first!);
    expect(store.requests("/checkout").map(({ blob }) => blob)).toEqual(["b2"]);
  });

  it("leaves an unreadable file alone while another process replaces it", async () => {
    const { root, path } = await unreadableStore();
    const lock = new DatabaseSync(`${path}.restart-lock`);
    onTestFinished(() => lock.close());
    lock.exec("BEGIN IMMEDIATE");
    const open = () => openDecisionComparisonStore(root, "create", { ...opened, lockWaitMs: 1 });
    expect(open).toThrow("locked");
    expect(await readFile(path, "utf8")).toBe(UNREADABLE);
    lock.exec("ROLLBACK");
    const store = open()!;
    onTestFinished(() => store.close());
    expect(store.restartedAt()).toBe(AT);
  });

  it("keeps what another process asked for while this one waited to replace the file", async () => {
    const { root, path } = await unreadableStore();
    const other = await evidenceRoot();
    const started = openDecisionComparisonStore(other, "create", opened)!;
    started.request({ checkout: "/other", path: NEWER, blob: "b1", requestedAt: AT });
    started.close();
    // The worker holds the lock, and puts its own store in place while this thread waits.
    const worker = new Worker(
      `const { workerData: w, parentPort } = require("node:worker_threads");
       const lock = new (require("node:sqlite").DatabaseSync)(w.path + ".restart-lock");
       lock.exec("BEGIN IMMEDIATE");
       parentPort.postMessage("held");
       setTimeout(() => { require("node:fs").copyFileSync(w.from, w.path); lock.close(); }, 200);`,
      { eval: true, workerData: { path, from: storePath(other) } },
    );
    onTestFinished(async () => void (await worker.terminate()));
    await once(worker, "message");
    const store = openDecisionComparisonStore(root, "create", { ...opened, lockWaitMs: 10_000 })!;
    onTestFinished(() => store.close());
    expect(store.requests("/other")).toHaveLength(1);
    expect(store.restartedAt()).toBeNull();
  });

  it("starts an unreadable file again, and refuses another version's store unchanged", async () => {
    const root = await evidenceRoot();
    expect(openDecisionComparisonStore(root, "existing", opened)).toBeNull();
    openDecisionComparisonStore(root, "create", opened)!.close();
    const path = storePath(root);
    await writeFile(path, UNREADABLE);
    const again = openDecisionComparisonStore(root, "existing", opened)!;
    expect(again.comparisons()).toEqual([]);
    expect(again.restartedAt()).toBe(AT);
    again.close();
    const database = new DatabaseSync(path);
    database.exec("PRAGMA user_version = 99");
    database.close();
    expect(() => openDecisionComparisonStore(root, "existing", opened)).toThrow("version 99");
    const kept = new DatabaseSync(path);
    expect(kept.prepare("PRAGMA user_version").get()).toEqual({ user_version: 99 });
    kept.close();
  });
});

describe("the repository's report (ADR-0930)", () => {
  it("counts what was compared, and never counts an uncompared record as agreeing", async () => {
    const { store, pair } = await comparedStore();
    store.replaceMergedTexts([merged(NEWER, pair.record), merged(OLDER, pair.olderHash)], []);
    expect(reportedDecisionPaths(store).sort()).toEqual([OLDER, NEWER]);
    const files: Record<string, string> = { [OLDER]: olderText(), [NEWER]: newerText() };
    const report = decisionComparisonReport(store, (path) => files[path] ?? null);
    expect(report).toMatchObject({ records: 2, compared: 1, calls: 3, tokens: 900 });
    expect(report.unmeasuredCalls).toBe(1);
    expect(report.pairs).toMatchObject({ differs: 1, same: 0, unknown: 0 });
    expect(report.differences).toEqual([{ recordPath: NEWER, pair }]);
  });

  it("names a difference as unknown when the default branch lost a record of it", async () => {
    const { store, pair } = await comparedStore();
    store.replaceMergedTexts([merged(NEWER, pair.record)], []);
    const report = decisionComparisonReport(store, (path) => (path === NEWER ? newerText() : null));
    expect(report).toMatchObject({ compared: 0, unanswered: 1, differences: [] });
    expect(report.unknown).toMatchObject([{ path: NEWER, older: OLDER }]);
    expect(report.unknown[0]!.reason).toContain(OLDER);
  });
});
