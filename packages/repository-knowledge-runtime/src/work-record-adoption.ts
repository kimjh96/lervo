// Moving the old records into work records (ADR-0700, "Moving old records"). The old sources are in
// other stores, so one transaction cannot cover them: everything new is written in one transaction
// of the event store, and the sources are then read again until what was moved is what is there. A
// stop at any point is continued by running it again. Nothing old is changed or deleted.
import {
  type EventDraftV22,
  workRecordEventSchemaVersion,
  writerEventSchemaVersion,
} from "@lervo/event-contract";
import { inOneOrder } from "@lervo/name-order-contract";
import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import {
  adoptionCounts,
  adoptOldRecords,
  canonicalJson,
  sha256,
  type Adopted,
  type AdoptionCounts,
  type AdoptionDirectory,
  type OldCommitment,
  type OldOwedAnswer,
  type OldRecords,
  type OldUnreadable,
} from "@lervo/repository-knowledge";

import { readAgentMemory } from "./agent-memory-store.js";
import { readOf } from "./work-ledger-read.js";
import {
  workEventDraft,
  workPlanItemEvents,
  WorkRecordsInactiveError,
} from "./work-record-store.js";

/** One old source as it was read, and the digest that says whether it changed since. */
export interface OldSource {
  readonly digest: string;
  readonly records: OldRecords;
}

const NONE: OldRecords = { commitments: [], owedAnswers: [], unreadable: [] };

/** The open commitments of a project's knowledge store. */
export async function readOldCommitments(storage: KnowledgeStoreStorage): Promise<OldSource> {
  const { entries, unreadable } = await readAgentMemory(storage, null);
  const open = entries
    .filter(
      ({ entry }) =>
        entry.kind === "commitment" && entry.level === "agent" && (entry.dormant ?? null) === null,
    )
    .sort((left, right) => inOneOrder(left.itemId, right.itemId));
  const lost = [...unreadable].sort();
  return {
    digest: sha256(
      canonicalJson({
        commitments: open.map(({ itemId, contentHash }) => [itemId, contentHash]),
        unreadable: lost,
      }),
    ),
    records: {
      ...NONE,
      commitments: open.map(({ itemId, entry }): OldCommitment => ({ itemId, entry })),
      unreadable: lost.map((id): OldUnreadable => ({ id, workspaceId: null })),
    },
  };
}

/** The answers agents of this project owe, as the host's routing state gave them. */
export function oldOwedAnswers(
  owed: readonly OldOwedAnswer[],
  unreadable: readonly OldUnreadable[] = [],
): OldSource {
  const key = (item: OldOwedAnswer) =>
    canonicalJson([item.workspaceId, item.agentId, item.waiting]);
  const ordered = [...owed].sort((left, right) => inOneOrder(key(left), key(right)));
  return {
    digest: sha256(
      canonicalJson({
        owed: ordered.map(({ workspaceId, agentId, waiting, atMs }) => [
          workspaceId,
          agentId,
          waiting,
          atMs,
        ]),
        unreadable: unreadable.map(({ id }) => id).sort(),
      }),
    ),
    records: { ...NONE, owedAnswers: ordered, unreadable },
  };
}

export class WorkAdoptionError extends Error {
  constructor(
    readonly code: "work_adoption_mismatch" | "work_adoption_sources_moved",
    message: string,
  ) {
    super(message);
    this.name = "WorkAdoptionError";
  }
}

export interface AdoptedRecords {
  /** What this run wrote; all zero when everything had moved before. */
  readonly written: AdoptionCounts;
  readonly read: AdoptionCounts;
}

const sameCounts = (left: AdoptionCounts, right: AdoptionCounts): boolean =>
  canonicalJson(left) === canonicalJson(right);

/**
 * Writes what is missing and that it was moved, in one transaction. Every item of `items` is then in
 * the records or the plan exactly once; otherwise nothing is written.
 */
