// Holds what a busy session's turn would receive one by one, and gives it as one turn when that
// turn ends (Lervo ADE rooms, "Turns that waited, and anchors that moved"). Each held delivery
// stays pending in the routing state under its own ID and mention; the batch names them as its
// members, so the session host's one write records a receipt for each.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import type { AnchorState } from "@lervo/repository-knowledge";

import type { SessionActivity } from "./room-activity.js";
import type { RoomDelivery } from "./room-delivery.js";
import { deliveryDigest } from "./room-envelope.js";
import type { RoomExchange, Routed } from "./room-exchange.js";
import { LERVO_SENDER, lervoTurn } from "./room-lervo-turn.js";
import { HeldDeliveries, type HeldDelivery } from "./room-held.js";
import type { RoomReceipt } from "./room-ledger.js";
import type { PendingDelivery } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { TurnClosing } from "./room-turn-closing.js";
import type { SessionTurn } from "./room-turn.js";
import { buildWaited, type CheckWaitedAnchors, heldMessage } from "./room-waited-batch.js";

/** Silence after which a session that holds deliveries is released as if its turn had ended. */
export const HOLD_LIMIT_MS = 20 * 60_000;

export class WaitedTurns {
  private readonly held = new HeldDeliveries();
  private check: CheckWaitedAnchors | undefined;

  constructor(
    private readonly now: () => number,
    private readonly newId: () => string,
    private readonly routing: RoomRoutingStore,
    private readonly activity: SessionActivity,
    private readonly exchange: Pick<RoomExchange, "recentOf" | "received">,
    private readonly closings: Pick<TurnClosing, "closeQuietly">,
    private readonly holdLimitMs = HOLD_LIMIT_MS,
  ) {}

  /**
   * What a session's decoded output set off, with each delivery for a busy session held, and
   * the batch of a session whose turn just ended added once its anchors are checked.
   */
  route<T extends Routed & { later: Promise<Routed>[] }>(
    sessionId: string,
    events: readonly HostedDecodedEvent[],
    routed: T,
  ): T {
    routed.deliveries = this.filter(routed.deliveries);
    routed.later = routed.later.map((later) =>
      later.then((more) => ({ ...more, deliveries: this.filter(more.deliveries) })),
    );
    const ended = events.some(
      (event) => event.kind === "status" && event.event === "turn_finished",
    );
    if (ended && this.holds(sessionId))
      routed.later.push(this.release(sessionId).then((deliveries) => ({ events: [], deliveries })));
    return routed;
  }

  /**
   * What a turn the session host wrote opens with: its receipt, and for a waited batch the
   * deliveries it carries, and the agents whose message it received. The owner's words written
   * into a running turn keep what that turn opened with.
   */
  opening(
    sessionId: string,
    deliveryId: string | undefined,
    delivery: PendingDelivery | undefined,
    earlier: SessionTurn | undefined,
    running: RoomReceipt | undefined,
  ): {
    receipt?: RoomReceipt | undefined;
    members?: readonly string[];
    senders?: readonly string[];
  } {
    if (delivery?.members !== undefined) {
      const batch = this.receipt(sessionId, delivery.members);
      return { receipt: batch.receipt, members: delivery.members, senders: batch.senders };
    }
    if (deliveryId !== undefined && delivery?.mention !== undefined)
      return {
        receipt: this.exchange.received(sessionId, deliveryId, delivery, delivery.mention),
        senders: [delivery.mention.fromAgentId],
      };
    if (deliveryId !== undefined) return { receipt: running };
    return {
      receipt: running,
      ...(earlier?.members === undefined ? {} : { members: earlier.members }),
      ...(earlier?.senders === undefined ? {} : { senders: earlier.senders }),
    };
  }

  /**
   * The receipt of a waited batch the session host wrote: each delivery it carries is received,
   * so each mention has its receipt. The newest one's receipt is the turn's, and the turn's end
   * is routed once under its claim; the others close now, since that one routing answers every
   * agent that waits.
   */
  receipt(
    sessionId: string,
    members: readonly string[],
  ): { receipt: ReturnType<RoomExchange["received"]> | undefined; senders: string[] } {
    const receipts = members.flatMap((memberId) => {
      const member = this.routing.take(memberId);
      if (member?.mention === undefined) return [];
      return [this.exchange.received(sessionId, memberId, member, member.mention)];
    });
    for (const older of receipts.slice(1)) void this.closings.closeQuietly(older.mentionId);
    return {
      receipt: receipts[0],
      senders: [...new Set(receipts.map((item) => item.mention.fromAgentId))],
    };
  }

  /** How a batch checks the anchors its messages name; without one, a batch names no state. */
  checkAnchorsWith(check: CheckWaitedAnchors): void {
    this.check = check;
  }

  /** Holds each delivery for a busy session, and answers the ones that go out now. */
  filter(deliveries: readonly RoomDelivery[]): RoomDelivery[] {
    return deliveries.filter((delivery) => !this.tryHold(delivery));
  }

