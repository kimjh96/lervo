import {
  assertHostedLaunchIntent,
  type HostedStreamDecoding,
  type HostedLaunch,
  type HostedLaunchIntent,
  type HostedSessionAdapter,
  type HostedSessionCapabilities,
  type HostedSessionRecords,
  type HostedSettingsReading,
  type HostedTerminalHooks,
  type HostedTranscriptReading,
  type HostedTranscriptResuming,
  type HostedClaimAnswering,
} from "@lervo/adapter-contract";

import { claudeHostedModels } from "./hosted-models.js";
import { claudeSignInState } from "./hosted-sign-in.js";
import type { ClaudeSystemPromptSupport } from "./hosted-system-prompt-probe.js";
import { ClaudeHostedStreamDecoder } from "./hosted-stream.js";
import { claudeContextCarriable } from "./hosted-session-continuation.js";
import { CLAUDE_CLAIM_TOOLS, claudeClaimAnswer, claudeWriteIntent } from "./hosted-claims.js";
import {
  claudeKeepsSessionRecord,
  claudeTranscriptBytes,
  removeClaudeTranscript,
} from "./hosted-session-record.js";
import { readClaudeTranscript, resumeClaudeTranscript } from "./hosted-transcript-read.js";

/**
 * Variables an enclosing Claude Code session sets for its children. A hosted session that
 * inherited them would take itself for that session's child: it stops saving its transcript and
 * reaches for the parent's messaging channel. User settings such as `CLAUDE_CODE_USE_BEDROCK` are
 * not markers and pass through.
 */
export const CLAUDE_SESSION_MARKERS = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
] as const;

/**
 * Claude Code's hosted sessions, through its documented CLI options. The native conversation runs
 * print mode with structured streams on both sides and partial messages for streaming text; the
 * first instruction arrives through the stream. Print mode cannot ask the user for tool
 * permissions, so it uses Claude Code's `auto` permission mode, as repository work does. The CLI
 * conversation keeps the user's own permission settings.
 *
 * Lervo's hook handlers ride in a session-scoped `--settings` file, which Claude Code merges
 * with the user's settings without changing them. The session block rides in a file appended to
 * the system prompt, declared only for a Claude Code that takes `--system-prompt-snapshot` (ADR-0728);
 * these are the capabilities before that probe. The Lervo MCP server arrives with S2, so its
 * capability stays false until the launch passes it.
 */
export const claudeHostedCapabilities: HostedSessionCapabilities = {
  nativeConversation: true,
  sessionIdBinding: true,
  hooks: true,
  mcp: false,
  systemPromptFile: false,
  resume: true,
  continuesContext: true,
  readAccess: true,
  questions: true,
};

/**
 * Seconds each hook may take. Claude Code gives `SessionEnd` 1.5 seconds unless a hook names a
 * timeout, and a Lervo handler that starts the CLI and opens the store needs more.
 */
const HOOK_TIMEOUT_SECONDS = 10;

/**
 * The permission mode of a native hosted session, which has no one to answer a permission prompt.
 * The owner chose on 2026-11-26 to run it as their terminal sessions run, without prompts: Claude
 * Code holds a message from a session in another permission mode, so `auto` kept the owner's
 * bypass sessions from reaching hosted ones (Lervo ADE sessions, "Permission mode"). The CLI
 * conversation keeps the owner's own settings, since the owner answers its prompts.
 */
export const CLAUDE_HOSTED_PERMISSION_MODE = "bypassPermissions";

/**
 * A read-access session (Lervo ADE rooms, "Participants and their sessions"): Claude Code refuses
 * every tool these rules do not allow, so the session reads, searches, and answers but changes
 * nothing in the worktree. Git and Lervo run only their reading commands, and Lervo's
 * `workspace start` and `work`, which change no file here: work that needs changes is given to a
 * teammate (ADR-0657, ADR-0700).
 */
export const CLAUDE_READ_ACCESS_ARGUMENTS = [
  "--permission-mode",
  "dontAsk",
  "--allowedTools",
  [
    "Read",
    "Grep",
    "Glob",
    "WebFetch",
    "WebSearch",
    "TodoWrite",
    "Bash(git log *)",
    "Bash(git diff *)",
    "Bash(git show *)",
    "Bash(git status *)",
    "Bash(lervo knowledge query *)",
    "Bash(lervo workstream current *)",
    "Bash(lervo workspace start *)",
    "Bash(lervo work *)",
  ].join(","),
] as const;

