// The `PostToolUse` observation handler (ADR-0696 part 2, "Where Lervo learns of them"): a Lervo
// session's own `gh pr merge|close|review|comment` and `git push` of a release tag, recorded in the
// host's forge observation file as that session's agent's. The agent comes only from the
// session's launch record. The hook never changes the call's outcome: it answers nothing, and a
// step that fails leaves the call unrecorded rather than recorded wrong.
import { execFile } from "node:child_process";

import { claudeShellCommands } from "@lervo/adapter-claude/shell-commands";
import type { ShellCommandReading } from "@lervo/adapter-contract";
import {
  hookObservations,
  observedForgeEvents,
  type ForgeObservation,
  type ObservedForgeEvent,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  closeForgeHookRecords,
  forgeObservationsPath,
  recordForgeObservations,
} from "./forge-observations-file.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";
import type { ParsedPostToolUseInput, ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import type { CliIo } from "./types.js";

/** Each provider's shell command reading; a provider without one records nothing. */
const readers: ReadonlyMap<string, ShellCommandReading> = new Map([
  ["claude", claudeShellCommands],
]);

/** Commands that cannot make a forge event skip every lookup. */
const MAY_ACT_ON_FORGE = /\bgh\b[\s\S]*\b(?:pr|api)\b|\bgit\b[\s\S]*\bpush\b/u;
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
  now(): Date;
}

/**
 * Records the forge events one tool call's shell command makes, and returns what it added. At the
 * call's start (`PreToolUse`) the records open with its start time; at its end (`PostToolUse`)
 * they close, so a comment the forge made anywhere in between is matched, however long the command
 * ran. A call whose start left no record, as with an older hook, is recorded at its end only.
 * Nothing is recorded for a call that runs no shell command, or a command this cannot read exactly.
 */
export async function observeForgeCommand(
  input: ParsedPreToolUseInput | ParsedPostToolUseInput,
  provider: TerminalIntegrationProvider,
  fallbackDirectory: string,
  ports: ForgeObservationHookPorts,
): Promise<ForgeObservation[]> {
  const command = readers.get(provider)?.shellCommand(input.toolName, input.toolInput) ?? null;
  if (command === null || !MAY_ACT_ON_FORGE.test(command)) return [];
  const occurredAt = ports.now().toISOString();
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
  // would count its comment as anyone's, so nothing is recorded.
  if (agent.status === "unreadable") return [];
  const events = observedForgeEvents(command, {
    repository,
    agentId: agent.status === "agent" ? agent.agent.agentId : null,
    occurredAt,
  });
  if (events.length === 0) return [];
  const resolved = await Promise.all(events.map((event) => resolvedEvent(event, directory, ports)));
  const observations = hookObservations(
    resolved,
    input.event === "PreToolUse" ? input.toolUseId : null,
  );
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
