import { realpathSync } from "node:fs";

type Knowledge = typeof import("@lervo/repository-knowledge");
type CommitCheck = Parameters<Knowledge["checkDocumentFreshnessAtCommit"]>[0];
type TurnEndCheck = Parameters<Knowledge["checkDocumentFreshnessAtTurnEnd"]>[0];
type TurnEndResult = Awaited<ReturnType<Knowledge["checkDocumentFreshnessAtTurnEnd"]>>;
type CheckedTurnEnd = TurnEndCheck & { result: Extract<TurnEndResult, { status: "checked" }> };
type UncheckedChange = Parameters<Knowledge["recordDocumentFreshnessUncheckedChange"]>[1];

/** A check the knowledge package answered as not made, or one the CLI recorded there as such. */
interface HandedMiss {
  enforcementPoint: UncheckedChange["enforcementPoint"];
  reasonCode: UncheckedChange["reasonCode"];
  /** The commit a commit check named as its start, or the one a turn's change starts from. */
  baseRevision?: string | undefined;
  /** The step the CLI named. The knowledge package names its own steps, which its tests cover. */
  failedStep?: string | undefined;
  /** What a listing of a commit's paths said when it failed. */
  failure?: string | undefined;
  checkoutDigest?: string | undefined;
}

const misses: { stateRoot: string; miss: HandedMiss }[] = [];
const turnEnds: { stateRoot: string; input: TurnEndCheck; result: TurnEndResult }[] = [];
const unresolved: number[] = [];

/**
 * The knowledge package with every function as it is, and a note of what the CLI hands to its
 * freshness checks and what they answer. How the package keeps a miss or a suspicion is its own
 * to test. Pass it to `vi.mock("@lervo/repository-knowledge", ...)`.
 */
export function notingFreshnessHandover(knowledge: Knowledge): Knowledge {
  return {
    ...knowledge,
    checkDocumentFreshnessAtCommit: async (input: CommitCheck) => {
      const result = await knowledge.checkDocumentFreshnessAtCommit(input);
      if (result.status === "unchecked")
        misses.push({
          stateRoot: input.stateRoot ?? input.root,
          miss: {
            enforcementPoint: "commit_gate",
            reasonCode: result.reasonCode,
            baseRevision: input.startRevision,
            failedStep: input.callerStep,
            failure: "reasonCode" in input.stagedPaths ? input.stagedPaths.failure : undefined,
            checkoutDigest: knowledge.documentFreshnessCheckoutDigest(input.root),
          },
        });
      return result;
    },
    checkDocumentFreshnessAtTurnEnd: async (input: TurnEndCheck) => {
      const result = await knowledge.checkDocumentFreshnessAtTurnEnd(input);
      // A declaration's check records nothing, so it leaves neither a miss nor a suspicion.
      if (!input.record) return result;
      const stateRoot = input.stateRoot ?? input.root;
      turnEnds.push({ stateRoot, input, result });
      if (result.status === "unchecked")
        misses.push({
          stateRoot,
          miss: {
            enforcementPoint: "turn_end",
            reasonCode: result.reasonCode,
            baseRevision: input.change.baseRevision,
            checkoutDigest: input.checkoutDigest,
          },
        });
      return result;
    },
    recordDocumentFreshnessUncheckedChange: async (stateRoot: string, change: UncheckedChange) => {
      await knowledge.recordDocumentFreshnessUncheckedChange(stateRoot, change);
      // The CLI goes on when this fails, so only a miss that was recorded is noted.
      misses.push({ stateRoot, miss: change });
    },
    settleDocumentFreshnessTurnEndUnresolved: async (
      input: Parameters<Knowledge["settleDocumentFreshnessTurnEndUnresolved"]>[0],
    ) => {
      const count = await knowledge.settleDocumentFreshnessTurnEndUnresolved(input);
      unresolved.push(count);
      return count;
    },
  };
}

const sameRoot = (left: string, right: string) => realpathSync(left) === realpathSync(right);

/** The checks kept as not made under `stateRoot`, oldest first. */
export const handedMisses = (stateRoot: string): HandedMiss[] =>
  misses.filter((note) => sameRoot(note.stateRoot, stateRoot)).map(({ miss }) => miss);

/** The recording turn ends that were checked under `stateRoot`, oldest first. */
export const checkedTurnEnds = (stateRoot: string): CheckedTurnEnd[] =>
  turnEnds.flatMap(({ stateRoot: at, input, result }) =>
    result.status === "checked" && sameRoot(at, stateRoot) ? [{ ...input, result }] : [],
  );

/** How many suspicions each second `Stop` left unresolved. */
export const unresolvedAtSecondStops = (): readonly number[] => unresolved;

/** Forgets every note, for the next test or the next turn end of one. */
export function forgetFreshnessHandover(): void {
  misses.length = 0;
  turnEnds.length = 0;
  unresolved.length = 0;
}
