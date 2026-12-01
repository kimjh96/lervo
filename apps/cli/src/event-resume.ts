// Event resume (ADR-0696 part 2): the event a commitment waits on becomes its holder's next turn.
// The core-link resident wakes it at each turn's end; it then checks the repositories it has seen,
// once a minute at most, only while a forge wait can still change, and stops when none can. Each
// wait that ended is delivered to the holding session as Lervo's line and recorded as
// `agent.commitment.resumed`; the check itself, one forge poll per repository, is a port.
import { waitKey, type ForgeWaitingCommitment } from "@lervo/repository-knowledge-runtime";
import type { AgentCommitmentResumedEventPayload } from "@lervo/schemas";

import {
  agentSessionRecords,
  conversationOf,
  latestHostedLaunchOfAgent,
} from "./hosted-launch-records.js";
import type { RoomLink } from "./room-link.js";

/** One repository's check: one forge poll at most, and the wait function's decisions. */
export type ResumeCheck =
  /** Nothing waits on a forge event, or the store does not hold memory. */
  | { readonly status: "idle" }
  /** The poll failed; the same waits are not polled again until they change. */
  | { readonly status: "failed"; readonly reason: string; readonly pollKey: string }
  | {
      readonly status: "checked";
      readonly ended: readonly ForgeWaitingCommitment[];
      /** `ci_completed` waits left unchecked, which no later poll changes. */
      readonly settled: ReadonlySet<string>;
      /** Whether a wait remains that a later poll can change. */
      readonly polling: boolean;
    };

export interface EventResumePorts {
  /** The repository a session works in, or null when the room does not know it. */
  repositoryOf(sessionId: string): Promise<string | null>;
  check(
    root: string,
    settled: ReadonlySet<string>,
    failedPoll: string | null,
  ): Promise<ResumeCheck>;
  /** Gives the holding session Lervo's line; false when no session of the agent can take it. */
  deliver(
    commitment: ForgeWaitingCommitment,
    message: string,
    deliveryId: string,
  ): Promise<boolean>;
  /**
   * Records the resumed event; one the store cannot take waits in the gate's pending marker
   * (`pending`), and `unavailable` when even that failed.
   */
  record(
    root: string,
    payload: AgentCommitmentResumedEventPayload,
  ): Promise<"recorded" | "inactive" | "pending" | "unavailable">;
  /** Records the events an earlier round could not, before this round decides anything. */
  recordPending(root: string): Promise<unknown>;
  /** Tells the resident's log what event resume could not do; it never throws. */
  report(root: string, message: string): void;
  /** Records the anchor check's `anchor_forge_unavailable` attention item, once per failure. */
  forgeUnavailable(root: string, reason: string): Promise<unknown>;
  schedule(run: () => void, delayMs: number): () => void;
  newId(): string;
  now(): Date;
}

/** One request a minute for every waited anchor (ADR-0696 part 2, "Forge polling"). */
export const RESUME_CHECK_DELAY_MS = 60_000;

/** Lervo's line to the holder: the event, its anchor, and the commitment it resumes. */
export function resumeMessage(commitment: ForgeWaitingCommitment): string {
  const { anchor, event } = commitment.wait;
  const on =
    anchor.kind === "tag"
      ? `tag ${anchor.name}`
      : anchor.kind === "pull_request"
        ? `${anchor.repository}#${anchor.number}`
        : anchor.kind;
  return (
    `Your commitment "${commitment.subject}" waited on ${event} of ${on}, and that has ` +
    `happened. Continue it now: finish it, wait on the next event, or hand it over.`
  );
}

/** The resumed record's payload, with the anchor in the schema's shape. */
function resumedPayload(
  commitment: ForgeWaitingCommitment,
  deliveryId: string,
  occurredAt: string,
): AgentCommitmentResumedEventPayload {
  const { anchor, event } = commitment.wait;
  const commit = "commit" in anchor && anchor.commit !== undefined ? { commit: anchor.commit } : {};
  return {
    agentId: commitment.agentId,
    itemId: commitment.itemId,
    event,
    anchor:
      anchor.kind === "tag"
        ? { kind: "tag", name: anchor.name, ...commit }
        : anchor.kind === "pull_request"
          ? {
              kind: "pull_request",
              repository: anchor.repository,
              number: anchor.number,
              ...commit,
            }
          : null,
    fromAgentId: null,
    conversationId: null,
    deliveryId,
    occurredAt,
  } as AgentCommitmentResumedEventPayload;
}

export class EventResume {
  private readonly roots = new Set<string>();
  private readonly settled = new Map<string, ReadonlySet<string>>();
  private readonly failed = new Map<string, string>();
  /** Waits delivered in this process, by item and `since`: never polled or delivered again. */
  private readonly delivered = new Map<string, Set<string>>();
  /** Repositories whose check failed and was reported, so it is reported once. */
  private readonly broken = new Set<string>();
  private cancel: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private woken = false;

