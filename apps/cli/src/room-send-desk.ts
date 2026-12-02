// The resident core's side of sent work (ADR-0698): after each turn, and as time passes, it
// releases what may go, finds who receives it, saves each batch before it is offered, and removes
// a message only once the provider has it.
import { resolve } from "node:path";

import { OfferChanges, type SendOffer } from "./room-send-offers.js";
import { importOlderSends } from "./room-send-import.js";
import {
  deliveryReceived,
  dueReleased,
  nextDueMs,
  ownerSpoke,
  turnEnded,
} from "./room-send-index.js";
import { longSendPath, placeLongSend, removeLongSend } from "./room-send-long.js";
import { nextOfferMs, readyFor, SEND_DELIVERY, waitingRecipients } from "./room-send-plan.js";
import type { FindRecipient, SendRecipient } from "./room-send-recipient.js";
import { changeSends, type ImportSends, readSendIndex, type SendFiles } from "./room-send-store.js";
import { fitsWhole } from "./room-send-text.js";
import type { SendIndex, SendRelation } from "./room-send-types.js";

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

/** A line for the sender's conversation about a send its turn made. */
export interface SendLine {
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
  /** What is to be offered now; `turn` names the turn that just ended, when one did. */
  readonly take: (turn: EndedTurn | null) => Promise<SendsTaken>;
  /** The provider has a delivery of sent work. */
  readonly received: (deliveryId: string) => Promise<void>;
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

  take(turn: EndedTurn | null): Promise<SendsTaken> {
    return this.next(() => this.taken(turn));
  }

  received(deliveryId: string): Promise<void> {
    if (!SEND_DELIVERY.test(deliveryId)) return Promise.resolve();
    return this.next(() =>
      changeSends(this.directory, this.now(), (before) => {
        const { index, gone, ended } = deliveryReceived(before, deliveryId);
        const removeAt = new Date(this.now() + LONG_FILE_MS).toISOString();
        return {
          index: {
            ...index,
            longFiles: index.longFiles.map((file) =>
              gone.includes(file.sendId) ? { ...file, removeAt } : file,
            ),
          },
          result: undefined,
          goneSends: gone,
          goneBatches: ended,
        };
      }),
    );
  }

