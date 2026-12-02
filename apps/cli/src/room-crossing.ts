// Turns that cross between a conversation and its sub-conversations (ADR-0666): a report from a
// sub-conversation goes up to the agent that started it, in the conversation it started it from,
// and that agent's answer to the reporter goes back down to the sub-conversation.
import type { RoomContext } from "./room-delivery.js";
import { envelopeText } from "./room-envelope.js";
import type { HandOffOrigin } from "./room-handoffs.js";
import type { TeamAgent } from "./workspace-participants.js";

/** The most reporters a conversation remembers, so the map stays bounded. */
const REMEMBERED_REPORTERS = 64;
/** The most unanswered reports kept per reporter; the oldest is dropped past it. */
const REMEMBERED_REPORTS = 8;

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

/** A report a conversation took and has not answered: where it came from, and where it went. */
interface Report {
  /** The sub-conversation it came from. */
  readonly workspaceId: string;
  /** The agent it went to. */
  readonly reportedTo: string;
  /** The delivery that carried it up, which starts the turn that answers it. */
  readonly deliveryId: string;
}

/**
 * The reports each conversation took from its sub-conversations and has not answered, by
 * reporter, so the answer to a report goes back to the sub-conversation it came from.
 */
export class Crossings {
  private readonly reported = new Map<string, Map<string, Report[]>>();

  /**
   * Whether a turn for `agentId` at the end of a turn in `context`, which `started` delivered,
   * would cross, changing nothing.
   */
  crosses(context: RoomContext, agentId: string, started?: readonly string[]): boolean {
    return (
      context.parent?.startedBy === agentId ||
      this.answered(context, agentId, started) !== undefined
    );
  }

  /**
   * Where `agentId`, mentioned at the end of a turn in `context` that the deliveries `started`
   * began, is reached across conversations, or null when the mention stays in the conversation.
   * - In a sub-conversation, the agent that started it is reached in the conversation it started
   *   it from: the turn is a report.
   * - In a conversation that took a report from `agentId`, the turn the report started answers it
   *   in the sub-conversation the report came from.
   */
  crossing(context: RoomContext, agentId: string, started?: readonly string[]): Crossing | null {
    const parent = context.parent;
    if (parent !== undefined && parent.startedBy === agentId)
      return {
        workspaceId: parent.workspaceId,
        reason: "report",
        origin: { code: "reported_from", workspace: context.workspaceId },
        line: { code: "reported_to", workspace: parent.workspaceId },
      };
    const report = this.answered(context, agentId, started);
    if (report === undefined) return null;
    this.forget(context.workspaceId, agentId, report);
    return {
      workspaceId: report.workspaceId,
      reason: "answer",
      origin: { code: "answered_from", workspace: context.workspaceId },
      line: { code: "answered_to", workspace: report.workspaceId },
    };
  }

  /**
   * Keeps the report that `deliveryId` carries up from `reporter` to `reportedTo`, until the turn
   * it starts answers it. Each report is kept apart, so two that wait in the receiving session's
   * queue are each answered below by the turn each one starts.
   */
  reportDelivered(
    crossing: Crossing,
    reporter: string,
    reportedTo: string,
    deliveryId: string,
  ): void {
    const reporters = this.reported.get(crossing.workspaceId) ?? new Map<string, Report[]>();
    const reports = reporters.get(reporter) ?? [];
    reporters.delete(reporter);
    reporters.set(reporter, [
      ...reports.slice(-(REMEMBERED_REPORTS - 1)),
      { workspaceId: crossing.origin.workspace, reportedTo, deliveryId },
    ]);
    if (reporters.size > REMEMBERED_REPORTERS)
      reporters.delete(reporters.keys().next().value as string);
    this.reported.set(crossing.workspaceId, reporters);
  }

  /**
   * The report from `agentId` that a mention of it in `context` answers, or undefined when the
   * mention stays in the conversation, where the reporter joins when it has no session. Only the
   * turn a report's own delivery started answers it below. On 2026-12-01 the product owner's new
   * request to a reviewer, in a turn another agent's message started, crossed down to the
   * reviewer's session in a sub-conversation as the answer to its report, and the work it set off
   * reached a second session of the agent that owned it.
   */
  private answered(
    context: RoomContext,
    agentId: string,
    started?: readonly string[],
  ): Report | undefined {
    if (started === undefined) return undefined;
    // A waited batch's turn answers each report it carries (pli_5021e2e7).
    return this.reported
      .get(context.workspaceId)
      ?.get(agentId)
      ?.find(
        (report) => started.includes(report.deliveryId) && report.reportedTo === context.agentId,
      );
  }

  private forget(workspaceId: string, reporter: string, answered: Report): void {
    const reporters = this.reported.get(workspaceId);
    const left = (reporters?.get(reporter) ?? []).filter((report) => report !== answered);
    if (left.length === 0) reporters?.delete(reporter);
    else reporters?.set(reporter, left);
  }
}

/** The text of a crossing turn: the sender's message, without the other conversation's turns. */
export function crossingText(
  crossing: Crossing,
  from: TeamAgent,
  message: string,
  sentAtMs: number | undefined,
): string {
  return envelopeText({
    from: from.displayName,
    role: from.roleName,
    message,
    ...(sentAtMs === undefined ? {} : { sentAtMs }),
    recent: [],
    reason: crossing.reason,
    source: crossing.origin.workspace,
  });
}
