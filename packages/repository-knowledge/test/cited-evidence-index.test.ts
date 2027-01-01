import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { computeEventHash } from "@lervo/event-contract";
import type { EventEnvelope, VerificationSuite } from "@lervo/schemas";
import type { ListEventsOptions } from "@lervo/storage-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { heldByEvidenceIndex } from "../src/cited-evidence-index.js";
import { evidenceUnitOf } from "../src/evidence-unit.js";
import { MAX_EVENT_BYTES } from "../src/execution-event-evidence.js";
import { executionPagesBounds, executionPageStarts } from "../src/execution-event-pages.js";
import { EXECUTION_EVIDENCE_WINDOW_PATH } from "../src/execution-evidence-window-file.js";
import { heldByCarriedWindow } from "../src/execution-window-units.js";
import { newestRunStart } from "../src/newest-run.js";
import { collectExecutionEventSourcePages } from "../src/paged-execution-event-source.js";
import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";
import type { CitedUnits } from "../src/scan-unit-lookup.js";
import { SupplementalEvidenceUnits } from "../src/supplemental-evidence-units.js";
import type { RepositorySupplementalSource } from "../src/types.js";
import { MAX_RESULTS } from "../src/verification-completions.js";
import { MAX_TOTAL_RESULT_BYTES } from "../src/verification-result-reading.js";
import { collectVerificationResultSources } from "../src/verification-source.js";
import { completedVerification } from "./completed-verification-fixture.js";

const PROJECT = "prj_citedevidence";
const LIMITS = defaultRepositoryKnowledgePolicy.limits;
type Limits = typeof LIMITS;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-cited-evidence-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A store that counts what each read returns, and the CAS originals its completions name. */
class Store {
  readonly rows: EventEnvelope[] = [];
  readonly originals = new Map<string, Uint8Array>();
  readonly suites = new Map<string, VerificationSuite>();
  reads = { events: 0, originals: 0 };
  /** What a read of an original waits for. */
  ready: Promise<void> = Promise.resolve();

  add(type: EventEnvelope["type"], payload: Record<string, unknown>, occurredAt?: string): void {
    const seq = this.rows.length + 1;
    const body: Omit<EventEnvelope, "eventHash"> = {
      eventId: `evt_cited${String(seq).padStart(8, "0")}`,
      projectId: PROJECT,
      runId: "run_cited",
      sessionId: "ses_cited",
      seq,
      type,
      occurredAt: occurredAt ?? "2026-12-31T00:00:00.000Z",
      actor: { kind: "user" },
      schemaVersion: 1,
      policyVersion: `sha256:${"b".repeat(64)}`,
      payload,
      previousHash: this.rows.at(-1)?.eventHash ?? null,
    };
    this.rows.push({ ...body, eventHash: computeEventHash(body) });
  }

  executed(documentBytes = 0): void {
    this.add("context.selected", { documentId: "a".repeat(documentBytes) });
  }

  completed(index: number, change: Record<string, unknown> = {}): void {
    const { suite, bytes, event } = completedVerification(index);
    this.suites.set(suite.suiteId, suite);
    this.originals.set(String(event.payload.resultContentHash).slice("sha256:".length), bytes);
    this.add("verification.completed", { ...event.payload, ...change }, event.occurredAt);
  }

  readonly events = {
    latest: () => this.rows.at(-1) ?? null,
    get: (eventId: string) => this.rows.find((row) => row.eventId === eventId) ?? null,
    list: (options: ListEventsOptions = {}) =>
      this.returned(
        this.rows
          .slice(options.afterSeq ?? 0)
          .filter(({ type }) => options.types?.includes(type) ?? true)
          .slice(0, options.limit ?? 1_000),
      ),
    listNewestFirst: (options: { types: readonly string[]; beforeSeq?: number; limit?: number }) =>
      this.returned(
        this.rows
          .slice(0, (options.beforeSeq ?? Infinity) - 1)
          .filter(({ type }) => options.types.includes(type))
          .reverse()
          .slice(0, options.limit ?? 100),
      ),
  };

  readonly artifacts = {
    get: async (uri: string) => {
      this.reads.originals += 1;
      const original = this.originals.get(uri.slice("lervo-cas://sha256/".length));
      await this.ready;
      if (original === undefined)
        throw Object.assign(new Error("gone"), { name: "CasError", code: "not_found" });
      return original;
    },
  };

  readonly loadSuite = (suiteId: string) => Promise.resolve(this.suites.get(suiteId) ?? null);