function writeAdopted(
  storage: ProjectStorage,
  items: readonly Adopted[],
  read: AdoptionCounts,
  sources: readonly string[],
  now: string,
): AdoptedRecords {
  // Read before the lock, so under it only the events written since are read and no fold is kept.
  const ledger = readOf(storage);
  ledger.of(storage);
  return storage.events.transact((transaction) => {
    const locked = ledger.ofUnderLock(storage);
    const { records, planItems: plan } = locked;
    const missing = items.filter(({ itemId, record }) =>
      record === null ? !plan.has(itemId) : !records.has(itemId),
    );
    const covered = adoptionCounts(items);
    const ids = new Set(items.flatMap(({ from }) => from));
    if (
      !sameCounts(covered, read) ||
      ids.size !== items.reduce((count, { from }) => count + from.length, 0) ||
      new Set(items.map(({ itemId }) => itemId)).size !== items.length
    )
      throw new WorkAdoptionError(
        "work_adoption_mismatch",
        "The records to write do not match the old records that were read; nothing was written.",
      );
    const drafts: EventDraftV22[] = missing.flatMap((item) => {
      if (item.record === null)
        return [
          workEventDraft(storage, "plan.item.captured", {
            itemId: item.itemId,
            parentId: null,
            kind: "finding",
            title: item.title,
            state: "open",
            source: {
              origin: "agent_command",
              provider: null,
              sessionDigest: null,
              transcriptOffset: null,
            },
            occurredAt: now,
          }),
        ];
      const changed = workEventDraft(storage, "plan.work.changed", {
        record: item.record,
        cause: "assigned",
        by: item.record.requester,
        occurredAt: now,
      });
      return [changed, ...workPlanItemEvents(storage, locked, item.record, changed.eventId, now)];
    });
    const written = adoptionCounts(missing);
    const moved = workEventDraft(storage, "plan.work.adopted", {
      read,
      written,
      sources: [...new Set(sources)].sort(),
      occurredAt: now,
    });
    const before = storage.events
      .list({ types: ["plan.work.adopted"], limit: 500 })
      .some(
        ({ payload }) =>
          canonicalJson((payload as { sources?: unknown }).sources) ===
          canonicalJson(moved.payload.sources),
      );
    if (drafts.length > 0 || !before)
      for (const draft of [...drafts, moved]) transaction.append(draft);
    return { written, read };
  });
}

/** The digests of every source that moved. */
function movedSources(storage: ProjectStorage): ReadonlySet<string> {
  return new Set(
    storage.events
      .list({ types: ["plan.work.adopted"], limit: 500 })
      .flatMap(({ payload }) => (payload as { sources?: readonly string[] }).sources ?? []),
  );
}

/**
 * Whether this project moved, and each source of `known` with it as it is. A move is also written
 * when one source could not be read, so that a move was written does not say that all of it moved.
 * Once this holds, a later start only looks for what an old process may still have written, and
 * nothing needs to wait for that.
 */
export function oldRecordsMovedBefore(
  storage: ProjectStorage,
  known: readonly OldSource[],
): boolean {
  const moved = movedSources(storage);
  return moved.size > 0 && known.every(({ digest }) => moved.has(digest));
}

const ATTEMPTS = 3;

/**
 * Moves every old record of one project. `read` reads all sources; it runs again after the write,
 * and what changed meanwhile is added. Run twice, it changes nothing: when every source has moved
 * as it is, it reads no ledger and takes no lock, so a start does not pay for the history.
 */
export async function moveOldRecords(
  storage: ProjectStorage,
  input: {
    readonly read: () => Promise<readonly OldSource[]>;
    readonly directory: AdoptionDirectory;
    readonly now: string;
  },
): Promise<AdoptedRecords> {
  if (writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion)
    throw new WorkRecordsInactiveError();
  const total: AdoptionCounts = { commitments: 0, guesses: 0, owedAnswers: 0, unreadable: 0 };
  let sources = await input.read();
  // A source that moved as it is stays moved: what names a hand-over may be gone by a later start.
  const moved = movedSources(storage);
  if (sources.every(({ digest }) => moved.has(digest))) return { written: total, read: total };
  for (let attempt = 1; ; attempt += 1) {
    const all = sources;
    sources = all.filter(({ digest }) => !moved.has(digest));
    const old: OldRecords = {
      commitments: sources.flatMap(({ records }) => records.commitments),
      owedAnswers: sources.flatMap(({ records }) => records.owedAnswers),
      unreadable: sources.flatMap(({ records }) => records.unreadable),
    };
    const { items, read } = adoptOldRecords(old, input.directory, input.now);
    const digests = all.map(({ digest }) => digest);
    const result = writeAdopted(storage, items, read, digests, input.now);
    for (const kind of Object.keys(total) as (keyof AdoptionCounts)[])
      total[kind] += result.written[kind];
    sources = await input.read();
    if (canonicalJson(sources.map(({ digest }) => digest)) === canonicalJson(digests))
      return { written: total, read };
    if (attempt >= ATTEMPTS)
      throw new WorkAdoptionError(
        "work_adoption_sources_moved",
        `The old records changed during each of ${ATTEMPTS} attempts; what was read has moved, and the next start reads them again.`,
      );
  }
}
