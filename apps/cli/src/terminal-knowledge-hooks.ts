// Where the pre-tool hook delivers knowledge for one tool call (ADR-0687, delivery); a session start
// and a prompt deliver theirs in terminal-session-knowledge.ts. It answers within its budget and
// fails open: a hook that cannot deliver never blocks the session, and says so only for an action it
// let run unchecked and could not record. The part its deadline bounds, and the record of a call
// that runs unchecked, is terminal-knowledge-checked-answer.ts.
import { homedir } from "node:os";

import { HOOK_NO_ANSWER, type KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import {
  withProcessCostScope,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { readCallForDenials } from "@lervo/repository-knowledge-runtime";

import type { ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import type { CliIo } from "./types.js";
import { dutyCheckAfterAnswer } from "./duty-check-delivery.js";
import {
  deliverWithin,
  hookWentOn,
  markTold,
  NOTHING_TO_TELL,
  toldOf,
  type HookDelivery,
  type UnfinishedDelivery,
} from "./hook-delivery.js";
import { keepHookDeliveryMisses } from "./hook-delivery-misses.js";
import { unfinishedDeliveriesText } from "./hook-delivery-words.js";
import { TERMINAL_HOOK_LIMITS, type TerminalHookLimits } from "./terminal-hook-limits.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-delivery.js";
import { checkedKnowledgeAnswer } from "./terminal-knowledge-checked-answer.js";
import { noteReachedCheckouts } from "./terminal-turn-reached-checkouts.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { decisionContextBeforeAction } from "./decision-comparison-checkout.js";
import { decisionStatusBeforeAction } from "./decision-status-checkout.js";
import { freshnessContextBeforeCommit } from "./knowledge-freshness-gate.js";
import { proposalContextBeforeTool } from "./terminal-proposal-gate.js";
import {
  refuseGitPushVerifySkipped,
  repositoryHooksOptedIn,
  skipsPushHooks,
} from "./push-verify-skipped.js";
import type { SessionAgent } from "./session-agent.js";
import { workChangeBeforeTool, type WorkChangeLines } from "./terminal-work-change.js";
import { answerWithHeavyCheck, contextRoom, heavyCheckHookRewrite } from "./heavy-check-hook.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import { outgrownCommandLines } from "./terminal-outgrown-command.js";

import { providerSessionDigest } from "./hosted-session-events.js";
import { TurnPauseOffers } from "./turn-pause-offers.js";
import { PAUSE_REASON } from "./work-turn-pauses.js";
import { callEndings } from "./terminal-batch-ending.js";
import { endedWithEveryReplyRules } from "./terminal-every-reply-rules.js";
import { startPromiseCheck } from "./promise-asked-again.js";
import { startRuleLineCheck } from "./rule-line-check.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { startWrittenCheck } from "./written-check.js";

const PAUSE_NOT_TAKEN =
  "Lervo could not pause this turn to give the session its current settings, so the turn runs on with the earlier ones. The next tool call tries again.";

/**
 * Answers the pre-tool hook for one tool call: the rules its scope selects as context, a deny
 * whose reason carries them, or nothing. A call that reads, writes, and acts on nothing Lervo
 * classifies still brings the rules that apply to every action.
 */
export async function answerKnowledgeHook(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  io: Pick<CliIo, "cwd" | "stdout" | "answer"> & Partial<Pick<CliIo, "stderr">>,
  now: Date = new Date(),
  environment: NodeJS.ProcessEnv = process.env,
  limits: TerminalHookLimits = TERMINAL_HOOK_LIMITS,
  /** Opens the provider calls of a served call's line check (ADR-0854); absent, none is made. */
  openAsk?: OpenTurnJudgmentAsk,
): Promise<void> {
  const missed: UnfinishedDelivery[] = [];
  // Taken before the answer, so a call lets a promise wait for its check only when it starts one.
  const checks = checksOfCall(input, provider, io.answer === undefined ? undefined : openAsk);
  const { answer, shown } = await knowledgeHookAnswer(
    input,
    provider,
    io.cwd,
    environment,
    { now, limits, missed },
    (line) => io.stderr?.(line),
    checks?.words !== undefined,
  );
  if (io.answer === undefined) io.stdout(answer);
  else {
    io.answer(answer);
    // ADR-0854: a served call's line check starts once the call is answered; the hook never waits
    // for its judgment, which the context server keeps parked. The check of what the checkout's new
    // commits wrote starts the same way (ADR-0968).
    if (checks !== null) startChecks(checks, input, provider, io.cwd);
  }
  try {
    await shown();
  } finally {
    await keepHookDeliveryMisses(
      async () => (await resolveTerminalRoots(input.workingDirectory ?? io.cwd)).evidenceRoot,
      missed,
      { at: now, limits, tell: io.stderr },
    );
  }
}

/** The checks a call starts once it is answered. */
interface ChecksOfCall {
  openAsk: OpenTurnJudgmentAsk;
  /** What the checks of the session's words read; absent when the provider or the call shows none. */
  words?: { reading: KnowledgeDeliveryReading; transcriptPath: string };
}

/** Null for a call that starts none: one no server answers, or not the session agent's own. */
function checksOfCall(
  { transcriptPath, subagentId }: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  openAsk: OpenTurnJudgmentAsk | undefined,
): ChecksOfCall | null {
  if (openAsk === undefined || subagentId !== undefined) return null;
  const reading = knowledgeReading(provider);
  return reading?.turnMessages === undefined || transcriptPath === undefined
    ? { openAsk }
    : { openAsk, words: { reading, transcriptPath } };
}

/**
 * Starts the check of the checkout's new commits, and of the session's words: the line check of the
 * new ones, and the check of its promises whose agent has a new record.
 */
function startChecks(
  { openAsk, words }: ChecksOfCall,
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  cwd: string,
): void {
  const { providerSessionId } = input;
  const roots = resolveTerminalRoots(input.workingDirectory ?? cwd);
  void startWrittenCheck(roots, { provider, providerSessionId }, openAsk);
  if (words === undefined) return;
  const { reading, transcriptPath } = words;
  const ports = { openAsk, now: () => new Date(), clock: () => performance.now() };
  void startPromiseCheck(roots, { provider, providerSessionId, reading }, ports);
  void startRuleLineCheck(roots, { provider, providerSessionId, transcriptPath, reading }, ports);
}

/**
 * What the provider's reading tells of one tool call: its actions, or none and `classified`
 * false when the reading fails; for owner-rule denials (ADR-0743, ADR-0808), every path its
 * structured fields name, null when that reading fails.
 */
function readToolCall(
  reading: KnowledgeDeliveryReading,
  input: ParsedPreToolUseInput,
  workingDirectory: string,
  home: string,
): {
  calls: TerminalKnowledgeCall[];
  classified: boolean;
  namedPaths: readonly string[] | null;
} {
  // The after-the-fact audit of denied effects reads each call that ran the same way (ADR-0761).
  const read = readCallForDenials(reading, input.toolName, input.toolInput, workingDirectory, home);
  return { calls: read.calls, classified: read.classified, namedPaths: read.facts.namedPaths };
}

/** When a call is answered, within which limits, and what its deliveries could not finish. */
interface AnswerRun {
  readonly now: Date;
  readonly limits: TerminalHookLimits;
  readonly missed: UnfinishedDelivery[];
}

/**
 * ADR-0704: in a checkout that runs its repository's pre-push check, a push without Git's hooks is
 * refused before anything else, whatever the session's rules say, since nothing would check it.
 */
async function pushWithoutHooks(
  { providerSessionId }: Pick<ParsedPreToolUseInput, "providerSessionId">,
  provider: TerminalIntegrationProvider,
  environment: NodeJS.ProcessEnv,
  workingDirectory: string,
  calls: readonly TerminalKnowledgeCall[],
  { now, limits, missed }: AnswerRun,
): Promise<string | null> {
  if (!skipsPushHooks(calls)) return null;
  if (toldOf(await repositoryHooksOptedIn(workingDirectory, limits), missed) === null) return null;
  return refuseGitPushVerifySkipped({
    workingDirectory,
    provider,
    providerSessionId,
    environment,
    now,
    limits,
  });
}

/**
 * ADR-0974: asked after the delivery, so what it asks about was given; a refused call's next step is
 * the same call, sent again.
 */
async function dutiesAsked(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  given: Pick<Awaited<ReturnType<typeof checkedKnowledgeAnswer>>, "answer" | "session">,
  { now, limits, missed }: AnswerRun,
  room: (text: string) => Promise<number>,
): Promise<string | null> {
  const asked = await withProcessCostScope("duty_check", () =>
    dutyCheckAfterAnswer(input, provider, { ...given, now, room }, limits),
  );
  return toldOf(asked, missed);
}

async function knowledgeHookAnswer(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  cwd: string,
  environment: NodeJS.ProcessEnv,
  { now, limits, missed }: AnswerRun,
  tell: (line: string) => void,
  asksPromises: boolean,
): Promise<{ answer: string; shown(): Promise<void> }> {
  const only = (text: string) => ({ answer: text, shown: async () => undefined });
  const reading = knowledgeReading(provider);
  if (reading === null) return only(HOOK_NO_ANSWER);
  const workingDirectory = input.workingDirectory ?? cwd;
  // ADR-0728: the rules for every reply end this answer, a refusal included, by title (ADR-0822);
  // read beside the rest.
  const { ending, recordedEnding } = callEndings(input, provider, workingDirectory, now);
  const deny = async (reason: string) =>
    only(reading.denyAnswer(endedWithEveryReplyRules(reason, await ending)));
  // ADR-0717: decided from the call alone, so an answer whose knowledge work ran out still has it.
  const rewrite = heavyCheckHookRewrite(reading, input, environment);
  // Classified before the deadline starts, so a check that cannot finish knows what it let run.
  const home = environment.HOME ?? homedir();
  const { calls, classified, namedPaths } = withProcessCostScope("call_reading", () =>
    readToolCall(reading, input, workingDirectory, home),
  );
  const run = { now, limits, missed };
  const unhooked = await pushWithoutHooks(
    input,
    provider,
    environment,
    workingDirectory,
    calls,
    run,
  );
  if (unhooked !== null) return deny(unhooked);
  const { answer, session, unrecorded, unfinished } = await checkedKnowledgeAnswer({
    input,
    provider,
    workingDirectory,
    environment,
    now,
    limits,
    reading,
    ending,
    recordedEnding,
    asksPromises,
    call: { calls, classified, namedPaths, home },
  });
  missed.push(...unfinished);
  const beside = answer?.decision === "deny" ? ({ kind: "none" } as const) : rewrite;
  const duties = await dutiesAsked(input, provider, { answer, session }, run, async (text) =>
    contextRoom(reading.contextCharacterLimit, beside, [text], (await ending)?.text ?? null),
  );
  if (answer?.decision === "deny")
    return deny(duties === null ? answer.text : `${answer.text}\n\n${duties}`);
  // Before the call runs, so whatever it changes in another checkout comes after its note.
  await withProcessCostScope("reached_checkouts", () =>
    noteReachedCheckouts({
      provider,
      providerSessionId: input.providerSessionId,
      workingDirectory,
      calls: classified ? calls : "unclassified",
      now,
    }),
  );
  // ADR-0687: a call the acknowledgement gate let run is offered the proposals it touches, after
  // that gate, so a refused call is never offered one.
  const proposals = await withProcessCostScope("proposals", () =>
    proposalContextBeforeTool({
      workingDirectory,
      provider,
      providerSessionId: input.providerSessionId,
      calls: classified ? calls : "unclassified",
      now,
    }),
  );
  const [freshness, decisions, decisionStatus] = await documentContexts({
    workingDirectory,
    calls,
    now,
  });
  const present = (texts: readonly (string | null | undefined)[]) =>
    texts.filter((text): text is string => typeof text === "string" && text !== "");
  // An unfinished check delivers no knowledge, so what it could not record takes that place.
  const knowledge = answer?.decision === "context" ? [answer.text] : unrecorded;
  const endingText = (await ending)?.text ?? null;
  // pli_88758379: these lines take only the room the provider's limit leaves, so what they tell is
  // never something the provider cut to a preview.
  const roomBeside = (outgrown: string | null) =>
    contextRoom(
      reading.contextCharacterLimit,
      rewrite,
      present([
        ...knowledge,
        duties,
        outgrown,
        proposals.text,
        freshness,
        decisions,
        decisionStatus,
      ]),
      endingText,
    );
  const outgrown = await withProcessCostScope("outgrown_command", () =>
    outgrownCommandLines({ ...input, provider }, environment, roomBeside(null)),
  );
  const rooms = {
    room: roomBeside(outgrown?.text ?? null),
    emptyRoom: contextRoom(reading.contextCharacterLimit, rewrite, [], endingText),
  };
  const work = toldOf(
    await workChangeWithin(session, provider, input, { now, limits }, rooms),
    missed,
  );
  const context = present([
    ...knowledge,
    duties,
    outgrown?.text,
    proposals.text,
    work?.text,
    unfinishedDeliveriesText(missed),
    freshness,
    decisions,
    decisionStatus,
  ]);
  const letsRun = answerWithHeavyCheck(reading, input.toolInput, rewrite, context, endingText);
  return {
    answer: pausedWhenOffered(letsRun, reading, input, provider, environment, tell),
    shown: async () => {
      if (work !== null) await markTold("work_change", () => work.shown(), missed);
      await outgrown?.shown();
      await proposals.shown();
    },
  };
}

/** What the call is told of the documents and decisions its commit or its writes touch. */
function documentContexts(call: {
  workingDirectory: string;
  calls: TerminalKnowledgeCall[];
  now: Date;
}) {
  return Promise.all([
    withProcessCostScope("freshness", () => freshnessContextBeforeCommit(call)),
    withProcessCostScope("decision_context", () => decisionContextBeforeAction(call)),
    withProcessCostScope("decision_status", () => decisionStatusBeforeAction(call)),
  ]);
}

/**
 * The answer, made to pause the turn after this call when the core offers that (ADR-1076). Taken
 * last, once nothing can refuse the call, and never by a subagent's call: its session would go on
 * without what the subagent was doing.
 */
function pausedWhenOffered(
  answer: string,
  reading: KnowledgeDeliveryReading,
  { providerSessionId, subagentId }: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  environment: NodeJS.ProcessEnv,
  tell: (line: string) => void,
): string {
  if (reading.pausingAnswer === undefined || subagentId !== undefined) return answer;
  try {
    const digest = providerSessionDigest(provider, providerSessionId);
    if (!new TurnPauseOffers(environment).take(digest)) return answer;
  } catch (error) {
    // The turn runs on as it is, and the pause stays offered to the next call.
    const reason = (error as NodeJS.ErrnoException).code ?? "unknown";
    tell(`turn_pause_failed (${reason}): ${PAUSE_NOT_TAKEN}\n`);
    return answer;
  }
  return reading.pausingAnswer(answer, PAUSE_REASON);
}

/** ADR-0700: the line that tells the session's agent its work changed, within its own budget. */
function workChangeWithin(
  session: { evidenceRoot: string; agent: SessionAgent | null } | null,
  provider: TerminalIntegrationProvider,
  {
    providerSessionId,
    subagentId,
  }: Pick<ParsedPreToolUseInput, "providerSessionId" | "subagentId">,
  { now, limits }: { readonly now: Date; readonly limits: TerminalHookLimits },
  rooms: { readonly room: number; readonly emptyRoom: number },
): Promise<HookDelivery<WorkChangeLines>> {
  if (session === null) return Promise.resolve(NOTHING_TO_TELL);
  // The read stops at the budget too, so it leaves nothing running for the server to wait on.
  const delivery = "work_change";
  const limitMs = limits.workChange;
  const deadlineMs = performance.now() + limitMs;
  return deliverWithin({ delivery, work: delivery, limitMs }, async (answeredWithout) => {
    const lines = await workChangeBeforeTool({
      ...session!,
      provider,
      providerSessionId,
      deadlineMs,
      answeredWithout,
      now,
      ...rooms,
      ...(subagentId === undefined ? {} : { subagentId }),
    });
    if (!answeredWithout.aborted) return lines;
    // pli_fe059a9c: the answer went out without these lines, so the calls they took go back.
    await lines?.withheld();
    throw hookWentOn();
  });
}
