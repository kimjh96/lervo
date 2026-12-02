// The resident core's side of sent work (ADR-0698): after each turn, and as time passes, it
// releases what may go, finds who receives it, saves each batch before it is offered, and removes
// a message only once the provider has it.
import { resolve } from "node:path";

import { OfferChanges, type SendOffer, type SessionsBusy } from "./room-send-offers.js";
import { importOlderSends, type ImportSends } from "./room-send-import.js";
import {
  deliveryReceived,
  dueReleased,
  nextDueMs,
  nextPlaceMs,
  ownerSpoke,
  repeatedBatches,
  told,
  turnEnded,
} from "./room-send-index.js";
import { type LongPlace, longSendPath, placeLongSend, removeLongSend } from "./room-send-long.js";
import { nextOfferMs, offered, readyFor, waitingRecipients, written } from "./room-send-plan.js";
import type { FindRecipient, SendRecipient } from "./room-send-recipient.js";
import { changeSends, readSendIndex, type SendFiles } from "./room-send-store.js";
import { fitsWhole } from "./room-send-text.js";
import type { SendEntry, SendIndex, SendRelation } from "./room-send-types.js";

/** How long a long message's file stays in the worktree after the message was received. */
const LONG_FILE_MS = 7 * 24 * 60 * 60 * 1000;
/** How soon a blocked recipient is looked for again. */
const BLOCKED_AGAIN_MS = 5 * 60 * 1000;
/** A message this small always fits a delivery. */
const SURELY_WHOLE_BYTES = 32 * 1024;

/** The end of an agent's turn in a conversation. */
export interface EndedTurn {
  readonly agentId: string;
  readonly workspaceId: string;
}

/** Which turns run now, as the room follows them. */
export interface RoomTurns {
  /** Whether the session that would receive a delivery runs a turn. */
  readonly busy: SessionsBusy;
  /** Whether an agent's turn runs in a conversation, or in any when none is named. */
  readonly running: (agentId: string, workspaceId: string | undefined) => boolean;
}

/** A line for the sender's conversation about a send its turn made. */
export interface SendLine {
  readonly sendId: string;
  readonly code: "work_sent" | "work_held";
  readonly sentBy: string;
  readonly title: string;
  readonly workspaceId: string;
  readonly relation?: SendRelation;
  readonly reason?: string;
  readonly notBeforeMs?: number;
}

export interface SendsTaken {
  readonly offers: readonly SendOffer[];
  readonly lines: readonly SendLine[];
  /** When something is next due by time alone. */
  readonly nextMs: number | null;
}

const NOTHING: SendsTaken = { offers: [], lines: [], nextMs: null };

export type { SendOffer } from "./room-send-offers.js";

/** The sent work of this host, as the room link uses it. */
export interface RoomSends {
  /**
   * What an answer may carry now, and the lines of the turn that just ended, when one did. It
   * records neither as carried.
   */
  readonly take: (turn: EndedTurn | null, turns: RoomTurns) => Promise<SendsTaken>;
  /** An answer to the session host carried these deliveries. */
  readonly carried: (deliveryIds: readonly string[]) => Promise<void>;
  /** The session host asked for a delivery's bytes, which proves nothing yet. */
  readonly written: (deliveryId: string) => Promise<void>;
  /** The provider of a session in `workspaceId` repeated texts with these digests. */
  readonly repeated: (workspaceId: string | null, digests: readonly string[]) => Promise<void>;
  /** The sender's conversation shows the lines of these sends. */
  readonly told: (sendIds: readonly string[]) => Promise<void>;
  /** The owner spoke in a conversation (ADR-0670). */
  readonly ownerSpoke: (workspaceId: string) => Promise<void>;
}

export class SendDesk implements RoomSends {
  private queue: Promise<unknown> = Promise.resolve();
  private reconciled = false;
  private readonly imports: ImportSends;