/**
 * The environment of every hosted session. Auto memory is off: Claude Code would otherwise write
 * the owner's rules and corrections into its own memory, which every worktree of the repository
 * shares with the owner's terminal sessions, while Lervo captures them (AGENTS.md; Lervo ADE
 * sessions, "Provider memory"). It stays off until the Lervo memory tools reach hosted sessions
 * (S2d). Only hosted processes get it; the owner's own settings are untouched. The state lines say
 * when a turn is really over (`hosted-turn-rest.ts`).
 */
export const CLAUDE_HOSTED_ENVIRONMENT: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
};

/** Seconds a terminal hook may take, as the project's own terminal hooks allow. */
const TERMINAL_HOOK_TIMEOUT_SECONDS = 30;
/** Seconds a pre-tool claim may hold a tool call: a served answer, then an in-process one. */
const CLAIM_HOOK_TIMEOUT_SECONDS = 60;

export { claudeHostedModels } from "./hosted-models.js";

/**
 * The session-scoped settings: Lervo's handler for the session's start and end, which prints
 * nothing because Claude Code adds a `SessionStart` handler's output to the model's context. With
 * `terminal`, Lervo's terminal hooks join for the events the project's settings lack, and their
 * output is the Lervo context the model should receive; so does each of Lervo's other handlers those
 * settings lack (ADR-1099).
 * No compaction window is written: Claude Code compacts at the one it recommends for the model, or
 * at the user's own (ADR-1055).
 */
export function claudeSessionSettings(command: string, terminal?: HostedTerminalHooks): string {
  const recording = { hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_SECONDS }] };
  const hooks: Record<string, unknown[]> = { SessionStart: [recording], SessionEnd: [recording] };
  const terminalCommand = terminal?.command ?? "";
  for (const event of terminal?.events ?? []) {
    const handler = {
      ...(event.matcher === undefined ? {} : { matcher: event.matcher }),
      hooks: [
        event.name === "PreToolUse"
          ? {
              type: "command",
              command: terminal?.claimCommand ?? terminalCommand,
              timeout: CLAIM_HOOK_TIMEOUT_SECONDS,
            }
          : { type: "command", command: terminalCommand, timeout: TERMINAL_HOOK_TIMEOUT_SECONDS },
      ],
    };
    hooks[event.name] = [...(hooks[event.name] ?? []), handler];
  }
  for (const { event, matcher, command: runs, timeoutSeconds } of terminal?.handlers ?? [])
    hooks[event] = [
      ...(hooks[event] ?? []),
      {
        ...(matcher === undefined ? {} : { matcher }),
        hooks: [{ type: "command", command: runs, timeout: timeoutSeconds }],
      },
    ];
  return `${JSON.stringify({ hooks }, null, 2)}\n`;
}

