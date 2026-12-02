// The exchange budget as a backstop (Lervo ADE rooms, "Bounds"; ADR-0454, ADR-0664): a sliding
// window of agent-to-agent deliveries per conversation, and the streak of deliveries no evidence
// of progress followed, which finds a loop. It decides; it never drops. A delivery the window
// cannot take waits for it to slide, and one between a stopped loop's agents waits for the loop's
// decision. This process alone keeps the window and the streak: a restart starts them again.
import type { ExchangeStop, HoldReason } from "./room-exchange-state.js";

/** ADR-0454's window, sized for a team that works in the conversation (ADR-0664). */
export const EXCHANGE_LIMIT = 48;
export const EXCHANGE_WINDOW_MS = 10 * 60_000;
/** The depth of a chain past which it is taken for a loop, until a reset. */
export const EXCHANGE_DEPTH = 24;
/**
 * Consecutive agent-to-agent deliveries with no evidence of progress that make a loop. Progress
 * turns, which only tell a waiting agent that its answer comes later, are Lervo's routing and
 * never count.
 */
export const LOOP_STREAK = 6;

/** One agent-to-agent delivery of the current streak, and the anchors its message named. */
export interface StreakEntry {
  readonly from: string;
  readonly to: string;
  readonly atMs: number;
  readonly anchors: readonly string[];
}

/** When each agent, and each plan item, last showed progress, as the evidence says. */
export interface ProgressSeen {
  readonly agents: ReadonlyMap<string, number>;
  readonly planItems: ReadonlyMap<string, number>;
}

/** What the exchange does with one delivery. */
export type Admission = "send" | Exclude<HoldReason, "busy"> | "detect_loop" | "detect_depth";

interface Pace {
  window: number[];
  streak: StreakEntry[];
  /** When each agent last showed progress, as the evidence said. */
  progress: Map<string, number>;
}

const PLAN_ITEM = /^pli_[a-f0-9]{6,}$/u;

export class ExchangeBudget {
  private readonly paces = new Map<string, Pace>();

  constructor(private readonly now: () => number) {}

  private pace(workspaceId: string): Pace {
    let pace = this.paces.get(workspaceId);
    if (pace === undefined) {
      pace = { window: [], streak: [], progress: new Map() };
      this.paces.set(workspaceId, pace);
    }
    pace.window = pace.window.filter((at) => this.now() - at < EXCHANGE_WINDOW_MS);
    return pace;
  }

  /** The owner's turn starts a new exchange: an empty window and no streak. */
  ownerSpoke(workspaceId: string): void {
    this.paces.set(workspaceId, { window: [], streak: [], progress: new Map() });
  }

  /** An event the conversation waited on, or a loop's resume: the streak starts again. */
  restart(workspaceId: string): void {
    this.pace(workspaceId).streak = [];
  }

  /**
   * What the exchange does with a delivery from `from` to `to` at `depth`: send it; hold it for
   * the window or the stopped loop; or take it for a loop's end, by depth or by its streak.
   */
  admit(
    workspaceId: string,
    stop: ExchangeStop | undefined,
    from: string,
    to: string,
    depth: number,
    /** Whether the delivery counts toward the streak: a progress turn does not. */
    counts = true,
  ): Admission {
    if (stop !== undefined && stop.agents.includes(from) && stop.agents.includes(to))
      return stop.reason;
    const pace = this.pace(workspaceId);
    if (depth > EXCHANGE_DEPTH) return "detect_depth";
    if (this.counts(workspaceId, from, counts) && pace.streak.length + 1 >= LOOP_STREAK)
      return "detect_loop";
    if (pace.window.length + 1 > EXCHANGE_LIMIT) return "window";
    return "send";
  }

  /**
   * Whether a delivery from `from` counts toward the streak: a progress turn never does, and
   * neither does one from an agent the evidence shows working since the streak began.
   */
  private counts(workspaceId: string, from: string, counts: boolean): boolean {
    const pace = this.pace(workspaceId);
    const began = pace.streak[0]?.atMs ?? this.now();
    const worked = pace.progress.get(from);
    return counts && (worked === undefined || worked < began);
  }

  /** A delivery went out: it takes its place in the window, and in the streak when it counts. */
  sent(workspaceId: string, entry: StreakEntry, counts = true): void {
    const pace = this.pace(workspaceId);
    pace.window.push(entry.atMs);
    if (this.counts(workspaceId, entry.from, counts)) pace.streak.push(entry);
  }

  /** A delivery the window held: no progress came of it either. */
  held(workspaceId: string, entry: StreakEntry, counts = true): void {
    if (this.counts(workspaceId, entry.from, counts)) this.pace(workspaceId).streak.push(entry);
  }

  /** The streak's agents and entries, which a stopped loop names, and the streak ends. */
  endStreak(workspaceId: string): readonly StreakEntry[] {
    const pace = this.pace(workspaceId);
    const streak = pace.streak;
    pace.streak = [];
    return streak;
  }

  /** How many deliveries the window takes now. */
  room(workspaceId: string): number {
    return Math.max(0, EXCHANGE_LIMIT - this.pace(workspaceId).window.length);
  }

  /** A batch released for a recipient takes one place in the window. */
  released(workspaceId: string): void {
    this.pace(workspaceId).window.push(this.now());
  }

  /**
   * Whether a turn's `targets` deliveries could end a streak, so its evidence is worth checking
   * first: a turn that mentions several agents counts each of them.
   */
  wantsEvidence(workspaceId: string, targets = 1): boolean {
    return this.pace(workspaceId).streak.length + targets >= LOOP_STREAK;
  }

  /** The streak as it stands, oldest first. */
  streak(workspaceId: string): readonly StreakEntry[] {
    return [...this.pace(workspaceId).streak];
  }

  /**
   * Takes out of the streak each delivery progress followed: one an agent of it made progress
   * after, or one that named a plan item that changed after it.
   */
  progressed(workspaceId: string, seen: ProgressSeen): void {
    const pace = this.pace(workspaceId);
    for (const [agentId, at] of seen.agents)
      if (at > (pace.progress.get(agentId) ?? -1)) pace.progress.set(agentId, at);
    const after = (at: number | undefined, entryAt: number) => at !== undefined && at >= entryAt;
    pace.streak = pace.streak.filter(
      (entry) =>
        !after(seen.agents.get(entry.from), entry.atMs) &&
        !after(seen.agents.get(entry.to), entry.atMs) &&
        !entry.anchors.some((anchor) => after(seen.planItems.get(anchor), entry.atMs)),
    );
  }
}

/** The plan items a streak's messages named, which are the ones whose change counts. */
export function streakPlanItems(streak: readonly StreakEntry[]): string[] {
  return [...new Set(streak.flatMap((entry) => entry.anchors.filter((a) => PLAN_ITEM.test(a))))];
}
