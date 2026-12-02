// One round of offers of sent work (ADR-0698): for each recipient that was looked for, what goes
// back, what is saved as its next batch, and which saved batches are offered now.
import { dissolved } from "./room-send-index.js";
import { dueBatches, lookedFor, offered, planned, readyFor } from "./room-send-plan.js";
import type { SendRecipient } from "./room-send-recipient.js";
import type { SendFiles } from "./room-send-store.js";
import type { PendingSend, SendIndex, SendRelation } from "./room-send-types.js";

/** One saved delivery to offer, and where its work came from. */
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

/** The changes of one round of offers, recipient by recipient. */
export class OfferChanges {
  readonly offers: SendOffer[] = [];
  readonly saved: { deliveryId: string; text: string }[] = [];
  readonly goneBatches: string[] = [];
  readonly unreadable: string[] = [];
  returned = false;

  constructor(
    public index: SendIndex,
    private readonly files: SendFiles,
    private readonly placed: ReadonlyMap<string, string>,
    private readonly nowMs: number,
    private readonly newId: () => string,
  ) {}

  async recipient(workspaceId: string, recipient: SendRecipient): Promise<void> {
    const before = this.index;
    this.index = lookedFor(before, workspaceId, recipient.status, this.nowMs);
    this.noteGone(before);
    if (recipient.status === "gone")
      this.returned ||= this.index.entries.some((entry) => entry.returnedFrom === workspaceId);
    if (recipient.status !== "ready") return;
    this.takeApart(workspaceId);
    const plan = planned(this.index, {
      workspaceId,
      nowMs: this.nowMs,
      newId: this.newId,
      messages: await this.messages(workspaceId),
      placed: new Set(this.placed.keys()),
      nameOf: (agentId) => {
        const agent = recipient.team.find((candidate) => candidate.agentId === agentId);
        return { from: agent?.displayName ?? agentId, role: agent?.roleName ?? "former agent" };
      },
    });
    this.index = plan.index;
    this.saved.push(...plan.batches);
    for (const batch of dueBatches(this.index, workspaceId, this.nowMs)) {
      const text =
        this.saved.find((saved) => saved.deliveryId === batch.deliveryId)?.text ??
        (await this.files.batch(batch.deliveryId));
      if (text === null) {
        // Its messages still stand, so they go out in a new batch next time.
        this.drop([batch.deliveryId]);
        continue;
      }
      this.index = offered(this.index, batch.deliveryId, this.nowMs);
      this.offers.push({
        deliveryId: batch.deliveryId,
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
  }

  /** Takes apart a batch that names a file the current worktree cannot hold. */
  private takeApart(workspaceId: string): void {
    this.drop(
      this.index.batches
        .filter(
          (batch) =>
            batch.workspaceId === workspaceId &&
            (batch.files ?? []).some((sendId) => !this.placed.has(sendId)),
        )
        .map((batch) => batch.deliveryId),
    );
  }

  private drop(deliveryIds: readonly string[]): void {
    if (deliveryIds.length === 0) return;
    const before = this.index;
    this.index = dissolved(before, deliveryIds);
    this.noteGone(before);
  }

  private noteGone(before: SendIndex): void {
    const left = new Set(this.index.batches.map((batch) => batch.deliveryId));
    this.goneBatches.push(
      ...before.batches.map((batch) => batch.deliveryId).filter((id) => !left.has(id)),
    );
  }

  /** The messages ready for a recipient. One that cannot be read is set aside, and leaves. */
  private async messages(workspaceId: string): Promise<Map<string, PendingSend>> {
    const read = new Map<string, PendingSend>();
    for (const entry of readyFor(this.index, workspaceId)) {
      const send = await this.files.message(entry.sendId);
      if (send === null) this.unreadable.push(entry.sendId);
      else read.set(entry.sendId, send);
    }
    if (this.unreadable.length > 0)
      this.index = {
        ...this.index,
        entries: this.index.entries.filter((entry) => !this.unreadable.includes(entry.sendId)),
      };
    return read;
  }
}
