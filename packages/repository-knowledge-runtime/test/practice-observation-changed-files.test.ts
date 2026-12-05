import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectStorage } from "@lervo/project-storage";
import type { EventEnvelope } from "@lervo/schemas";
import { sha256 } from "@lervo/repository-knowledge";
import { observePracticeWork } from "../src/practice-observation.js";
import { readPracticeState } from "../src/practice-store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const HISTORY = 5_000;
const manifest = Buffer.from(
  JSON.stringify({
    sourceEventId: "evt_turn",
    paths: [{ path: "src/app.ts", before: null, after: sha256("app") }],
  }),
);
const manifestHash = sha256(manifest);

/**
 * An event store holding `HISTORY` unrelated events before the turn. It honours the `list` options
 * the SQLite store honours and counts every event it hands out, so a full-history pass shows.
 */
function storageWith(input: { root: string; afterTurn: (seq: number) => EventEnvelope[] }) {
  const events: EventEnvelope[] = [];
  for (let seq = 1; seq <= HISTORY; seq++)
    events.push({ seq, eventId: `evt_${seq}`, type: "context.selected", payload: {} } as never);
  const turn = {
    seq: HISTORY + 1,
    eventId: "evt_turn",
    type: "terminal.turn.observed",
    occurredAt: "2026-12-05T10:00:00.000Z",
    payload: {
      repositoryChanged: true,
      repositoryRevisionBefore: "a".repeat(40),
      repositoryRevisionAfter: "b".repeat(40),
    },
  } as unknown as EventEnvelope;
  events.push(turn, ...input.afterTurn(HISTORY + 1));
  const read = { events: 0 };
  const storage = {
    paths: { repositoryRoot: input.root },
    events: {
      list(options: { afterSeq?: number; limit?: number; types?: readonly string[] } = {}) {
        const page = events
          .filter((event) => event.seq > (options.afterSeq ?? 0))
          .filter((event) => options.types === undefined || options.types.includes(event.type))
          .slice(0, options.limit ?? 1000);
        read.events += page.length;
        return page;
      },
    },
    artifacts: { get: async () => manifest },
  } as unknown as ProjectStorage;
  return { storage, turn, read };
}

const changeEvent = (seq: number, sourceEventId: string) =>
  ({
    seq,
    eventId: `evt_change_${seq}`,
    type: "repository.change.completed",
    payload: { sourceEventId, sourceManifest: { contentHash: manifestHash, byteCount: 200 } },
  }) as unknown as EventEnvelope;

async function observe(afterTurn: (seq: number) => EventEnvelope[]) {
  const root = await mkdtemp(resolve(tmpdir(), "practice-changed-files-"));
  roots.push(root);
  const fixture = storageWith({ root, afterTurn });
  await observePracticeWork({
    storage: fixture.storage,
    turn: {
      contextEventId: "evt_context",
      turnEventId: "evt_turn",
      provider: "claude",
      providerSessionDigest: sha256("session"),
      providerTurnDigest: sha256("turn"),
      repositoryRevision: "b".repeat(40),
    } as never,
    parent: fixture.turn,
    transcript: { status: "observed", entries: [] } as never,
    now: new Date("2026-12-05T10:01:00.000Z"),
  });
  const [work] = (await readPracticeState(root)).works;
  return { work, read: fixture.read };
}

describe("practice observation reads only the turn's own change event", () => {
  it("takes the changed files from the change event appended right after the turn", async () => {
    const { work, read } = await observe((seq) => [changeEvent(seq + 1, "evt_turn")]);
    expect(work?.changedFiles).toEqual([
      { path: "src/app.ts", before: null, after: sha256("app") },
    ]);
    // Before the fix every observed turn decoded the whole history from its first event.
    expect(read.events).toBe(1);
  });

  it("records no changed files without paging the history when the turn has no change event", async () => {
    // The next change event belongs to a later turn; a turn's own is never after another's.
    const { work, read } = await observe((seq) => [
      {
        seq: seq + 1,
        eventId: "evt_later_turn",
        type: "terminal.turn.observed",
        payload: {},
      } as never,
      changeEvent(seq + 2, "evt_later_turn"),
    ]);
    expect(work).toMatchObject({ changedFiles: [], complete: false });
    expect(read.events).toBeLessThanOrEqual(1);
  });
});
