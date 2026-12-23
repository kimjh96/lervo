// The report reads the turns it shows, whatever else the store holds.
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { createTerminalCoverageReport } from "@lervo/diagnostics";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

const roots: string[] = [];
const projectId = "prj_turn_events";
const hash = (letter: string) => `sha256:${letter.repeat(64)}`;
type Provider = "codex" | "claude";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function openStore() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-turn-events-"));
  roots.push(root);
  const path = resolve(root, "events.sqlite");
  const open = () => SQLiteEventStore.open({ path, projectId, writableEventSchemaVersion: 2 });
  return { path, open, events: await open() };
}

/** A session's run, named by one hexadecimal letter. */
const session = (letter: string, provider: Provider = "claude") => ({
  projectId,
  runId: `run_unmanaged_${letter.repeat(24)}`,
  sessionId: `ses_unmanaged_${letter.repeat(24)}`,
  actor: { kind: "provider" as const, provider },
  schemaVersion: 1 as const,
  policyVersion: hash("a"),
  occurredAt: "2026-12-22T00:00:00.000Z",
});
type Session = ReturnType<typeof session>;

function prompt(events: SQLiteEventStore, of: Session, name: string): void {
  events.append({
    ...of,
    eventId: `evt_context_${name}`,
    type: "terminal.context.prepared",
    payload: {
      observationId: `tobs_context_${name}`,
      executionMode: "unmanaged",
      providerSessionDigest: hash("c"),
      providerTurnDigest: null,
      sourceSnapshotId: `ksnap_${"d".repeat(24)}`,
      queryDigest: hash("e"),
      contextHash: hash("f"),
      recommendationCount: 0,
      loadedDocuments: [],
    },
  });
}

function stop(events: SQLiteEventStore, of: Session, name: string): void {
  events.append({
    ...of,
    eventId: `evt_turn_${name}`,
    type: "terminal.turn.observed",
    payload: {
      observationId: `tobs_turn_${name}`,
      contextEventId: `evt_context_${name}`,
      referenceEventIds: [],
      referenceCount: 0,
      referenceTelemetry: "observed",
      lifecycleStatus: "current",
      completionResult: "allowed",
      repositoryRevisionBefore: hash("9"),
      repositoryRevisionAfter: hash("9"),
      repositoryChanged: false,
      finalWorkstreamId: null,
      finalWorkstreamRevision: null,
      finalWorkstreamSnapshotHash: null,
      providerSessionDigest: hash("c"),
      providerTurnDigest: null,
    },
  });
}

function stage(events: SQLiteEventStore, of: Session, name: string): void {
  events.append({
    ...of,
    actor: { kind: "system" },
    schemaVersion: 2,
    eventId: `evt_stage_${name}`,
    type: "execution.stages.observed",
    payload: {
      executionMode: "unmanaged_terminal",
      workId: null,
      terminalObservationId: `tobs_context_${name}`,
      terminalHook: "UserPromptSubmit",
      observationSetId: `stgobs_${"1".repeat(24)}`,
      stageCatalogVersion: 1,
      environmentProfileDigest: hash("a"),
      repositoryProfile: "small",
      stages: [
        {
          stageId: "total",
          parentStageId: null,
          durationMs: 1,
          budgetMs: null,
          outcome: "completed",
          coldState: "warm",
        },
      ],
    },
  });
}

const shown = (events: SQLiteEventStore, limit: number, provider?: Provider) =>
  createTerminalCoverageReport({
    projectId,
    events,
    limit,
    ...(provider === undefined ? {} : { provider }),
  }).reports.map((report) => `${report.contextEventId} ${report.completion.result}`);

