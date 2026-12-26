// Holds back the turns the core would start while this computer is critically short of memory
// (pli_e350d104). Each turn runs a provider and what its commands start, and nothing looked at the
// memory before starting one: the owner's 24 GB Mac went down twice under agent runs. A held call
// stays pending in the records, so nothing is moved or lost. When the pressure falls, the turns that
// waited start one after another, because all of them at once would bring it back.
import type { WorkCall } from "@lervo/repository-knowledge";

import type { MemoryPressure } from "./mac-memory-pressure.js";

/** How long until the level is read again while a turn waits, and between two starts after it. */
export const MEMORY_STEP_MS = 15_000;
/** How long a critical level still counts when the level cannot be read after it. */
const CRITICAL_COUNTS_MS = 60_000;
/**
 * How long a repository's holds are looked for again while its records do not read, and how old the
 * holds an earlier core left may be. The next look for another reason still finds them after it.
 */
const UNSEEN_COUNTS_MS = 10 * 60_000;

/**
 * Why a turn waits, the strongest first: the level was critical, the level could not be read, or
 * other turns that waited for one of these go first.
 */
export const MEMORY_WAIT_REASONS = ["critical", "level_unread", "behind_others"] as const;
export type MemoryWaitReason = (typeof MEMORY_WAIT_REASONS)[number];

/** The strongest of some reasons, or null of none. */
export function strongestWaitReason(
  reasons: readonly (MemoryWaitReason | undefined)[],
): MemoryWaitReason | null {
  return MEMORY_WAIT_REASONS.find((reason) => reasons.includes(reason)) ?? null;
}

/** A turn that waits for memory. */
export interface HeldTurn extends Pick<WorkCall, "itemId" | "revision"> {
  readonly root: string;
  readonly agentId: string;
  readonly workspaceId: string;
  /** The strongest reason of its wait so far, and when that wait began. */
  readonly reason: MemoryWaitReason;
  readonly since: string;
}

/** Every turn the last look held; no turns when it held none. */
export interface TurnsHeldForMemory {
  readonly level: MemoryPressure;
  /** When the level was last read. */
  readonly readAt: string;
  readonly turns: readonly HeldTurn[];
}

export interface TurnMemoryPort {
  level(): Promise<MemoryPressure>;
  /** Tells the conversation of a session why its agent's next turn waits, once per call. */
  waits(sessionId: string, reason: MemoryWaitReason): void;
  /** What an earlier core left waiting, or null when nothing or when that does not read. */
  left(): Promise<TurnsHeldForMemory | null>;
  /** Keeps what waits, for the owner's list and the next core; null when nothing does. */
  keep(held: TurnsHeldForMemory | null): Promise<void>;
  /** What waits could not be kept, so the owner's list may be wrong until the next look. */
  unkept(error: unknown): void;
}

/** One look at the calls of one repository; it reads the level once, for the first turn due. */
export interface MemoryPass {
  /** Whether the turn has to wait; one that need not counts as started. */
  holds(call: WorkCall, sessionId: string | null): Promise<boolean>;
  /** The look saw every call of the repository: only those it held still wait. */
  over(): void;
}

/** What the last look that read a repository's calls held of them. */
interface RepositoryHolds {
  /** The number of that look, and when it was. */
  readonly look: number;
  readonly atMs: number;
  readonly turns: readonly HeldTurn[];
}

const callKey = ({ itemId, revision }: Pick<WorkCall, "itemId" | "revision">) =>
  `${itemId}@${revision}`;

/** Whether less than `ms` passed since `atMs`; a clock set back since then ends the time. */
function within(atMs: number, nowMs: number, ms: number): boolean {
  return nowMs >= atMs && nowMs - atMs < ms;
}

export class TurnMemoryGate {
  private readonly held = new Map<string, RepositoryHolds>();
  /** Looks are numbered from 1; what an earlier core left counts as held at look 0. */
  private look = 0;
  /** The turns the look before held for the level itself, the one that waits longest first. */
  private ahead: readonly HeldTurn[] = [];
  private read: { readonly level: MemoryPressure; readonly atMs: number } | null = null;
  private criticalMs = Number.NEGATIVE_INFINITY;
  private startedMs = Number.NEGATIVE_INFINITY;
  /** Whether what is kept says that nothing waits; unknown at first, as an earlier core kept it. */
  private keptNone = false;

  constructor(
    private readonly port: TurnMemoryPort | undefined,
    private readonly now: () => string,
  ) {}

  /** A look at these repositories begins; those that are gone hold nothing. */
  async begin(roots: readonly string[]): Promise<void> {
    if (this.port === undefined) return;
    if (this.look === 0) this.takeOver(await this.port.left());
    for (const root of [...this.held.keys()]) if (!roots.includes(root)) this.held.delete(root);
    // A repository the look before did not see keeps nobody waiting: its turns may be gone.
    this.ahead = this.heldAt(this.look)
      .filter(({ reason }) => reason !== "behind_others")
      .sort((left, right) => Date.parse(left.since) - Date.parse(right.since));
    this.look += 1;
  }

