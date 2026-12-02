// A room's records (Lervo ADE rooms, "State, events, privacy, and failure meaning"): what the
// router's decisions leave in the conversation's repository, by identifiers, counts, and times
// only. The router decides who a turn reaches; the ledger says what each decision records.
import type { ConversationNote } from "./conversation-notes.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { mentionIdOf, roomEventId, type RoomEvent } from "./room-events.js";

/** What a mention's delivery keeps for its records, from the conversation it came from. */
export interface RoomMention {
  readonly repositoryRoot: string;
  readonly provider: string;
  readonly workspaceId: string;
  readonly fromAgentId: string;
  readonly toAgentId: string;
  /** Whether the delivery brings its agent into the conversation for the first time. */
  readonly joins: boolean;
}

/** A delivered turn's receipt, which attests the note the agent keeps of it (ADR-0648). */
export interface RoomReceipt {
  readonly eventId: string;
  readonly mentionId: string;
  readonly mention: RoomMention;
}

/**
 * The deepest depth a mention's record carries: schema 15 bounds it at 8, below the exchange's
 * depth of 24 (ADR-0664), so a deeper chain records 8 instead of a record the store refuses.
 */
const RECORDED_DEPTH = 8;

/** Where a conversation's records go, when the core resolved its repository. */
interface RecordedConversation {
  readonly workspaceId: string;
  readonly repositoryRoot?: string;
  readonly provider?: string;
}

export class RoomLedger {
  constructor(
    private readonly now: () => number,
    /** Keeps the room's records; nothing reads them back here, and a failure is the caller's. */
    private readonly record: (repositoryRoot: string, events: RoomEvent[]) => void,
    /** Writes an agent's note after a turn a mention delivered (ADR-0648). */
    private readonly note: (note: ConversationNote) => void,
  ) {}

  /**
   * Records a mention becoming delivery `deliveryId`, and returns what its delivery keeps for the
   * records that follow. A conversation without a resolved repository records nothing.
   */
  mentioned(
    conversation: RecordedConversation,
    mention: { deliveryId: string; fromAgentId: string; toAgentId: string; depth: number },
    joins: boolean,
  ): RoomMention | undefined {
    const { repositoryRoot } = conversation;
    if (repositoryRoot === undefined) return undefined;
    this.record(repositoryRoot, [
      {
        type: "room.mention.recorded",
        payload: {
          workspaceId: conversation.workspaceId,
          mentionId: mentionIdOf(mention.deliveryId),
          fromAgentId: mention.fromAgentId,
          toAgentId: mention.toAgentId,
          depth: Math.min(mention.depth, RECORDED_DEPTH),
          occurredAt: this.at(),
        },
      },
    ]);
    return {
      repositoryRoot,
      provider: conversation.provider ?? "claude",
      workspaceId: conversation.workspaceId,
      fromAgentId: mention.fromAgentId,
      toAgentId: mention.toAgentId,
      joins,
    };
  }

  /**
   * Records a mention's delivered turn: its receipt, after the agent's joining it brought. Returns
   * the receipt, which attests the note the agent keeps when the turn ends.
   */
  delivered(sessionId: string, deliveryId: string, mention: RoomMention): RoomReceipt {
    const occurredAt = this.at();
    const digest = providerSessionDigest(mention.provider, sessionId);
    const mentionId = mentionIdOf(deliveryId);
    const delivered: RoomEvent = {
      type: "room.mention.delivered",
      payload: { mentionId, providerSessionDigest: digest, occurredAt },
    };
    const events: RoomEvent[] = [delivered];
    if (mention.joins)
      events.unshift({
        type: "room.participant.joined",
        payload: {
          workspaceId: mention.workspaceId,
          agentId: mention.toAgentId,
          providerSessionDigest: digest,
          mentionedBy: mention.fromAgentId,
          occurredAt,
        },
      });
    this.record(mention.repositoryRoot, events);
    return { eventId: roomEventId(delivered), mentionId, mention };
  }

  /** Hands the note of a delivered turn's last message to the writer, off the answer path. */
  answered(receipt: RoomReceipt, text: string): void {
    this.note({
      repositoryRoot: receipt.mention.repositoryRoot,
      agentId: receipt.mention.toAgentId,
      workspaceId: receipt.mention.workspaceId,
      mentionId: receipt.mentionId,
      receiptEventId: receipt.eventId,
      text,
    });
  }

  /**
   * Records a mention that will not be delivered: as `held_text_unreadable`, a held message whose
   * text no transcript gave back after a restart, which Lervo's line replaced.
   */
  failed(mention: RoomMention, deliveryId: string, code: "held_text_unreadable"): void {
    this.record(mention.repositoryRoot, [
      {
        type: "room.mention.failed",
        payload: { mentionId: mentionIdOf(deliveryId), code, occurredAt: this.at() },
      },
    ]);
  }

  /** Records a delivery the exchange held instead of sending: its window was full, or a loop. */
  held(
    conversation: RecordedConversation,
    hold: {
      fromAgentId: string;
      toAgentId: string;
      reason: "window" | "loop" | "depth";
      waitingCount: number;
      coalesced: boolean;
    },
  ): void {
    if (conversation.repositoryRoot === undefined) return;
    this.record(conversation.repositoryRoot, [
      {
        type: "room.exchange.held",
        payload: {
          workspaceId: conversation.workspaceId,
          ...hold,
          waitingCount: Math.min(Math.max(hold.waitingCount, 1), 10_000),
          occurredAt: this.at(),
        },
      },
    ]);
  }

  /** Records held deliveries going out as one batch, or a stopped loop resuming. */
  released(
    conversation: RecordedConversation,
    release: {
      toAgentId: string | null;
      releasedCount: number;
      countedCount: number;
      trigger: "window" | "owner" | "resume";
      oldestHeldMs: number;
    },
  ): void {
    if (conversation.repositoryRoot === undefined) return;
    this.record(conversation.repositoryRoot, [
      {
        type: "room.exchange.released",
        payload: {
          workspaceId: conversation.workspaceId,
          ...release,
          releasedCount: Math.min(release.releasedCount, 1000),
          countedCount: Math.min(release.countedCount, 10_000),
          oldestHeldMs: Math.min(Math.max(release.oldestHeldMs, 0), 86_400_000),
          occurredAt: this.at(),
        },
      },
    ]);
  }

  /** Records a loop the exchange stopped in a conversation. */
  paused(
    conversation: RecordedConversation,
    pause: { agentTurnCount: number; limit: number; openerAgentId: string | null },
  ): void {
    if (conversation.repositoryRoot === undefined) return;
    this.record(conversation.repositoryRoot, [
      {
        type: "room.exchange.paused",
        payload: {
          workspaceId: conversation.workspaceId,
          agentTurnCount: Math.min(pause.agentTurnCount, 1000),
          limit: pause.limit,
          openerAgentId: pause.openerAgentId,
          occurredAt: this.at(),
        },
      },
    ]);
  }

  private at(): string {
    return new Date(this.now()).toISOString();
  }
}
