// The `PostToolUse` observation handler (ADR-0696 part 2, "Where Lervo learns of them"): a Lervo
// session's own `gh pr merge|close|review|comment` and `git push` of a release tag, recorded in the
// host's forge observation file as that session's agent's. The agent comes only from the
// session's launch record. The hook never changes the call's outcome: it answers nothing, and a
// step that fails leaves the call unrecorded rather than recorded wrong, with a marker that reads
// as an unknown session's window until a record replaces it.
import { execFile } from "node:child_process";

import { claudeShellCommands } from "@lervo/adapter-claude/shell-commands";
import type { ShellCommandReading } from "@lervo/adapter-contract";
import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import {
  FORGE_OBSERVATION_AGE_MS,
  forgeCallWindow,
  hookObservations,
  observedForgeEvents,
  unknownSessionWindow,
  unreadForgeCall,
  type ForgeObservation,
  type ObservedForgeEvent,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  closeForgeHookRecords,
  forgeObservationsPath,
  leaveForgeObservationMarker,
  recordForgeObservations,
  settleForgeObservationMarker,
} from "./forge-observations-file.js";
import {
  HOSTED_LAUNCH_FILE_BYTES,
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
} from "./hosted-launch-records.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";
import type { ParsedPostToolUseInput, ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import type { CliIo } from "./types.js";

/** Each provider's shell command reading; a provider without one records nothing. */
const readers: ReadonlyMap<string, ShellCommandReading> = new Map([
  ["claude", claudeShellCommands],
]);

/**
 * Of `agentIds`, those with a session that runs through a provider whose shell commands Lervo
 * cannot read, so their own forge calls leave no hook record (Codex today): any launch within the
 * observation file's 7 days, and the agent's newest launch. A comment of the shared account on
 * their commitments is never taken as anyone's (ADR-0696, commitment waits).
 */
export async function agentsRecordingNoCalls(
  agentIds: Iterable<string>,
  path = hostedLaunchRecordsPath(),
  now = new Date(),
): Promise<Set<string>> {
  const file = await readPrivateJsonFile(path, HOSTED_LAUNCH_FILE_BYTES);
  const records = file.status === "read" ? (file.value as { records?: unknown }).records : [];
  const launches = (Array.isArray(records) ? records : []).filter(isHostedLaunchRecord);
  const since = now.getTime() - FORGE_OBSERVATION_AGE_MS;
  const unrecorded = new Set<string>();
  for (const agentId of new Set(agentIds)) {
    const own = launches.filter((launch) => launch.agentId === agentId);
    const counted = own.filter(
      (launch) => Date.parse(launch.preparedAt) >= since || launch === own.at(-1),
    );
    if (counted.some((launch) => !readers.has(launch.provider))) unrecorded.add(agentId);
  }
  return unrecorded;
}

/** Commands that cannot make a forge event skip every lookup. */
const MAY_ACT_ON_FORGE = /\bgh\b|\bcurl\b|github|\bgit\b[\s\S]*\bpush\b/iu;
/** Each lookup's limit; the whole handler stays inside the hook's budget. */
const LOOKUP_MS = 4_000;

export interface ForgeObservationHookPorts {
  sessionAgent(
    provider: TerminalIntegrationProvider,
    providerSessionId: string,
  ): Promise<SessionAgentLookup>;
  /** The checkout's forge repository as `owner/name`, or null when it has none. */
  repositoryOf(directory: string): Promise<string | null>;
  /** The number of the pull request of `branch`, or of the checkout's branch when null. */
  pullRequestOfBranch(
    repository: string,
    branch: string | null,
    directory: string,
  ): Promise<number | null>;
  record(observations: readonly ForgeObservation[]): Promise<void>;
  /** Closes the open records of a tool call at its end; false when it has no records. */
  close(toolUseId: string, endedAt: string): Promise<boolean>;
  /**
   * Leaves a marker that the call is being recorded, and returns what clears it. Written without
   * the log's lock, so a handler that fails after it, or is stopped, still leaves it behind.
   */
  mark(occurredAt: string, phase: "start" | "end"): Promise<() => Promise<void>>;
  now(): Date;
}

/**
 * Records the forge events one tool call's shell command makes, and returns what it added. At the
 * call's start (`PreToolUse`) the records open with its start time; at its end (`PostToolUse`)
 * they close, so a comment the forge made anywhere in between is matched, however long the command
 * ran. A call whose start left no record, as with an older hook, is recorded at its end only.
 * A forge call it cannot record exactly, with its pull request and its agent, opens an execution
 * window instead, which keeps the shared account's comments of that time from ending any wait.
 * Before any lookup it leaves a marker, cleared only once the call is recorded: a handler that
 * fails, cannot take the log's lock, or runs out of time leaves the marker, which reads as an
 * unknown session's window (`pli_c0efda37`).
 */
export async function observeForgeCommand(
  input: ParsedPreToolUseInput | ParsedPostToolUseInput,
  provider: TerminalIntegrationProvider,
  fallbackDirectory: string,
  ports: ForgeObservationHookPorts,
): Promise<ForgeObservation[]> {
  const reading = readers.get(provider);
  const command = reading?.shellCommand(input.toolName, input.toolInput) ?? null;
  // A tool that acts on the forge through input Lervo does not read is a window as a whole.
  const forgeTool = reading?.forgeTool(input.toolName) ?? false;
  if (!forgeTool && (command === null || !MAY_ACT_ON_FORGE.test(command))) return [];
  const occurredAt = ports.now().toISOString();
  // A marker that could not be written leaves the call as before: unrecorded if this fails too.
  const clear = await ports
    .mark(occurredAt, input.event === "PreToolUse" ? "start" : "end")
    .catch(() => null);
  const observations = await recordForgeCommand(input, provider, fallbackDirectory, ports, {
    command,
    forgeTool,
    occurredAt,
  });
  await clear?.().catch(() => undefined);
  return observations;
}

/** The records of one forge call, once its marker is left; a step that fails throws. */
async function recordForgeCommand(
  input: ParsedPreToolUseInput | ParsedPostToolUseInput,
  provider: TerminalIntegrationProvider,
  fallbackDirectory: string,
  ports: ForgeObservationHookPorts,
  call: { command: string | null; forgeTool: boolean; occurredAt: string },
): Promise<ForgeObservation[]> {
  const { command, forgeTool, occurredAt } = call;
  if (input.event === "PostToolUse" && input.toolUseId !== null)
    if (await ports.close(input.toolUseId, occurredAt)) return [];
  // A failed call only closes its records; one that left none recorded nothing to close.
  if (input.event === "PostToolUse" && input.failed) return [];
  // A start with no tool call to close it is left to the call's end.
  if (input.event === "PreToolUse" && input.toolUseId === null) return [];
  const directory = input.workingDirectory ?? fallbackDirectory;
  const [repository, agent] = await Promise.all([
    ports.repositoryOf(directory),
    ports.sessionAgent(provider, input.providerSessionId),
  ]);
  // A session whose launch record does not read may be an agent's: a record naming no agent
  // would count its comment as anyone's, so its forge calls open a window of an unknown session.
  const unknown = agent.status === "unreadable";
  const agentId = agent.status === "agent" ? agent.agent.agentId : null;
  const events =
    command === null ? [] : observedForgeEvents(command, { repository, agentId, occurredAt });
  const resolved = unknown
    ? events
    : await Promise.all(events.map((event) => resolvedEvent(event, directory, ports)));
  const toolUseId = input.event === "PreToolUse" ? input.toolUseId : null;
  // A forge call the reader cannot read exactly, or whose pull request the forge did not name,
  // opens an execution window with no pull request.
  const window =
    forgeTool ||
    (command !== null && unreadForgeCall(command, repository)) ||
    resolved.some((event) => event.target.kind === "pull_request_of_branch") ||
    (unknown && events.length > 0);
  const observations = unknown
    ? window
      ? [unknownSessionWindow(occurredAt, toolUseId)]
      : []
    : [
        ...hookObservations(resolved, toolUseId),
        ...(window ? [forgeCallWindow(agentId, occurredAt, toolUseId)] : []),
      ];
  if (observations.length === 0) return [];
  await ports.record(observations);
  return observations;
}

/** The event with a pull request named by branch resolved to its number, when the forge knows. */
async function resolvedEvent(
  event: ObservedForgeEvent,
  directory: string,
  ports: ForgeObservationHookPorts,
): Promise<ObservedForgeEvent> {
  if (event.target.kind !== "pull_request_of_branch") return event;
  const { repository, branch } = event.target;
  const number = await ports.pullRequestOfBranch(repository, branch, directory).catch(() => null);
  return number === null
    ? event
    : { ...event, target: { kind: "pull_request", repository, number } };
}

/** `owner/name` from a GitHub remote URL, over HTTPS or SSH. */
export function githubRepositoryOf(url: string): string | null {
  const match = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/u.exec(url.trim());
  return match === null ? null : `${match[1]}/${match[2]}`;
}

function run(program: string, args: string[], directory: string): Promise<string> {
  return new Promise((resolveRun, reject) => {
    execFile(
      program,
      args,
      {
        cwd: directory,
        timeout: LOOKUP_MS,
        maxBuffer: 64 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
      },
      (error, stdout) => (error === null ? resolveRun(stdout) : reject(error)),
    );
  });
}

export function defaultForgeObservationHookPorts(
  environment: NodeJS.ProcessEnv = process.env,
): ForgeObservationHookPorts {
  return {
    sessionAgent: (provider, providerSessionId) =>
      lookUpSessionAgent(provider, providerSessionId, environment),
    repositoryOf: async (directory) =>
      githubRepositoryOf(
        await run("git", ["remote", "get-url", "origin"], directory).catch(() => ""),
      ),
    pullRequestOfBranch: async (repository, branch, directory) => {
      const answer = await run(
        "gh",
        [
          "pr",
          "view",
          // `gh` takes `--repo` only with a branch; the checkout's own branch is read in place.
          ...(branch === null ? [] : [branch, "--repo", repository]),
          "--json",
          "number",
          "--jq",
          ".number",
        ],
        directory,
      );
      const number = Number(answer.trim());
      return Number.isSafeInteger(number) && number > 0 ? number : null;
    },
    record: (observations) =>
      recordForgeObservations(forgeObservationsPath(environment), observations),
    close: (toolUseId, endedAt) =>
      closeForgeHookRecords(forgeObservationsPath(environment), toolUseId, endedAt),
    mark: async (occurredAt, phase) => {
      const path = forgeObservationsPath(environment);
      const marker = { occurredAt, phase };
      const file = await leaveForgeObservationMarker(path, marker);
      return () => settleForgeObservationMarker(path, file, marker);
    },
    now: () => new Date(),
  };
}

/**
 * The observation handler's answer, before and after a tool call: records the forge events its
 * own shell command makes, and says nothing, so the call's outcome never changes. A failure
 * records nothing.
 */
export async function answerObservationHook(
  input: ParsedPreToolUseInput | ParsedPostToolUseInput,
  provider: TerminalIntegrationProvider,
  io: CliIo,
): Promise<number> {
  await observeForgeCommand(input, provider, io.cwd, defaultForgeObservationHookPorts()).catch(
    () => [],
  );
  if (io.answer === undefined) io.stdout("{}\n");
  else io.answer("{}\n");
  return 0;
}
