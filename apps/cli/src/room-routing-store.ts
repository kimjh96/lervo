// The routing state a resident core works from (Lervo ADE rooms, "State, events, privacy, and
// failure meaning"): a copy in memory that every routing decision reads at once, and the
// host-local, owner-only file beside the hosted launch records that outlives the process. Changes
// reach the file off the decoder's path, one writer at a time, and each write reads the file
// first, so a process that started during a CLI upgrade and the one it replaces keep one state.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import {
  applyRoutingChange,
  type DeliveredTurn,
  EMPTY_ROUTING_STATE,
  type PendingDelivery,
  readRoutingState,
  type RoutingChange,
  type RoutingState,
} from "./room-routing-state.js";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** Changes kept while the file cannot be written; the oldest are dropped past it. */
const QUEUED_CHANGES = 1024;

/** The file's side of the store: applies changes to what the file holds and answers the result. */
export interface RoutingFile {
  readonly update: (changes: readonly RoutingChange[]) => Promise<RoutingState>;
}

/** Where the routing state lives: beside the hosted launch records. */
export function roomRoutingPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "room-routing.json");
}

/**
 * The routing state file at `path`. An update holds the file's lock, reads the state, drops what
 * expired, applies the changes, and writes only when there were any. A missing or unreadable file
 * reads as an empty state.
 */
export function roomRoutingFile(path: string, now: () => number = Date.now): RoutingFile {
  return {
    update: (changes) =>
      withPrivateFileLock(path, async () => {
        const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
        const kept =
          file.status === "read" ? readRoutingState(file.value, now()) : EMPTY_ROUTING_STATE;
        if (changes.length === 0) return kept;
        const next = changes.reduce(applyRoutingChange, kept);
        await writePrivateJsonFile(path, { schemaVersion: 1, ...next });
        return next;
      }),
  };
}

export class RoomRoutingStore {
  private state: RoutingState = EMPTY_ROUTING_STATE;
  private queued: RoutingChange[] = [];
  private wanted = false;
  private running: Promise<void> | null = null;

  constructor(
    private readonly now: () => number = Date.now,
    /** Absent, the state lives only as long as the process, as it did before it was kept. */
    private readonly file?: RoutingFile,
    private readonly track: (task: Promise<void>) => void = () => undefined,
  ) {}

  /**
   * Brings the file and this copy together: writes the changes still waiting, and takes what
   * another process changed. It never rejects; a file that cannot be read or written keeps the
   * changes for the next try and leaves this copy as it is.
   */
  sync(): Promise<void> {
    if (this.file === undefined) return Promise.resolve();
    this.wanted = true;
    this.running ??= this.start(this.file);
    return this.running;
  }

  private start(file: RoutingFile): Promise<void> {
    const running = this.pump(file).then((written) => {
      this.running = null;
      // A change that arrived just as the pump ended is written by a pump of its own. After a
      // failed write the next change tries again, so a file that stays unwritable never spins.
      if (written && this.wanted) void this.sync();
    });
    this.track(running);
    return running;
  }

  /** Writes until nothing waits; false when the file could not be read or written. */
  private async pump(file: RoutingFile): Promise<boolean> {
    while (this.wanted) {
      this.wanted = false;
      const sent = this.queued;
      this.queued = [];
      try {
        const kept = await file.update(sent);
        // What changed here while the file was written still applies on top of what it holds.
        this.state = this.queued.reduce(applyRoutingChange, kept);
      } catch {
        this.queued = [...sent, ...this.queued].slice(-QUEUED_CHANGES);
        return false;
      }
    }
    return true;
  }

  private change(change: RoutingChange): void {
    this.state = applyRoutingChange(this.state, change);
    if (this.file === undefined) return;
    this.queued.push(change);
    void this.sync();
  }

  /** The agents waiting for `agentId`'s answer in a conversation, in the order they asked. */
  owedBy(workspaceId: string, agentId: string): string[] {
    return this.state.owed
      .filter((owed) => owed.workspaceId === workspaceId && owed.agentId === agentId)
      .map((owed) => owed.waiting);
  }

  /** Of the agents waiting for `agentId`'s answer, those a turn already told as progress. */
  toldBy(workspaceId: string, agentId: string): string[] {
    return this.state.owed
      .filter(
        (owed) =>
          owed.workspaceId === workspaceId && owed.agentId === agentId && owed.told === true,
      )
      .map((owed) => owed.waiting);
  }

  tell(workspaceId: string, agentId: string, waiting: string): void {
    this.change({ kind: "told", workspaceId, agentId, waiting });
  }

  owe(workspaceId: string, agentId: string, waiting: string): void {
    this.change({ kind: "owe", owed: { workspaceId, agentId, waiting, atMs: this.now() } });
  }

  settle(workspaceId: string, agentId: string, waiting: string): void {
    this.change({ kind: "settle", workspaceId, agentId, waiting });
  }

  made(delivery: Omit<PendingDelivery, "atMs">): void {
    this.change({ kind: "made", delivery: { ...delivery, atMs: this.now() } });
  }

  /** The delivery the session host now sends, which stops waiting; undefined for one unknown. */
  take(deliveryId: string): PendingDelivery | undefined {
    const delivery = this.state.deliveries.find((kept) => kept.deliveryId === deliveryId);
    if (delivery !== undefined) this.change({ kind: "taken", deliveryId });
    return delivery;
  }

  delivered(turn: DeliveredTurn): void {
    this.change({ kind: "delivered", turn });
  }

  /** Closes a mention's delivered turn: it was routed, or it ended with nothing to route. */
  answered(mentionId: string): void {
    this.change({ kind: "answered", mentionId, atMs: this.now() });
  }

  isAnswered(mentionId: string): boolean {
    return this.state.answered.some((answered) => answered.mentionId === mentionId);
  }

  /** The delivered turns not routed yet, oldest first: every session's, or one session's. */
  open(sessionId?: string): DeliveredTurn[] {
    return this.state.receipts.filter(
      (turn) => sessionId === undefined || turn.sessionId === sessionId,
    );
  }
}
