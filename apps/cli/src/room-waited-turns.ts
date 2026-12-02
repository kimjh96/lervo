// Holds what a recipient would receive one by one, and gives it as one turn (Lervo ADE rooms,
// "Turns that waited, and anchors that moved", and "Bounds"): a busy session's deliveries when its
// turn ends, and what the exchange held once its window slides or its loop resumes. Each held
// delivery stays pending in the routing state under its own ID and mention; the batch names them
// as its members, so the session host's one write records a receipt for each.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import type { AnchorState } from "@lervo/repository-knowledge";

import type { SessionActivity } from "./room-activity.js";
import type { RoomDelivery } from "./room-delivery.js";
import { deliveryDigest, envelopeText } from "./room-envelope.js";
import type { RoomExchange, Routed } from "./room-exchange.js";
import type { CountedMention } from "./room-exchange-state.js";
import type { HeldDelivery, HeldStore } from "./room-held.js";
import { heldDigest, type ReadHeldMessage } from "./room-held-text.js";
import type { RoomReceipt } from "./room-ledger.js";
import { LERVO_SENDER, lervoTurn } from "./room-lervo-turn.js";
import { type HeldFor, type PendingDelivery, reasonOf } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { TurnClosing } from "./room-turn-closing.js";
import type { SessionTurn } from "./room-turn.js";
import { buildWaited, type CheckWaitedAnchors, heldMessage } from "./room-waited-batch.js";

/** Silence after which a session that holds deliveries is released as if its turn had ended. */
export const HOLD_LIMIT_MS = 20 * 60_000;

/** What the exchange decides of what it held, as a batch goes out. */
export interface HeldPolicy {
  /** Whether a delivery the exchange held may go now; a busy session's always may. */
  free(held: HeldFor): boolean;
  /** Whether what goes now goes because of a resume or the owner's turn, which resets depth. */
  resets(workspaceId: string): boolean;
  /** A batch went out that carried `released` of the exchange's held deliveries. */
  released(batch: {
    readonly workspaceId: string;
    readonly agentId: string;
    readonly repositoryRoot: string | undefined;
    readonly released: number;
    readonly counted: number;
    readonly oldestHeldMs: number;
  }): void;
}

/** What a held delivery whose text a restart lost leaves in the records. */
export type HeldUnreadable = (pending: PendingDelivery, held: HeldFor) => void;

export interface WaitedPorts {
  readonly store: HeldStore;
  readonly policy: HeldPolicy;
  readonly readHeld?: ReadHeldMessage | undefined;
  readonly unreadable?: HeldUnreadable;
}

const minute = (ms: number) => new Date(ms).toISOString().slice(11, 19);
/** Why an entry waits; one held before reasons waits for its session's turn. */
const reasonOfEntry = (entry: HeldDelivery) =>
  entry.held === undefined ? "busy" : reasonOf(entry.held);

export class WaitedTurns {
  private check: CheckWaitedAnchors | undefined;
  private readonly held: HeldStore;
  private readonly ports: WaitedPorts;

  constructor(
    private readonly now: () => number,
    private readonly newId: () => string,
    private readonly routing: RoomRoutingStore,
    private readonly activity: SessionActivity,
    private readonly exchange: Pick<RoomExchange, "recentOf" | "received" | "waitedPorts">,
    private readonly closings: Pick<TurnClosing, "closeQuietly">,
    private readonly holdLimitMs = HOLD_LIMIT_MS,
  ) {
    this.ports = exchange.waitedPorts();
    this.held = this.ports.store;
  }

