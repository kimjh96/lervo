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

/** A turn that waits for memory. */
export interface HeldTurn extends Pick<WorkCall, "itemId" | "revision"> {
  readonly root: string;
  readonly agentId: string;
  readonly workspaceId: string;
}

/** Every turn that waits, and since when any has; no turns when none does. */
export interface TurnsHeldForMemory {
  readonly level: MemoryPressure;
  /** When the first of an unbroken stretch of holds began. */
  readonly since: string;
  /** When the level was last read. */
  readonly readAt: string;
  readonly turns: readonly HeldTurn[];
}

export interface TurnMemoryPort {
  level(): Promise<MemoryPressure>;
  /** Tells the conversation of a session that its agent's next turn waits, once per call. */
  waits(sessionId: string): void;
  /** Keeps what waits, for the owner's list; null when nothing does. */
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

const callKey = ({ itemId, revision }: Pick<WorkCall, "itemId" | "revision">) =>
  `${itemId}@${revision}`;

export class TurnMemoryGate {
  /** By repository: the turns its last look held. */
  private readonly held = new Map<string, readonly HeldTurn[]>();
  private read: { readonly level: MemoryPressure; readonly atMs: number } | null = null;
  private criticalMs = Number.NEGATIVE_INFINITY;
  private startedMs = Number.NEGATIVE_INFINITY;
  private since: string | null = null;
  /** Whether what is kept says that nothing waits; unknown at first, as an earlier core kept it. */
  private keptNone = false;

  constructor(
    private readonly port: TurnMemoryPort | undefined,
    private readonly now: () => string,
  ) {}

  /** Repositories that are gone hold nothing. */
  among(roots: readonly string[]): void {
    for (const root of [...this.held.keys()]) if (!roots.includes(root)) this.held.delete(root);
  }

  pass(root: string): MemoryPass {
    const { port } = this;
    if (port === undefined) return { holds: async () => false, over: () => undefined };
    const before = new Set((this.held.get(root) ?? []).map(callKey));
    const held: HeldTurn[] = [];
    let level: Promise<MemoryPressure> | undefined;
    return {
      holds: async (call, sessionId) => {
        level ??= this.levelNow(port);
        if (this.mayStart(await level, held.length > 0)) return false;
        const { itemId, revision, agent } = call;
        const { agentId, workspaceId } = agent;
        held.push({ root, itemId, revision, agentId, workspaceId });
        this.since ??= this.now();
        if (sessionId !== null && !before.has(callKey(call))) port.waits(sessionId);
        return true;
      },
      over: () => {
        if (held.length > 0) this.held.set(root, held);
        else this.held.delete(root);
      },
    };
  }

  /** Keeps what waits after a look, and answers when to look again: null when nothing waits. */
  async over(): Promise<string | null> {
    const turns = [...this.held.values()].flat();
    if (turns.length === 0) this.since = null;
    await this.keep(turns);
    return turns.length === 0
      ? null
      : new Date(Date.parse(this.now()) + MEMORY_STEP_MS).toISOString();
  }

  private async levelNow(port: TurnMemoryPort): Promise<MemoryPressure> {
    const level = await port.level();
    const atMs = Date.parse(this.now());
    this.read = { level, atMs };
    if (level === "critical") this.criticalMs = atMs;
    return level;
  }

  /**
   * At a critical level nothing starts. After one, and while the level is unknown, turns start one
   * at a time. A level that cannot be read just after a critical one counts as critical: a Mac that
   * short of memory may not run the program that reads it.
   */
  private mayStart(level: MemoryPressure, heldNow: boolean): boolean {
    const nowMs = Date.parse(this.now());
    if (level === "critical") return false;
    if (level === "unknown" && nowMs - this.criticalMs < CRITICAL_COUNTS_MS) return false;
    const oneByOne = level === "unknown" || heldNow || this.held.size > 0;
    if (oneByOne && nowMs - this.startedMs < MEMORY_STEP_MS) return false;
    this.startedMs = nowMs;
    return true;
  }

  private async keep(turns: readonly HeldTurn[]): Promise<void> {
    if (this.port === undefined || (turns.length === 0 && this.keptNone)) return;
    const { read, since } = this;
    try {
      await this.port.keep(
        read === null || since === null
          ? null
          : { level: read.level, since, readAt: new Date(read.atMs).toISOString(), turns },
      );
      this.keptNone = turns.length === 0;
    } catch (error) {
      this.port.unkept(error);
    }
  }
}
