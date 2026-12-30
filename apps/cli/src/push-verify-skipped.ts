// ADR-0704, rollout step 2: an agent's `git push` that tells Git to run no hook, in a checkout that
// runs its repository's own pre-push check (`lervo.repositoryHooks`). Git then runs neither that
// check nor Lervo's Git hook, so nothing on the host would see the push. The provider's pre-tool
// hook refuses it before it runs and keeps a private record of the attempt in the repository's
// Lervo state, which the attention report shows for a day as `git_push_verify_skipped`. Elsewhere
// a push without hooks runs as before, like `git commit --no-verify` (ADR-0687).
import { resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { REPOSITORY_GIT_HOOKS_CONFIG } from "./knowledge-git-hooks.js";
import { lookUpSessionAgent } from "./session-agent.js";
import { NOTHING_TO_TELL, type HookDelivery, type UnfinishedCause } from "./hook-delivery.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { TERMINAL_HOOK_LIMITS, type TerminalHookLimits } from "./terminal-hook-limits.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

const execute = promisify(execFile);
/** What `git config --get` exits with for a key nobody set. */
const GIT_CONFIG_UNSET = 1;

/** One private record per repository, beside the other knowledge hook records. */
export const GIT_PUSH_VERIFY_SKIPPED = ".lervo/state/knowledge/git-push-verify-skipped.json";
/** How long an attempt stays in the record and in the attention report. */
export const GIT_PUSH_VERIFY_SKIPPED_RETENTION_MS = 24 * 60 * 60 * 1000;
/** The newest attempts the record keeps. */
export const MAXIMUM_ATTEMPTS = 32;
const MAXIMUM_BYTES = 16 * 1024;

/**
 * One refused push. It holds no command text, remote, ref, or path, and the provider session
 * only as the sha256 the knowledge gate records.
 */
export interface GitPushVerifySkippedAttempt {
  readonly at: string;
  readonly provider: TerminalIntegrationProvider;
  readonly sessionDigest: string;
  /** The session's agent from its launch record, or null when none names it or none reads. */
  readonly agentId: string | null;
}

/** Whether any call of a tool call is a `git push` that skips Git's hooks. */
export function skipsPushHooks(calls: readonly TerminalKnowledgeCall[]): boolean {
  return calls.some(
    (call) => call.kind === "action" && call.action === "push" && call.hooksSkipped === true,
  );
}

/**
 * Whether the checkout at `directory` runs its repository's own hooks, read as Lervo's Git hook
 * reads it. Git is spawned only for a push that skips the hooks, never on another tool call. A
 * value Git cannot read lets the push run, as it does for the Git hook, and says that it was not read.
 */
export async function repositoryHooksOptedIn(
  directory: string,
  limits: TerminalHookLimits = TERMINAL_HOOK_LIMITS,
): Promise<HookDelivery<true>> {
  try {
    const { stdout } = await execute(
      "git",
      ["config", "--bool", "--get", REPOSITORY_GIT_HOOKS_CONFIG],
      {
        cwd: directory,
        timeout: limits.repositoryHooks,
      },
    );
    return stdout.trim() === "true" ? { status: "told", told: true } : NOTHING_TO_TELL;
  } catch (error) {
    const { code, killed } = error as { code?: string | number | null; killed?: boolean };
    if (code === GIT_CONFIG_UNSET) return NOTHING_TO_TELL;
    const cause: UnfinishedCause = killed === true ? "deadline" : "failed";
    const kind = killed === true ? null : `git:${code ?? "unknown"}`;
    return { status: "unfinished", unfinished: { delivery: "repository_hooks", cause, kind } };
  }
}

function attempt(value: unknown): GitPushVerifySkippedAttempt | null {
  const entry = value as Record<string, unknown> | null;
  if (
    typeof entry?.at !== "string" ||
    Number.isNaN(Date.parse(entry.at)) ||
    (entry.provider !== "claude" && entry.provider !== "codex") ||
    typeof entry.sessionDigest !== "string" ||
    (entry.agentId !== null && typeof entry.agentId !== "string")
  )
    return null;
  return {
    at: entry.at,
    provider: entry.provider,
    sessionDigest: entry.sessionDigest,
    agentId: entry.agentId,
  };
}

const current = (entry: GitPushVerifySkippedAttempt, now: Date) =>
  now.getTime() - Date.parse(entry.at) <= GIT_PUSH_VERIFY_SKIPPED_RETENTION_MS;

/**
 * The attempts of the last day in the repository at `root`, oldest first. A record that does not
 * read gives none; its attempts were refused all the same.
 */
export async function readGitPushVerifySkipped(
  root: string,
  now: Date,
): Promise<GitPushVerifySkippedAttempt[]> {
  const file = await readPrivateJsonFile(resolve(root, GIT_PUSH_VERIFY_SKIPPED), MAXIMUM_BYTES);
  if (file.status !== "read") return [];
  const attempts = (file.value as { attempts?: unknown } | null)?.attempts;
  if (!Array.isArray(attempts)) return [];
  return attempts
    .map(attempt)
    .filter((entry): entry is GitPushVerifySkippedAttempt => entry !== null)
    .filter((entry) => current(entry, now));
}

/** Adds one attempt, keeping the newest of the last day. */
export async function recordGitPushVerifySkipped(
  root: string,
  entry: GitPushVerifySkippedAttempt,
): Promise<void> {
  const earlier = await readGitPushVerifySkipped(root, new Date(entry.at));
  await writePrivateJsonFile(resolve(root, GIT_PUSH_VERIFY_SKIPPED), {
    schemaVersion: 1,
    attempts: [...earlier, entry].slice(-MAXIMUM_ATTEMPTS),
  });
}

/**
 * Refuses a tool call that pushes without Git's hooks, recording the attempt. The refusal never
 * waits on the record: a record that cannot be written in time is named in the reason, so the
 * miss stays visible (owner rule `rule_71ba2fb394f82b0827829cd2`).
 */
export async function refuseGitPushVerifySkipped(input: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  environment: NodeJS.ProcessEnv;
  now: Date;
  limits?: TerminalHookLimits;
}): Promise<string> {
  const recorded = await withinTerminalDeadline(
    performance.now() + (input.limits ?? TERMINAL_HOOK_LIMITS).refusalRecord,
    "push_refusal_record",
    async () => {
      const { evidenceRoot } = await resolveTerminalRoots(input.workingDirectory);
      // Read without counting a miss: a refusal delivers no memory, so it loses none.
      const lookup = await lookUpSessionAgent(
        input.provider,
        input.providerSessionId,
        input.environment,
      ).catch(() => ({ status: "unreadable" }) as const);
      await recordGitPushVerifySkipped(evidenceRoot, {
        at: input.now.toISOString(),
        provider: input.provider,
        sessionDigest: sha256(input.providerSessionId),
        agentId: lookup.status === "agent" ? lookup.agent.agentId : null,
      });
      return true;
    },
  ).catch(() => false);
  return [
    "Lervo refused this push: `--no-verify`, or `-c core.hooksPath`, makes Git skip the " +
      "repository's pre-push check, and agents never skip it (ADR-0704).",
    "Push again without it. If the check fails, fix what it reports and push again.",
    recorded
      ? "Lervo recorded this attempt as `git_push_verify_skipped`."
      : "Lervo could not record this attempt as `git_push_verify_skipped`.",
  ].join(" ");
}