  /**
   * What a session's decoded output set off, with each delivery for a busy session held, and
   * the batch of a session whose turn just ended added once its anchors are checked.
   */
  route<T extends Routed & { later: Promise<Routed>[] }>(
    sessionId: string,
    events: readonly HostedDecodedEvent[],
    routed: T,
  ): T {
    routed.deliveries = this.filter(routed.deliveries, sessionId);
    routed.later = routed.later.map((later) =>
      later.then((more) => ({ ...more, deliveries: this.filter(more.deliveries, sessionId) })),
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
      const batch = this.receipt(sessionId, delivery.members, delivery.countedMentions);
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
    counted: readonly CountedMention[] = [],
  ): { receipt: ReturnType<RoomExchange["received"]> | undefined; senders: string[] } {
    const receipts = members.flatMap((memberId) => {
      const member = this.routing.take(memberId);
      if (member?.mention === undefined) return [];
      return [this.exchange.received(sessionId, memberId, member, member.mention)];
    });
    // A counted message's mention closes with the batch, as a cut one's does: its line tells
    // the receiver how to get the text back.
    for (const item of counted) {
      const pending = { deliveryId: item.deliveryId, depth: item.depth, from: "", atMs: 0 };
      receipts.push(this.exchange.received(sessionId, item.deliveryId, pending, item.mention));
    }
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
  filter(deliveries: readonly RoomDelivery[], fromSessionId?: string): RoomDelivery[] {
    return deliveries.filter((delivery) => !this.tryHold(delivery, fromSessionId));
  }

  private tryHold(delivery: RoomDelivery, fromSessionId: string | undefined): boolean {
    const sessionId = delivery.sessionId;
    // A turn that crosses names no session: the session host joins its agent, as before.
    if (sessionId === null) return false;
    if (!this.activity.runs(sessionId) && !this.held.isReleasing(sessionId)) return false;
    const pending = this.routing.pending(delivery.deliveryId);
    if (pending === undefined || pending.owner === true || pending.members !== undefined)
      return false;
    if (pending.heldFor !== undefined) return true;
    // Only a sender's delivered turn reads back into a batch; Lervo's own lines go as before.
    const message = heldMessage({ delivery, heldAtMs: 0 });
    if (message === null) return false;
    const { workspaceId, agentId } = delivery;
    const fromAgentId = pending.mention?.fromAgentId;
    this.held.hold(
      delivery,
      {
        sessionId,
        workspaceId,
        agentId,
        holder: this.routing.holder,
        reason: "busy",
        digest: heldDigest(message.message),
        ...(fromAgentId === undefined ? {} : { fromAgentId }),
        fromRole: message.role,
        ...(fromSessionId === undefined ? {} : { fromSessionId }),
        kind: pending.progress === true ? "progress" : message.answer ? "answer" : "mention",
      },
      this.now(),
    );
    return true;
  }

  /**
   * Takes up what a process that ended held: each held delivery's message is read back from its
   * sender's transcript and held again here. A message no transcript gives back is held as
   * Lervo's line in its place, naming its sender and time, and its mention fails as
   * `held_text_unreadable` (Lervo ADE rooms, "A held message's text across a restart").
   */
  async restore(): Promise<void> {
    for (const pending of this.routing.heldPending()) {
      const held = pending.heldFor!;
      if (this.held.has(pending.deliveryId)) continue;
      // A process that still runs holds its own, as during an upgrade's overlap; it releases
      // them itself, a busy session's by the hold limit.
      const old = reasonOf(held) === "busy" && this.now() - pending.atMs >= this.holdLimitMs;
      if (this.routing.holderRuns(held.holder) && !old) continue;
      const mine = { ...held, holder: this.routing.holder };
      const text = await this.readBack(pending, held);
      if (text !== null) {
        const delivery = { ...this.target(pending, held), deliveryId: pending.deliveryId, text };
        this.held.adopt({ delivery, heldAtMs: pending.atMs, held: mine });
        continue;
      }
      this.ports.unreadable?.(pending, held);
      this.routing.take(pending.deliveryId);
      const deliveryId = this.newId();
      this.routing.made({ deliveryId, depth: 0, from: LERVO_SENDER });
      const line = lervoTurn({
        ...this.target(pending, held),
        deliveryId,
        sessionId: held.sessionId ?? "",
        message: `Lervo restarted and could not read back ${pending.from}'s message sent at ${minute(pending.atMs)}Z. Ask ${pending.from} for it if you need it.`,
      });
      this.held.adopt({
        delivery: { ...line, sessionId: held.sessionId },
        heldAtMs: pending.atMs,
        held: { ...mine, reason: reasonOf(held) },
      });
    }
  }

  private target(pending: PendingDelivery, held: HeldFor) {
    return { workspaceId: held.workspaceId, agentId: held.agentId, sessionId: held.sessionId };
  }

  /** The held turn rebuilt from its sender's message in the sender's transcript, or null. */
  private async readBack(pending: PendingDelivery, held: HeldFor): Promise<string | null> {
    const read = this.ports.readHeld;
    if (read === undefined || held.digest === undefined || held.fromSessionId === undefined)
      return null;
    const message = await read(held.fromSessionId, held.digest).catch(() => null);
    if (message === null) return null;
    return envelopeText({
      from: pending.from,
      role: held.fromRole ?? "",
      message,
      recent: [],
      reason: held.kind ?? "mention",
    });
  }

  holds(key: string): boolean {
    return this.held.holds(key);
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

  /** Whether a held delivery may go: a busy session's always, the exchange's when it frees it. */
  private goes(entry: HeldDelivery): boolean {
    return entry.held === undefined || reasonOfEntry(entry) === "busy"
      ? true
      : this.ports.policy.free(entry.held);
  }

  /**
   * The batch of everything `key` holds that may go, once its anchors are checked. Until it is
   * built, a delivery made for the session joins it. Once built, the session counts as running,
   * so the next delivery waits for the turn the batch starts instead of going ahead of it.
   */
  async release(key: string, early = false): Promise<RoomDelivery[]> {
    this.held.beginRelease(key);
    const checked = new Map<string, readonly AnchorState[]>();
    const going = () => this.held.peek(key).filter((entry) => this.goes(entry));
    const failedFirst = await this.checkInto(going(), checked);
    // What joined while the first check ran is checked too; the check's cache answers repeats.
    const failedJoined = await this.checkInto(
      going().filter((item) => !checked.has(item.delivery.deliveryId)),
      checked,
    );
    const held = this.held.take(key, (entry) => this.goes(entry));
    const newest = held.at(-1);
    if (newest === undefined) return [];
    if (newest.delivery.sessionId !== null) this.activity.began(newest.delivery.sessionId);
    const { workspaceId, agentId } = newest.delivery;
    const exchange = held.filter((entry) => reasonOfEntry(entry) !== "busy");
    const counted = this.routing.counted(workspaceId, agentId);
    if (counted !== undefined)
      this.routing.holding({ kind: "held_uncounted", workspaceId, agentId });
    const built = buildWaited(
      held,
      held.map((item) => checked.get(item.delivery.deliveryId) ?? []),
      this.exchange.recentOf(workspaceId),
      this.now(),
      early,
      {
        checkFailed: failedFirst || failedJoined,
        // The count line names why they waited; a turn's running keeps its own words.
        ...(exchange.length < held.length
          ? {}
          : {
              held: exchange.some((entry) => reasonOfEntry(entry) !== "window")
                ? ("loop" as const)
                : ("window" as const),
            }),
        ...(counted === undefined ? {} : { counted }),
      },
    );
    const pending = built.members.map((id) => this.routing.pending(id));
    // What a stopped loop held goes only after a reset, the owner's turn or a resume, and what
    // the window held goes with one when one released it: its chain starts again. What waited
    // for a turn keeps its depth.
    const resets = this.ports.policy.resets(workspaceId);
    const reset = new Set(
      held
        .filter((entry) => {
          const reason = reasonOfEntry(entry);
          return reason === "loop" || reason === "depth" || (reason === "window" && resets);
        })
        .map((entry) => entry.delivery.deliveryId),
    );
    this.routing.holding({ kind: "held_batched", deliveryIds: built.members });
    const deliveryId = this.newId();
    this.routing.made({
      deliveryId,
      depth: Math.max(
        0,
        ...pending.map((item) =>
          item === undefined || reset.has(item.deliveryId) ? 0 : item.depth,
        ),
      ),
      from: heldMessage(newest)?.from ?? "",
      digest: deliveryDigest(built.text),
      members: built.members,
      ...(counted?.mentions === undefined || counted.mentions.length === 0
        ? {}
        : { countedMentions: counted.mentions }),
      ...(pending.every((item) => item?.progress === true) ? { progress: true as const } : {}),
    });
    if (exchange.length > 0 || counted !== undefined)
      this.ports.policy.released({
        workspaceId,
        agentId,
        repositoryRoot: pending.find((item) => item?.mention !== undefined)?.mention
          ?.repositoryRoot,
        released: exchange.length,
        counted: counted?.count ?? 0,
        oldestHeldMs: Math.max(0, this.now() - Math.min(...held.map((item) => item.heldAtMs))),
      });
    return [{ ...newest.delivery, deliveryId, text: built.text }];
  }

  /**
   * The batches due now, one at a time so the exchange's window is counted as each goes: a busy
   * session's that wrote nothing for the hold limit, as after a turn end this process never saw,
   * and what the exchange held that it frees for a recipient whose turn does not run. The session
   * host's queue still keeps a batch behind a turn that really runs, so releasing early loses
   * nothing.
   */
  async due(): Promise<RoomDelivery[]> {
    const released: RoomDelivery[] = [];
    for (const key of this.held.keys()) {
      const entries = this.held.peek(key);
      const sessionId = entries[0]?.delivery.sessionId ?? null;
      const silent = sessionId === null ? null : this.activity.silentMs(sessionId);
      const busy = entries.some((entry) => reasonOfEntry(entry) === "busy");
      const busyDue = busy && (silent === null || silent >= this.holdLimitMs);
      const idle = sessionId === null || !this.activity.runs(sessionId);
      const freed =
        idle && entries.some((entry) => reasonOfEntry(entry) !== "busy" && this.goes(entry));
      if (busyDue || freed) released.push(...(await this.release(key, busyDue)));
    }
    return released;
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
