// Turns that cross between a conversation and its sub-conversations (ADR-0666): a report from a
// sub-conversation goes up to the agent that started it, in the conversation it started it from,
// and that agent's answer to the reporter goes back down to the sub-conversation.
import type { RoomContext } from "./room-delivery.js";
import { envelopeText } from "./room-envelope.js";
import type { HandOffOrigin } from "./room-handoffs.js";
import type { TeamAgent } from "./workspace-participants.js";

/** The most reporters a conversation remembers, so the map stays bounded. */
const REMEMBERED_REPORTS = 64;

/** Where a mention of one agent goes when it crosses, and the lines on both sides. */
export interface Crossing {
  /** The conversation the turn goes to, and why: a report up, or an answer down. */
  readonly workspaceId: string;
  readonly reason: "report" | "answer";
  /** The line the receiving conversation opens the turn with, naming where it came from. */
  readonly origin: HandOffOrigin;
  /** The quiet line the sending conversation shows, naming where the turn went. */
  readonly line: { readonly code: string; readonly workspace: string };
}

/**
 * A report a conversation took: the sub-conversation it came from, the agent it went to, and the
 * delivery that carried it, once it was made.
 */
interface Report {
  readonly workspaceId: string;
  readonly reportedTo: string;
  deliveryId?: string;
}

/**
 * The reports each conversation took from its sub-conversations, by reporter, so the answer to a
 * report goes back to the sub-conversation it came from.
 */
export class Crossings {
  private readonly reported = new Map<string, Map<string, Report>>();

  /**
   * Whether a turn for `agentId` at the end of a turn in `context`, which `started` delivered,
   * would cross, changing nothing.
   */
  crosses(context: RoomContext, agentId: string, started?: string): boolean {
    return (
      context.parent?.startedBy === agentId ||
      this.answered(context, agentId, started) !== undefined
    );
  }

  /**
   * Where `agentId`, mentioned at the end of a turn in `context` that the delivery `started`
   * began, is reached across conversations, or null when the mention stays in the conversation.
   * - In a sub-conversation, the agent that started it is reached in the conversation it started
   *   it from: the turn is a report.
   * - In a conversation that took a report from `agentId`, the turn the report started answers it
   *   in the sub-conversation the report came from.
   */
  crossing(context: RoomContext, agentId: string, started?: string): Crossing | null {
    const parent = context.parent;
    if (parent !== undefined && parent.startedBy === agentId) {
      const reporters = this.reported.get(parent.workspaceId) ?? new Map<string, Report>();
      reporters.delete(context.agentId);
      reporters.set(context.agentId, { workspaceId: context.workspaceId, reportedTo: agentId });
      if (reporters.size > REMEMBERED_REPORTS)
        reporters.delete(reporters.keys().next().value as string);
      this.reported.set(parent.workspaceId, reporters);
      return {
        workspaceId: parent.workspaceId,
        reason: "report",
        origin: { code: "reported_from", workspace: context.workspaceId },
        line: { code: "reported_to", workspace: parent.workspaceId },
      };
    }
    const report = this.answered(context, agentId, started);
    if (report === undefined) return null;
    this.reported.get(context.workspaceId)?.delete(agentId);
    return {
      workspaceId: report.workspaceId,
      reason: "answer",
      origin: { code: "answered_from", workspace: context.workspaceId },
      line: { code: "answered_to", workspace: report.workspaceId },
    };
  }

  /** Names the delivery that carries `reporter`'s report up, so the turn it starts is known. */
  reportDelivered(crossing: Crossing, reporter: string, deliveryId: string): void {
    const report = this.reported.get(crossing.workspaceId)?.get(reporter);
    if (report !== undefined) report.deliveryId = deliveryId;
  }

  /**
   * The report from `agentId` that a mention of it in `context` answers, or undefined when the
   * mention stays in the conversation, where the reporter joins when it has no session. Only the
   * turn the report's own delivery started answers it below. On 2026-12-01 the product owner's
   * new request to a reviewer, in a turn another agent's message started, crossed down to the
   * reviewer's session in a sub-conversation as the answer to its report, and the work it set off
   * reached a second session of the agent that owned it.
   */
  private answered(context: RoomContext, agentId: string, started?: string): Report | undefined {
    const report = this.reported.get(context.workspaceId)?.get(agentId);
    if (report === undefined || started === undefined) return undefined;
    if (report.reportedTo !== context.agentId || report.deliveryId !== started) return undefined;
    return report;
  }
}

/** The text of a crossing turn: the sender's message, without the other conversation's turns. */
export function crossingText(crossing: Crossing, from: TeamAgent, message: string): string {
  return envelopeText({
    from: from.displayName,
    role: from.roleName,
    message,
    recent: [],
    reason: crossing.reason,
    source: crossing.origin.workspace,
  });
}
