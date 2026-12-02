// Event resume (ADR-0696 part 2): the event a commitment waits on becomes its holder's next turn.
// The core-link resident starts it with the host's repositories, and wakes it at each turn's end.
// It checks each repository once a minute at most, only while a forge wait can still change, and
// stops when none can. A failed poll is reported and tried again later, backing off; only a forge
// Lervo cannot use at all waits until the waits change. Each wait that ended stops being polled,
// is delivered to the holding session as Lervo's line, with its own retries, and is recorded as
// `agent.commitment.resumed`; a retry whose wait the store no longer holds is dropped. The check
// itself, one forge poll per repository, is a port.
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
  /**
   * The poll failed, with the anchor check's reason; `unchanged` when the forge Lervo could not use
   * at all is not asked again because the waits have not changed.
   */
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
  /** The host's repositories, checked when the resident starts. */
  repositories(): Promise<readonly string[]>;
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
  /** The keys (`waitKey`) of the waits the store holds now, or null when it cannot be read. */
  waiting(root: string): Promise<ReadonlySet<string> | null>;
  /**
   * Keeps the owner's record of resumes past the delivery bound, removing it when `itemIds` is
   * empty; false when it could not be written.
   */
  noteDeliveryFailed(root: string, itemIds: readonly string[], now: Date): Promise<boolean>;
  /** Tells the resident's log what event resume could not do; it never throws. */
  report(root: string, message: string): void;
  schedule(run: () => void, delayMs: number): () => void;
  newId(): string;
  now(): Date;
}

/** One request a minute for every waited anchor (ADR-0696 part 2, "Forge polling"). */
export const RESUME_CHECK_DELAY_MS = 60_000;
/** A failed poll or delivery is tried again after 1, 2, 4, 8 minutes, then every 15. */
export const RETRY_LIMIT_MS = 15 * 60_000;
/** Deliveries of one ended wait tried before giving up, about 1.5 hours. */
export const DELIVERY_ATTEMPTS = 8;

/** How long to wait after the `failures`th failure in a row. */
export function retryDelayMs(failures: number): number {
  return Math.min(RETRY_LIMIT_MS, RESUME_CHECK_DELAY_MS * 2 ** Math.max(0, failures - 1));
}

