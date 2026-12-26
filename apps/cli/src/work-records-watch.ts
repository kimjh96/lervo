// The wake each repository's event store gives the work link, and where its work events stand
// (ADR-0700, ADR-0980). A look asks the second, so a repository whose records did not change since
// the look that settled it is not read again. Nothing here runs on a cadence.
import { openProjectStorage, watchProjectEventChanges } from "@lervo/project-storage";
import { WORK_LEDGER_EVENT_TYPES } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";
import type { EventStore } from "@lervo/storage-contract";

import { readFailureLine } from "./work-save-failures.js";

type HeadEvents = Pick<EventStore, "latest" | "latestSeq" | "list">;

const latestSeqOf = (events: HeadEvents): number =>
  events.latestSeq?.() ?? events.latest()?.seq ?? 0;

/**
 * Where a store's work events stand: a number that grows with each work event and with no other
 * event. It lists only what came since it was last asked, so its cost follows the change. A read
 * that throws moves nothing, so the next one finds what this one missed.
 */
export class WorkEventHead {
  private seen: number;
  private head: number;

  constructor(private readonly events: HeadEvents) {
    this.seen = latestSeqOf(events);
    this.head = this.seen;
  }

  read(): number {
    // Before the list, so an event that comes between the two is found again and never missed.
    const latest = latestSeqOf(this.events);
    if (latest === this.seen) return this.head;
    const [first] = this.events.list({
      afterSeq: this.seen,
      limit: 1,
      types: WORK_LEDGER_EVENT_TYPES,
    });
    if (first !== undefined) this.head = Math.max(latest, first.seq);
    this.seen = latest;
    return this.head;
  }
}

/**
 * What a repository's event head wakes: `changed` when a work event came since the last wake, and
 * nothing for other events. A read that throws is logged once until one reads again, and the wake
 * starts from the same place, so what it missed wakes the next one. The wake runs in a timer, where
 * an uncaught throw ends the process: on 2026-12-08 at 15:32:59Z the core of 0.95.1 met an event of
 * schema 25 that 0.96.0 had written, and that throw ended it (pli_873e1cb3).
 */
export function recordsWake(
  head: Pick<WorkEventHead, "read">,
  changed: () => void,
  report: (message: string) => void,
): () => void {
  let woken = head.read();
  let failing = false;
  return () => {
    try {
      const now = head.read();
      failing = false;
      if (now === woken) return;
      woken = now;
      changed();
    } catch (error) {
      if (!failing) report(readFailureLine("work_records_unreadable", error));
      failing = true;
    }
  };
}

/** The work events of every repository this host serves, while the app asks for the turns. */
export class WatchedRecords {
  private readonly heads = new Map<string, WorkEventHead>();

  constructor(private readonly report: (message: string) => void) {}

  /**
   * Where a repository's work events stand now, or null when that is not known: its store is not
   * watched, or it does not read, which the wake reports.
   */
  head(root: string): number | null {
    try {
      return this.heads.get(root)?.read() ?? null;
    } catch {
      return null;
    }
  }

  /** Tells `changed` when a repository's work records changed, and not for its other events. */
  async watch(changed: () => void): Promise<() => void> {
    const stops: (() => void)[] = [];
    for (const { repositoryRoot } of await listRegisteredRepositories(
      defaultRepositoryRegistryPath(),
    ))
      try {
        stops.push(await this.watchOne(repositoryRoot, changed));
      } catch {
        this.report("work_records_unwatched");
      }
    return () => {
      for (const stop of stops) stop();
    };
  }

  private async watchOne(root: string, changed: () => void): Promise<() => void> {
    const storage = await openProjectStorage(root);
    const { events } = storage;
    const head = new WorkEventHead(events);
    const stop = watchProjectEventChanges(
      { path: storage.paths.eventDatabase, latest: () => events.latest() },
      recordsWake(head, changed, this.report),
    );
    this.heads.set(root, head);
    return () => {
      // A later watch of the same repository has a head of its own by now.
      if (this.heads.get(root) === head) this.heads.delete(root);
      stop();
      void storage.close().catch(() => undefined);
    };
  }
}
