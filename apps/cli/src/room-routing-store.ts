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
import { keepUnreadableRouting } from "./room-routing-unreadable.js";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** Changes kept while the file cannot be written; the oldest are dropped past it. */
const QUEUED_CHANGES = 1024;
/**
 * How long a claim waits for the file before this process decides alone. A decoder's answer
 * waits on the claim of the turn it ends, and the session host drops an answer after 30 seconds.
 */
const CLAIM_WAIT_MS = 2_000;

/**
 * The file's side of the store: applies changes to what the file holds and answers the result.
 * `held` is what the caller holds, with the changes already in it: a file that is missing or
 * cannot be read holds that, so a deleted file or one failed read never empties the room.
 */
export interface RoutingFile {
  readonly update: (changes: readonly RoutingChange[], held: RoutingState) => Promise<RoutingState>;
}

/** Where the routing state lives: beside the hosted launch records. */
export function roomRoutingPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "room-routing.json");
}

/** Whether the file's content is a routing state at all; its entries are checked one by one. */
const isRoutingFile = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The routing state file at `path`. An update holds the file's lock, reads the state, drops what
 * expired, applies the changes, and writes only when there were any. A missing or unreadable
 * file holds what the caller holds, and the next change writes it whole again. An unreadable one
 * is set aside first.
 */
export function roomRoutingFile(path: string, now: () => number = Date.now): RoutingFile {
  return {
    update: (changes, held) =>
      withPrivateFileLock(path, async () => {
        const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
        const whole = file.status === "read" && isRoutingFile(file.value);
        // A file that is there and cannot be read as a whole is set aside, not overwritten
        // unseen: the operating attention report names it while it stands.
        if (!whole && file.status !== "absent") await keepUnreadableRouting(path, now());
        const kept = readRoutingState(whole ? file.value : held, now());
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
  /** Whether the last pump wrote what it was asked to. */
  private settled = true;
  /** This store's claims, each named apart from every other process's. */
  private readonly claimant = crypto.randomUUID();
  private claims = 0;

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
    // A call that arrives just as a pump ends is served by the next one, so whoever awaits
    // this has the file's state as it was read after the call.
    return this.running.then(() => (this.wanted && this.settled ? this.sync() : undefined));
  }

  private start(file: RoutingFile): Promise<void> {
    const running = this.pump(file).then((written) => {
      this.running = null;
      // After a failed write the next change tries again, so a file that stays unwritable
      // never spins.
      this.settled = written;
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
        const kept = await file.update(sent, this.state);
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

  /**
   * Claims a mention's delivered turn for routing, so that it is routed once whoever sees its
   * end: this process's live path, its recovery, or another resident process. The claim is
   * written under the file's lock before the answer, and the first one stands. Without a file
   * the claim is decided at once. With one, a file that cannot be written or takes longer than
   * {@link CLAIM_WAIT_MS} leaves this process to decide alone, as before the state was kept.
   */
  claim(mentionId: string): boolean | Promise<boolean> {
    if (this.isAnswered(mentionId)) return false;
    const by = `${this.claimant}:${++this.claims}`;
    this.change({ kind: "claim", mentionId, atMs: this.now(), by });
    if (this.file === undefined) return true;
    const mine = () =>
      this.state.answered.find((answered) => answered.mentionId === mentionId)?.by === by;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), CLAIM_WAIT_MS);
    });
    return Promise.race([this.sync().then(mine), late]).finally(() => clearTimeout(timer));
  }

  /** The agent's session that worked last in the conversation, or null when none is kept. */
  lastWorked(workspaceId: string, agentId: string): string | null {
    return (
      this.state.worked.find(
        (worked) => worked.workspaceId === workspaceId && worked.agentId === agentId,
      )?.sessionId ?? null
    );
  }

  /** Keeps that `sessionId` is the agent's session that works; nothing is written when it is. */
  worked(workspaceId: string, agentId: string, sessionId: string): void {
    if (this.lastWorked(workspaceId, agentId) === sessionId) return;
    this.change({
      kind: "worked",
      worked: { workspaceId, agentId, sessionId, atMs: this.now() },
    });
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