/** A wait that ended, waiting for its holder's session to take the line. */
interface Undelivered {
  readonly root: string;
  readonly commitment: ForgeWaitingCommitment;
  attempts: number;
  notBefore: number;
}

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
  /** Repositories whose forge Lervo cannot use at all, by the waits it last failed on. */
  private readonly unusable = new Map<string, string>();
  /** Failed polls in a row, and when a repository may be polled again. */
  private readonly failures = new Map<string, number>();
  private readonly notBefore = new Map<string, number>();
  /** Waits that ended, by item and `since`: never polled again, and delivered once. */
  private readonly ended = new Map<string, Set<string>>();
  private readonly undelivered = new Map<string, Undelivered>();
  /** Repositories with resumes past the delivery bound on the owner's record. */
  private readonly undeliverable = new Set<string>();
  /** Repositories whose check failed and was reported, so it is reported once. */
  private readonly broken = new Set<string>();
  private cancel: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private woken = false;

  constructor(private readonly ports: EventResumePorts) {}

  /** The resident started: every repository on the host is checked, idle waits included. */
  async start(): Promise<void> {
    const roots = await this.ports.repositories().catch(() => []);
    for (const root of roots) this.roots.add(root);
    if (roots.length > 0) this.arm(0);
  }

  /** A turn ended in `sessionId`: its repository is checked soon. */
  async wake(sessionId: string): Promise<void> {
    const root = await this.ports.repositoryOf(sessionId).catch(() => null);
    if (root === null) return;
    this.roots.add(root);
    // A turn's end may have recorded a new wait, which the forge may now answer.
    this.unusable.delete(root);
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
        (next) => this.settle(next),
        () => this.settle(null),
      );
    }, delayMs);
  }

  private settle(next: number | null): void {
    this.running = null;
    if (this.woken) this.arm(0);
    else if (next !== null) this.arm(next);
  }

  /**
   * Retries the deliveries that are due, then checks each repository that is due; answers how
   * long until the next is due, or null when nothing is.
   */
  async check(): Promise<number | null> {
    let next: number | null = null;
    const soon = (delayMs: number): void => {
      next = next === null ? delayMs : Math.min(next, delayMs);
    };
    await this.retryDue();
    for (const root of [...this.roots]) {
      const due = (this.notBefore.get(root) ?? 0) - this.ports.now().getTime();
      if (due > 0) {
        soon(due);
        continue;
      }
      const delay = await this.checkRoot(root);
      if (delay !== null) soon(delay);
    }
    // A delivery this check could not make is tried again on its own.
    for (const waiting of this.undelivered.values())
      soon(Math.max(0, waiting.notBefore - this.ports.now().getTime()));
    return next;
  }

  /** One repository's check; answers when it should be checked again, or null. */
  private async checkRoot(root: string): Promise<number | null> {
    await this.ports.recordPending(root).catch(() => undefined);
    const ended = this.ended.get(root) ?? new Set<string>();
    const settled = new Set([...(this.settled.get(root) ?? []), ...ended]);
    const checked = await this.ports
      .check(root, settled, this.unusable.get(root) ?? null)
      .catch((error: unknown) => {
        if (!this.broken.has(root))
          this.ports.report(root, `could not check the commitment waits: ${String(error)}`);
        this.broken.add(root);
        return { status: "idle" } as const;
      });
    if (
      checked.status === "idle" ||
      (checked.status === "failed" && checked.reason === "unchanged")
    ) {
      this.roots.delete(root);
      return null;
    }
    if (checked.status === "failed") {
      this.ports.report(root, `the forge poll failed (${checked.reason})`);
      // A forge Lervo cannot use at all, such as no `gh`, is asked again once the waits change.
      if (checked.reason === "forge_unavailable") {
        this.unusable.set(root, checked.pollKey);
        this.roots.delete(root);
        return null;
      }
      const failures = (this.failures.get(root) ?? 0) + 1;
      this.failures.set(root, failures);
      this.notBefore.set(root, this.ports.now().getTime() + retryDelayMs(failures));
      return retryDelayMs(failures);
    }
    this.failures.delete(root);
    this.notBefore.delete(root);
    this.unusable.delete(root);
    this.broken.delete(root);
    this.settled.set(root, checked.settled);
    this.ended.set(root, ended);
    for (const commitment of checked.ended) {
      const key = waitKey(commitment);
      if (ended.has(key)) continue;
      // An ended wait is not polled again; only its delivery is tried again.
      ended.add(key);
      const waiting = { root, commitment, attempts: 0, notBefore: 0 };
      this.undelivered.set(key, waiting);
      await this.deliver(key, waiting);
    }
    if (checked.polling) return RESUME_CHECK_DELAY_MS;
    this.roots.delete(root);
    return null;
  }

  /** Delivers one ended wait, then records it; a failure is reported and tried again later. */
  private async deliver(key: string, waiting: Undelivered): Promise<void> {
    const { root, commitment } = waiting;
    const deliveryId = this.ports.newId();
    const delivered = await this.ports
      .deliver(commitment, resumeMessage(commitment), deliveryId)
      .catch(() => false);
    if (!delivered) {
      // Past the bound the resume is not dropped: the owner's record names it, and it is tried
      // again every 15 minutes until a session takes it.
      waiting.attempts += 1;
      waiting.notBefore = this.ports.now().getTime() + retryDelayMs(waiting.attempts);
      this.ports.report(
        root,
        waiting.attempts === DELIVERY_ATTEMPTS
          ? `could not deliver ${commitment.itemId} after ${waiting.attempts} attempts; ` +
              `raising delivery_failed and trying again every 15 minutes`
          : `could not deliver ${commitment.itemId}; trying again later`,
      );
      if (waiting.attempts >= DELIVERY_ATTEMPTS) await this.noteDeliveries(root);
      return;
    }
    this.undelivered.delete(key);
    await this.noteDeliveries(root);
    const payload = resumedPayload(commitment, deliveryId, this.ports.now().toISOString());
    const recorded = await this.ports.record(root, payload).catch(() => "unavailable" as const);
    if (recorded === "pending" || recorded === "unavailable")
      this.ports.report(
        root,
        `agent.commitment.resumed for ${commitment.itemId} was not recorded (${recorded})`,
      );
  }

  /**
   * Retries the deliveries that are due. One whose wait the store no longer holds, because its
   * holder closed or changed the commitment, is dropped instead of sent as a stale line; a store
   * that cannot be read drops nothing.
   */
  private async retryDue(): Promise<void> {
    const due = [...this.undelivered].filter(
      ([, waiting]) => waiting.notBefore <= this.ports.now().getTime(),
    );
    const current = new Map<string, ReadonlySet<string> | null>();
    for (const [key, waiting] of due) {
      if (!current.has(waiting.root))
        current.set(waiting.root, await this.ports.waiting(waiting.root).catch(() => null));
      const waits = current.get(waiting.root) ?? null;
      if (waits === null || waits.has(key)) {
        await this.deliver(key, waiting);
        continue;
      }
      this.undelivered.delete(key);
      await this.noteDeliveries(waiting.root);
    }
  }

  /** Keeps the owner's record of `root`'s resumes past the delivery bound, or removes it. */
  private async noteDeliveries(root: string): Promise<void> {
    const failed = [...this.undelivered.values()]
      .filter((each) => each.root === root && each.attempts >= DELIVERY_ATTEMPTS)
      .map((each) => each.commitment.itemId);
    if (failed.length === 0 && !this.undeliverable.has(root)) return;
    const noted = await this.ports
      .noteDeliveryFailed(root, failed, this.ports.now())
      .catch(() => false);
    if (!noted) this.ports.report(root, "could not write the record of undelivered resumes");
    if (failed.length === 0) this.undeliverable.delete(root);
    else this.undeliverable.add(root);
  }
}

