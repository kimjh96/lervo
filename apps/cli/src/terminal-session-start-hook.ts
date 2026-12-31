// A provider `SessionStart` (ADR-0562 section 4): the epoch's base block, the conversation a
// hosted agent works in, and the settlement of a resumed session's turn that no `Stop` closed.
import {
  turnEndingEventSchemaVersion,
  unobservedTurnEventSchemaVersion,
} from "@lervo/event-contract";
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import { openProjectStorage } from "@lervo/project-storage";
import { inspectEventWriterCoordinate } from "@lervo/project";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { roomSections, type LaunchCarried } from "./room-context.js";
import {
  carryLaunchAcrossClear,
  LAUNCH_NOT_KEPT,
  noteLaunchProcess,
  readSessionPromptEvidence,
} from "./session-prompt-evidence.js";
import { memorySessionAgent } from "./memory-session-agent.js";
import type { SessionAgent } from "./session-agent.js";
import { forgetBatchHook } from "./terminal-batch-ending.js";
import { terminalProviderSessionDigest } from "./terminal-event-coordinates.js";
import { TERMINAL_HOOK_BUDGET_MS, withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { answerLimit, knowledgeReading } from "./terminal-knowledge-reading.js";
import {
  newTerminalEpochId,
  prepareTerminalSessionStart,
  startTerminalEpoch,
  type TerminalSessionStart,
} from "./terminal-session-start.js";
import { answerRulePart } from "./terminal-rule-part-hook.js";
import { requestOpenTerminalTurnSettlement } from "./terminal-turn-settlement.js";
import { settleOpenTurnAtCachedPrompt } from "./terminal-cached-base-turn-record.js";
import { launchTerminalTurnSettlements } from "./terminal-turn-settlement-lease.js";
import { answerSubagentStart, startsSubagent } from "./terminal-subagent-start.js";
import {
  START_FAILURES_NAME,
  repositoryStartFailure,
  startFailureLines,
  terminalStartFailure,
  type TerminalStartFailure,
  type TerminalStartPart,
} from "./terminal-start-failures.js";
import type { CliIo } from "./types.js";
import { earlierContextFailure } from "./hosted-context-carry.js";
import { readResumeSections } from "./session-resume-read.js";
import {
  keepOmittedStart,
  omittedStartPath,
  type OmittedStartSession,
} from "./session-start-omitted.js";
import {
  fitStartSections,
  startKnowledgeRoom,
  type StartSection,
} from "./session-start-sections.js";
import { WORKSTREAM_NOT_INSPECTED } from "./terminal-degraded-context.js";

/**
 * ADR-0669: a cached-base prompt of this session after its open turn ended that turn, which is
 * recorded now instead of requested with the snapshot of this start. Opens the store only then.
 */
async function settledAtCachedPrompt(
  evidenceRoot: string,
  executionRoot: string,
  provider: TerminalIntegrationProvider,
  input: { providerSessionId: string },
  writer: number,
): Promise<boolean> {
  if (writer < unobservedTurnEventSchemaVersion) return false;
  const storage = await openProjectStorage(evidenceRoot);
  try {
    return await settleOpenTurnAtCachedPrompt({
      root: evidenceRoot,
      executionRoot,
      provider,
      providerSessionId: input.providerSessionId,
      providerSessionDigest: terminalProviderSessionDigest(provider, input.providerSessionId),
      storage,
      now: new Date(),
    });
  } catch {
    return false;
  } finally {
    await storage.close();
  }
}

/**
 * At a session start, requests the settlement of the session's turn that no Stop closed, with
 * the checkout's snapshot taken when the worker runs, and starts the worker for every pending
 * request. Below writer schema 12 nothing can be recorded, so no request is written. A compaction
 * starts the session again inside a running turn, whose own Stop still comes, so it settles none.
 */
async function settleOnSessionStart(
  cwd: string,
  provider: TerminalIntegrationProvider,
  input: Pick<ParsedSessionStartInput, "providerSessionId" | "source">,
): Promise<boolean> {
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(cwd);
  const writer = (await inspectEventWriterCoordinate(evidenceRoot)).coordinate
    .selectedEventSchemaVersion;
  const providerSessionDigest = terminalProviderSessionDigest(provider, input.providerSessionId);
  if (
    writer >= turnEndingEventSchemaVersion &&
    input.source !== "compact" &&
    !(await settledAtCachedPrompt(evidenceRoot, executionRoot, provider, input, writer))
  )
    await requestOpenTerminalTurnSettlement({
      root: evidenceRoot,
      executionRoot,
      provider,
      providerSessionDigest,
      ending: "session_start",
      afterObservationId: null,
      transcriptEnd: null,
      now: new Date(),
    });
  return launchTerminalTurnSettlements(evidenceRoot, executionRoot);
}

/**
 * ADR-0562 section 4: the epoch's base block at a session start. A failure never blocks the
 * session: the answer names each part it could not bring and how the session gets it instead.
 */
export async function answerSessionStart(
  io: CliIo,
  provider: TerminalIntegrationProvider,
  input: ParsedSessionStartInput,
  startedAt: number,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  // The session's agent from its launch record, once the base block's lookup found it.
  let agent: SessionAgent | null = null;
  let roots: { evidenceRoot: string; executionRoot: string } | null = null;
  const epochId = newTerminalEpochId();
  const failures: TerminalStartFailure[] = [];
  const failed = (part: TerminalStartPart) => (error: unknown) => {
    failures.push(terminalStartFailure(part, error));
    return null;
  };
  const now = new Date();
  /** What the reads below wait for, which a deadline gives up on with everything after it. */
  let waitsFor: "repository" | "epoch" | "agent" = "repository";
  // The deadline over these reads ends before knowledge is delivered: one around the delivery
  // would drop what it had recorded, or its own word that it could not deliver.
  await withinTerminalDeadline(
    startedAt + TERMINAL_HOOK_BUDGET_MS,
    "session_start",
    async (abandoned) => {
      // The base block, its rules, and the session's epoch belong to the repository.
      const { evidenceRoot, executionRoot } = await resolveTerminalRoots(io.cwd);
      roots = { evidenceRoot, executionRoot };
      waitsFor = "epoch";
      // First, so that a start which fails or runs out of time later has still replaced the epoch.
      await startTerminalEpoch({
        root: evidenceRoot,
        provider,
        session: input,
        epochId,
        now,
      }).catch(
        // Given up on, it already has its line.
        (error: unknown) => (abandoned.aborted ? null : failed("epoch")(error)),
      );
      waitsFor = "agent";
      const earlier = await earlierContextFailure(provider, input, environment);
      if (earlier !== null) failures.push(earlier);
      // ADR-0693: the session's agent and conversation from its launch record, never the hook
      // process's environment; records that do not read deliver no agent's memory, and say so.
      agent = await memorySessionAgent({
        root: evidenceRoot,
        provider,
        providerSessionId: input.providerSessionId,
        occasion: "delivery",
        occurredAt: now.toISOString(),
        environment,
      });
    },
  ).catch((error: unknown) => {
    if (waitsFor === "repository") {
      const failure = repositoryStartFailure(error);
      if (failure !== null) failures.push(failure);
      return;
    }
    if (waitsFor === "epoch") failed("epoch")(error);
    failed("agent")(error);
  });
  const resolved = roots as { evidenceRoot: string; executionRoot: string } | null;
  const found = agent as SessionAgent | null;
  const base =
    resolved === null
      ? null
      : await prepareTerminalSessionStart({
          root: resolved.evidenceRoot,
          executionRoot: resolved.executionRoot,
          provider,
          session: input,
          agentId: found?.agentId ?? null,
          conversationId: found?.conversationId ?? null,
          knowledgeCharacterLimit: startKnowledgeRoom(answerLimit(provider), [
            TEXT_NOT_KEPT,
            textKeptAt({
              evidenceRoot: resolved.evidenceRoot,
              provider,
              providerSessionId: input.providerSessionId,
            }),
          ]),
          epochId,
          deadline: startedAt + TERMINAL_HOOK_BUDGET_MS,
          now,
        });
  // A hosted session with an agent also learns its conversation (Lervo ADE rooms). A served
  // session start's environment is the context server's, so only the launch record says so.
  const room =
    agent === null
      ? null
      : await withinTerminalDeadline(startedAt + TERMINAL_HOOK_BUDGET_MS, "room_block", async () =>
          roomSections(
            input.providerSessionId,
            await launchCarried(io.cwd, provider, input, environment),
          ),
        ).catch(failed("room"));
  // ADR-0726 decision 0: the agent's own working state comes first, after compaction too.
  const resumed =
    resolved === null
      ? null
      : await withinTerminalDeadline(startedAt + TERMINAL_HOOK_BUDGET_MS, "resume", () =>
          readResumeSections({
            sessionId: input.providerSessionId,
            source: input.source,
            agent,
            root: resolved.evidenceRoot,
            worktree: resolved.executionRoot,
          }),
        ).catch(failed("resume"));
  const context = await startAnswer(
    provider,
    input,
    resolved?.evidenceRoot ?? null,
    startSections(resumed, base, room, failures),
  );
  io.stdout(
    context.length === 0
      ? HOOK_NO_ANSWER
      : `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } })}\n`,
  );
  // Schema 12: a resumed session whose last turn no Stop closed settles that turn now.
  await settleOnSessionStart(io.cwd, provider, input).catch(() => false);
}

/** The start's sections in reading order: the agent's own state, the base block, then its room. */
function startSections(
  resumed: readonly StartSection[] | null,
  base: TerminalSessionStart | null,
  room: readonly StartSection[] | null,
  failures: readonly TerminalStartFailure[],
): StartSection[] {
  // The restored plan says how current it is, so the headline's own caveat goes (ADR-0726).
  const showsPlan = resumed?.some((section) => section.kind === "plan") === true;
  const repository = (base?.repository ?? []).filter(
    (line) => !(showsPlan && line === WORKSTREAM_NOT_INSPECTED),
  );
  const section = (
    kind: StartSection["kind"],
    name: string,
    text: string | null,
  ): StartSection[] => (text === null ? [] : [{ kind, name, text }]);
  return [
    ...(resumed ?? []),
    ...section(
      "failures",
      START_FAILURES_NAME,
      startFailureLines([...failures, ...(base?.failures ?? [])]),
    ),
    ...section("epoch", "the base context", base?.epoch ?? null),
    ...section(
      "repository",
      "the repository's publication policy and workstream headline",
      repository.length === 0 ? null : repository.join("\n\n"),
    ),
    ...section("knowledge", "knowledge", base?.knowledge ?? null),
    ...(room ?? []),
  ];
}

/** Where the text a start left out is, as its notice says it. */
const TEXT_NOT_KEPT = "Lervo could not keep their text (session_start_omitted_unwritten).";
const textKeptAt = (session: OmittedStartSession) =>
  `Read them in ${omittedStartPath(session)} when you need them.`;

/**
 * The answer within the provider's limit (ADR-0919). What it leaves out is kept in the session's
 * own file, which the answer names; when that write fails, the answer says so instead.
 */
async function startAnswer(
  provider: TerminalIntegrationProvider,
  input: { providerSessionId: string },
  evidenceRoot: string | null,
  sections: readonly StartSection[],
): Promise<string> {
  const limit = answerLimit(provider);
  if (evidenceRoot === null) return fitStartSections(sections, limit, TEXT_NOT_KEPT).text;
  const session = { evidenceRoot, provider, providerSessionId: input.providerSessionId };
  const fitted = fitStartSections(sections, limit, textKeptAt(session));
  const kept = await keepOmittedStart(session, fitted.omitted, new Date()).then(
    () => true,
    () => false,
  );
  return kept || fitted.omitted.length === 0
    ? fitted.text
    : fitStartSections(sections, limit, TEXT_NOT_KEPT).text;
}

/**
 * ADR-0728, ADR-0919: the digests of the instructions and the room guide the session's system
 * prompt carries, when the hook's environment names the launch that put them there; otherwise
 * none, and the room text keeps both.
 */
async function launchCarried(
  cwd: string,
  provider: TerminalIntegrationProvider,
  input: { providerSessionId: string },
  environment: NodeJS.ProcessEnv,
): Promise<LaunchCarried> {
  const { evidenceRoot } = await resolveTerminalRoots(cwd);
  const evidence = await readSessionPromptEvidence({
    evidenceRoot,
    provider,
    providerSessionId: input.providerSessionId,
    environment,
  }).catch(() => null);
  if (evidence === null) return {};
  return {
    launchInstructionsDigest: evidence.instructionsDigest,
    ...(evidence.guideDigest === undefined ? {} : { launchGuideDigest: evidence.guideDigest }),
  };
}

/**
 * Keeps the launch's evidence with its session across a clear (ADR-1099): the base handler of any
 * other start notes the provider process, and each handler of a clear's start takes the evidence
 * along for that process. The rules still come when it fails, as ADR-0719 says, and the base handler
 * says so.
 */
async function followLaunch(
  rulePart: number | null,
  io: Pick<CliIo, "cwd" | "stderr">,
  provider: TerminalIntegrationProvider,
  input: Pick<ParsedSessionStartInput, "providerSessionId" | "source">,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const cleared = input.source === "clear";
  const running = knowledgeReading(provider)?.sessionProcess?.(environment) ?? null;
  if (running === null || (!cleared && rulePart !== null)) return;
  try {
    const { evidenceRoot } = await resolveTerminalRoots(io.cwd);
    const { providerSessionId } = input;
    const start = { evidenceRoot, provider, providerSessionId, environment, process: running };
    await (cleared ? carryLaunchAcrossClear(start) : noteLaunchProcess(start));
  } catch (error) {
    if (rulePart !== null) return;
    const cause = (error as NodeJS.ErrnoException).code ?? "unknown";
    io.stderr(`${LAUNCH_NOT_KEPT.code} (${cause}): ${LAUNCH_NOT_KEPT.text}\n`);
  }
}

/**
 * A session start's base block, or, for a part handler, its part of the rules (ADR-0719). Inside a
 * subagent no part handler answers: its evidence would count the rules as given to the session,
 * and the subagent's own calls bring them (ADR-0941).
 */
export async function answerAnySessionStart(
  rulePart: number | null,
  io: CliIo,
  provider: TerminalIntegrationProvider,
  input: ParsedSessionStartInput,
  startedAt: number,
): Promise<number> {
  if (!startsSubagent(input)) await followLaunch(rulePart, io, provider, input);
  if (startsSubagent(input)) {
    if (rulePart === null) await answerSubagentStart(io, provider, input, startedAt);
    else io.stdout(HOOK_NO_ANSWER);
  } else if (rulePart !== null) await answerRulePart(io, provider, input, rulePart);
  else {
    if (input.source === "resume") await forgetBatchHook(provider, input.providerSessionId);
    await answerSessionStart(io, provider, input, startedAt);
  }
  return 0;
}
