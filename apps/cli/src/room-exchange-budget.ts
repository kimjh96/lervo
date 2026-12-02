// The exchange budget as a backstop (Lervo ADE rooms, "Bounds"; ADR-0454, ADR-0664, ADR-0697): a
// sliding window of agent-to-agent deliveries per conversation, and the streak of deliveries by
// turns that changed nothing and that no evidence of progress followed, which finds a loop among
// agents who talk back and forth. It decides; it never drops. A delivery the window cannot take
// waits for it to slide, and one between a stopped loop's agents waits for the loop's decision.
// This process alone keeps the window and the streak: a restart starts them again.
import { exchangeGroup } from "./room-exchange-groups.js";
import type { ExchangeStop, HoldReason } from "./room-exchange-state.js";

/** ADR-0454's window, sized for a team that works in the conversation (ADR-0664). */
export const EXCHANGE_LIMIT = 48;
export const EXCHANGE_WINDOW_MS = 10 * 60_000;
/** The depth of a chain past which it is taken for a loop, until a reset. */
export const EXCHANGE_DEPTH = 24;
/**
 * Turns with no evidence of progress, among agents who talk back and forth, that make a loop; or
 * {@link LOOP_ROUNDS} turns for each of those agents, when that is more. Progress turns, which
 * only tell a waiting agent that its answer comes later, are Lervo's routing and never count.
 */
export const LOOP_STREAK = 6;
/** Turns per agent below which a group is no loop: agents who each answered once repeat nothing. */
export const LOOP_ROUNDS = 2;
/**
 * How long a delivery stays in the streak, two windows: messages hours apart are no loop. A loop
 * slower than this is left to {@link EXCHANGE_DEPTH}.
 */
export const STREAK_MS = 2 * EXCHANGE_WINDOW_MS;
/** How long one agent's work on one target counts once, so repeating it is no progress. */
export const WORK_REPEAT_MS = 10 * 60_000;
/** Targets a conversation remembers; the oldest go first. */
const WORKED_KEPT = 512;

/** How many turns a group of `agents` agents may take before it is a loop. */
export function loopLimit(agents: number): number {
  return Math.max(LOOP_STREAK, LOOP_ROUNDS * agents);
}

/** One turn as the streak counts it, however many agents it reaches. */
export interface TurnMark {
  readonly id: number;
  readonly from: string;
  /** Neither the turn nor its agent showed progress since the agent's turn before it. */
  readonly idle: boolean;
}

/** A loop a delivery closes: its agents, and its turns against the limit they reached. */
export interface FoundLoop {
  readonly agents: readonly string[];
  readonly turns: number;
  readonly limit: number;
  readonly sinceMs: number;
  readonly anchors: readonly string[];
}

/** One agent-to-agent delivery of the current streak, and the anchors its message named. */
export interface StreakEntry {
  /** The turn that made the delivery. */
  readonly turn: number;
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
  /** When each agent's last turn ended. */
  turns: Map<string, number>;
  /** When each agent's work on each target last counted. */
  worked: Map<string, number>;
}

const newPace = (): Pace => ({
  window: [],
  streak: [],
  progress: new Map(),
  turns: new Map(),
  worked: new Map(),
});

const PLAN_ITEM = /^pli_[a-f0-9]{6,}$/u;

export class ExchangeBudget {
  private readonly paces = new Map<string, Pace>();
  private nextTurn = 0;

  constructor(private readonly now: () => number) {}

  private pace(workspaceId: string): Pace {
    let pace = this.paces.get(workspaceId);
    if (pace === undefined) {
      pace = newPace();
      this.paces.set(workspaceId, pace);
    }
    pace.window = pace.window.filter((at) => this.now() - at < EXCHANGE_WINDOW_MS);
    pace.streak = pace.streak.filter((entry) => this.now() - entry.atMs <= STREAK_MS);
    return pace;
  }

  /** The owner's turn starts a new exchange: an empty window and no streak. */
  ownerSpoke(workspaceId: string): void {
    this.paces.set(workspaceId, newPace());
  }

  /** An event the conversation waited on, or a loop's resume: the streak starts again. */
  restart(workspaceId: string): void {
    this.pace(workspaceId).streak = [];
  }

  /**
   * The turn of `from` that ends now and is about to be routed, as the streak counts it. A turn
   * whose agent the evidence shows working since its turn before, this one included, never counts.
   */
  turn(workspaceId: string, from: string, work: ReadonlySet<string> = new Set()): TurnMark {
    this.work(workspaceId, from, work);
    const pace = this.pace(workspaceId);
    const before = pace.turns.get(from);
    const worked = pace.progress.get(from);
    const began = pace.streak[0]?.atMs ?? this.now();
    pace.turns.set(from, this.now());
    const idle = worked === undefined || (before === undefined ? worked < began : worked <= before);
    return { id: (this.nextTurn += 1), from, idle };
  }

