// What a session's shell commands wrote, as its next tool calls learn it (ADR-0886, ADR-1067). Lervo cannot
// tell from a command it does not model whether it writes, so what such a call may write holds
// nothing. The session remembers that it may have written, a later call looks at the checkout, and
// the rules for the files found then come. A commit looks first, so none is made before they
// arrive; so does the next command Lervo does not model, since it may commit what is there.
import type { KnowledgeDeliveryTrigger } from "@lervo/repository-knowledge";
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import { lookAtCheckout, type WrittenFile } from "./checkout-changed-files.js";
import {
  commitPlace,
  filesCommittedElsewhere,
  type CommitPlace,
} from "./terminal-commit-checkouts.js";
import {
  filesLastWritten,
  type CommittedElsewhere,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { editRulesAwaited } from "./terminal-turn-rules.js";

/**
 * How long a possible write waits before a read looks for what it wrote, and any call after a look
 * that failed. A look reads the whole work tree's state, so a run of quick reads shares one; a call
 * that commits never waits for it, and one that may commit waits only after a failed look.
 */
const LOOK_INTERVAL_MS = 10_000;

/** What selects rules at one step of an answer. */
export interface ShellWriteStep {
  call: TerminalKnowledgeCall;
  /** Selects the step's rules. */
  rules: KnowledgeDeliveryTrigger;
  /** Selects the step's memory, or null when it brings none. */
  memory: KnowledgeDeliveryTrigger | null;
  /** Set on a step the call did not name: what its commit would take. */
  ofCommit?: true;
}

export interface ShellWrites {
  /** The call's steps in order, with what a commit would take right after its own step. */
  steps: ShellWriteStep[];
  /** The files earlier commands wrote, as this look found them, each with its time. */
  found: WrittenFile[];
  /**
   * Selects the rules for those files, and when the context was emptied since, for the
   * files `filesLastWritten` names (ADR-0908, ADR-1054); null when there are none. While those
   * are due and the last look failed it says so with `unseen`, and without a known path it selects
   * the rules for editing any file. `held` when this call may commit them.
   */
  written: Extract<KnowledgeDeliveryTrigger, { kind: "written" }> | null;
  /** Selects the memory on the files this look found; null when it found none. */
  writtenMemory: Extract<KnowledgeDeliveryTrigger, { kind: "written" }> | null;
  /** Whether a commit, of this call or an earlier one, took what Lervo could not look at. */
  uncheckedCommit: boolean;
  /**
   * The session after the answer: what it still has to look for. `remembers` when the session has
   * an agent, whose lessons a held answer leaves for the next call.
   */
  after: (
    session: TerminalKnowledgeSession,
    answer: { denied: boolean; writtenRulesLeft: boolean; remembers: boolean },
  ) => TerminalKnowledgeSession;
}

const possibleWrite = (trigger: KnowledgeDeliveryTrigger) =>
  trigger.kind === "write" && trigger.possible === true;

const commits = (trigger: KnowledgeDeliveryTrigger) =>
  trigger.kind === "action" && trigger.action === "commit";

/** Whether a call that is no commit looks now for what earlier commands wrote. */
function looksNow(
  session: TerminalKnowledgeSession,
  rules: Pick<DeliverableKnowledgeRules, "rules">,
  mayCommit: boolean,
  now: Date,
): boolean {
  const unproven = session.unprovenWrites;
  if (unproven === undefined) return false;
  // Due rules look at once, and after a look that failed since the emptying at the interval.
  const due = session.writtenRulesDue === true;
  if (due && unproven.lookedAt === undefined) return true;
  // What such a command wrote is already committed, so no later commit brings its rules.
  // A held call showed the files without their lessons, and its rules may be all there were.
  const owed = unproven.committed === true || unproven.lessonsDue === true;
  if (owed && unproven.lookedAt === undefined) return true;
  if (!due && !owed && !editRulesAwaited(rules.rules, session.delivered, mayCommit)) return false;
  if (mayCommit && unproven.lookedAt === undefined) return true;
  return now.getTime() - Date.parse(unproven.lookedAt ?? unproven.since) >= LOOK_INTERVAL_MS;
}

/**
 * What a commit would take, as one write that holds it until the session has the rules. It is the
 * last call before the commit, so the lessons on those files come with it (ADR-1074).
 */
function commitStep(changed: readonly string[] | null): ShellWriteStep[] {
  if (changed !== null && changed.length === 0) return [];
  const write: Extract<KnowledgeDeliveryTrigger, { kind: "write" }> =
    changed === null
      ? { kind: "write", paths: [], possible: true }
      : { kind: "write", paths: changed };
  const memory = changed === null ? null : { kind: "written" as const, paths: changed };
  return [{ call: write, rules: write, memory, ofCommit: true }];
}

/** Where each trigger's commit runs; null for a trigger that is no commit. */
function commitPlaces(input: {
  executionRoot: string;
  calls: readonly TerminalKnowledgeCall[];
  triggers: readonly KnowledgeDeliveryTrigger[];
}): Promise<(CommitPlace | null)[]> {
  return Promise.all(
    input.triggers.map((trigger, index) => {
      const call = input.calls[index]!;
      return commits(trigger) && call.kind === "action"
        ? commitPlace(input.executionRoot, call.directory)
        : null;
    }),
  );
}

/**
 * Where the programs Lervo does not read run: the call's working directory, and each other one the
 * command takes them to.
 */
function programPlaces(input: {
  executionRoot: string;
  calls: readonly TerminalKnowledgeCall[];
}): Promise<CommitPlace[]> {
  return Promise.all(
    input.calls.flatMap((call) =>
      call.kind === "write" && call.possible === true
        ? [undefined, ...(call.directories ?? [])].map((directory) =>
            commitPlace(input.executionRoot, directory),
          )
        : [],
    ),
  );
}

/** What a commit could take in each other checkout of the project, by its root. */
async function changedWhereCommitted(
  places: readonly (CommitPlace | null)[],
): Promise<ReadonlyMap<string, readonly string[] | null>> {
  const roots = new Set(
    places.flatMap((place) => (place?.kind === "checkout" ? [place.root] : [])),
  );
  return new Map(
    await Promise.all(
      [...roots].map(async (root) => [root, (await lookAtCheckout(root, null)).changed] as const),
    ),
  );
}

/**
 * The directories the next call looks in once this one ran: where it committed what it may have
 * written itself, where else a program Lervo does not read ran, and where nothing could be looked
 * at before it.
 */
function leftElsewhere(
  before: CommittedElsewhere | undefined,
  committed: readonly (CommitPlace | null)[],
  ran: readonly CommitPlace[],
  now: Date,
): CommittedElsewhere | undefined {
  // Where only a commit ran, its look before saw all it takes.
  const unlooked = committed.filter((place) => place?.kind === "unknown" || ran.length > 0);
  const added = [...unlooked, ...ran].flatMap((place) =>
    place?.kind === "unknown" ? [place.directory] : place?.kind === "checkout" ? [place.root] : [],
  );
  if (added.length === 0) return before;
  return {
    since: before?.since ?? now.toISOString(),
    directories: [...new Set([...(before?.directories ?? []), ...added])],
  };
}

/**
 * The directories still to look in while the rules for what they showed come. One that could not be
 * looked at is counted once and leaves, because its checkout may be gone for good.
 */
function seenElsewhere(
  earlier: CommittedElsewhere | undefined,
  unseen: readonly string[],
): CommittedElsewhere | undefined {
  const directories = (earlier?.directories ?? []).filter(
    (directory) => !unseen.includes(directory),
  );
  return earlier === undefined || directories.length === 0
    ? undefined
    : { ...earlier, directories };
}

/**
 * Reads what the session's earlier commands wrote, when this call has to know, and turns the
 * call's triggers into the steps of its answer. A call that may write may also commit, so it is
 * held for what they wrote. It selects nothing for what it may write itself,
 * unless the same command also commits: nothing could look between the two, so the rules for
 * editing hold it and the next call looks at what it committed. A commit is looked at in the
 * checkout it runs in (ADR-0936).
 */
export async function readShellWrites(input: {
  executionRoot: string;
  calls: readonly TerminalKnowledgeCall[];
  triggers: readonly KnowledgeDeliveryTrigger[];
  /** The session before this answer. */
  session: TerminalKnowledgeSession;
  rules: Pick<DeliverableKnowledgeRules, "rules">;
  now: Date;
}): Promise<ShellWrites> {
  const { session, now, triggers } = input;
  const unproven = session.unprovenWrites;
  const earlier = session.committedElsewhere;
  const mayWrite = triggers.some(possibleWrite);
  const [places, ran] = await Promise.all([commitPlaces(input), programPlaces(input)]);
  const committingHere = places.some((place) => place?.kind === "own");
  const governed = places.some((place) => place !== null && place.kind !== "ungoverned");
  const looks = committingHere || looksNow(session, input.rules, mayWrite, now);
  const [{ changed, written }, changedElsewhere, elsewhere] = await Promise.all([
    looks
      ? lookAtCheckout(
          input.executionRoot,
          unproven === undefined ? null : new Date(unproven.since),
        )
      : { changed: [], written: [] },
    changedWhereCommitted(places),
    earlier === undefined
      ? { files: [], unseen: [] }
      : filesCommittedElsewhere(input.executionRoot, earlier),
  ]);
  const failed = changed === null || written === null;
  const found = [...(written ?? []), ...elsewhere.files];
  const due = session.writtenRulesDue === true;
  // A failed look stays the last one until the next, so rules that did not fit come in between.
  const unseen = (due || mayWrite) && (failed || (!looks && unproven?.lookedAt !== undefined));
  const ruled = [
    ...new Set([
      ...(due ? (filesLastWritten(session) ?? []) : []),
      ...found.map(({ path }) => path),
    ]),
  ];
  // Beside a file this turn wrote, or may have, the agent is asked to check them all.
  const earlierTurn = session.writtenPaths === undefined && found.length === 0 && !unseen;
  const asked = new Set<string>();
  const steps = triggers.flatMap((trigger, index): ShellWriteStep[] => {
    const own: ShellWriteStep = {
      call: input.calls[index]!,
      rules: possibleWrite(trigger) && !governed ? { kind: "read", paths: [] } : trigger,
      memory: trigger,
    };
    const place = places[index] ?? null;
    if (place === null || place.kind === "ungoverned") return [own];
    const where = place.kind === "checkout" ? place.root : place.kind;
    if (asked.has(where)) return [own];
    asked.add(where);
    if (place.kind === "own") return [own, ...commitStep(changed)];
    // A directory the command has yet to make shows nothing, so every rule for editing holds it.
    return [
      own,
      ...commitStep(place.kind === "checkout" ? (changedElsewhere.get(place.root) ?? null) : null),
    ];
  });
  return {
    steps,
    found,
    written:
      ruled.length === 0 && !unseen
        ? null
        : {
            kind: "written",
            paths: ruled,
            ...(unseen ? { unseen } : {}),
            ...(earlierTurn ? { earlierTurn } : {}),
            ...(mayWrite ? { held: true as const } : {}),
          },
    writtenMemory:
      found.length === 0
        ? null
        : { kind: "written", paths: [...new Set(found.map(({ path }) => path))] },
    uncheckedCommit:
      (committingHere && changed === null) ||
      [...changedElsewhere.values()].includes(null) ||
      elsewhere.unseen.length > 0,
    after: (kept, answer) => {
      const {
        unprovenWrites: _looked,
        committedElsewhere: _lookedElsewhere,
        heldBefore,
        writtenRulesDue,
        ...others
      } = kept;
      const remembered = answer.denied
        ? earlier
        : leftElsewhere(
            answer.writtenRulesLeft ? seenElsewhere(earlier, elsewhere.unseen) : undefined,
            places,
            ran,
            now,
          );
      const settled =
        remembered === undefined ? others : { ...others, committedElsewhere: remembered };
      // A failed look, and one whose rules are not all given, leave the same writes to look for.
      const left =
        unproven === undefined || (looks && !failed && !answer.denied && !answer.writtenRulesLeft)
          ? undefined
          : {
              ...unproven,
              ...(failed ? { lookedAt: now.toISOString() } : {}),
              ...(answer.denied && answer.remembers && found.length > 0
                ? { lessonsDue: true as const }
                : {}),
            };
      // The rules stay due as long: the files a failed look missed may have rules of their own.
      const rest =
        writtenRulesDue === true && (left !== undefined || answer.writtenRulesLeft)
          ? { ...settled, writtenRulesDue }
          : settled;
      const before = left === undefined || heldBefore === undefined ? {} : { heldBefore };
      if (answer.denied || !mayWrite)
        return left === undefined ? rest : { ...rest, ...before, unprovenWrites: left };
      const next = left ?? { since: now.toISOString() };
      return {
        ...rest,
        ...before,
        unprovenWrites: committingHere ? { ...next, committed: true } : next,
      };
    },
  };
}
