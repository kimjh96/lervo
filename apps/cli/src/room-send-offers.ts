// One round of sent work (ADR-0698): for each recipient that was looked for, what goes back, what
// is saved as its next batch, and which saved batches an answer may carry now.
import { dissolved } from "./room-send-index.js";
import type { LongPlace } from "./room-send-long.js";
import {
  dueBatches,
  lookedFor,
  planned,
  readyFor,
  UNCONFIRMED_MS,
  unoffered,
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
    if (!this.takeApart(workspaceId)) return;
    const messages = await this.messages(workspaceId);
    if (messages === null) return;
    const plan = planned(this.index, {
      workspaceId,
      nowMs: this.nowMs,
      newId: this.newId,
      messages,
      placed: this.placed,
      nameOf: (agentId) => {
        const agent = recipient.team.find((candidate) => candidate.agentId === agentId);
        return { from: agent?.displayName ?? agentId, role: agent?.roleName ?? "former agent" };
      },
    });
    this.index = plan.index;
    this.saved.push(...plan.batches);
    for (const batch of dueBatches(this.index, workspaceId, this.nowMs))
      await this.offer(batch, recipient);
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
   * Takes apart a batch that names a file the current worktree can never hold. False when that is
   * not known yet, so this recipient is offered nothing in this round.
   */
  private takeApart(workspaceId: string): boolean {
    const named = this.index.batches.filter(
      (batch) =>
        batch.workspaceId === workspaceId &&
        batch.received !== true &&
        (batch.files ?? []).some((sendId) => this.placed.get(sendId) !== "placed"),
    );
    const unfit = named.filter(
      (batch) =>
        (batch.files ?? []).some((sendId) => this.placed.get(sendId) === "unfit") ||
        // No worktree was found for an hour: the message is not kept waiting for one.
        ((batch.files ?? []).some((sendId) => !this.placed.has(sendId)) &&
          batch.firstOfferedAt !== undefined &&
          this.nowMs - Date.parse(batch.firstOfferedAt) >= UNCONFIRMED_MS),
    );
    this.drop(unfit.map((batch) => batch.deliveryId));
    return named.length === unfit.length;
  }

  private drop(deliveryIds: readonly string[]): void {
    if (deliveryIds.length > 0) this.index = dissolved(this.index, deliveryIds);
  }

  /**
   * The messages ready for a recipient. One whose content is wrong is set aside, and leaves. Null
   * when a read failed: newer work must not pass the message, so the recipient waits.
   */
  private async messages(workspaceId: string): Promise<Map<string, PendingSend> | null> {
    const read = new Map<string, PendingSend>();
    const wrong: string[] = [];
    for (const entry of readyFor(this.index, workspaceId)) {
      let send: PendingSend | null;
      try {
        send = await this.files.message(entry.sendId);
      } catch {
        return null;
      }
      if (send === null) wrong.push(entry.sendId);
      else read.set(entry.sendId, send);
    }
    this.unreadable.push(...wrong);
    if (wrong.length > 0)
      this.index = {
        ...this.index,
        entries: this.index.entries.filter((entry) => !wrong.includes(entry.sendId)),
      };
    return read;
  }
}