  constructor(private readonly ports: EventResumePorts) {}

  /** A turn ended in `sessionId`: its repository is checked soon. */
  async wake(sessionId: string): Promise<void> {
    const root = await this.ports.repositoryOf(sessionId).catch(() => null);
    if (root === null) return;
    this.roots.add(root);
    this.arm(0);
  }

  private arm(delayMs: number): void {
    // A wake during a check is kept, and armed once the check settles.
    if (this.running !== null) {
      this.woken = true;
      return;
    }
    if (this.cancel !== null) return;
    this.cancel = this.ports.schedule(() => {
      this.cancel = null;
      this.woken = false;
      this.running = this.check().then(
        (again) => this.settle(again),
        () => this.settle(false),
      );
    }, delayMs);
  }

  private settle(again: boolean): void {
    this.running = null;
    if (this.woken) this.arm(0);
    else if (again) this.arm(RESUME_CHECK_DELAY_MS);
  }

  /** Checks each repository once; answers whether a wait there can still change. */
  async check(): Promise<boolean> {
    let again = false;
    for (const root of this.roots) {
      await this.ports.recordPending(root).catch(() => undefined);
      const delivered = this.delivered.get(root) ?? new Set<string>();
      const settled = new Set([...(this.settled.get(root) ?? []), ...delivered]);
      const checked = await this.ports
        .check(root, settled, this.failed.get(root) ?? null)
        .catch((error: unknown) => {
          if (!this.broken.has(root))
            this.ports.report(root, `could not check the commitment waits: ${String(error)}`);
          this.broken.add(root);
          return { status: "idle" } as const;
        });
      if (checked.status === "failed") {
        if (this.failed.get(root) !== checked.pollKey)
          await this.ports.forgeUnavailable(root, checked.reason).catch(() => undefined);
        this.failed.set(root, checked.pollKey);
        continue;
      }
      if (checked.status === "idle") {
        this.roots.delete(root);
        continue;
      }
      this.failed.delete(root);
      this.broken.delete(root);
      this.settled.set(root, checked.settled);
      const undelivered = await this.resume(root, checked.ended);
      if (checked.polling || undelivered) again = true;
      else this.roots.delete(root);
    }
    return again;
  }

  /** Delivers each ended wait, then records it; answers whether one could not be delivered. */
  private async resume(root: string, ended: readonly ForgeWaitingCommitment[]): Promise<boolean> {
    let undelivered = false;
    const given = this.delivered.get(root) ?? new Set<string>();
    this.delivered.set(root, given);
    for (const commitment of ended) {
      // A wait delivered once is never delivered again, even when its record did not land.
      if (given.has(waitKey(commitment))) continue;
      const deliveryId = this.ports.newId();
      const delivered = await this.ports
        .deliver(commitment, resumeMessage(commitment), deliveryId)
        .catch(() => false);
      if (!delivered) {
        undelivered = true;
        continue;
      }
      given.add(waitKey(commitment));
      const payload = resumedPayload(commitment, deliveryId, this.ports.now().toISOString());
      const recorded = await this.ports.record(root, payload).catch(() => "unavailable" as const);
      if (recorded === "pending" || recorded === "unavailable")
        this.ports.report(
          root,
          `agent.commitment.resumed for ${commitment.itemId} was not recorded (${recorded})`,
        );
    }
    return undelivered;
  }
}

/**
 * Delivery through the room link: to the agent's session in the commitment's conversation that
 * works now or worked last, else to its newest session anywhere, as any turn goes when the session
 * that held the work is gone (ADR-0696, "Events").
 */
export function roomResumeDelivery(
  rooms: Pick<RoomLink, "working" | "fromLervo">,
  launches: string,
): EventResumePorts["deliver"] {
  return async (commitment, message, deliveryId) => {
    let workspaceId = commitment.workspaceId;
    let sessions =
      workspaceId === null
        ? []
        : (await agentSessionRecords(launches, workspaceId, commitment.agentId)).map(
            (record) => record.sessionId,
          );
    if (workspaceId === null || sessions.length === 0) {
      const latest = await latestHostedLaunchOfAgent(launches, commitment.agentId);
      if (latest === null) return false;
      workspaceId = conversationOf(latest);
      sessions = [latest.sessionId];
    }
    const sessionId = rooms.working(workspaceId, commitment.agentId, sessions) ?? sessions.at(-1);
    return sessionId !== undefined && rooms.fromLervo(sessionId, message, deliveryId);
  };
}

/** Event resume over `rooms`, or none when the resident was given no ports for it. */
export function eventResumeOver(
  rooms: Pick<RoomLink, "working" | "fromLervo">,
  ports: (Omit<EventResumePorts, "deliver"> & { readonly launches: string }) | undefined,
): EventResume | undefined {
  return ports === undefined
    ? undefined
    : new EventResume({ ...ports, deliver: roomResumeDelivery(rooms, ports.launches) });
}
