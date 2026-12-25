// ADR-0974: while a duty check trial runs, the answer that gives an agent a rule or a lesson in
// full at a step that changes something also asks it, in the turns the trial asks, to record each
// duty of that text with its evidence before its next step. The agent's own next request does the
// checking: no model is asked here and no call is refused for it. The other turns only have the
// same place recorded. Outside a trial this reads one absent file and does nothing.
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  dutyCheckStore,
  placeAnswer,
  turnTrialRuns,
  withoutUnsentPlace,
  type DutyCheckTurn,
  type DutyEntry,
} from "@lervo/repository-knowledge-runtime";

import type { SessionAgent } from "./session-agent.js";
import type { ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeAnswer } from "./terminal-knowledge-delivery.js";
import { sessionOpenTerminalTurn } from "./terminal-open-turns.js";

/** How long the record may add to a tool hook; past it the answer goes out without the request. */
const DUTY_CHECK_BUDGET_MS = 300;
const LOCK_WAIT_MS = 200;

/**
 * What the agent is asked, in the words of the replay the trial repeats (pli_3e545e7e). The command
 * takes the text's ID: a title may hold a quote or a backtick, which a shell would read.
 */
export const dutyCheckRequest = ({ id, title }: Pick<DutyEntry, "id" | "title">): string =>
  `Before your next step, go through the entry "${title}" given above, and only that entry, one duty at a time. Record it with \`lervo knowledge duties ${id} <<'EOF'\`: one line for each duty that says whether it applies now and, if it does, the command or result above that shows it done, or the action that is still missing. Put it in the same command as your next step, before it, when that step is a shell command, or in the same message otherwise. Do not write the check in your message. If another action has to come first, send that action now.`;

interface GivenDelivery {
  answer: TerminalKnowledgeAnswer | null;
  session: { evidenceRoot: string; agent: SessionAgent | null } | null;
  now: Date;
  /** The characters the hook's answer has left beside `text`. */
  room: (text: string) => Promise<number>;
}

/**
 * The request for the duties of the text this answer gave, or null for none: an answer that gave
 * none, a call that is not the session agent's own, a turn outside a trial or in its other half,
 * or an answer without room. Past its budget the request does not go out and its place is taken
 * back, in either arm; that work is reported abandoned as `duty_check`. Never throws: a trial that
 * does not read asks nothing, and `lervo knowledge duties report` says so.
 */
export async function dutyCheckAfterAnswer(
  { transcriptPath, subagentId, providerSessionId, toolUseId }: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  { answer, session, now, room }: GivenDelivery,
): Promise<string | null> {
  const entry = answer?.given ?? null;
  const agent = session?.agent ?? null;
  if (answer === null || answer.decision === "none" || entry === null) return null;
  if (session === null || agent === null) return null;
  if (transcriptPath === undefined || subagentId !== undefined) return null;
  const { evidenceRoot } = session;
  const { decision, text } = answer;

  const ask = async (abandoned: AbortSignal): Promise<string | null> => {
    const trial = await dutyCheckStore.readTrial(evidenceRoot);
    if (trial === null || !turnTrialRuns(trial, now)) return null;
    const digest = sha256(`${provider}\0${providerSessionId}`);
    const open = await sessionOpenTerminalTurn(evidenceRoot, digest, now);
    if (abandoned.aborted) return null;
    if (open === null) {
      await dutyCheckStore.countUnnamedTurn(evidenceRoot, trial.id, { waitMs: LOCK_WAIT_MS });
      return null;
    }
    const turn = { key: open.contextEventId, openedAt: open.openedAt };
    const request = dutyCheckRequest(entry);
    const fits = request.length <= (await room(text));
    const change = <T>(
      next: (current: DutyCheckTurn | null) => { turn: DutyCheckTurn | null; result: T },
    ) =>
      dutyCheckStore.updateTurn(evidenceRoot, { trialId: trial.id, key: turn.key }, next, {
        waitMs: LOCK_WAIT_MS,
      });
    const given = {
      trialId: trial.id,
      provider,
      session: digest,
      agentId: agent.agentId,
      transcriptPath,
      turn,
      entry,
      toolUseId: toolUseId ?? null,
      decision,
      fits,
      now,
    };
    const asks = await change((current) => {
      if (abandoned.aborted) return { turn: null, result: false };
      const placed = placeAnswer(current, given);
      return { turn: placed.turn, result: placed.asks };
    });
    if (asks === null) return null;
    if (!abandoned.aborted) return asks ? request : null;
    // The hook answered before this finished. An asked turn got no request there, so it is no place;
    // a control turn gives its place back too, or the arms would lose different ones.
    await change((current) => ({
      turn: current && withoutUnsentPlace(current, given),
      result: null,
    }));
    return null;
  };
  return withinTerminalDeadline(performance.now() + DUTY_CHECK_BUDGET_MS, "duty_check", ask).catch(
    () => null,
  );
}