  private tryHold(delivery: RoomDelivery): boolean {
    const sessionId = delivery.sessionId;
    // A turn that crosses names no session: the session host joins its agent, as before.
    if (sessionId === null) return false;
    if (!this.activity.runs(sessionId) && !this.held.isReleasing(sessionId)) return false;
    const pending = this.routing.pending(delivery.deliveryId);
    if (pending === undefined || pending.owner === true || pending.members !== undefined)
      return false;
    // Only a sender's delivered turn reads back into a batch; Lervo's own lines go as before.
    if (heldMessage({ delivery, heldAtMs: 0 }) === null) return false;
    if (!this.held.hold(sessionId, delivery, this.now())) return false;
    const { workspaceId, agentId } = delivery;
    this.routing.held(delivery.deliveryId, {
      sessionId,
      workspaceId,
      agentId,
      holder: this.routing.holder,
    });
    return true;
  }

  /**
   * The deliveries another process held and lost when it ended: marked held in the routing
   * state, but their text is gone with it. Each becomes Lervo's line to the session that waited,
   * so no message is lost without a word (Lervo ADE rooms, "A held message's text across a
   * restart").
   */
  lost(): RoomDelivery[] {
    return this.routing.allPending().flatMap((pending) => {
      const held = pending.heldFor;
      if (held === undefined || this.held.has(pending.deliveryId)) return [];
      // A process that still runs holds its own, as during an upgrade's overlap, until the hold
      // limit; it releases them itself.
      const old = this.now() - pending.atMs >= this.holdLimitMs;
      if (this.routing.holderRuns(held.holder) && !old) return [];
      this.routing.take(pending.deliveryId);
      const deliveryId = this.newId();
      this.routing.made({ deliveryId, depth: 0, from: LERVO_SENDER });
      const sent = new Date(pending.atMs).toISOString().slice(11, 19);
      return [
        lervoTurn({
          deliveryId,
          workspaceId: held.workspaceId,
          agentId: held.agentId,
          sessionId: held.sessionId,
          message: `Lervo restarted and could not read back ${pending.from}'s message sent at ${sent}Z, which waited for your turn to end. Ask ${pending.from} for it if you need it.`,
        }),
      ];
    });
  }

  holds(sessionId: string): boolean {
    return this.held.holds(sessionId);
  }

  /** The agents whose mentions `sessionId` holds, which its running turn has not seen. */
  unseen(sessionId: string): ReadonlySet<string> {
    return new Set(
      this.held.peek(sessionId).flatMap((item) => {
        const from = this.routing.pending(item.delivery.deliveryId)?.mention?.fromAgentId;
        return from === undefined ? [] : [from];
      }),
    );
  }

  /**
   * The batch of everything `sessionId` holds, once its anchors are checked. Until it is built,
   * a delivery made for the session joins it. Once built, the session counts as running, so the
   * next delivery waits for the turn the batch starts instead of going ahead of it.
   */
  async release(sessionId: string, early = false): Promise<RoomDelivery[]> {
    this.held.beginRelease(sessionId);
    const checked = new Map<string, readonly AnchorState[]>();
    const failedFirst = await this.checkInto(this.held.peek(sessionId), checked);
    // What joined while the first check ran is checked too; the check's cache answers repeats.
    const failedJoined = await this.checkInto(
      this.held.peek(sessionId).filter((item) => !checked.has(item.delivery.deliveryId)),
      checked,
    );
    const held = this.held.take(sessionId);
    const newest = held.at(-1);
    if (newest === undefined) return [];
    this.activity.began(sessionId);
    const states = held.map((item) => checked.get(item.delivery.deliveryId) ?? []);
    const { workspaceId } = newest.delivery;
    const built = buildWaited(
      held,
      states,
      this.exchange.recentOf(workspaceId),
      this.now(),
      early,
      {
        checkFailed: failedFirst || failedJoined,
      },
    );
    const pending = built.members.map((id) => this.routing.pending(id));
    const deliveryId = this.newId();
    this.routing.made({
      deliveryId,
      depth: Math.max(0, ...pending.map((item) => item?.depth ?? 0)),
      from: heldMessage(newest)?.from ?? "",
      digest: deliveryDigest(built.text),
      members: built.members,
      ...(pending.every((item) => item?.progress === true) ? { progress: true as const } : {}),
    });
    return [{ ...newest.delivery, deliveryId, text: built.text }];
  }

  /**
   * The batches of sessions that hold deliveries and have written nothing for the hold limit,
   * as after a turn end this process never saw. The session host's queue still keeps a batch
   * behind a turn that really runs, so releasing early loses nothing.
   */
  async due(): Promise<RoomDelivery[]> {
    const due = this.held.sessions().filter((sessionId) => {
      const silent = this.activity.silentMs(sessionId);
      return silent === null || silent >= this.holdLimitMs;
    });
    const released = await Promise.all(due.map((sessionId) => this.release(sessionId, true)));
    return released.flat();
  }

  /** Checks the anchors of `held` into `into`; true when the check itself failed. */
  private async checkInto(
    held: readonly HeldDelivery[],
    into: Map<string, readonly AnchorState[]>,
  ): Promise<boolean> {
    if (this.check === undefined || held.length === 0) return false;
    const messages = held.map((item) => heldMessage(item)?.message ?? "");
    try {
      const states = await this.check(messages);
      held.forEach((item, index) => into.set(item.delivery.deliveryId, states[index] ?? []));
      return false;
    } catch {
      return true;
    }
  }
}
