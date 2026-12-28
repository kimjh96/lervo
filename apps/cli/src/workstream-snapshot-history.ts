import type { ProjectStorage } from "@lervo/project-storage";

const WORKSTREAM_SNAPSHOT_TYPES = ["workstream.snapshot.recorded"] as const;

/** Events one page of the oldest-first read decodes. */
const HISTORY_PAGE_SIZE = 1000;
/**
 * Events one page of the newest-first read decodes. Many workstreams share one history, so a
 * workstream's newest event is a few events back. Each page doubles the one before it, so the read
 * decodes in proportion to how far back the match is.
 */
const NEWEST_PAGE_SIZE = { first: 4, maximum: 100 } as const;

/** The revision every workstream starts at. */
const FIRST_REVISION = 1;

type EventReader = Pick<ProjectStorage, "events">;
type WorkstreamSnapshotEvent = ReturnType<ProjectStorage["events"]["list"]>[number];

/**
 * Workstream snapshot events in sequence order, read through the store's type index. Every prompt
 * resolves the current workstream, so decoding the whole event history here made each prompt slower
 * as the history grew.
 */
export function* workstreamSnapshotEvents(storage: EventReader) {
  let afterSeq = 0;
  while (true) {
    const events = storage.events.list({
      afterSeq,
      limit: HISTORY_PAGE_SIZE,
      types: WORKSTREAM_SNAPSHOT_TYPES,
    });
    for (const event of events) {
      afterSeq = event.seq;
      // The store applies `types`; the check keeps a store that ignores it from answering wrongly.
      if (event.type === WORKSTREAM_SNAPSHOT_TYPES[0]) yield event;
    }
    if (events.length < HISTORY_PAGE_SIZE) return;
  }
}

/** The snapshot events of the workstream, or of any workstream, newest first and read as needed. */
function* newestWorkstreamEvents(
  storage: EventReader,
  workstreamId?: string,
): Generator<WorkstreamSnapshotEvent> {
  const matches = (event: WorkstreamSnapshotEvent) =>
    event.type === WORKSTREAM_SNAPSHOT_TYPES[0] &&
    (workstreamId === undefined || event.payload.workstreamId === workstreamId);
  const newestFirst = storage.events.listNewestFirst?.bind(storage.events);
  if (newestFirst === undefined) {
    yield* [...workstreamSnapshotEvents(storage)].filter(matches).reverse();
    return;
  }
  let beforeSeq: number | undefined;
  for (
    let limit: number = NEWEST_PAGE_SIZE.first;
    ;
    limit = Math.min(limit * 2, NEWEST_PAGE_SIZE.maximum)
  ) {
    const page = newestFirst({
      types: WORKSTREAM_SNAPSHOT_TYPES,
      limit,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    yield* page.filter(matches);
    if (page.length < limit) return;
    beforeSeq = page.at(-1)!.seq;
  }
}

/**
 * The newest snapshot event of the workstream, or of any workstream. Every prompt asks, so it stops
 * at the first match instead of decoding the whole snapshot history.
 */
export function latestWorkstreamEvent(
  storage: EventReader,
  workstreamId?: string,
): WorkstreamSnapshotEvent | null {
  for (const event of newestWorkstreamEvents(storage, workstreamId)) return event;
  return null;
}

/**
 * Where a checkout's snapshot stands in its workstream's recorded history. `continued` means the
 * newest snapshot descends from it, through the predecessor each event names. The walk ends once
 * that chain is older than the snapshot or reaches the workstream's start, whose predecessor may be
 * another workstream's snapshot. So it reads only what was recorded since.
 */
export function recordedSnapshotPlace(
  storage: EventReader,
  snapshot: { workstreamId: string; revision: number; contentHash: string },
): "continued" | "diverged" | "unrecorded" {
  let ancestor: unknown;
  for (const event of newestWorkstreamEvents(storage, snapshot.workstreamId)) {
    const { snapshotContentHash, previousSnapshotContentHash, revision } = event.payload;
    const inChain = ancestor === undefined || snapshotContentHash === ancestor;
    if (snapshotContentHash === snapshot.contentHash) return inChain ? "continued" : "diverged";
    if (!inChain) continue;
    if (revision === FIRST_REVISION || typeof previousSnapshotContentHash !== "string")
      return "unrecorded";
    if (typeof revision !== "number" || revision < snapshot.revision) return "unrecorded";
    ancestor = previousSnapshotContentHash;
  }
  return "unrecorded";
}

/** Whether the event brought in a snapshot made elsewhere, whose origin artifact did not come. */
export function isImportedSnapshot(event: Pick<WorkstreamSnapshotEvent, "payload">): boolean {
  const { changeKind } = event.payload;
  return changeKind === "hub_replication_import" || changeKind === "checkout_projection_import";
}

/**
 * Whether a saved event imported the workstream, whose origin artifact then never came with it.
 * Only a workstream whose origin artifact is missing asks, and the read stops at the import or at
 * the start of the workstream.
 */
export function hasImportedWorkstreamOrigin(storage: EventReader, workstreamId: string): boolean {
  for (const event of newestWorkstreamEvents(storage, workstreamId)) {
    if (isImportedSnapshot(event)) return true;
    if (event.payload.revision === FIRST_REVISION) return false;
  }
  return false;
}
