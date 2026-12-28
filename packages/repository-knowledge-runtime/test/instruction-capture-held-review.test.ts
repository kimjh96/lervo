// ADR-0710: held capture items that say what a rule in force already says, or only settle one piece
// of work's choice (ADR-0702 decision 2), close with a named reason after one governed review, and
// are never held or reviewed again. The held texts mirror lervo's of 2026-12-03: three rephrasings
// of one stored rule and the color of one mention pill.
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  defaultRepositoryKnowledgePolicy,
  inspectDurableInstructionCatalog,
  measureProcessCost,
  type RepositoryKnowledgeScan,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { admittedBackgroundContext } from "../src/background-provider.js";
import { coveringRules, reviewHeldCaptures } from "../src/instruction-capture-held-review.js";

import {
  holdOwnerRule,
  pruneHeldOwnerRules,
  readClosedHeldCaptures,
  readHeldCaptures,
  recordHeldOwnerRuleReview,
  reopenClosedHeldCapture,
} from "../src/instruction-capture-held-rule.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";
import { openAdmissionDatabase } from "../src/provider-admission-database.js";
import {
  emptyInstructionCaptureState,
  readInstructionCaptureState,
  writeInstructionCaptureState,
  type HeldCapture,
} from "../src/instruction-capture-state.js";
import { fixture } from "./fixture.js";
import { installInstructionCaptureProvider } from "./instruction-capture-provider.js";

