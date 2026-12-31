// ADR-0645: the context server keeps each checkout's base answer current, and the launcher prints
// it for a prompt the server could not take. The launcher leaves a marker for each such prompt,
// which the server records as `terminal.context.base_delivered` on its next served prompt there.
import { lstat, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { isConversationWorkspace, readNewestCheckoutWorkspace } from "@lervo/agent-workforce";
import { replaceFile } from "@lervo/filesystem-durability";
import { openProjectStorage } from "@lervo/project-storage";
import {
  isTerminalIntegrationProvider,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { capContextBytes, MAXIMUM_COMPACT_CONTEXT_BYTES } from "./terminal-context-budget.js";
import { fallbackOwnerRulesLine, prepareTerminalBaseParts } from "./terminal-degraded-context.js";
import { readEveryReplyEnding, type LoadedEveryReplyEnding } from "./terminal-every-reply-rules.js";
import { fallbackPromptAnswer, promptAnswer } from "./terminal-prompt-answer.js";
import {
  baseDeliveryMarkerNames,
  recordBaseDeliveries,
  TERMINAL_BASE_FILE_RETENTION_MS,
  type BaseDeliveryStorage,
} from "./terminal-cached-base-delivery.js";
import {
  TERMINAL_CACHED_BASE_DIRECTORY,
  terminalCachedBaseNameDigest,
} from "./terminal-cached-base-turn.js";
import { TERMINAL_CONTEXT_ENVIRONMENT } from "./terminal-context-request.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { checkoutPathDigests } from "./checkout-path-digests.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/** The launcher prints a cached base younger than this; the server refreshes it well before. */
const REFRESH_AFTER_MS = 5 * 60_000;
/** How long the server spends preparing a base, so a slow store never holds it busy for long. */
const PREPARATION_MS = 1_000;
/** How long the process waits for reads the preparation deadline abandoned. */
const ABANDONED_READS_MS = 5_000;

/**
 * The file name stem the launcher derives from its real working directory, its arguments, and the
 * variables the server compares, which choose the stores a hook reads; the request carries all
 * three. A session whose stores differ from the server's never matches a base the server wrote.
 */
export function terminalCachedBaseKey(
  cwd: string,
  args: readonly string[],
  environment: Readonly<Record<(typeof TERMINAL_CONTEXT_ENVIRONMENT)[number], string | null>>,
): string {
  // JSON keeps an unset variable (null) apart from an empty one, as the server's comparison does.
  const values = JSON.stringify(
    TERMINAL_CONTEXT_ENVIRONMENT.map((name) => environment[name] ?? null),
  );
  return terminalCachedBaseNameDigest([cwd, ...args, values].join("\0"));
}

/** The provider whose hook a request's arguments name, or null when they name none Lervo reads. */
function hookProvider(args: readonly string[]): TerminalIntegrationProvider | null {
  const { provider } = parseArgs({
    args: [...args],
    strict: false,
    options: { provider: { type: "string" } },
  }).values;
  return typeof provider === "string" && isTerminalIntegrationProvider(provider) ? provider : null;
}

/**
 * The prompt answer the launcher prints, saying it is the cached base and when it was made. The
 * rules for every reply end it whole, after the bound of the other lines, as they end every prompt
 * (ADR-0728), and the other lines give way to them within what `provider` shows whole (ADR-1101). A
 * rule changed since `preparedAt` still reads as it did then; the next action's own delivery brings
 * the change.
 */
export function formatTerminalCachedBase(
  provider: TerminalIntegrationProvider,
  lines: readonly string[],
  preparedAt: Date,
  everyReply: LoadedEveryReplyEnding | null,
): string {
  const [pointer, ...rest] = lines;
  const notice = `Lervo cached base context, prepared ${preparedAt.toISOString()}: the context server could not take this prompt, so no documents, repository state, or knowledge health were inspected and this turn records no context.`;
  const base = capContextBytes(
    [pointer, notice, fallbackOwnerRulesLine(everyReply), ...rest]
      .filter((line) => line !== undefined)
      .join("\n\n"),
    MAXIMUM_COMPACT_CONTEXT_BYTES,
  );
  return promptAnswer(fallbackPromptAnswer(provider, base, everyReply));
}

/** Replaces `path` with `content`, synced with its directory. */
const writeAtomically = (path: string, content: string) => replaceFile(path, content);

async function ageMilliseconds(path: string, now: number): Promise<number | null> {
  try {
    return now - (await lstat(path)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Files a day old are dropped whatever checkout they name: session turn files matter only to the
 * next Stop, and a removed checkout's base and markers would otherwise stay forever.
 */
async function sweepOldFiles(directory: string, now: number): Promise<void> {
  for (const name of await readdir(directory)) {
    // A writer that exited mid-write leaves its `.tmp` beside the file it was replacing.
    if (
      !/^\.?[a-f0-9]{16}\.(?:turn|json|retry|lock|\d{13}\.\d{1,10}\.unserved|.+\.tmp)$/u.test(name)
    )
      continue;
    const age = await ageMilliseconds(resolve(directory, name), now);
    if (age !== null && age > TERMINAL_BASE_FILE_RETENTION_MS)
      await rm(resolve(directory, name), { force: true });
  }
}

/** What keeping the cached base reads beyond its own directory; tests replace each. */
export interface TerminalCachedBasePorts {
  roots: (cwd: string) => Promise<{ evidenceRoot: string; executionRoot: string }>;
  /**
   * Whether a worker workspace claims the checkout: its newest record that is not removed. A
   * conversation's generation keeps the cached base like any linked worktree.
   */
  claimed: (executionRoot: string) => Promise<boolean>;
  /**
   * Prepares the base by `deadline`, a `performance.now()` time. `complete` says every read
   * finished in time; `abandoned` says a read reached the deadline and may still be running, and
   * `reads` resolves once every read ended.
   */
  prepare: (
    evidenceRoot: string,
    executionRoot: string,
    deadline: number,
  ) => Promise<{
    lines: string[];
    abandoned: boolean;
    complete: boolean;
    reads: Promise<void>;
  }>;
  /**
   * What ends every prompt there, or null when no rule is placed so. Rejects when the rules could
   * not be read: a base says that it carries none only where that is known.
   */
  everyReply: (
    evidenceRoot: string,
    executionRoot: string,
  ) => Promise<LoadedEveryReplyEnding | null>;
  openStorage: (evidenceRoot: string) => Promise<BaseDeliveryStorage>;
}

const defaultPorts: TerminalCachedBasePorts = {
  roots: resolveTerminalRoots,
  claimed: async (executionRoot) => {
    const newest = await readNewestCheckoutWorkspace(
      executionRoot,
      await checkoutPathDigests(executionRoot),
    );
    return newest !== null && !isConversationWorkspace(newest);
  },
  prepare: (evidenceRoot, executionRoot, deadline) =>
    prepareTerminalBaseParts(evidenceRoot, deadline, executionRoot),
  // ADR-0687: the rules a session selects come from its own delivery. The rules for every reply
  // are the same for each session of the checkout, so the shared base can carry them.
  everyReply: (evidenceRoot, executionRoot) =>
    readEveryReplyEnding({
      evidenceRoot,
      executionRoot,
      hook: "prompt",
      form: "full",
      now: new Date(),
    }),
  openStorage: openProjectStorage,
};

/** A hold this old belongs to a process that exited while it kept the checkout. */
const HOLD_STALE_MS = 60_000;

/**
 * ADR-0677: the server and its lanes serve prompts at once, and two of them keeping one checkout
 * together would give its markers two identities and record each delivery twice. One keeps a
 * checkout at a time; another finds `<key>.lock` and leaves the checkout to a later prompt, as a
 * busy store would.
 * Returns the release, or null when another process holds the checkout.
 */
async function holdCheckout(
  directory: string,
  key: string,
  now: number,
): Promise<(() => Promise<void>) | null> {
  const path = resolve(directory, `${key}.lock`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(path, "", { flag: "wx", mode: 0o600 });
      return () => rm(path, { force: true }).catch(() => undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 0) return null;
      // Keeping a checkout prepares for at most a second, and a watchdog ends the process within
      // the hook budget, so a hold a minute old outlived the process that took it.
      const age = await ageMilliseconds(path, now);
      if (age !== null && age < HOLD_STALE_MS) return null;
      await rm(path, { force: true }).catch(() => undefined);
    }
  }
  return null;
}

/** Day-old files are swept at most hourly, not at every served prompt. */
const SWEEP_INTERVAL_MS = 60 * 60_000;
const lastSweeps = new Map<string, number>();

/**
 * After a served prompt drained: records the checkout's pending deliveries, then refreshes its
 * cached base when it is missing or older than five minutes. A checkout a workspace claims gets
 * none, because workspace attachment can block its prompts and a cached answer would skip that.
 * With a fresh base and no markers it stats the base and lists the directory, and does nothing
 * more.
 *
 * `settled` is false when a read that reached the preparation deadline still ran five seconds
 * later: the server must not serve the next hook beside it, so it exits as after an overrun.
 */
export async function keepTerminalCachedBase(input: {
  store: string;
  cwd: string;
  args: readonly string[];
  environment: Parameters<typeof terminalCachedBaseKey>[2];
  now?: () => number;
  ports?: Partial<TerminalCachedBasePorts>;
  /** How long to wait for reads the preparation deadline abandoned; five seconds by default. */
  abandonedReadsMs?: number;
}): Promise<{ recorded: number; refreshed: boolean; settled: boolean }> {
  const now = input.now ?? Date.now;
  // A hook of a provider Lervo does not read answers no prompt, so nothing would print its base.
  const provider = hookProvider(input.args);
  if (provider === null) return { recorded: 0, refreshed: false, settled: true };
  const ports = { ...defaultPorts, ...input.ports };
  const directory = resolve(input.store, TERMINAL_CACHED_BASE_DIRECTORY);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (now() - (lastSweeps.get(directory) ?? Number.NEGATIVE_INFINITY) > SWEEP_INTERVAL_MS) {
    lastSweeps.set(directory, now());
    await sweepOldFiles(directory, now()).catch(() => undefined);
  }
  const key = terminalCachedBaseKey(input.cwd, input.args, input.environment);
  const file = resolve(directory, `${key}.json`);
  const age = await ageMilliseconds(file, now());
  // Modification times carry fractions of a millisecond, so a file just written can look a
  // moment younger than the clock; a second's allowance still refreshes one dated in the future.
  const fresh = age !== null && age > -1_000 && age < REFRESH_AFTER_MS;
  if (fresh && (await baseDeliveryMarkerNames(directory, key)).length === 0)
    return { recorded: 0, refreshed: false, settled: true };
  const release = await holdCheckout(directory, key, now());
  if (release === null) return { recorded: 0, refreshed: false, settled: true };
  try {
    // Listed again under the hold: another process may have recorded some since.
    const names = await baseDeliveryMarkerNames(directory, key);
    const held = { ...input, provider, directory, key, file, fresh, names, ports, now };
    return await keepHeldCheckout(held);
  } finally {
    await release();
  }
}

/** Whether `work` ends within `milliseconds`. */
function endsWithin(work: Promise<void>, milliseconds: number): Promise<boolean> {
  return withinTerminalDeadline(performance.now() + milliseconds, "cached_base", () => work).then(
    () => true,
    () => false,
  );
}

/**
 * The base's lines and the rules that end it, read side by side by one deadline. Rules that could
 * not be read leave the base incomplete like any other read, and their read is waited for with the
 * others (ADR-1046).
 */
async function prepareBase(
  ports: TerminalCachedBasePorts,
  evidenceRoot: string,
  executionRoot: string,
): Promise<
  Awaited<ReturnType<TerminalCachedBasePorts["prepare"]>> & {
    everyReply: LoadedEveryReplyEnding | null;
  }
> {
  const deadline = performance.now() + PREPARATION_MS;
  let reading: Promise<unknown> = Promise.resolve();
  const [base, rules] = await Promise.all([
    ports.prepare(evidenceRoot, executionRoot, deadline),
    withinTerminalDeadline(deadline, "every_reply_rules", () => {
      const read = ports.everyReply(evidenceRoot, executionRoot);
      reading = read;
      return read;
    }).then(
      (everyReply) => ({ everyReply, read: true }),
      () => ({ everyReply: null, read: false }),
    ),
  ]);
  return {
    lines: base.lines,
    // A read that failed has ended, so waiting for it as for an abandoned one costs nothing.
    abandoned: base.abandoned || !rules.read,
    complete: base.complete && rules.read,
    reads: Promise.allSettled([base.reads, reading]).then(() => undefined),
    everyReply: rules.everyReply,
  };
}

/** The rest of keeping a checkout's base, while this process holds the checkout. */
async function keepHeldCheckout(input: {
  provider: TerminalIntegrationProvider;
  cwd: string;
  directory: string;
  key: string;
  file: string;
  fresh: boolean;
  names: readonly string[];
  ports: TerminalCachedBasePorts;
  now: () => number;
  abandonedReadsMs?: number;
}): Promise<{ recorded: number; refreshed: boolean; settled: boolean }> {
  const { directory, key, file, fresh, names, ports, now } = input;
  const { evidenceRoot, executionRoot } = await ports.roots(input.cwd);
  // Each step stands alone: a busy store must not keep the base from being refreshed.
  const recorded = await recordBaseDeliveries(
    directory,
    names,
    () => ports.openStorage(evidenceRoot),
    now(),
  ).catch(() => 0);
  if (fresh) return { recorded, refreshed: false, settled: true };
  if (await ports.claimed(executionRoot)) {
    await rm(file, { force: true });
    return { recorded, refreshed: false, settled: true };
  }
  // A checkout whose base could not be prepared waits five minutes before the next attempt, so a
  // slow or failing store does not restart or hold the server at every prompt.
  const retry = resolve(directory, `${key}.retry`);
  const waited = await ageMilliseconds(retry, now());
  if (waited !== null && waited > -1_000 && waited < REFRESH_AFTER_MS)
    return { recorded, refreshed: false, settled: true };
  const { lines, abandoned, complete, reads, everyReply } = await prepareBase(
    ports,
    evidenceRoot,
    executionRoot,
  );
  // Reads the deadline abandoned only read: waiting for them keeps this process busy a moment
  // longer, where exiting would replace the server and its lanes with cold processes.
  const settled =
    !abandoned || (await endsWithin(reads, input.abandonedReadsMs ?? ABANDONED_READS_MS));
  // A base missing a read would stand for half an hour without it, in place of one that may have
  // it; a prompt after the wait retries.
  if (!complete) {
    await writeAtomically(retry, "").catch(() => undefined);
    return { recorded, refreshed: false, settled };
  }
  // A base that cannot be written leaves the old one to expire and waits as after a failure.
  const written = await writeAtomically(
    file,
    formatTerminalCachedBase(input.provider, lines, new Date(now()), everyReply),
  ).then(
    () => true,
    () => false,
  );
  if (!written) {
    await writeAtomically(retry, "").catch(() => undefined);
    return { recorded, refreshed: false, settled };
  }
  await rm(retry, { force: true }).catch(() => undefined);
  return { recorded, refreshed: true, settled };
}