  private returned(page: EventEnvelope[]): EventEnvelope[] {
    this.reads.events += page.length;
    return page;
  }
}

const now = new Date("2026-12-31T01:00:00.000Z");

/** Every source of the store, read from its first event without any kept state. */
async function collected(store: Store, limits: Limits): Promise<RepositorySupplementalSource[]> {
  return [
    ...(await collectVerificationResultSources(store)),
    ...collectExecutionEventSourcePages({ events: store.events, limits }).flat(),
  ];
}

const asIndexed = (
  store: Store,
  asked: CitedUnits,
  limits: Limits = LIMITS,
  at: { now: Date; projectId: string } = { now, projectId: PROJECT },
) =>
  heldByEvidenceIndex({
    root,
    project: { projectId: at.projectId, limits },
    events: store.events,
    artifacts: store.artifacts,
    loadSuite: store.loadSuite,
    asked,
    now: at.now,
  });

/** Every unit and version the whole history could ever have given, beside some it never did. */
async function everything(store: Store, projectId = PROJECT): Promise<CitedUnits> {
  const roomy = { ...LIMITS, maxFiles: 100_000, maxTotalBytes: 1024 ** 3 };
  const sources = await collected(store, roomy);
  const results = [...store.originals.keys()].length;
  const all: CitedUnits = { versionIds: new Set(["uv_never"]), unitIds: new Set(["unit_never"]) };
  const sourcesOfAll = [
    ...sources,
    ...Array.from({ length: results }, (_, index) => verificationSource(index)),
  ];
  for (const source of sourcesOfAll) {
    for (const content of [source.content, `${source.content} written again`]) {
      const unit = evidenceUnitOf(projectId, { ...source, content });
      all.versionIds.add(unit.unitVersionId);
      all.unitIds.add(unit.unitId);
    }
  }
  return all;
}

const verificationSource = (index: number): RepositorySupplementalSource => {
  const { result, bytes } = completedVerification(index);
  return {
    path: `@verification/${result.verificationId}`,
    kind: "verification_result",
    classification: "ordinary",
    content: new TextDecoder().decode(bytes),
    origin: "verification_event_cas",
    unitKind: "verification",
    locator: `verification:${result.verificationId}`,
    title: `Verification ${result.suiteId}`,
    adapter: "verification-result-v1+event-cas",
  };
};

/** Asks the index for everything and expects the answer of the whole collections; returns it. */
async function answersAsCollected(store: Store, limits: Limits = LIMITS): Promise<CitedUnits> {
  const asked = await everything(store);
  const whole = new SupplementalEvidenceUnits(
    PROJECT,
    await collected(store, limits),
    limits.maxFileBytes,
  ).held(asked);
  const held = await asIndexed(store, asked, limits);
  expect(held).toEqual(whole);
  return whole;
}

const nothing: CitedUnits = { versionIds: new Set(), unitIds: new Set() };
const unitOnly = (unitId: string): CitedUnits => ({
  versionIds: new Set(),
  unitIds: new Set([unitId]),
});
const resultUnit = (index: number) => evidenceUnitOf(PROJECT, verificationSource(index)).unitId;