describe("the events of a terminal coverage report", () => {
  it("are as many for a long history as for a short one, and never the whole chain", async () => {
    const { events } = await openStore();
    const verify = vi.spyOn(events, "verifyIntegrity");
    const list = vi.spyOn(events, "list");
    const newest = vi.spyOn(events, "listNewestFirst");
    const readForTwoTurns = () => {
      list.mockClear();
      newest.mockClear();
      const reports = shown(events, 2);
      const read = [...list.mock.results, ...newest.mock.results].flatMap(({ value }) => value);
      return { turns: reports.length, read: read.length };
    };
    const turns = (from: number, to: number) => {
      for (let index = from; index < to; index++) {
        const of = session((index % 5).toString());
        prompt(events, of, `0000${index}`.slice(-8).padStart(8, "0"));
        stop(events, of, `0000${index}`.slice(-8).padStart(8, "0"));
      }
    };
    turns(0, 10);
    const short = readForTwoTurns();
    turns(10, 300);
    expect(readForTwoTurns()).toEqual(short);
    // Two contexts, then each one's run from it: the context again and its Stop.
    expect(short).toEqual({ turns: 2, read: 6 });
    expect(verify).not.toHaveBeenCalled();
    events.close();
  });

  it("hold a turn recorded after its session's next prompt", async () => {
    const { events } = await openStore();
    const of = session("1");
    prompt(events, of, "first000");
    prompt(events, of, "second00");
    stop(events, of, "first000");
    expect(shown(events, 2)).toEqual([
      "evt_context_second00 not_observed",
      "evt_context_first000 allowed",
    ]);
    events.close();
  });

  it("hold every turn shown of one session, from its oldest", async () => {
    const { events } = await openStore();
    const of = session("1");
    for (const name of ["first000", "second00", "third000"]) {
      prompt(events, of, name);
      stop(events, of, name);
    }
    expect(shown(events, 2)).toEqual([
      "evt_context_third000 allowed",
      "evt_context_second00 allowed",
    ]);
    events.close();
  });

  it("hold a run's events past one page of them", async () => {
    const { events } = await openStore();
    const of = session("1");
    prompt(events, of, "first000");
    for (let index = 0; index < 1000; index++)
      stage(events, of, `other${String(index).padStart(4, "0")}`);
    stop(events, of, "first000");
    expect(shown(events, 1)).toEqual(["evt_context_first000 allowed"]);
    events.close();
  });

  it("are one provider's when asked, past a page of the other's", async () => {
    const { events } = await openStore();
    prompt(events, session("1", "codex"), "codex000");
    stop(events, session("1", "codex"), "codex000");
    for (let index = 0; index < 1001; index++)
      prompt(events, session("2"), `claude${String(index).padStart(4, "0")}`);
    expect(shown(events, 20, "codex")).toEqual(["evt_context_codex000 allowed"]);
    events.close();
  });

  it("never join another run's record to a turn", async () => {
    const { events } = await openStore();
    prompt(events, session("1"), "first000");
    stage(events, session("2"), "first000");
    stop(events, session("2"), "first000");
    const [report] = createTerminalCoverageReport({ projectId, events }).reports;
    expect(report).toMatchObject({
      completion: { result: "not_observed" },
      stages: { completeness: "unavailable", missingReasons: ["stage_observation_missing"] },
    });
    events.close();
  });

  it("are proven where they are read; damage elsewhere is the explicit check's to find", async () => {
    const { path, open, events } = await openStore();
    for (const [letter, name] of [
      ["1", "hidden00"],
      ["2", "between0"],
      ["3", "shown000"],
    ] as const) {
      prompt(events, session(letter), name);
      stop(events, session(letter), name);
    }
    events.close();
    const damage = (eventId: string) => {
      const database = new DatabaseSync(path);
      database.exec("DROP TRIGGER IF EXISTS events_no_update");
      database
        .prepare("UPDATE events SET occurred_at = '2026-12-22T09:00:00.000Z' WHERE event_id = ?")
        .run(eventId);
      database.close();
    };
    damage("evt_turn_hidden00");
    let reopened = await open();
    expect(shown(reopened, 1)).toEqual(["evt_context_shown000 allowed"]);
    expect(() => reopened.verifyIntegrity()).toThrow();
    reopened.close();
    damage("evt_turn_shown000");
    reopened = await open();
    expect(() => shown(reopened, 1)).toThrow();
    reopened.close();
  });
});