  /** What a turn of `from` changed is progress, each target once in {@link WORK_REPEAT_MS}. */
  private work(workspaceId: string, from: string, targets: ReadonlySet<string>): void {
    const { worked } = this.pace(workspaceId);
    const now = this.now();
    const fresh = [...targets]
      .map((target) => `${from} ${target}`)
      .filter((key) => now - (worked.get(key) ?? -Infinity) >= WORK_REPEAT_MS);
    for (const key of fresh) {
      worked.delete(key);
      worked.set(key, now);
    }
    for (const key of [...worked.keys()].slice(0, Math.max(0, worked.size - WORKED_KEPT)))
      worked.delete(key);
    if (fresh.length > 0)
      this.progressed(workspaceId, { agents: new Map([[from, now]]), planItems: new Map() });
  }

  /**
   * What the exchange does with a delivery of `turn` to `to` at `depth`: send it; hold it for
   * the window or the stopped loop; or take it for a loop's end, by depth or by its streak.
   */
  admit(
    workspaceId: string,
    stop: ExchangeStop | undefined,
    turn: TurnMark,
    to: string,
    depth: number,
    /** Whether the delivery counts toward the streak: a progress turn does not. */
    counts = true,
  ): Admission {
    if (stop !== undefined && stop.agents.includes(turn.from) && stop.agents.includes(to))
      return stop.reason;
    const pace = this.pace(workspaceId);
    if (depth > EXCHANGE_DEPTH) return "detect_depth";
    if (counts && turn.idle) {
      const loop = this.loop(workspaceId, this.entry(turn, to, []));
      if (loop.turns >= loop.limit) return "detect_loop";
    }
    if (pace.window.length + 1 > EXCHANGE_LIMIT) return "window";
    return "send";
  }

  /** A delivery of `turn` to `to` now, as the streak keeps it. */
  entry(turn: TurnMark, to: string, anchors: readonly string[]): StreakEntry {
    return { turn: turn.id, from: turn.from, to, atMs: this.now(), anchors };
  }

  /** The agents who talk back and forth with `entry`'s, and the idle turns they took with it. */
  private loop(workspaceId: string, entry: StreakEntry): FoundLoop {
    const { streak } = this.pace(workspaceId);
    const group = exchangeGroup(streak, entry);
    const inside = [...streak, entry].filter(({ from, to }) => group.has(from) && group.has(to));
    return {
      agents: [...new Set(inside.flatMap(({ from, to }) => [from, to]))],
      turns: new Set(inside.map(({ turn }) => turn)).size,
      limit: loopLimit(group.size),
      sinceMs: Math.min(entry.atMs, ...inside.map(({ atMs }) => atMs)),
      anchors: [...new Set(inside.flatMap(({ anchors }) => anchors))],
    };
  }

  /**
   * The loop `entry` closes, whose deliveries leave the streak; other agents' stay. A chain too
   * deep whose agents the streak does not hold is a loop of `entry`'s two.
   */
  endLoop(workspaceId: string, entry: StreakEntry, reason: "loop" | "depth"): FoundLoop {
    const found = this.loop(workspaceId, entry);
    const agents = found.agents.length === 0 ? [entry.from, entry.to] : found.agents;
    const pace = this.pace(workspaceId);
    pace.streak = pace.streak.filter(
      ({ from, to }) => !agents.includes(from) || !agents.includes(to),
    );
    return {
      ...found,
      agents,
      turns: Math.max(1, found.turns),
      ...(reason === "depth" ? { limit: EXCHANGE_DEPTH } : {}),
      anchors: [...new Set([...found.anchors, ...entry.anchors])],
    };
  }

  /** A delivery went out: it takes its place in the window, and in the streak when it counts. */
  sent(workspaceId: string, turn: TurnMark, entry: StreakEntry, counts = true): void {
    this.pace(workspaceId).window.push(entry.atMs);
    this.held(workspaceId, turn, entry, counts);
  }

  /** A delivery the window held: no progress came of it either. */
  held(workspaceId: string, turn: TurnMark, entry: StreakEntry, counts = true): void {
    if (counts && turn.idle) this.pace(workspaceId).streak.push(entry);
  }

  /** How many deliveries the window takes now. */
  room(workspaceId: string): number {
    return Math.max(0, EXCHANGE_LIMIT - this.pace(workspaceId).window.length);
  }

  /** A batch released for a recipient takes one place in the window. */
  released(workspaceId: string): void {
    this.pace(workspaceId).window.push(this.now());
  }

  /** Whether one more turn could end a streak, so its evidence is worth checking first. */
  wantsEvidence(workspaceId: string): boolean {
    const turns = new Set(this.pace(workspaceId).streak.map((entry) => entry.turn));
    return turns.size + 1 >= LOOP_STREAK;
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
