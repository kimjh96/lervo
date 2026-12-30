import type { MaintenanceTurn } from "./maintenance-schedule.js";
import { isUpgradePreemption } from "./upgrade-preemption.js";

/** How one step of a turn ended. */
export type TurnStepEnd<Ending> =
  /** It ended its work; `ran` is false when it found that it could not do any. */
  | { status: "ended"; ran: boolean }
  /** A waiting upgrade or repository stopped it, and the turn ends with it. */
  | { status: "gave_way" }
  /** Its work ends the turn, with this as what the turn came to. */
  | { status: "ends_turn"; ran: boolean; ending: Ending };

export interface TurnStep<Ending> {
  name: string;
  /** Whether it runs under the repository's worker lock; a step that is not takes its own. */
  locked: boolean;
  /** Whether it can do its work now; when it cannot, it goes on waiting and the turn passes it. */
  ready?: () => boolean;
  run(): Promise<TurnStepEnd<Ending>>;
}

export type TurnEnd<Ending> =
  { status: "completed" } | { status: "gave_way" } | { status: "ended_by_step"; ending: Ending };

/** Ends the wait of a step that failed; when that cannot be kept either, both failures are told. */
async function failedStep(turn: MaintenanceTurn, name: string, failure: unknown): Promise<void> {
  try {
    await turn.waitEnds(name);
  } catch (unkept) {
    throw new AggregateError([failure, unkept], "A step failed, and its schedule was not kept.", {
      cause: unkept,
    });
  }
}

/**
 * Runs the steps of one turn in the order its schedule gives. Steps that follow each other and need
 * the worker lock share one hold of it. `mayNotBegin` is asked before each step, and is told
 * whether the turn has begun one: a turn that begins none would let nobody's wait end.
 *
 * The first step has all the time a turn may take, so its wait ends when it begins, and one that
 * needs more than that cannot keep the others out. A later step has only what the ones before it
 * left. When that is too little it is cut before its end, and it keeps its place, so a later turn
 * begins with it. A step that fails goes behind the others.
 */
export async function runTurnSteps<Ending>(input: {
  turn: MaintenanceTurn;
  steps: readonly TurnStep<Ending>[];
  mayNotBegin: (begunOne: boolean) => Promise<boolean>;
  /** Runs `work` under the worker lock, or answers how the turn ends without it. */
  underLock: (work: () => Promise<TurnEnd<Ending>>) => Promise<TurnEnd<Ending>>;
}): Promise<TurnEnd<Ending>> {
  const { turn } = input;
  const byName = new Map(input.steps.map((step) => [step.name, step]));
  const left = turn.order.flatMap((name) => byName.get(name) ?? []);
  let begunOne = false;
  const run = async (step: TurnStep<Ending>): Promise<TurnEnd<Ending>> => {
    if (step.ready?.() === false) return { status: "completed" };
    if (await input.mayNotBegin(begunOne)) return { status: "gave_way" };
    if (!begunOne) await turn.waitEnds(step.name);
    begunOne = true;
    const end = await step.run().catch(async (error: unknown) => {
      if (!isUpgradePreemption(error)) await failedStep(turn, step.name, error);
      throw error;
    });
    if (end.status === "gave_way") return end;
    await turn.ended(step.name, end.ran);
    return end.status === "ended"
      ? { status: "completed" }
      : { status: "ended_by_step", ending: end.ending };
  };
  /** Runs the steps at the head of what is left that are, or are not, under the lock. */
  const runWhile = async (locked: boolean): Promise<TurnEnd<Ending>> => {
    while (left[0]?.locked === locked) {
      const end = await run(left.shift()!);
      if (end.status !== "completed") return end;
    }
    return { status: "completed" };
  };
  while (left[0] !== undefined) {
    const { locked } = left[0];
    const end = locked ? await input.underLock(() => runWhile(locked)) : await runWhile(locked);
    if (end.status !== "completed") return end;
  }
  return { status: "completed" };
}
