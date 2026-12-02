// The exchange budget as a backstop (Lervo ADE rooms, "Bounds"; ADR-0454, ADR-0664, ADR-0697): a
// sliding window of agent-to-agent deliveries per conversation, and the turns that changed nothing,
// which find a loop. It decides; it never drops. A delivery the window cannot take waits for it
// to slide, and one between a stopped loop's agents waits for the loop's decision. This process
// alone keeps the window and the streak: a restart starts them again.
import { agentsOf, groupTurns, type StreakTurn } from "./room-exchange-groups.js";
import type { ExchangeStop, HoldReason } from "./room-exchange-state.js";
import { TurnWorkLedger } from "./room-turn-work.js";

export type { StreakTurn } from "./room-exchange-groups.js";

/** ADR-0454's window, sized for a team that works in the conversation (ADR-0664). */
export const EXCHANGE_LIMIT = 48;
export const EXCHANGE_WINDOW_MS = 10 * 60_000;
/** The depth of a chain past which it is taken for a loop, until a reset. */
export const EXCHANGE_DEPTH = 24;
/** A group's turns that did nothing new that make a loop. */
export const LOOP_STREAK = 6;
/** A group's turns that changed nothing, new looks included, that make a loop. */
export const LOOP_LOOKS = 24;
/** How long a turn stays in the streak. */
export const STREAK_MS = 30 * 60_000;

/** When each agent, and each plan item, last showed progress, as the evidence says. */
export interface ProgressSeen {
  /** A commit, push, or merge, or a published tag. */
  readonly agents: ReadonlyMap<string, number>;
  /** A commitment the agent recorded or kept: talk can make one, so it gives credit seldom. */
  readonly commitments?: ReadonlyMap<string, number>;
  readonly planItems: ReadonlyMap<string, number>;
}

/** What the exchange does with one delivery. */
export type Admission = "send" | Exclude<HoldReason, "busy"> | "detect_loop" | "detect_depth";

interface Pace {
  window: number[];
  streak: StreakTurn[];
  /** When Lervo's records last showed each agent's commit, push, or merge. */
  readonly finished: Map<string, number>;
  /** The finished work each agent's chain already started again at. */
  readonly restarted: Map<string, number>;
  /** The depth of each agent's last turn, which a wake by talk goes on from. */
  readonly depths: Map<string, number>;
}

const PLAN_ITEM = /^pli_[a-f0-9]{6,}$/u;
const newPace = (): Pace => ({
  window: [],
  streak: [],
  finished: new Map(),
  restarted: new Map(),
  depths: new Map(),
});

export class ExchangeBudget {
  private readonly paces = new Map<string, Pace>();
  readonly work = new TurnWorkLedger();

  private turns = 0;

  constructor(private readonly now: () => number) {}

  /** What tells the next counted turn from the others. */
  nextTurn(): number {
    return (this.turns += 1);
  }

  private pace(workspaceId: string): Pace {
    let pace = this.paces.get(workspaceId);
    if (pace === undefined) {
      pace = newPace();
      this.paces.set(workspaceId, pace);
    }
    const now = this.now();
    pace.window = pace.window.filter((at) => now - at < EXCHANGE_WINDOW_MS);
    pace.streak = pace.streak.filter((turn) => now - turn.atMs < STREAK_MS);
    return pace;
  }

  /** The owner's turn starts a new exchange: an empty window and no streak. */
  ownerSpoke(workspaceId: string): void {
    this.paces.set(workspaceId, newPace());
    this.work.forget(workspaceId);
  }

  /** An event the conversation waited on, or a loop's resume: the streak starts again. */
  restart(workspaceId: string): void {
    this.pace(workspaceId).streak = [];
  }

  /** The depth of the agent's last turn in the conversation, as this process routed it. */
  depthOf(workspaceId: string, agentId: string): number {
    return this.pace(workspaceId).depths.get(agentId) ?? 0;
  }

  /** The turn that ends now has this depth. */
  reached(workspaceId: string, agentId: string, depth: number): void {
    this.pace(workspaceId).depths.set(agentId, depth);
  }

  /** The turns of the loop `turn` closes by reaching its recipients, or none. */
  private loopOf(workspaceId: string, turn: StreakTurn): readonly StreakTurn[] {
    const streak = [
      ...this.pace(workspaceId).streak.filter((each) => each.turn !== turn.turn),
      turn,
    ];
    const reaches = (turns: readonly StreakTurn[]) => turns.some((each) => each.turn === turn.turn);
    const idle = turn.idle
      ? groupTurns(
          streak.filter((each) => each.idle),
          turn.from,
        )
      : [];
    if (idle.length >= LOOP_STREAK && reaches(idle)) return idle;
    const unchanged = groupTurns(streak, turn.from);
    return unchanged.length >= LOOP_LOOKS && reaches(unchanged) ? unchanged : [];
  }

  /**
   * What the exchange does with a delivery to `to` at `depth`: send it; hold it for the window or
   * the stopped loop; or take it for a loop's end, by depth or by its turn. `turn` is the
   * speaker's turn with what it reached so far, or null when it does not count: it changed
   * something, the delivery is Lervo's progress turn, or this process did not see it run.
   */
  admit(
    workspaceId: string,
    stop: ExchangeStop | undefined,
    from: string,
    to: string,
    depth: number,
    turn: StreakTurn | null,
  ): Admission {
    if (stop !== undefined && stop.agents.includes(from) && stop.agents.includes(to))
      return stop.reason;
    if (depth > EXCHANGE_DEPTH) return "detect_depth";
    if (turn !== null && this.loopOf(workspaceId, { ...turn, to: [...turn.to, to] }).length > 0)
      return "detect_loop";
    if (this.pace(workspaceId).window.length + 1 > EXCHANGE_LIMIT) return "window";
    return "send";
  }

