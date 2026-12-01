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

/** A report a conversation took: the sub-conversation it came from, and the agent it went to. */
interface Report {
  readonly workspaceId: string;
  readonly reportedTo: string;
}

/**
 * The reports each conversation took from its sub-conversations, by reporter, so the answer to a
 * report goes back to the sub-conversation it came from.
 */
export class Crossings {
  private readonly reported = new Map<string, Map<string, Report>>();

  /** Whether a turn for `agentId` at the end of a turn in `context` would cross, changing nothing. */
  crosses(context: RoomContext, agentId: string): boolean {
    return context.parent?.startedBy === agentId || this.answered(context, agentId) !== undefined;
  }

  /**
   * Where `agentId`, mentioned at the end of a turn in `context`, is reached across conversations,
   * or null when the mention stays in the conversation.
   * - In a sub-conversation, the agent that started it is reached in the conversation it started
   *   it from: the turn is a report.
   * - In a conversation that took a report from `agentId`, the agent the report went to reaches it
   *   in the sub-conversation the report came from: the turn is an answer.
   */
  crossing(context: RoomContext, agentId: string): Crossing | null {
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
    const report = this.answered(context, agentId);
    if (report === undefined) return null;
    this.reported.get(context.workspaceId)?.delete(agentId);
    return {
      workspaceId: report.workspaceId,
      reason: "answer",
      origin: { code: "answered_from", workspace: context.workspaceId },
      line: { code: "answered_to", workspace: report.workspaceId },
    };
  }

  /**
   * The report from `agentId` that a mention of it in `context` answers, or undefined when the
   * mention stays in the conversation. Only the agent the report went to answers it below. Another
   * agent's mention, or one for a reporter that has a session here, reaches the reporter here: on
   * 2026-11-29 a third agent's answer to the product owner went to the owner's session in a
   * sub-conversation, not the one that asked.
   */
  private answered(context: RoomContext, agentId: string): Report | undefined {
    const report = this.reported.get(context.workspaceId)?.get(agentId);
    if (report?.reportedTo !== context.agentId || context.sessions.has(agentId)) return undefined;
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