/** Changes the carried window's file as another program would. */
function edit(sql: string): void {
  const db = new DatabaseSync(resolve(root, EXECUTION_EVIDENCE_WINDOW_PATH));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

function rowsOf(table: "members" | "member_units"): number {
  const db = new DatabaseSync(resolve(root, EXECUTION_EVIDENCE_WINDOW_PATH), { readOnly: true });
  try {
    const counted = db.prepare(`SELECT count(*) AS rows FROM ${table}`).get() as { rows: number };
    return Number(counted.rows);
  } finally {
    db.close();
  }
}

describe("cited units answered from the evidence index (ADR-1199)", () => {
  it.each([
    ["no bound limits the window", LIMITS, LIMITS],
    ["the count does", { ...LIMITS, maxFiles: 40 }, { ...LIMITS, maxFiles: 40 }],
    ["the bytes do", { ...LIMITS, maxTotalBytes: 20_000 }, { ...LIMITS, maxTotalBytes: 20_000 }],
    ["the count does, of a window kept for more", { ...LIMITS, maxFiles: 40 }, LIMITS],
    ["the bytes do, of a window kept for more", { ...LIMITS, maxTotalBytes: 20_000 }, LIMITS],
  ])("answers as the whole collections do while %s", async (_, limits, kept) => {
    const store = new Store();
    store.executed();
    await asIndexed(store, nothing, kept);
    // A fixed linear congruential sequence, so a failure repeats.
    let state = 7;
    const below = (bound: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state % bound;
    };
    let results = 0;
    const answers = new Set<string>();
    for (let round = 0; round < 25; round += 1) {
      for (let count = below(20); count >= 0; count -= 1) {
        const kind = below(8);
        if (kind < 5) store.executed(below(600));
        else if (kind === 5) store.add("provider.process.observed", {});
        else if (kind === 6) store.completed(results++);
        else if (results > 0) store.completed(below(results));
      }
      answers.add([...(await answersAsCollected(store, limits)).unitIds].join());
    }
    expect(answers.size).toBeGreaterThan(20);
    // The units of members that left are gone with them.
    expect(rowsOf("member_units")).toBe(rowsOf("members"));
  });

  it("reads only the events that came since, and the originals of new and cited results", async () => {
    const store = new Store();
    for (let index = 0; index < 300; index += 1) store.executed(index);
    for (let index = 0; index < 6; index += 1) store.completed(index);
    await asIndexed(store, nothing);
    const cited = evidenceUnitOf(PROJECT, verificationSource(2));
    for (const [added, completed] of [
      [0, 0],
      [3, 0],
      [5, 1],
    ] as const) {
      for (let index = 0; index < added; index += 1) store.executed(index);
      for (let index = 0; index < completed; index += 1) store.completed(6);
      store.reads = { events: 0, originals: 0 };
      const asked = { versionIds: new Set([cited.unitVersionId]), unitIds: new Set<string>() };
      expect(await asIndexed(store, asked)).toEqual(asked);
      // A completion is read twice: in the walk of the log and by its type.
      expect(store.reads).toEqual({ events: added + 2 * completed, originals: completed + 1 });
    }
  });

  it("keeps the newest distinct results, within their count and their bytes", async () => {
    const store = new Store();
    for (let index = 0; index < MAX_RESULTS + 3; index += 1) store.completed(index);
    expect((await answersAsCollected(store)).unitIds.size).toBe(MAX_RESULTS);
    // One that had left the window completes again, and takes the place of the oldest.
    store.completed(0);
    store.completed(MAX_RESULTS + 3);
    const held = await answersAsCollected(store);
    expect(held.unitIds).toContain(evidenceUnitOf(PROJECT, verificationSource(0)).unitId);
    expect(held.unitIds).not.toContain(evidenceUnitOf(PROJECT, verificationSource(4)).unitId);
    // As if the newest results had filled the bytes that a collection keeps.
    edit(`UPDATE verification_units SET bytes = ${MAX_TOTAL_RESULT_BYTES} WHERE seq = 200`);
    const full = (await asIndexed(store, await everything(store)))!;
    expect(full.unitIds.size).toBe(store.rows.length - 200);
  });

  it("keeps the newest events that fill the byte limit exactly", async () => {
    const store = new Store();
    for (let index = 0; index < 5; index += 1) store.executed(index);
    await answersAsCollected(store);
    const newest = (await collected(store, LIMITS)).slice(-3);
    const maxTotalBytes = newest.reduce((sum, { content }) => sum + Buffer.byteLength(content), 0);
    const held = await answersAsCollected(store, { ...LIMITS, maxTotalBytes });
    expect(held.unitIds.size).toBe(newest.length);
  });

  it("answers from the store it is asked with after another stood in its place", async () => {
    const [first, second] = [new Store(), new Store()];
    for (const index of [5, 6]) first.completed(index);
    first.executed();
    await answersAsCollected(first);
    second.completed(0);
    for (let index = 0; index < 3; index += 1) second.executed(index);
    second.completed(1);
    await answersAsCollected(second);
    // One's row is replaced by a completion at the same position, the other's only by its removal.
    for (const index of [5, 6])
      expect(await asIndexed(second, unitOnly(resultUnit(index)))).toEqual(nothing);
  });

  it("leaves the rows that an ask for another project recorded in the meantime", async () => {
    const store = new Store();
    store.completed(0);
    await answersAsCollected(store);
    const held = () => {
      let release = () => {};
      store.ready = new Promise((resolve) => (release = resolve));
      return release;
    };
    const releaseOther = held();
    const other = asIndexed(store, nothing, LIMITS, { now, projectId: "prj_otherproject" });
    store.completed(1);
    const releaseMine = held();
    const mine = asIndexed(store, nothing);
    releaseOther();
    await other;
    releaseMine();
    await mine;
    await answersAsCollected(store);
  });

  it("makes its units again for another project", async () => {
    const store = new Store();
    store.executed();
    store.completed(0);
    await answersAsCollected(store);
    const other = { now, projectId: "prj_otherproject" };
    const asked = await everything(store, other.projectId);
    const held = (await asIndexed(store, asked, LIMITS, other))!;
    expect(held.unitIds.size).toBe(2);
    await answersAsCollected(store);
  });

  it("answers again after a whole walk or another build replaced the window", async () => {
    const store = new Store();
    for (let index = 0; index < 30; index += 1) store.executed(index);
    await answersAsCollected(store);
    const asked = await everything(store);
    const dayLater = { now: new Date(now.getTime() + 25 * 60 * 60 * 1_000), projectId: PROJECT };
    expect(await asIndexed(store, asked, LIMITS, dayLater)).toEqual(
      await answersAsCollected(store),
    );
    // The same members at other positions, whose units were never made.
    edit(`CREATE TEMP TABLE was AS SELECT event_id, type, content, content_hash FROM members
            ORDER BY position;
          DELETE FROM members;
          INSERT INTO members (event_id, type, content, content_hash) SELECT * FROM was;`);
    await answersAsCollected(store);
  });

  describe("leaves the answer to the whole collections", () => {
    it.each([
      ["a cited member that no longer reads as written", "UPDATE members SET content = 'x'"],
      ["the units of another member", "UPDATE member_units SET unit_id = unit_id || 'x'"],
    ])("for %s, and answers the next ask", async (_, sql) => {
      const store = new Store();
      for (let index = 0; index < 5; index += 1) store.executed(index);
      await answersAsCollected(store);
      // The newest member stays, or the window would not hold at all.
      edit(`${sql} WHERE position = 2`);
      const unit = (await collected(store, LIMITS))
        .map((source) => evidenceUnitOf(PROJECT, source))
        .at(1)!;
      const id = sql.includes("unit_id") ? `${unit.unitId}x` : unit.unitId;
      const asked = { versionIds: new Set<string>(), unitIds: new Set([id]) };
      expect(await asIndexed(store, asked)).toBeNull();
      collectExecutionEventSourcePages({
        events: store.events,
        limits: LIMITS,
        anchorRoot: root,
        now,
      });
      await answersAsCollected(store);
    });

    it("when a member was altered before its unit was made, whose own unit would not be found", async () => {
      const store = new Store();
      for (let index = 0; index < 5; index += 1) store.executed(index);
      const sources = collectExecutionEventSourcePages({
        ...{ events: store.events, limits: LIMITS, anchorRoot: root, now },
      }).flat();
      edit("UPDATE members SET content = content || ' ' WHERE position = 2");
      const { unitVersionId } = evidenceUnitOf(PROJECT, sources[1]!);
      const asked = { versionIds: new Set([unitVersionId]), unitIds: new Set<string>() };
      expect(await asIndexed(store, asked)).toBeNull();
    });

    it("when the window does not run through the asked event, or was kept for less", async () => {
      const store = new Store();
      for (let index = 0; index < 5; index += 1) store.executed(index);
      const kept = { ...LIMITS, maxFiles: 3 };
      await asIndexed(store, nothing, kept);
      const ask = (head: EventEnvelope, limits: Limits) =>
        heldByCarriedWindow({
          ...{ root, projectId: PROJECT, head, asked: nothing },
          bounds: executionPagesBounds(limits),
        });
      const through = store.rows.at(-1)!;
      expect(ask(through, kept)).toEqual(nothing);
      expect(ask(through, LIMITS)).toBe("window_does_not_hold");
      // As when a lock kept the window from being brought through a new event.
      store.executed();
      expect(ask(store.rows.at(-1)!, kept)).toBe("window_does_not_hold");
      expect(rowsOf("member_units")).toBe(rowsOf("members"));
    });

    it("when a member is missing between two others", async () => {
      const store = new Store();
      for (let index = 0; index < 5; index += 1) store.executed(index);
      collectExecutionEventSourcePages({
        events: store.events,
        limits: LIMITS,
        anchorRoot: root,
        now,
      });
      edit("DELETE FROM members WHERE position = 3");
      expect(await asIndexed(store, nothing)).toBeNull();
    });

    it("when the original of a new or a cited result is gone, and not for another", async () => {
      const store = new Store();
      store.completed(0);
      store.completed(1);
      await answersAsCollected(store);
      const original = [...store.originals.keys()][0]!;
      store.originals.delete(original);
      const ask = (index: number) => asIndexed(store, unitOnly(resultUnit(index)));
      expect(await ask(0)).toBeNull();
      expect((await ask(1))?.unitIds.size).toBe(1);
      store.completed(2);
      store.originals.delete([...store.originals.keys()].at(-1)!);
      expect(await ask(1)).toBeNull();
      await expect(collectVerificationResultSources(store)).rejects.toMatchObject({
        code: "knowledge_evidence_source_invalid",
      });
    });

    it("when a cited result no longer gives the unit its row names", async () => {
      const store = new Store();
      store.completed(0);
      await answersAsCollected(store);
      edit("UPDATE verification_units SET unit_id = unit_id || 'x'");
      expect(await asIndexed(store, unitOnly(`${resultUnit(0)}x`))).toBeNull();
    });

    it("when two completions of one verification disagree, now or since an earlier ask", async () => {
      const store = new Store();
      store.completed(0);
      for (let index = 1; index <= MAX_RESULTS; index += 1) store.completed(index);
      await answersAsCollected(store);
      // The first has left the window, and its completions must agree all the same.
      // Each is valid by itself: only the comparison sees that the two differ.
      store.completed(0, { note: "recorded again" });
      expect(await asIndexed(store, nothing)).toBeNull();
      await expect(collectVerificationResultSources(store)).rejects.toBeDefined();
    });

    it("when the file limit could refuse an event or refuses a result", async () => {
      const store = new Store();
      store.completed(0);
      const limited = { ...LIMITS, maxFileBytes: MAX_EVENT_BYTES - 1 };
      expect(await asIndexed(store, nothing, limited)).toBeNull();
      expect(await asIndexed(store, nothing)).toEqual(nothing);
      edit(`UPDATE verification_units SET bytes = ${LIMITS.maxFileBytes + 1}`);
      expect(await asIndexed(store, nothing)).toBeNull();
    });

    it("while another connection keeps the window's lock", async () => {
      const store = new Store();
      store.executed();
      await answersAsCollected(store);
      const db = new DatabaseSync(resolve(root, EXECUTION_EVIDENCE_WINDOW_PATH));
      try {
        db.exec("BEGIN IMMEDIATE");
        expect(await asIndexed(store, nothing)).toBeNull();
      } finally {
        db.close();
      }
      await answersAsCollected(store);
    });
  });

  it("fails as a collection does when the events after the window do not extend it", async () => {
    const store = new Store();
    store.executed();
    await answersAsCollected(store);
    store.executed();
    store.rows[1] = { ...store.rows[1]!, previousHash: `sha256:${"c".repeat(64)}` };
    await expect(asIndexed(store, nothing)).rejects.toMatchObject({
      code: "knowledge_evidence_source_invalid",
    });
  });
});

describe("the pages of the execution window", () => {
  const MIB = 1024 * 1024;

  /** Page starts by filling each page one source at a time, as ADR-0554 describes it. */
  function filled(sizes: readonly number[]): number[] {
    const starts: number[] = [];
    let bytes = 0;
    let count = 0;
    for (let index = sizes.length - 1; index >= 0; index -= 1) {
      if (count === 0 || count >= 32_768 || bytes + sizes[index]! > 16 * MIB) {
        if (starts.length === 4) break;
        starts.push(index);
        bytes = 0;
        count = 0;
      }
      starts[starts.length - 1] = index;
      bytes += sizes[index]!;
      count += 1;
    }
    return starts;
  }

  it.each([
    ["few sources", Array.from({ length: 10 }, () => 100)],
    ["more sources than four pages hold", Array.from({ length: 140_000 }, () => 10)],
    ["more bytes than four pages hold", Array.from({ length: 400 }, (_, i) => MIB / 4 - (i % 7))],
    ["pages a source does not quite fit", Array.from({ length: 300 }, () => 0.3 * MIB)],
    ["pages that sources fill exactly", Array.from({ length: 400 }, () => MIB / 4)],
    ["no source", []],
  ])("start where filling them newest first ends: %s", (_, sizes) => {
    const starts = executionPageStarts({ oldest: 0, newest: sizes.length - 1 }, (end, bounds) =>
      newestRunStart((index) => sizes[index]!, { oldest: 0, end }, bounds),
    );
    expect(starts).toEqual(filled(sizes));
  });
});
