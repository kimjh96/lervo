// One round of sent work (ADR-0698): for each recipient that was looked for, what goes back, what
// is saved as its next batch, and which saved batches an answer may carry now.
import { dissolved } from "./room-send-index.js";
import type { LongPlace } from "./room-send-long.js";
import {
  dueBatches,
  lookedFor,
  notedUnsure,
  planned,
  readyFor,
  UNCONFIRMED_MS,
  unoffered,
  wasCarried,
  waitsForTurn,
} from "./room-send-plan.js";
import type { SendRecipient } from "./room-send-recipient.js";
import type { SendFiles } from "./room-send-store.js";
import type { PendingSend, SendBatch, SendIndex, SendRelation } from "./room-send-types.js";

/** One saved delivery an answer may carry, and where its work came from. */
export interface SendOffer {
  readonly deliveryId: string;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly sessions: readonly string[];
  readonly text: string;
  readonly members: readonly string[];
  readonly from: string;
  readonly source?: string;
  readonly relation?: SendRelation;
}

/** Whether any session of a recipient runs a turn, so its work waits for that turn's end. */
export type SessionsBusy = (sessions: readonly string[]) => boolean;

/** The changes of one round, recipient by recipient. */
export class OfferChanges {
  readonly offers: SendOffer[] = [];
  readonly saved: { deliveryId: string; text: string }[] = [];
  readonly unreadable: string[] = [];
  returned = false;

  constructor(
    public index: SendIndex,
    private readonly files: SendFiles,
    private readonly placed: ReadonlyMap<string, LongPlace>,
    private readonly nowMs: number,
    private readonly newId: () => string,
    private readonly busy: SessionsBusy,
  ) {}

  /** The batches that stood before this round and do not any more. */
  gone(before: SendIndex): string[] {
    const left = new Set(this.index.batches.map((batch) => batch.deliveryId));
    return before.batches.map((batch) => batch.deliveryId).filter((id) => !left.has(id));
  }

  /** What a round saved and no longer stands is never written. */
  standing(): { deliveryId: string; text: string }[] {
    const left = new Set(this.index.batches.map((batch) => batch.deliveryId));
    return this.saved.filter((saved) => left.has(saved.deliveryId));
  }

  async recipient(workspaceId: string, recipient: SendRecipient): Promise<void> {
    this.index = lookedFor(this.index, workspaceId, recipient.status, this.nowMs);
    if (recipient.status === "gone")
      this.returned ||= this.index.entries.some((entry) => entry.returnedFrom === workspaceId);
    if (recipient.status !== "ready") return;
    const busy = this.busy(recipient.sessions);
    // Nothing that no answer carried is final: it waits for the turn's end, or takes newer work in.
    if (busy || readyFor(this.index, workspaceId).length > 0)
      this.drop(unoffered(this.index, workspaceId));
    this.index = waitsForTurn(this.index, workspaceId, busy, this.nowMs);
    // The session host keeps what it took behind the running turn; nothing new goes to it.
    if (busy) return;
    this.index = notedUnsure(this.index, this.placed, this.nowMs);
    const unplaced = this.takeApart(workspaceId, recipient.worktree === null);
    const { messages, waiting } = await this.messages(workspaceId);
    const plan = planned(this.index, {
      workspaceId,
      nowMs: this.nowMs,
      newId: this.newId,
      messages,
      placed: this.placed,
      waiting,
      nameOf: (agentId) => {
        const agent = recipient.team.find((candidate) => candidate.agentId === agentId);
        return { from: agent?.displayName ?? agentId, role: agent?.roleName ?? "former agent" };
      },
    });
    this.index = plan.index;
    this.saved.push(...plan.batches);
    for (const batch of dueBatches(this.index, workspaceId, this.nowMs))
      if (!unplaced.has(batch.deliveryId)) await this.offer(batch, recipient);
  }

  private async offer(
    batch: SendBatch,
    recipient: Extract<SendRecipient, { status: "ready" }>,
  ): Promise<void> {
    const { deliveryId, workspaceId } = batch;
    let text = this.saved.find((saved) => saved.deliveryId === deliveryId)?.text ?? null;
    try {
      text ??= await this.files.batch(deliveryId);
    } catch {
      // A failed read changes nothing; the next round reads it again.
      return;
    }
    if (text === null) {
      // Its text is gone and its messages still stand, so they go out in a new batch next time.
      this.drop([deliveryId]);
      return;
    }
    this.offers.push({
      deliveryId,
      workspaceId,
      agentId: recipient.agentId,
      sessions: recipient.sessions,
      text,
      members: batch.members,
      from: batch.from,
      ...(batch.source === undefined ? {} : { source: batch.source }),
      ...(batch.relation === undefined ? {} : { relation: batch.relation }),
    });
  }

  /**
   * Takes apart a batch that names a file the current worktree can never hold, or that no answer
   * carried yet. A carried one waits: for a check that fails, or for a worktree that is missing,
   * which is an hour at most from when it went missing. Answers the batches that wait so.
   */
  private takeApart(workspaceId: string, missing: boolean): Set<string> {
    const apart: string[] = [];
    const waiting = new Set<string>();
    const batches = this.index.batches.map((batch): SendBatch => {
      const files = batch.files ?? [];
      if (batch.workspaceId !== workspaceId || batch.received === true || files.length === 0)
        return batch;
      const { missingAt, ...here } = batch;
      const places = files.map((sendId) => this.placed.get(sendId));
      if (places.every((place) => place === "placed")) return here;
      const since = missing ? (missingAt ?? new Date(this.nowMs).toISOString()) : undefined;
      const long = since !== undefined && this.nowMs - Date.parse(since) >= UNCONFIRMED_MS;
      if (places.includes("unfit") || long || !wasCarried(batch)) apart.push(batch.deliveryId);
      else waiting.add(batch.deliveryId);
      return since === undefined ? here : { ...here, missingAt: since };
    });
    this.index = { ...this.index, batches };
    this.drop(apart);
    return waiting;
  }

  private drop(deliveryIds: readonly string[]): void {
    if (deliveryIds.length > 0) this.index = dissolved(this.index, deliveryIds);
  }

  /**
   * The messages ready for a recipient. One whose content is wrong is set aside, and leaves. After
   * a failed read nothing is known of it, so its sender waits: newer work must not pass it.
   */
  private async messages(
    workspaceId: string,
  ): Promise<{ messages: Map<string, PendingSend>; waiting: Set<string> }> {
    const messages = new Map<string, PendingSend>();
    const waiting = new Set<string>();
    const wrong: string[] = [];
    for (const entry of readyFor(this.index, workspaceId)) {
      try {
        const send = await this.files.message(entry.sendId);
        if (send === null) wrong.push(entry.sendId);
        else messages.set(entry.sendId, send);
      } catch {
        waiting.add(entry.sentBy);
      }
    }
    this.unreadable.push(...wrong);
    if (wrong.length > 0)
      this.index = {
        ...this.index,
        entries: this.index.entries.filter((entry) => !wrong.includes(entry.sendId)),
      };
    return { messages, waiting };
  }
}