const TALK: ReadonlySet<string> = new Set(["review_commented", "room_answered"]);

/** Whether talk ended the wait: a comment, an answer, or a captured promise, which waits on nothing. */
export function wokenByTalk(commitment: { readonly wait?: { readonly event: string } }): boolean {
  return commitment.wait === undefined || TALK.has(commitment.wait.event);
}

/**
 * Delivery through the room link: to the agent's session in the commitment's conversation that
 * works now or worked last, else to its newest session anywhere, as any turn goes when the session
 * that held the work is gone (ADR-0696, "Events"). A captured commitment's wake goes the same way.
 */
export function roomResumeDelivery(
  rooms: Pick<RoomLink, "working" | "fromLervo">,
  launches: string,
): (
  commitment: {
    readonly agentId: string;
    readonly workspaceId: string | null;
    readonly wait?: { readonly event: string };
  },
  message: string,
  deliveryId: string,
) => Promise<boolean> {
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
    const wake = wokenByTalk(commitment) ? "talk" : "event";
    return sessionId !== undefined && rooms.fromLervo(sessionId, message, deliveryId, wake);
  };
}

/** Event resume over `rooms`, or none when the resident was given no ports for it. */
export function eventResumeOver(
  rooms: Pick<RoomLink, "working" | "fromLervo">,
  ports: (Omit<EventResumePorts, "deliver"> & { readonly launches: string }) | undefined,
): EventResume | undefined {
  if (ports === undefined) return undefined;
  const resume = new EventResume({ ...ports, deliver: roomResumeDelivery(rooms, ports.launches) });
  void resume.start();
  return resume;
}
