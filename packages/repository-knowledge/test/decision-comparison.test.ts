import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  parseDecisionConfirmation,
  parseDecisionJudgment,
  parseDecisionPick,
} from "../src/decision-comparison-contract.js";
import {
  checkoutDecisionComparisons,
  decisionDifferenceText,
} from "../src/decision-comparison-notice.js";
import { decisionComparisonReport } from "../src/decision-comparison-report.js";
import {
  openDecisionComparisonStore,
  type DecisionComparison,
  type DecisionPair,
} from "../src/decision-comparison-store.js";
import { decisionChangeDeclared, decisionTextHash } from "../src/decision-record-text.js";

const AT = "2026-12-24T00:00:00.000Z";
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

describe("the text that names a decision (ADR-0928)", () => {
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

describe("reading a model's answer (ADR-0928)", () => {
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

async function comparedStore() {
  const store = openDecisionComparisonStore(await evidenceRoot(), "create")!;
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

describe("what a checkout is told (ADR-0928)", () => {
  const read = (files: Record<string, string>) => (path: string) => files[path] ?? null;
  const files = { [OLDER]: olderText(), [NEWER]: newerText() };

  it("shows an undeclared difference until it is declared, changed, or kept", async () => {
    const { store, pair } = await comparedStore();
    const found = (now: Record<string, string>, checkout = "/checkout") =>
      checkoutDecisionComparisons({ store, checkout, read: read(now) });
    expect(found(files)).toEqual({ differences: [{ recordPath: NEWER, pair }], waiting: [] });
    expect(found(files, "/other")).toEqual({ differences: [], waiting: [] });
    // Declared.
    const declared = newerText("Amends: [ADR-0001](0001-wait.md)\n");
    expect(found({ ...files, [NEWER]: declared }).differences).toEqual([]);
    // The older record no longer says it.
    const settledOlder = olderText().replace("ten minutes", "one minute");
    expect(found({ ...files, [OLDER]: settledOlder }).differences).toEqual([]);
    // A changed decision has no answer yet, so it waits instead of reading as agreeing.
    expect(found({ ...files, [NEWER]: newerText("", "A caller waits one minute. Once.") })).toEqual(
      {
        differences: [],
        waiting: [{ path: NEWER, reason: null }],
      },
    );
    store.keep({ ...pair, recordPath: NEWER, reason: "two callers", keptAt: AT });
    expect(found(files).differences).toEqual([]);
  });

  it("names both statements, and says that the answers can be wrong", async () => {
    const { pair } = await comparedStore();
    const text = decisionDifferenceText([{ recordPath: NEWER, pair }])!;
    expect(text).toContain(difference.olderQuote);
    expect(text).toContain(difference.newQuote);
    expect(text).toContain("they can be wrong");
    expect(decisionDifferenceText([])).toBeNull();
  });
});

describe("the comparison store (ADR-0928)", () => {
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
    store.noteDecisionHash(NEWER, "sha256:content", pair.record);
    store.forgetDrafts("2027-02-01T00:00:00.000Z");
    expect(store.pairs(pair.record)).toHaveLength(1);
    store.dropDecisionHash(NEWER);
    store.forgetDrafts("2027-02-01T00:00:00.000Z");
    expect(store.comparison(pair.record)).toBeNull();
    expect(store.pairs(pair.record)).toEqual([]);
  });

  it("keeps a request replaced while its older version was being settled", async () => {
    const { store } = await comparedStore();
    const [first] = store.requests("/checkout");
    store.request({ ...first!, blob: "b2" });
    store.settleRequest(first!);
    expect(store.requests("/checkout").map(({ blob }) => blob)).toEqual(["b2"]);
  });

  it("starts an unreadable file again, and refuses another version's store unchanged", async () => {
    const root = await evidenceRoot();
    expect(openDecisionComparisonStore(root, "existing")).toBeNull();
    openDecisionComparisonStore(root, "create")!.close();
    const path = join(root, ".lervo/state/decision-comparisons.sqlite");
    await writeFile(path, "not a database, but long enough to be read as one ".repeat(40));
    const again = openDecisionComparisonStore(root, "existing")!;
    expect(again.comparisons()).toEqual([]);
    again.close();
    const database = new DatabaseSync(path);
    database.exec("PRAGMA user_version = 99");
    database.close();
    expect(() => openDecisionComparisonStore(root, "existing")).toThrow("version 99");
    const kept = new DatabaseSync(path);
    expect(kept.prepare("PRAGMA user_version").get()).toEqual({ user_version: 99 });
    kept.close();
  });
});

describe("the repository's report (ADR-0928)", () => {
  it("counts what was compared, and never counts an uncompared record as agreeing", async () => {
    const { store, pair } = await comparedStore();
    store.noteDecisionHash(NEWER, "sha256:newer", pair.record);
    store.noteDecisionHash(OLDER, "sha256:older", pair.olderHash);
    const files: Record<string, string> = { [OLDER]: olderText(), [NEWER]: newerText() };
    const report = decisionComparisonReport(store, (path) => files[path] ?? null);
    expect(report).toMatchObject({ records: 2, compared: 1, calls: 3, tokens: 900 });
    expect(report.unmeasuredCalls).toBe(1);
    expect(report.pairs).toMatchObject({ differs: 1, same: 0, unknown: 0 });
    expect(report.differences).toEqual([{ recordPath: NEWER, pair }]);
  });
});