  ownerSpoke(workspaceId: string): Promise<void> {
    return this.next(() =>
      changeSends(this.directory, this.now(), (index) => ({
        index: ownerSpoke(index, workspaceId, this.now()),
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

  private async taken(turn: EndedTurn | null): Promise<SendsTaken> {
    if (await this.idle()) return NOTHING;
    this.reconciled = true;
    const { lines, index } = await this.release(turn);
    const offers = await this.offers(index);
    // Work that went back to its sender waits for a recipient of its own now.
    const again = offers.returned ? await this.offers(offers.index) : offers;
    return {
      offers: [...offers.offers, ...(again === offers ? [] : again.offers)],
      lines,
      nextMs: nextTime(again.index, this.now()),
    };
  }

  /** Whether nothing waits, so nothing is locked or written. */
  private async idle(): Promise<boolean> {
    if (!this.reconciled) return false;
    const index = await readSendIndex(this.directory);
    if (index === null || index.entries.length > 0) return false;
    if (index.longFiles.some((file) => Date.parse(file.removeAt) <= this.now())) return false;
    return (await this.imports(this.now(), new Set())) === null;
  }

  private release(turn: EndedTurn | null): Promise<{ lines: SendLine[]; index: SendIndex }> {
    const nowMs = this.now();
    return changeSends(
      this.directory,
      nowMs,
      async (before, files) => {
        const due = dueReleased(before, nowMs);
        const after = turn === null ? due : turnEnded(due, turn, nowMs);
        const { index, lines } =
          turn === null ? { index: after, lines: [] } : await toldLines(before, after, turn, files);
        const expired = index.longFiles.filter((file) => Date.parse(file.removeAt) <= nowMs);
        for (const file of expired) await removeLongSend(file.path).catch(() => undefined);
        const next = {
          ...index,
          longFiles: index.longFiles.filter((file) => !expired.includes(file)),
        };
        return { index: next, result: { lines, index: next } };
      },
      this.imports,
    );
  }

  /** Saves and offers what is due, for each conversation that work waits for. */
  private async offers(
    seen: SendIndex,
  ): Promise<{ offers: SendOffer[]; index: SendIndex; returned: boolean }> {
    const found = new Map<string, SendRecipient>();
    const placed = new Map<string, string>();
    for (const workspaceId of waitingRecipients(seen)) {
      const recipient = await this.find(workspaceId);
      found.set(workspaceId, recipient);
      if (recipient.status === "ready" && recipient.worktree !== null)
        await this.place(seen, workspaceId, recipient.worktree, placed);
    }
    const nowMs = this.now();
    return changeSends(this.directory, nowMs, async (before, files) => {
      const changes = new OfferChanges(before, files, placed, nowMs, this.newId);
      for (const [workspaceId, recipient] of found) await changes.recipient(workspaceId, recipient);
      const longFiles = [...placed].map(([sendId, path]) => ({
        sendId,
        path,
        removeAt: new Date(nowMs + LONG_FILE_MS).toISOString(),
      }));
      const index = {
        ...changes.index,
        longFiles: [
          ...changes.index.longFiles.filter(
            (file) => !longFiles.some((kept) => kept.path === file.path),
          ),
          ...longFiles,
        ],
      };
      return {
        index,
        result: { offers: changes.offers, index, returned: changes.returned },
        batches: changes.saved,
        goneBatches: changes.goneBatches,
        setAside: changes.unreadable,
      };
    });
  }

  /** Puts each long message a recipient's delivery names into its worktree, before any offer. */
  private async place(
    index: SendIndex,
    workspaceId: string,
    worktree: string,
    placed: Map<string, string>,
  ): Promise<void> {
    const long = [
      ...readyFor(index, workspaceId)
        .filter((entry) => entry.bytes > SURELY_WHOLE_BYTES)
        .map((entry) => entry.sendId),
      ...index.batches
        .filter((batch) => batch.workspaceId === workspaceId)
        .flatMap((batch) => batch.files ?? []),
    ];
    if (long.length === 0) return;
    const sends = await changeSends(this.directory, this.now(), async (unchanged, files) => ({
      index: unchanged,
      result: await Promise.all(long.map((sendId) => files.message(sendId))),
    }));
    for (const send of sends) {
      if (send === null) continue;
      const entry = index.entries.find((candidate) => candidate.sendId === send.sendId);
      if (entry === undefined) continue;
      if (fitsWhole([{ send, entry, from: LONGEST_NAME, role: LONGEST_NAME }])) continue;
      if (await placeLongSend(worktree, send))
        placed.set(send.sendId, resolve(worktree, longSendPath(send.sendId)));
    }
  }
}

/** A name at least as long as any sender's, so a message close to the bound counts as long. */
const LONGEST_NAME = "x".repeat(128);

/** The lines a turn's end shows in its conversation: what it sent, and what is held, once. */
async function toldLines(
  before: SendIndex,
  after: SendIndex,
  turn: EndedTurn,
  files: SendFiles,
): Promise<{ index: SendIndex; lines: SendLine[] }> {
  const lines: SendLine[] = [];
  const told = new Set<string>();
  for (const entry of after.entries) {
    if (entry.sentBy !== turn.agentId || entry.told === true) continue;
    if (entry.source !== undefined && entry.source !== turn.workspaceId) continue;
    const earlier = before.entries.find((candidate) => candidate.sendId === entry.sendId);
    const held = entry.state === "held" ? entry.hold : undefined;
    if (held === undefined && !(earlier?.state === "queued" && entry.state === "ready")) continue;
    const send = await files.message(entry.sendId);
    if (send === null) continue;
    told.add(entry.sendId);
    lines.push({
      code: held === undefined ? "work_sent" : "work_held",
      sentBy: entry.sentBy,
      title: send.title,
      workspaceId: entry.workspaceId,
      ...(send.from === undefined ? {} : { relation: send.from.relation }),
      ...(held === undefined
        ? {}
        : { reason: held.reason, notBeforeMs: Date.parse(held.notBefore) }),
    });
  }
  return {
    lines,
    index: {
      ...after,
      entries: after.entries.map((entry) =>
        told.has(entry.sendId) ? { ...entry, told: true as const } : entry,
      ),
    },
  };
}

/** When something next goes out, or is offered again, by time alone. */
function nextTime(index: SendIndex, nowMs: number): number | null {
  const times = [
    nextDueMs(index, nowMs),
    ...waitingRecipients(index).map((workspaceId) => {
      const blocked = index.entries.some(
        (entry) => entry.workspaceId === workspaceId && entry.blocked !== undefined,
      );
      return blocked ? nowMs + BLOCKED_AGAIN_MS : nextOfferMs(index, workspaceId, nowMs);
    }),
  ].filter((time): time is number => time !== null);
  return times.length === 0 ? null : Math.min(...times);
}