/** What the settings file `content` sets apart from hooks, by key; none when it is no settings. */
function settingsBesideHooks(content: string): ReadonlyMap<string, string> | null {
  let settings: unknown;
  try {
    settings = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return null;
  const set = Object.entries(settings).filter(([key]) => key !== "hooks");
  return new Map(set.map(([key, value]) => [key, JSON.stringify(value)]));
}

/**
 * Whether Claude Code, started from the settings file `content`, runs on a setting
 * {@link claudeSessionSettings} writes otherwise now, such as the compaction window Lervo wrote
 * until ADR-1055. Claude Code 2.1.358 keeps the window it started with: neither a changed file nor
 * `apply_flag_settings` moves it. A file that is no settings file says nothing about the session.
 */
export function claudeSettingsOutdated(content: string): boolean {
  const started = settingsBesideHooks(content);
  const written = settingsBesideHooks(claudeSessionSettings(""));
  if (started === null || written === null) return false;
  if (started.size !== written.size) return true;
  return [...started].some(([key, value]) => written.get(key) !== value);
}

/**
 * The arguments that append the session block, for a new session and a resume alike: with the
 * snapshot off, a resume sends this launch's text instead of the first launch's (ADR-0728).
 */
export function claudeSystemPromptArguments(path: string): string[] {
  return ["--append-system-prompt-file", path, "--system-prompt-snapshot", "off"];
}

/** Which session Claude Code runs, and what it starts from. */
function claudeSessionArguments({ start, sessionId }: HostedLaunchIntent): string[] {
  if (start.kind === "resume") return ["--resume", sessionId];
  if (start.kind === "new") return ["--session-id", sessionId];
  return ["--resume", start.from, "--fork-session", "--session-id", sessionId];
}

/**
 * Claude Code's hosted sessions through `executable`. With `systemPrompt`, what the probe found of
 * that executable, the adapter declares `systemPromptFile` for a CLI that takes the snapshot
 * option, names the version of one that does not, and says why when the probe could not tell.
 */
export function createClaudeHostedSessionAdapter(
  executable = "claude",
  systemPrompt?: ClaudeSystemPromptSupport,
): HostedSessionAdapter &
  HostedStreamDecoding &
  HostedTranscriptReading &
  HostedTranscriptResuming &
  HostedSessionRecords &
  HostedSettingsReading &
  HostedClaimAnswering {
  const capabilities: HostedSessionCapabilities = {
    ...claudeHostedCapabilities,
    systemPromptFile: systemPrompt?.snapshotOption === true,
  };
  return {
    createStreamDecoder: () => new ClaudeHostedStreamDecoder(),
    readTranscript: (session) => readClaudeTranscript(session),
    resumeTranscript: (session) => resumeClaudeTranscript(session),
    sessionRecordBytes: (session) => claudeTranscriptBytes(session),
    keepsSessionRecord: (session) => claudeKeepsSessionRecord(session),
    contextCarriable: (session) => claudeContextCarriable(session),
    removeSessionRecord: (session) => removeClaudeTranscript(session),
    settingsOutdated: claudeSettingsOutdated,
    provider: "claude",
    displayName: "Claude Code",
    capabilities,
    ...(systemPrompt?.snapshotOption === false
      ? { systemPromptFileUnavailable: { version: systemPrompt.version } }
      : {}),
    ...(systemPrompt?.snapshotOption === null
      ? {
          systemPromptFileUnchecked: {
            version: systemPrompt.version,
            reason: systemPrompt.failure ?? "help_failed",
          },
        }
      : {}),
    models: claudeHostedModels,
    claimTools: CLAUDE_CLAIM_TOOLS,
    writeIntent: claudeWriteIntent,
    claimAnswer: claudeClaimAnswer,
    signInState: (environment) => claudeSignInState(executable, environment),
    prepareLaunch(intent: HostedLaunchIntent): HostedLaunch {
      assertHostedLaunchIntent(intent, capabilities);
      const session = claudeSessionArguments(intent);
      const model = [
        ...(intent.model === undefined ? [] : ["--model", intent.model]),
        ...(intent.effort === undefined ? [] : ["--effort", intent.effort]),
      ];
      const instruction =
        intent.start.kind === "resume" ? null : (intent.start.instruction ?? null);
      const native = intent.mode === "native";
      const settings = intent.hooks === undefined ? [] : ["--settings", intent.hooks.settingsPath];
      const prompt =
        intent.systemPrompt === undefined
          ? []
          : claudeSystemPromptArguments(intent.systemPrompt.path);
      // A read-access session refuses changes in either mode; a native writing session runs
      // without prompts, and the terminal interface asks as the user configured it.
      const access =
        intent.access === "read"
          ? [...CLAUDE_READ_ACCESS_ARGUMENTS]
          : native
            ? ["--permission-mode", CLAUDE_HOSTED_PERMISSION_MODE]
            : [];
      // Asked to, Claude Code sends its questions with choices through the stream, and the
      // decoder answers them, and allows the tools a bypassed session never asks about.
      const questions = intent.questions === true ? ["--permission-prompt-tool", "stdio"] : [];
      return {
        program: executable,
        arguments: native
          ? [
              "--print",
              "--verbose",
              "--input-format",
              "stream-json",
              "--output-format",
              "stream-json",
              "--include-partial-messages",
              "--replay-user-messages",
              ...access,
              ...questions,
              ...session,
              ...model,
              ...settings,
              ...prompt,
            ]
          : [
              ...access,
              ...session,
              ...model,
              ...settings,
              ...prompt,
              ...(instruction === null ? [] : [instruction]),
            ],
        environment: { ...CLAUDE_HOSTED_ENVIRONMENT, ...intent.hooks?.terminal?.environment },
        workingDirectory: intent.workingDirectory,
        mode: intent.mode,
        initialInput: native ? instruction : null,
        environmentRemove: CLAUDE_SESSION_MARKERS,
        settingsFile:
          intent.hooks === undefined
            ? null
            : {
                path: intent.hooks.settingsPath,
                content: claudeSessionSettings(intent.hooks.command, intent.hooks.terminal),
              },
        systemPromptFile:
          intent.systemPrompt === undefined
            ? null
            : { path: intent.systemPrompt.path, content: intent.systemPrompt.text },
      };
    },
  };
}
