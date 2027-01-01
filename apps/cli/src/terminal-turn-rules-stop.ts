// What a `Stop` does for the turn's rule checks (delivery, "Rules a turn's writes were checked
// against"): it looks once more for files the turn's shell commands wrote (ADR-0886), then ends
// the turn's checks, so the observer it launches records them.
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import { lookAtCheckout } from "./checkout-changed-files.js";
import { filesCommittedElsewhere } from "./terminal-commit-checkouts.js";
import { writesByHeldRules } from "./terminal-held-rules.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import {
  readTerminalKnowledgeSession,
  subagentKnowledgeKeys,
  withWrittenPaths,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { appendTurnWriteLine, endTurnRuleChecks } from "./terminal-turn-rules-record.js";
import { foundWriteLines, uncheckedWriteLine, type TurnWriteLine } from "./terminal-turn-rules.js";
import { openHookKnowledgeStore } from "./terminal-kept-knowledge-stores.js";

/** How long ending the turn's rule checks may add to a `Stop`. */
const TURN_RULES_END_MS = 500;
/** How long looking for the files the turn's shell commands wrote may add to a `Stop`. */
const TURN_WRITES_LOOK_MS = 1_500;

interface StoppedTurn {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  /** When the provider said that the turn ended. */
  now: Date;
}

/**
 * The files the turn wrote that no tool call accounted for, and their lines. Each rule counts as held
 * when the context the file was written in held it at its end (ADR-0908): when in that context it
 * arrived is not known here.
 */
async function lateWriteLines(
  turn: StoppedTurn,
  roots: { evidenceRoot: string; executionRoot: string },
  session: TerminalKnowledgeSession,
): Promise<{ lines: (TurnWriteLine | null)[]; paths: string[] }> {
  const { now } = turn;
  const line = { adapter: turn.provider, providerSessionId: turn.providerSessionId, now };
  const { unprovenWrites, committedElsewhere } = session;
  const [here, elsewhere] = await Promise.all([
    unprovenWrites === undefined
      ? []
      : lookAtCheckout(roots.executionRoot, new Date(unprovenWrites.since)).then(
          ({ written }) => written,
        ),
    committedElsewhere === undefined
      ? { files: [], unseen: [] }
      : filesCommittedElsewhere(roots.executionRoot, committedElsewhere),
  ]);
  // One look that failed hides nothing another found.
  const unchecked =
    here === null || elsewhere.unseen.length > 0
      ? [uncheckedWriteLine({ ...line, calls: [{ kind: "write" }] })]
      : [];
  const counted = new Set(session.writtenPaths);
  const found = [...(here ?? []), ...elsewhere.files].filter(({ path }) => !counted.has(path));
  if (found.length === 0) return { lines: unchecked, paths: [] };
  const storage = await openHookKnowledgeStore(roots.evidenceRoot);
  try {
    const rules = await readDeliverableKnowledgeRules(
      storage,
      roots.executionRoot,
      sha256(turn.providerSessionId),
    );
    const lines = [
      ...unchecked,
      ...foundWriteLines({
        ...line,
        rules: rules.rules,
        version: rules.version,
        found: writesByHeldRules(found, session),
        agentId: null,
      }),
    ];
    return { lines, paths: found.map(({ path }) => path) };
  } finally {
    await storage.close();
  }
}

/**
 * Counts what the turn's shell commands wrote, the session's own and its subagents', each judged
 * by what its own context held (ADR-0941). The contexts share one time limit.
 */
async function countTurnWrites(turn: StoppedTurn): Promise<void> {
  const deadline = performance.now() + TURN_WRITES_LOOK_MS;
  const roots = await resolveTerminalRoots(turn.workingDirectory);
  const subagents = await subagentKnowledgeKeys(
    roots.evidenceRoot,
    turn.provider,
    turn.providerSessionId,
  );
  for (const subagentKey of [null, ...subagents])
    // One context that cannot be counted leaves the others counted.
    await countContextWrites(turn, roots, subagentKey, deadline).catch(() => undefined);
}

/** Counts one context's writes; a look that cannot finish counts one unchecked. */
async function countContextWrites(
  turn: StoppedTurn,
  roots: { evidenceRoot: string; executionRoot: string },
  subagentKey: string | null,
  deadline: number,
): Promise<void> {
  const read = () =>
    readTerminalKnowledgeSession(
      roots.evidenceRoot,
      turn.provider,
      turn.providerSessionId,
      subagentKey,
    );
  const session = await read();
  if (session.unprovenWrites === undefined && session.committedElsewhere === undefined) return;
  const { lines, paths } = await withinTerminalDeadline(deadline, "turn_writes", () =>
    lateWriteLines(turn, roots, session),
  ).catch(() => ({
    lines: [
      uncheckedWriteLine({
        calls: [{ kind: "write" }],
        adapter: turn.provider,
        providerSessionId: turn.providerSessionId,
        now: turn.now,
      }),
    ],
    paths: [],
  }));
  for (const line of lines)
    await appendTurnWriteLine(roots.evidenceRoot, turn.provider, turn.providerSessionId, line);
  // Counted, so the next prompt does not count them again; read again, since the look took time.
  const {
    unprovenWrites: _counted,
    committedElsewhere: _countedElsewhere,
    heldBefore: _judged,
    ...kept
  } = await read();
  await writeTerminalKnowledgeSession(
    roots.evidenceRoot,
    turn.provider,
    turn.providerSessionId,
    withWrittenPaths(kept, paths),
    turn.now,
    subagentKey,
  );
}

/**
 * A `Stop` ends the turn's rule checks, so the observer it launches records them. One that cannot
 * end them in time leaves them running, and the next prompt ends them as `next_prompt`.
 */
export async function endTurnRuleChecksAtStop(turn: StoppedTurn): Promise<void> {
  // A look that could not be counted stays with the session, and the next prompt counts it.
  await countTurnWrites(turn).catch(() => undefined);
  await withinTerminalDeadline(
    performance.now() + TURN_RULES_END_MS,
    "turn_rules_end",
    async () => {
      const { evidenceRoot } = await resolveTerminalRoots(turn.workingDirectory);
      await endTurnRuleChecks({ ...turn, evidenceRoot, endedBy: "stop" });
    },
  ).catch(() => undefined);
}