  /** Whether a turn of the repository waits, as the last look that read its calls left it. */
  holdsIn(root: string): boolean {
    return (this.held.get(root)?.turns.length ?? 0) > 0;
  }

  pass(root: string): MemoryPass {
    const { port } = this;
    if (port === undefined) return { holds: async () => false, over: () => undefined };
    const before = new Map((this.held.get(root)?.turns ?? []).map((turn) => [callKey(turn), turn]));
    const held: HeldTurn[] = [];
    let level: Promise<MemoryPressure> | undefined;
    return {
      holds: async (call, sessionId) => {
        level ??= this.levelNow(port);
        const known = before.get(callKey(call));
        const why = this.whyNot(await level, call, known, held);
        if (why === null) return false;
        const { itemId, revision, agent } = call;
        const { agentId, workspaceId } = agent;
        const reason = strongestWaitReason([why, known?.reason])!;
        const since = known?.since ?? this.now();
        held.push({ root, itemId, revision, agentId, workspaceId, reason, since });
        if (sessionId !== null && known === undefined) port.waits(sessionId, reason);
        return true;
      },
      over: () => {
        this.held.set(root, { look: this.look, atMs: this.nowMs(), turns: held });
      },
    };
  }

  /**
   * Keeps what this look held, and answers when to look again: null when nothing waits. Held turns
   * of a repository this look could not read are not said to wait, but are looked for again.
   */
  async over(): Promise<string | null> {
    if (this.port === undefined) return null;
    const nowMs = this.nowMs();
    for (const [root, { look, atMs, turns }] of [...this.held])
      if (turns.length === 0 || (look < this.look && !within(atMs, nowMs, UNSEEN_COUNTS_MS)))
        this.held.delete(root);
    await this.keep(this.port, this.heldAt(this.look));
    return this.held.size === 0 ? null : new Date(nowMs + MEMORY_STEP_MS).toISOString();
  }

  private nowMs(): number {
    return Date.parse(this.now());
  }

  private heldAt(look: number): HeldTurn[] {
    return [...this.held.values()].flatMap((holds) => (holds.look === look ? holds.turns : []));
  }

  /** Goes on where an earlier core ended, so a new core does not start all that waited at once. */
  private takeOver(left: TurnsHeldForMemory | null): void {
    if (left === null) return;
    const atMs = Date.parse(left.readAt);
    if (!within(atMs, this.nowMs(), UNSEEN_COUNTS_MS)) return;
    for (const turn of left.turns) {
      const turns = [...(this.held.get(turn.root)?.turns ?? []), turn];
      this.held.set(turn.root, { look: 0, atMs, turns });
    }
  }

  private async levelNow(port: TurnMemoryPort): Promise<MemoryPressure> {
    const level = await port.level();
    const atMs = this.nowMs();
    this.read = { level, atMs };
    if (level === "critical") this.criticalMs = atMs;
    return level;
  }

  /**
   * Why a turn has to wait, or null when it starts. At a critical level nothing starts. After one,
   * and while the level is unknown, turns start one at a time, the one that waits longest first. A
   * level that cannot be read just after a critical one counts as critical: a Mac that short of
   * memory may not run the program that reads it.
   */
  private whyNot(
    level: MemoryPressure,
    call: WorkCall,
    known: HeldTurn | undefined,
    heldNow: readonly HeldTurn[],
  ): MemoryWaitReason | null {
    const nowMs = this.nowMs();
    if (level === "critical") return "critical";
    const unknown = level === "unknown";
    if (unknown && within(this.criticalMs, nowMs, CRITICAL_COUNTS_MS)) return "critical";
    const [first] = this.ahead;
    const oneByOne =
      unknown ||
      first !== undefined ||
      (known !== undefined && known.reason !== "behind_others") ||
      heldNow.length > 0 ||
      this.heldAt(this.look).length > 0;
    const waits =
      oneByOne &&
      (within(this.startedMs, nowMs, MEMORY_STEP_MS) ||
        (first !== undefined && callKey(first) !== callKey(call)));
    if (waits) return unknown ? "level_unread" : "behind_others";
    this.startedMs = nowMs;
    return null;
  }

  private async keep(port: TurnMemoryPort, turns: readonly HeldTurn[]): Promise<void> {
    const none = turns.length === 0 || this.read === null;
    if (none && this.keptNone) return;
    const { read } = this;
    try {
      await port.keep(
        none || read === null
          ? null
          : { level: read.level, readAt: new Date(read.atMs).toISOString(), turns },
      );
      this.keptNone = none;
    } catch (error) {
      port.unkept(error);
    }
  }
}