const opened: Array<{ storage: { close(): Promise<void> }; directory: string }> = [];
afterEach(async () => {
  for (const f of opened.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const at = (time: string) => new Date(`2026-12-04T${time}:00.000Z`);
const REPHRASINGS = [
  "Keep ADE changes within the design system and guard audited breaches with CI checks",
  "Keep every Lervo ADE change within the ADE design system and craft principles",
  "Keep every Lervo ADE change within the design system and craft principles, enforced by review",
];
const PILL = "ADE unbacked agent mentions use the backed mention pill in the failed color";
const OPEN = "Name every background stage in the cycle report";

async function reviewFixture(plan: Record<string, unknown>) {
  const base = await fixture(true, false, false, 0, 4);
  opened.push(base);
  const providerDirectory = resolve(base.directory, "capture-provider");
  const executable = await installInstructionCaptureProvider(providerDirectory);
  await writeFile(
    resolve(providerDirectory, "held-capture-review-plan.json"),
    JSON.stringify(plan),
  );
  const calls = async () =>
    (
      await readFile(resolve(providerDirectory, "instruction-capture-calls.jsonl"), "utf8").catch(
        () => "",
      )
    )
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { task: string; heldCount?: number });
  const context = (now: Date, live = false) => ({
    storage: base.storage,
    provider: "claude" as const,
    executable,
    admissionDirectory: base.admissionDirectory,
    signal: new AbortController().signal,
    liveWorkPending: async () => live,
    now: () => now,
  });
  const cycle = (now: Date, live = false) => runInstructionCaptureCycle(context(now, live));
  // The provider CLI is admitted as before any foreground turn, so a later call may take a share.
  const admitProvider = () =>
    admittedBackgroundContext({
      storage: base.storage,
      provider: "claude",
      executable,
      admissionDirectory: base.admissionDirectory,
      liveWorkPending: async () => false,
    });
  return {
    root: base.root,
    admissionDirectory: base.admissionDirectory,
    calls,
    context,
    cycle,
    admitProvider,
  };
}

/** When the host last granted the owner-turns share class a call, or null when it never did. */
async function ownerTurnsGrantedAt(directory: string): Promise<number | null> {
  const db = await openAdmissionDatabase(directory);
  try {
    const row = db
      .prepare("SELECT granted_at FROM foreground_share_classes WHERE share_class=?")
      .get("owner_turns") as { granted_at: number | null } | undefined;
    return row?.granted_at ?? null;
  } finally {
    db.close();
  }
}

/** Three rephrasings and one open rule held as files, and the pill color held by a cycle. */
async function holdLervosItems(root: string) {
  for (const title of [...REPHRASINGS, OPEN])
    await holdOwnerRule(root, {
      proposed: { title, statement: `${title}.` },
      reasonIds: ["owner_words_not_found"],
      now: at("00:00"),
    });
  const decision: HeldCapture = {
    captureId: `kcap_${"d".repeat(24)}`,
    kind: "decision",
    source: "conversation",
    title: PILL,
    statement: `${PILL}.`,
    subjectKey: "ade.mention-pill",
    summaryHash: `sha256:${"0".repeat(64)}`,
    capturedAt: at("00:01").toISOString(),
  };
  await writeInstructionCaptureState(
    root,
    { ...emptyInstructionCaptureState(), held: [decision] },
    at("00:01"),
  );
}

describe("held-capture review (ADR-0710)", () => {
  it(
    "closes rephrasings of a stored rule and a feature choice with a named reason, once",
    { timeout: 60_000 },
    async () => {
      const f = await reviewFixture({
        ...Object.fromEntries(
          REPHRASINGS.map((title) => [title, { verdict: "covered", coveredBy: "AGENTS.md" }]),
        ),
        [PILL]: { verdict: "work_decision" },
      });
      await holdLervosItems(f.root);

      expect(await f.cycle(at("01:00"))).toMatchObject({
        status: "completed",
        assessedCount: 0,
        heldClosedCount: 4,
        deferred: null,
      });
      // One governed call reads every held item together.
      expect(await f.calls()).toEqual([
        expect.objectContaining({ task: "held_capture_review", heldCount: 5 }),
      ]);
      const held = await readHeldCaptures(f.root);
      expect(held.map((entry) => entry.title)).toEqual([OPEN]);
      expect(held[0]!.reviewed).toMatchObject({ verdict: "open", at: at("01:00").toISOString() });
      const closed = await readClosedHeldCaptures(f.root);
      expect(closed.map((entry) => [entry.title, entry.closed!.reasonId]).sort()).toEqual(
        [
          ...REPHRASINGS.map((title) => [title, "covered_by:AGENTS.md"]),
          [PILL, "feature_decision_not_rule"],
        ].sort(),
      );
      const state = await readInstructionCaptureState(f.root);
      expect(state.held).toEqual([]);
      expect(state.budget.assessmentsToday).toBe(1);

      // Not retried: the open item was judged against these rules, and a closed one is never held
      // again, even when an agent submits the same text once more.
      expect(
        await holdOwnerRule(f.root, {
          proposed: { title: REPHRASINGS[0]!, statement: `${REPHRASINGS[0]!}.` },
          reasonIds: ["owner_words_not_found"],
          now: at("02:00"),
        }),
      ).toMatch(/^kcap_/u);
      expect((await readHeldCaptures(f.root)).map((entry) => entry.title)).toEqual([OPEN]);
      expect(await f.cycle(at("02:00"))).toEqual({ status: "idle" });
      // A day later the open item is due again, but the rules did not change, so nothing is spent,
      // and its day starts over, so the next cycle does not read the catalog for it again.
      const nextDay = new Date("2026-12-05T02:00:00.000Z");
      await f.cycle(nextDay);
      expect(await f.calls()).toHaveLength(1);
      expect((await readInstructionCaptureState(f.root)).budget.assessmentsToday).toBe(0);
      expect((await readHeldCaptures(f.root))[0]!.reviewed).toMatchObject({
        verdict: "open",
        at: nextDay.toISOString(),
      });
      expect(await f.cycle(new Date("2026-12-05T03:00:00.000Z"))).toEqual({ status: "idle" });
    },
  );

  it(
    "keeps every item held when the review fails, and tries again only after an hour",
    { timeout: 60_000 },
    async () => {
      const f = await reviewFixture({ fail: true });
      await holdLervosItems(f.root);

      expect(await f.cycle(at("01:00"))).toMatchObject({ heldClosedCount: 0, deferred: null });
      const held = await readHeldCaptures(f.root);
      expect(held).toHaveLength(5);
      expect(held.every((entry) => entry.reviewed?.verdict === "failed")).toBe(true);
      expect(await readClosedHeldCaptures(f.root)).toEqual([]);
      expect(await f.cycle(at("01:30"))).toEqual({ status: "idle" });
      await f.cycle(at("02:01"));
      expect((await f.calls()).filter((call) => call.task === "held_capture_review")).toHaveLength(
        2,
      );
    },
  );

  // pli_d7c085ae: axli's resident read the whole catalog each busy cycle for a review the foreground
  // then deferred, 39 of 40 cycles and 101 s of CPU, with nothing recorded to stop the next read.
  it(
    "reads no catalog for a review the foreground defers, and reads it once admitted",
    { timeout: 60_000 },
    async () => {
      const f = await reviewFixture({ [PILL]: { verdict: "work_decision" } });
      await holdLervosItems(f.root);
      await f.admitProvider();
      // While a turn runs, another repository's call is in flight, so the review yields.
      const other = await acquireKnowledgeProviderAdmission({
        repositoryRoot: "/repo/other",
        provider: "claude",
        liveWorkPending: async () => false,
        directory: f.admissionDirectory,
      });
      expect(other).not.toBeNull();
      let yielded;
      try {
        yielded = await measureProcessCost(() => f.cycle(at("01:00"), true));
      } finally {
        await other?.release();
      }
      expect(yielded.value).toMatchObject({
        status: "completed",
        heldClosedCount: 0,
        deferred: "knowledge_foreground_yield",
      });
      expect(yielded.cost.scopes.scan).toBeUndefined();
      expect(await f.calls()).toEqual([]);
      // Nothing is marked reviewed, so the deferred review is asked for again, not a day later.
      expect((await readHeldCaptures(f.root)).every((entry) => entry.reviewed === undefined)).toBe(
        true,
      );
      // Once that call ends, the review takes the foreground share and reads the catalog.
      const admitted = await measureProcessCost(() => f.cycle(at("01:01"), true));
      expect(admitted.value).toMatchObject({ heldClosedCount: 1, deferred: null });
      expect(admitted.cost.scopes.scan?.calls).toBeGreaterThan(0);
      expect(await f.calls()).toEqual([
        expect.objectContaining({ task: "held_capture_review", heldCount: 5 }),
      ]);
    },
  );

  // pli_d7c085ae: a cycle that has owner turns queued still reviews held items after them, and must
  // not read the catalog, nor take a provider call, for items none of which can be due.
  it("reads no catalog while no held item is due", { timeout: 60_000 }, async () => {
    const f = await reviewFixture({ [PILL]: { verdict: "work_decision" } });
    await holdLervosItems(f.root);
    await f.cycle(at("01:00"));
    expect((await readHeldCaptures(f.root)).map((entry) => entry.reviewed?.verdict)).toEqual(
      Array.from({ length: 4 }, () => "open"),
    );
    let reads = 0;
    const review = await reviewHeldCaptures({
      context: f.context(at("02:00")),
      readCatalog: () => {
        reads += 1;
        return Promise.reject(new Error("the catalog is not read"));
      },
      state: await readInstructionCaptureState(f.root),
      now: at("02:00"),
    });
    expect(review).toEqual({ status: "idle" });
    expect(reads).toBe(0);
  });

  it("spends no foreground share on a review that needs no call", { timeout: 60_000 }, async () => {
    const f = await reviewFixture({ [PILL]: { verdict: "work_decision" } });
    await holdLervosItems(f.root);
    await f.cycle(at("01:00"));
    expect(await f.calls()).toHaveLength(1);
    await f.admitProvider();
    // A day later the open items are due by date, but the rules did not change: no call is needed.
    await f.cycle(new Date("2026-12-05T02:00:00.000Z"), true);
    expect(await f.calls()).toHaveLength(1);
    // The share admitted the review, which gave its grant back: owner turns were never served.
    expect(await ownerTurnsGrantedAt(f.admissionDirectory)).toBeNull();
  });

  it("spends the foreground share on a review that calls", { timeout: 60_000 }, async () => {
    const f = await reviewFixture({ [PILL]: { verdict: "work_decision" } });
    await holdLervosItems(f.root);
    await f.admitProvider();
    await f.cycle(at("01:00"), true);
    expect(await f.calls()).toEqual([
      expect.objectContaining({ task: "held_capture_review", heldCount: 5 }),
    ]);
    // The call kept its grant, so owner turns count as served in the class order.
    expect(await ownerTurnsGrantedAt(f.admissionDirectory)).not.toBeNull();
  });

  it("keeps the record of a closed rule for 30 days, then removes it", async () => {
    const f = await reviewFixture({
      [REPHRASINGS[0]!]: { verdict: "covered", coveredBy: "AGENTS.md" },
    });
    await holdOwnerRule(f.root, {
      proposed: { title: REPHRASINGS[0]!, statement: `${REPHRASINGS[0]!}.` },
      reasonIds: ["owner_words_not_found"],
      now: at("00:00"),
    });
    await f.cycle(at("01:00"));
    await pruneHeldOwnerRules(f.root, new Date("2027-01-03T00:59:00.000Z"));
    expect(await readClosedHeldCaptures(f.root)).toHaveLength(1);
    await pruneHeldOwnerRules(f.root, new Date("2027-01-03T01:00:00.000Z"));
    expect(await readClosedHeldCaptures(f.root)).toEqual([]);
  });

  it("keeps only the newest 64 records of closed rules", async () => {
    const f = await reviewFixture({});
    for (let index = 0; index < 65; index += 1) {
      const captureId = (await holdOwnerRule(f.root, {
        proposed: { title: `Rule ${index}`, statement: `Statement ${index}.` },
        reasonIds: ["owner_words_not_found"],
        now: at("00:00"),
      }))!;
      await recordHeldOwnerRuleReview(f.root, captureId, {
        closed: {
          at: new Date(at("00:00").getTime() + index * 60_000).toISOString(),
          reasonId: "feature_decision_not_rule",
        },
      });
    }
    await pruneHeldOwnerRules(f.root, at("03:00"));
    const closed = await readClosedHeldCaptures(f.root);
    expect(closed).toHaveLength(64);
    expect(closed.map((entry) => entry.title)).not.toContain("Rule 0");
  });

  // Bora's finding on #1087: past the 64 KiB text budget the catalog names an old rule by its title
  // line, and the review must never judge an item covered by a title alone.
  it("offers each covering rule with its text, never only the title the catalog kept", async () => {
    const f = await reviewFixture({});
    const ownerRules = Array.from({ length: 40 }, (_, index) => {
      const id = index.toString(16).padStart(24, "0");
      return {
        path: `docs/instructions/generated/rule_${id}.md`,
        content: `# Rule ${index}\n\n${"Keep the ADE within its design system. ".repeat(50)}`,
        version: index + 1,
      };
    });
    const catalog = inspectDurableInstructionCatalog({
      policy: defaultRepositoryKnowledgePolicy,
      scan: { sources: [], snapshotId: "snap_held_review" } as unknown as RepositoryKnowledgeScan,
      ownerRules,
    });
    const oldest = ownerRules[0]!.path;
    // The catalog itself carries only the oldest rule's title line.
    expect(
      catalog.semanticCatalog.canonicalInstructions.entries.find((entry) => entry.path === oldest)
        ?.excerpt,
    ).toBe("# Rule 0");
    // The review is offered its whole text, as it is under 2 KiB.
    const offered = (await coveringRules(f.root, catalog)).find((rule) => rule.path === oldest);
    expect(offered?.excerpt).toBe(ownerRules[0]!.content);
  });

  // Bora's note on #1087: a wrong close is never final. A reopened item is held again, and no
  // review closes it again, whether it was a held-rule file or an entry of the state's list.
  it("reopens a closed item, held again and never closed by a review again", async () => {
    const f = await reviewFixture({
      ...Object.fromEntries(
        REPHRASINGS.map((title) => [title, { verdict: "covered", coveredBy: "AGENTS.md" }]),
      ),
      [PILL]: { verdict: "work_decision" },
    });
    await holdLervosItems(f.root);
    const state = await readInstructionCaptureState(f.root);
    const removeAfter = "2026-12-20T00:00:00.000Z";
    const leaving = state.held.map((entry) => ({ ...entry, removeAfter }));
    await writeInstructionCaptureState(f.root, { ...state, held: leaving }, at("00:30"));
    await f.cycle(at("01:00"));
    const closed = await readClosedHeldCaptures(f.root);
    const rule = closed.find((entry) => entry.title === REPHRASINGS[0])!;
    const decision = closed.find((entry) => entry.title === PILL)!;
    for (const entry of [rule, decision])
      expect(await reopenClosedHeldCapture(f.root, entry.captureId, at("02:00"))).toBe(true);
    expect(await reopenClosedHeldCapture(f.root, rule.captureId, at("02:00"))).toBe(false);
    const held = await readHeldCaptures(f.root);
    expect(held.map((entry) => entry.title).sort()).toEqual([OPEN, PILL, REPHRASINGS[0]].sort());
    expect(held.find((entry) => entry.title === PILL)).toMatchObject({
      reopenedAt: at("02:00").toISOString(),
      // When the owner's words were first captured stays; the 30 days start again at 02:00.
      capturedAt: decision.capturedAt,
    });
    expect(held.find((entry) => entry.title === PILL)).not.toHaveProperty("closed");
    // Its new 30 days have a removal date of their own.
    expect(held.find((entry) => entry.title === PILL)).not.toHaveProperty("removeAfter");
    // The review still says covered and work_decision, but never sees the reopened two again.
    await f.cycle(new Date("2026-12-06T02:00:00.000Z"));
    expect((await f.calls()).filter((call) => call.task === "held_capture_review")).toHaveLength(1);
    expect((await readHeldCaptures(f.root)).map((entry) => entry.title).sort()).toEqual(
      [OPEN, PILL, REPHRASINGS[0]].sort(),
    );
  });
});
