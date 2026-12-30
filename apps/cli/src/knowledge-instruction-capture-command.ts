import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { messageText } from "@lervo/message-catalog";
import {
  captureContentWaits,
  requestKnowledgeResidentCycle,
  dismissHeldCapture,
  listQueuedInstructionCaptures,
  instructionCandidateApplyAuthority,
  readClosedHeldCaptures,
  readHeldCaptures,
  readInstructionCaptureState,
  reopenClosedHeldCapture,
} from "@lervo/repository-knowledge-runtime";

import { heldLaterRuleLines } from "./held-capture-attention-text.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { CommandUsageError } from "./command-error-output.js";
import type { CliIo } from "./types.js";

/** ADR-0710: a wrong close is never final; the item is held again and no review closes it again. */
async function reopenClosedCapture(
  repositoryRoot: string,
  captureId: string,
  json: boolean | undefined,
  io: CliIo,
  now: Date,
): Promise<number> {
  if (!/^kcap_[a-f0-9]{24}$/u.test(captureId))
    throw new CommandUsageError("--reopen requires a capture ID (kcap_...).");
  const reopened = await reopenClosedHeldCapture(repositoryRoot, captureId, now);
  if (reopened) await requestKnowledgeResidentCycle(repositoryRoot);
  io.stdout(
    json
      ? `${JSON.stringify({ schemaVersion: 1, captureId, reopened })}\n`
      : reopened
        ? `Reopened closed capture ${captureId}; it is held again.\n`
        : `No closed capture ${captureId} exists.\n`,
  );
  return reopened ? 0 : 1;
}

/**
 * `lervo knowledge instruction capture`: the ADR-0467 capture status (queue depth, budget
 * windows, held Lervo debt) and `--dismiss <capture-id>` to clear a held item once Lervo has
 * documented the decision or the rejected rule is moot (ADR-0561). It never prints an owner turn's
 * text; a rule an agent submitted is printed as the agent wrote it. `--reopen <capture-id>` brings
 * back an item a held-capture review closed (ADR-0710).
 */
export async function runKnowledgeInstructionCapture(args: string[], io: CliIo): Promise<number> {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      root: { type: "string" },
      dismiss: { type: "string" },
      reopen: { type: "string" },
      json: { type: "boolean" },
    },
  });
  // A linked worktree's captures queue in its registered repository (ADR-0633).
  const repositoryRoot = (await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? ".")))
    .evidenceRoot;
  const now = new Date();
  if (parsed.values.reopen !== undefined)
    return reopenClosedCapture(repositoryRoot, parsed.values.reopen, parsed.values.json, io, now);
  if (parsed.values.dismiss !== undefined) {
    if (!/^kcap_[a-f0-9]{24}$/u.test(parsed.values.dismiss))
      throw new CommandUsageError("--dismiss requires a capture ID (kcap_...).");
    const dismissed = await dismissHeldCapture(repositoryRoot, parsed.values.dismiss, now);
    // ADR-0606: a dismissal changes capture state no event records.
    if (dismissed) await requestKnowledgeResidentCycle(repositoryRoot);
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify({ schemaVersion: 1, captureId: parsed.values.dismiss, dismissed })}\n`
        : dismissed
          ? `Dismissed held capture ${parsed.values.dismiss}.\n`
          : `No held capture ${parsed.values.dismiss} exists.\n`,
    );
    return dismissed ? 0 : 1;
  }
  const [queue, state, held, closed, authority] = await Promise.all([
    listQueuedInstructionCaptures(repositoryRoot),
    readInstructionCaptureState(repositoryRoot),
    readHeldCaptures(repositoryRoot),
    readClosedHeldCaptures(repositoryRoot),
    instructionCandidateApplyAuthority(repositoryRoot),
  ]);
  // ADR-0467: every host assesses its own turns; only the convergence owner applies candidates.
  const contentWaits = captureContentWaits(queue);
  const report = {
    schemaVersion: 1 as const,
    queuedCount: queue.length,
    applyAuthority: authority,
    authorityBlocked: state.authorityBlocked ?? null,
    queued: queue.map((capture) => ({
      captureId: capture.captureId,
      source: capture.source,
      promptDigest: capture.promptDigest,
      enqueuedAt: capture.enqueuedAt,
      attempts: capture.attempts,
      retained: capture.retained === true,
      ...(capture.contentWait === undefined
        ? {}
        : { contentWait: capture.contentWait, nextAttemptAt: capture.nextAttemptAt ?? null }),
    })),
    budget: state.budget,
    lastCycleAt: state.lastCycleAt,
    held,
    // ADR-0710: what a review closed, and why; no Lervo debt, kept 30 days.
    closed,
  };
  io.stdout(
    parsed.values.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : [
          `Owner-turn capture: ${queue.length} queued for assessment; last cycle ${state.lastCycleAt ?? "never"}.`,
          ...(authority.status === "owner_elsewhere"
            ? [
                `Candidates are applied on the convergence owner host${authority.holderLabel === null ? "" : ` (${authority.holderLabel})`}; this host only assesses its own turns.`,
              ]
            : []),
          ...(state.authorityBlocked === undefined || state.authorityBlocked === null
            ? []
            : [
                `Assessment is blocked: this host has no knowledge convergence delegation (${state.authorityBlocked.queuedCount} queued since ${state.authorityBlocked.since}).`,
              ]),
          ...(contentWaits === null
            ? []
            : [
                messageText("instructionCapture.contentWait", {
                  count: contentWaits.queuedCount,
                  causes: contentWaits.causes.join(", "),
                }),
              ]),
          `budget: ${state.budget.assessmentsThisHour} this hour, ${state.budget.assessmentsToday} today, ${state.budget.tokensToday} tokens today`,
          ...(held.length === 0
            ? ["No held decisions or rules."]
            : held.map(
                (entry) =>
                  `${entry.kind} ${entry.captureId} (${[entry.source, entry.capturedAt, ...(entry.reasonIds ?? []), ...(entry.removeAfter === undefined ? [] : [`removed on ${entry.removeAfter.slice(0, 10)} unless stored first`])].join(", ")})\n  ${entry.title}\n  ${entry.statement}${heldLaterRuleLines(entry)}`,
              )),
          ...closed.map(
            (entry) =>
              `closed ${entry.captureId} (${entry.closed!.reasonId}, ${entry.closed!.at})\n  ${entry.title}`,
          ),
          "",
        ].join("\n"),
  );
  return 0;
}