  /** The turn reached `to`: it counts once, however many agents it reaches. */
  reach(workspaceId: string, turn: StreakTurn | null, to: string): StreakTurn | null {
    if (turn === null) return null;
    const pace = this.pace(workspaceId);
    const reached = { ...turn, to: [...turn.to, to] };
    pace.streak = [...pace.streak.filter((each) => each.turn !== turn.turn), reached];
    return reached;
  }

  /** A delivery went out: it takes its place in the window. */
  sent(workspaceId: string): void {
    this.pace(workspaceId).window.push(this.now());
  }

  /**
   * The turns of the loop a delivery to `to` closed, which a stop names, and they leave the
   * streak. By depth, they are those of the group of both agents alone, and the delivery's own.
   */
  endLoop(workspaceId: string, turn: StreakTurn, to: string, byDepth: boolean): StreakTurn[] {
    const pace = this.pace(workspaceId);
    const last = { ...turn, to: [...turn.to, to] };
    const group = byDepth
      ? groupTurns([...pace.streak.filter((each) => each.turn !== turn.turn), last], turn.from)
      : this.loopOf(workspaceId, last);
    const loop = group.some((each) => each.to.includes(to)) ? [...group] : [{ ...turn, to: [to] }];
    const agents = new Set(agentsOf(loop));
    pace.streak = pace.streak.flatMap((each) => {
      if (!agents.has(each.from)) return [each];
      const left = each.to.filter((agent) => !agents.has(agent));
      return left.length === 0 ? [] : [{ ...each, to: left }];
    });
    return loop;
  }

  /** How many deliveries the window takes now. */
  room(workspaceId: string): number {
    return Math.max(0, EXCHANGE_LIMIT - this.pace(workspaceId).window.length);
  }

  /** A batch released for a recipient takes one place in the window. */
  released(workspaceId: string): void {
    this.sent(workspaceId);
  }

  /** Whether `turn` could close a loop or pass the depth, so its evidence is worth checking first. */
  wantsEvidence(workspaceId: string, turn: StreakTurn | null, depth: number): boolean {
    if (depth >= EXCHANGE_DEPTH) return true;
    if (turn === null) return false;
    return (
      this.loopOf(workspaceId, turn).length > 0 ||
      turn.to.some((to) => this.loopOf(workspaceId, { ...turn, to: [to] }).length > 0)
    );
  }

  /** The streak as it stands, oldest first. */
  streak(workspaceId: string): readonly StreakTurn[] {
    return [...this.pace(workspaceId).streak];
  }

  /**
   * The agent changed something at `atMs`: the turns it spoke before then, and those it alone
   * received, leave the streak. From a turn that reached others too it only drops out, so two
   * agents cannot hide behind a third that works.
   */
  changed(workspaceId: string, agentId: string, atMs: number): void {
    const pace = this.pace(workspaceId);
    pace.streak = pace.streak.flatMap((turn) => {
      const began = turn.from === agentId ? turn.beganMs : turn.atMs;
      if (began > atMs) return [turn];
      if (turn.from === agentId) return [];
      const to = turn.to.filter((agent) => agent !== agentId);
      if (to.length === turn.to.length) return [turn];
      return to.length === 0 ? [] : [{ ...turn, to }];
    });
  }

  /** Takes out of the streak what the evidence shows was followed, or carried, by work. */
  progressed(workspaceId: string, seen: ProgressSeen): void {
    const pace = this.pace(workspaceId);
    for (const [agentId, at] of seen.agents) {
      if (at > (pace.finished.get(agentId) ?? -1)) {
        pace.finished.set(agentId, at);
        this.work.renew(workspaceId, agentId);
      }
      this.changed(workspaceId, agentId, at);
    }
    for (const [agentId, at] of seen.commitments ?? [])
      if (this.work.credit(workspaceId, agentId, "commitment", at))
        this.changed(workspaceId, agentId, at);
    const changedAfter = (turn: StreakTurn) =>
      turn.anchors.some((anchor) => (seen.planItems.get(anchor) ?? -1) >= turn.atMs);
    pace.streak = pace.streak.filter((turn) => !changedAfter(turn));
  }

  /** Whether Lervo's records show the agent finished work since `sinceMs`. */
  finished(workspaceId: string, agentId: string, sinceMs: number): boolean {
    return (this.pace(workspaceId).finished.get(agentId) ?? -1) >= sinceMs;
  }

  /**
   * Whether a chain at its limit starts again: one of `agents` finished work in the streak's time
   * that no chain started again at yet, so one commit gives one new chain.
   */
  restartsChain(workspaceId: string, agents: readonly string[]): boolean {
    const pace = this.pace(workspaceId);
    const since = this.now() - STREAK_MS;
    const by = agents.filter((agentId) => {
      const at = pace.finished.get(agentId) ?? -1;
      return at >= since && at > (pace.restarted.get(agentId) ?? -1);
    });
    for (const agentId of by) pace.restarted.set(agentId, pace.finished.get(agentId)!);
    return by.length > 0;
  }
}

/** The plan items a streak's messages named, which are the ones whose change counts. */
export function streakPlanItems(streak: readonly Pick<StreakTurn, "anchors">[]): string[] {
  return [...new Set(streak.flatMap((turn) => turn.anchors.filter((a) => PLAN_ITEM.test(a))))];
}