  constructor(
    private readonly directory: string,
    private readonly find: FindRecipient,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {
    this.imports = importOlderSends(directory);
  }

  take(turn: EndedTurn | null, turns: RoomTurns): Promise<SendsTaken> {
    return this.next(() => this.taken(turn, turns));
  }

  carried(deliveryIds: readonly string[]): Promise<void> {
    return this.change((index) => offered(index, deliveryIds, this.now()));
  }

  written(deliveryId: string): Promise<void> {
    return this.change((index) => written(index, deliveryId, this.now()));
  }

  told(sendIds: readonly string[]): Promise<void> {
    return this.change((index) => told(index, sendIds));
  }

  ownerSpoke(workspaceId: string): Promise<void> {
    return this.change((index) => ownerSpoke(index, workspaceId, this.now()));
  }

  /** Removes what the provider shows it has. What it repeats of other turns is read only. */
  repeated(workspaceId: string | null, digests: readonly string[]): Promise<void> {
    return this.next(async () => {
      const seen = await readSendIndex(this.directory);
      if (seen !== null && repeatedBatches(seen, workspaceId, digests).length === 0) return;
      await changeSends(this.directory, this.now(), (before) => {
        let index = before;
        const gone: string[] = [];
        const ended: string[] = [];
        for (const deliveryId of repeatedBatches(before, workspaceId, digests)) {
          const received = deliveryReceived(index, deliveryId);
          index = received.index;
          gone.push(...received.gone);
          ended.push(...received.ended);
        }
        const removeAt = new Date(this.now() + LONG_FILE_MS).toISOString();
        const longFiles = index.longFiles.map((file) =>
          gone.includes(file.sendId) ? { ...file, removeAt } : file,
        );
        return {
          index: { ...index, longFiles },
          result: undefined,
          goneSends: gone,
          goneBatches: ended,
        };
      });
    });
  }

  private change(next: (index: SendIndex) => SendIndex): Promise<void> {
    return this.next(() =>
      changeSends(this.directory, this.now(), (index) => ({
        index: next(index),
        result: undefined,
      })),
    );
  }

  /** One thing at a time, in order. */
  private next<T>(work: () => Promise<T>): Promise<T> {
    const done = this.queue.then(work, work);
    this.queue = done.catch(() => undefined);
    return done;
  }

  private async taken(turn: EndedTurn | null, turns: RoomTurns): Promise<SendsTaken> {
    if (await this.idle()) return NOTHING;
    const { lines, index } = await this.release(turn, turns);
    this.reconciled = true;
    const first = await this.offers(index, turns);
    // Work that went back to its sender waits for a recipient of its own now.
    const again = first.returned ? await this.offers(first.index, turns) : null;
    const last = again ?? first;
    return {
      offers: again === null ? first.offers : [...first.offers, ...again.offers],
      lines,
      nextMs: nextTime(last.index, this.now()),
    };
  }

  /** Whether nothing waits, so nothing is locked or written. */
  private async idle(): Promise<boolean> {
    if (!this.reconciled) return false;
    const index = await readSendIndex(this.directory);
    if (index === null || index.entries.length > 0) return false;
    if (index.longFiles.some((file) => Date.parse(file.removeAt) <= this.now())) return false;
    return !(await this.imports.waits());
  }

  private release(
    turn: EndedTurn | null,
    turns: RoomTurns,
  ): Promise<{ lines: SendLine[]; index: SendIndex }> {
    const nowMs = this.now();
    const running = (entry: SendEntry) => turns.running(entry.sentBy, entry.source);
    return changeSends(
      this.directory,
      nowMs,
      async (before, files) => {
        const due = dueReleased(before, nowMs, running);
        const after = turn === null ? due : turnEnded(due, turn, nowMs);
        const lines = turn === null ? [] : await linesOf(after, turn, files);
        const expired = after.longFiles.filter((file) => Date.parse(file.removeAt) <= nowMs);
        for (const file of expired) await removeLongSend(file.path).catch(() => undefined);
        const index = {
          ...after,
          longFiles: after.longFiles.filter((file) => !expired.includes(file)),
        };
        return { index, result: { lines, index } };
      },
      this.imports,
    );
  }

  /** Saves what is due, for each conversation that work waits for, and answers what may be carried. */
  private async offers(
    seen: SendIndex,
    turns: RoomTurns,
  ): Promise<{ offers: SendOffer[]; index: SendIndex; returned: boolean }> {
    const found = new Map<string, SendRecipient>();
    const placed = new Map<string, LongPlace>();
    const paths = new Map<string, string>();
    for (const workspaceId of waitingRecipients(seen)) {
      const recipient = await this.find(workspaceId);
      found.set(workspaceId, recipient);
      if (recipient.status === "ready" && recipient.worktree !== null)
        await this.place(seen, workspaceId, recipient.worktree, placed, paths);
    }
    const nowMs = this.now();
    return changeSends(this.directory, nowMs, async (before, files) => {
      const busy = (sessions: readonly string[]) => turns.busy(sessions);
      const changes = new OfferChanges(before, files, placed, nowMs, this.newId, busy);
      for (const [workspaceId, recipient] of found) await changes.recipient(workspaceId, recipient);
      const longFiles = [...paths].map(([sendId, path]) => ({
        sendId,
        path,
        removeAt: new Date(nowMs + LONG_FILE_MS).toISOString(),
      }));
      const kept = changes.index.longFiles.filter(
        (file) => !longFiles.some((placedFile) => placedFile.path === file.path),
      );
      const index = { ...changes.index, longFiles: [...kept, ...longFiles] };
      return {
        index,
        result: { offers: changes.offers, index, returned: changes.returned },
        batches: changes.standing(),
        goneBatches: changes.gone(before),
        setAside: changes.unreadable,
      };
    });
  }

  /** Puts each long message a recipient's delivery names into its worktree, before any offer. */
  private async place(
    index: SendIndex,
    workspaceId: string,
    worktree: string,
    placed: Map<string, LongPlace>,
    paths: Map<string, string>,
  ): Promise<void> {
    const named = index.batches
      .filter((batch) => batch.workspaceId === workspaceId && batch.received !== true)
      .flatMap((batch) => batch.files ?? []);
    const ready = readyFor(index, workspaceId)
      .filter((entry) => entry.bytes > SURELY_WHOLE_BYTES)
      .map((entry) => entry.sendId);
    for (const sendId of new Set([...named, ...ready])) {
      const entry = index.entries.find((candidate) => candidate.sendId === sendId);
      if (entry === undefined) continue;
      const send = await changeSends(this.directory, this.now(), async (unchanged, files) => ({
        index: unchanged,
        result: await files.message(sendId).catch(() => null),
      }));
      if (send === null) {
        placed.set(sendId, "unsure");
        continue;
      }
      if (fitsWhole([{ send, entry, from: LONGEST_NAME, role: LONGEST_NAME }])) continue;
      const place = await placeLongSend(worktree, send);
      placed.set(sendId, place);
      if (place === "placed") paths.set(sendId, resolve(worktree, longSendPath(sendId)));
    }
  }
}

/** A name at least as long as any sender's, so a message close to the bound counts as long. */
const LONGEST_NAME = "x".repeat(128);

/** The lines a turn's end shows in its conversation: what it sent, and what is held, once each. */
async function linesOf(index: SendIndex, turn: EndedTurn, files: SendFiles): Promise<SendLine[]> {
  const lines: SendLine[] = [];
  for (const entry of index.entries) {
    if (entry.sentBy !== turn.agentId || entry.told === true || entry.state === "queued") continue;
    if (entry.source !== undefined && entry.source !== turn.workspaceId) continue;
    if (entry.returnedFrom !== undefined) continue;
    const send = await files.message(entry.sendId).catch(() => null);
    if (send === null) continue;
    const hold = entry.state === "held" ? entry.hold : undefined;
    lines.push({
      sendId: entry.sendId,
      code: hold === undefined ? "work_sent" : "work_held",
      sentBy: entry.sentBy,
      title: send.title,
      workspaceId: entry.workspaceId,
      ...(send.from === undefined ? {} : { relation: send.from.relation }),
      ...(hold === undefined
        ? {}
        : { reason: hold.reason, notBeforeMs: Date.parse(hold.notBefore) }),
    });
  }
  return lines;
}

/** When something next goes out, or is offered again, by time alone. */
function nextTime(index: SendIndex, nowMs: number): number | null {
  const ready = index.entries.filter((entry) => entry.state === "ready");
  const places = [
    ...new Set(ready.filter((entry) => entry.blocked === "place").map((entry) => entry.sentBy)),
  ].map((sentBy) => nextPlaceMs(index, sentBy));
  const times = [
    nextDueMs(index, nowMs),
    ...places,
    ...waitingRecipients(index).map((workspaceId) => nextOfferMs(index, workspaceId, nowMs)),
    // A recipient that cannot receive now, a check that failed, and a turn whose end is not seen.
    ...(ready.some((entry) => entry.blocked !== "undeliverable") ||
    index.batches.some((batch) => batch.missingAt !== undefined)
      ? [nowMs + BLOCKED_AGAIN_MS]
      : []),
  ].filter((time): time is number => time !== null);
  return times.length === 0 ? null : Math.min(...times);
}
