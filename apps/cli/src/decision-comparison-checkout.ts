// ADR-0930: where a checkout's new decision records meet the comparison the resident makes. A
// commit asks for it, the first `Stop` shows each difference once, and a push or a merge shows
// every difference still standing. Nothing here calls a model, and nothing holds a Git action.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import {
  checkoutDecisionComparisons,
  decisionDifferenceText,
  decisionRestartText,
  decisionUnknownText,
  decisionUnlistedText,
  decisionWaitingText,
  documentAdr,
  DecisionComparisonRestartError,
  openDecisionComparisonStore,
  type CheckoutDecisionComparisons,
  type DecisionComparisonStore,
} from "@lervo/repository-knowledge";
import {
  checkoutChangedDocuments,
  documentsDefaultBranchHolds,
} from "@lervo/repository-knowledge-runtime";

import {
  commitPaths,
  lervoCommitHookInstalled,
  type CommitPathScope,
} from "./knowledge-freshness-gate.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { TERMINAL_HOOK_LIMITS } from "./terminal-hook-limits.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { terminalRootsWithin } from "./terminal-roots.js";

const run = promisify(execFile);

/** What a step before the request may take of the time left, so a slow one does not cost the request. */
const EARLY_STEP_TIME_SHARE = 0.5;

/** The file's text in the checkout, or null when it has none. */
export function checkoutText(root: string, path: string): string | null {
  try {
    return readFileSync(resolve(root, path), "utf8");
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/**
 * The object of each path as the commit will hold it. Before the command runs nothing may be
 * staged, so the working bytes are written as the object `git add` is about to write.
 */
async function decisionBlobs(
  root: string,
  scope: CommitPathScope,
  paths: readonly string[],
  timeout: number,
): Promise<Map<string, string>> {
  const options = { cwd: root, timeout };
  if (scope === "staged") {
    const { stdout } = await run("git", ["ls-files", "-s", "-z", "--", ...paths], options);
    return new Map(
      stdout
        .split("\0")
        .filter(Boolean)
        .map((entry) => {
          const [state, path] = entry.split("\t") as [string, string];
          return [path, state.split(" ")[1]!];
        }),
    );
  }
  const { stdout } = await run("git", ["hash-object", "-w", "--", ...paths], options);
  const blobs = stdout.split("\n").filter(Boolean);
  return new Map(paths.map((path, index) => [path, blobs[index]!]));
}

/**
 * Without the records the default branch already holds as they are: a commit that merges it brings
 * in what others decided, and their answers are not this checkout's to hear (ADR-1065).
 */
async function checkoutOwnBlobs(
  root: string,
  blobs: Map<string, string>,
  timeoutMs: number,
): Promise<Map<string, string>> {
  // When Git cannot say, every record is asked about; the resident drops a merged one unasked.
  const held = await documentsDefaultBranchHolds(root, blobs, timeoutMs).catch(
    () => new Set<string>(),
  );
  return new Map([...blobs].filter(([path]) => !held.has(path)));
}

/** Of the commit's paths, the decision records it adds or changes; a deleted one has no text. */
function decisionPaths(root: string, paths: readonly string[]): string[] {
  return paths.filter((path) => {
    if (!path.endsWith(".md")) return false;
    const content = checkoutText(root, path);
    return content !== null && documentAdr(path, content) !== null;
  });
}

/**
 * Asks for the comparison of each decision record in the commit; the resident answers later. Null
 * once asked, or a line that says it was not. A record nobody asked about is still compared after
 * its merge.
 */
export async function requestDecisionComparisons(input: {
  workingDirectory: string;
  scope: CommitPathScope;
  now: Date;
  /** An instant on the `performance.now()` clock the caller stops at. */
  until?: number | undefined;
  /** How long it may take; by default what a hook may spend. */
  limitMs?: number;
  /** Whether another commit point asks for this commit; then nothing is asked for here. */
  askedElsewhere?: () => Promise<boolean>;
  /** Lists the commit's paths; the commit gate passes the list it already reads. */
  listPaths?: (
    executionRoot: string,
    scope: CommitPathScope,
    timeoutMs: number,
  ) => Promise<string[]>;
}): Promise<string | null> {
  const deadline = Math.min(
    input.until ?? Number.POSITIVE_INFINITY,
    performance.now() + (input.limitMs ?? TERMINAL_HOOK_LIMITS.decisionRequest),
  );
  const left = () => Math.max(1, Math.floor(deadline - performance.now()));
  try {
    return await withinTerminalDeadline(deadline, "decision_comparison", async () => {
      if ((await input.askedElsewhere?.()) === true) return null;
      const roots = await terminalRootsWithin(input.workingDirectory);
      // Outside a Lervo repository nothing is compared.
      if (roots === null) return null;
      const { evidenceRoot, executionRoot } = roots;
      const paths = decisionPaths(
        executionRoot,
        await (input.listPaths ?? commitPaths)(executionRoot, input.scope, left()),
      );
      if (paths.length === 0) return null;
      const blobs = await checkoutOwnBlobs(
        executionRoot,
        await decisionBlobs(executionRoot, input.scope, paths, left()),
        Math.ceil(left() * EARLY_STEP_TIME_SHARE),
      );
      if (blobs.size === 0) return null;
      const store = openDecisionComparisonStore(evidenceRoot, "create", {
        now: input.now,
        lockWaitMs: left(),
      })!;
      try {
        // First what earlier commits asked for: once this commit's own records are requested, the
        // store cannot tell that a restart had lost the answers to them.
        const earlier = await restoreDecisionRequests({
          store,
          checkout: executionRoot,
          upTo: "committed",
          now: input.now,
          timeoutMs: Math.ceil(left() * EARLY_STEP_TIME_SHARE),
        });
        // The step that lists them later has to tell them from what this commit asks first.
        if (earlier === "unlisted")
          store.noteUnlisted(executionRoot, await headCommit(executionRoot, left()));
        const requestedAt = input.now.toISOString();
        for (const [path, blob] of blobs)
          store.request({ checkout: executionRoot, path, blob, requestedAt });
      } finally {
        store.close();
      }
      return null;
    });
  } catch {
    return "Lervo could not ask for the comparison of this commit's decision records with older ones [decision_comparison_not_requested]; they are compared after the merge.";
  }
}

async function headCommit(root: string, timeout: number): Promise<string> {
  const args = ["rev-parse", "--verify", "HEAD^{commit}"];
  return (await run("git", args, { cwd: root, timeout })).stdout.trim();
}

/** `unlisted`: after a restart Git could not say which records the checkout added or changed. */
export type DecisionRequestsState = "known" | "unlisted";

/**
 * After a restart, asks again for the decision records this checkout added or changed, once: the
 * store no longer knows that they were asked about. A commit passes `committed`, because its own
 * staged records may never have been asked about before.
 */
export async function restoreDecisionRequests(input: {
  store: DecisionComparisonStore;
  checkout: string;
  upTo: "committed" | "staged";
  now: Date;
  timeoutMs?: number;
}): Promise<DecisionRequestsState> {
  const { store, checkout, upTo, now } = input;
  if (store.restartedAt() === null || store.lostRequests(checkout) !== null) return "known";
  let changed: Awaited<ReturnType<typeof checkoutChangedDocuments>>;
  try {
    changed = await checkoutChangedDocuments(
      checkout,
      upTo,
      input.timeoutMs,
      store.unlistedHead(checkout),
    );
  } catch {
    // What the store holds by now can still be shown, and the next read tries again.
    return "unlisted";
  }
  const decisions = new Set(
    decisionPaths(
      checkout,
      changed.documents.map(({ path }) => path),
    ),
  );
  const requestedAt = now.toISOString();
  const entries = changed.documents
    .filter(({ path }) => decisions.has(path))
    .map(({ path, blob }) => ({ checkout, path, blob, requestedAt }));
  const { earlier } = changed;
  // Only a commit that could not list the earlier records asks before this. What it, or one after
  // it, was first to ask about was not lost.
  const firstAsked =
    earlier === null
      ? []
      : store.requests(checkout).flatMap(({ path }) => (earlier.has(path) ? [] : [path]));
  store.restore(checkout, entries, new Set(firstAsked));
  return "known";
}

interface CheckoutRead extends CheckoutDecisionComparisons {
  requests: DecisionRequestsState;
  store: DecisionComparisonStore;
  checkout: string;
}

/**
 * Reads what is known about the checkout's own decisions; null when it asked for none. A lock
 * another process holds is waited for on this thread, so no longer than until `deadline`.
 */
async function readCheckout<T>(
  { workingDirectory, now }: { workingDirectory: string; now: Date },
  deadline: number,
  use: (found: CheckoutRead) => T,
): Promise<T | null> {
  const roots = await terminalRootsWithin(workingDirectory);
  if (roots === null) return null;
  const left = () => Math.max(1, Math.floor(deadline - performance.now()));
  const store = openDecisionComparisonStore(roots.evidenceRoot, "existing", {
    now,
    lockWaitMs: left(),
  });
  if (store === null) return null;
  try {
    const checkout = roots.executionRoot;
    const read = (path: string) => checkoutText(checkout, path);
    const requests = await restoreDecisionRequests({
      store,
      checkout,
      upTo: "staged",
      now,
      timeoutMs: left(),
    });
    const comparisons = checkoutDecisionComparisons({ store, checkout, read });
    return use({ ...comparisons, requests, store, checkout });
  } finally {
    store.close();
  }
}

/** The texts that say something, with the restart that explains them; null when none does. */
function stateText(texts: readonly (string | null)[], restartedAt: string | null): string | null {
  const said = texts.filter((text) => text !== null);
  if (said.length === 0) return null;
  return [...said, ...(restartedAt === null ? [] : [decisionRestartText(restartedAt)])].join("\n");
}

/**
 * The first `Stop`'s words on differences, and on comparisons that ended without an answer, that
 * this checkout's agent was not told yet, or null. Each is marked told here, so one difference
 * keeps one turn open once; a push and a merge show it again. When a restart lost the checkout's
 * records, one Stop also names them, because what was found about them is no longer known.
 */
export async function decisionDifferencesAtStop(input: {
  workingDirectory: string;
  now: Date;
  /** How long it may take; by default what a hook may spend. */
  limitMs?: number;
}): Promise<string | null> {
  const toldAt = input.now.toISOString();
  const deadline = performance.now() + (input.limitMs ?? TERMINAL_HOOK_LIMITS.decisionRead);
  return withinTerminalDeadline(deadline, "decision_comparison", () =>
    readCheckout(input, deadline, (found) => {
      const { store } = found;
      return stateText(
        [
          decisionDifferenceText(
            found.differences.filter(({ pair }) => store.tell(pair.record, pair.older, toldAt)),
          ),
          decisionUnknownText(
            found.unknown.filter(({ record, older }) =>
              older === null ? store.tellRecord(record, toldAt) : store.tell(record, older, toldAt),
            ),
          ),
          found.waiting.length > 0 && store.tellRestart(found.checkout, toldAt)
            ? decisionWaitingText(found.waiting)
            : null,
        ],
        found.restartedAt,
      );
    }),
  ).catch(
    // Left to the push and the merge, which show what stands or say that it could not be read.
    () => null,
  );
}

function decisionUnreadableText(error: unknown): string {
  const unreadable =
    "Lervo could not read what it found about this checkout's decision records [decision_comparison_unreadable]; whether they differ from older ones is unknown.";
  return error instanceof DecisionComparisonRestartError
    ? `${unreadable} Its state file is damaged, and Lervo could not start it again [${error.code}]: ${error.reason}. The next push, merge, or \`lervo knowledge decisions\` tries again.`
    : unreadable;
}

/** Every difference that still stands in the checkout, and the decisions whose state is unknown. */
function decisionStateText(
  workingDirectory: string,
  now: Date,
  limitMs = TERMINAL_HOOK_LIMITS.decisionRead,
): Promise<string | null> {
  const deadline = performance.now() + limitMs;
  return withinTerminalDeadline(deadline, "decision_comparison", () =>
    readCheckout(
      { workingDirectory, now },
      deadline,
      ({ differences, unknown, waiting, requests, restartedAt }) =>
        stateText(
          [
            decisionDifferenceText(differences),
            decisionUnknownText(unknown),
            decisionWaitingText(waiting),
            requests === "unlisted" ? decisionUnlistedText() : null,
          ],
          restartedAt,
        ),
    ),
  ).catch(decisionUnreadableText);
}

/**
 * The words before a Git action: a push or a merge shows what is known, and a commit asks for the
 * comparison where Lervo's own `pre-commit` hook does not.
 */
export async function decisionContextBeforeAction(input: {
  workingDirectory: string;
  calls: readonly TerminalKnowledgeCall[];
  now: Date;
  /** How long each action's words may take; by default what a hook may spend. */
  limitMs?: number;
}): Promise<string | null> {
  const texts = new Set<string>();
  for (const call of input.calls) {
    if (call.kind !== "action") continue;
    const workingDirectory = resolve(input.workingDirectory, call.directory ?? ".");
    let text: string | null = null;
    if (call.action === "push" || call.action === "merge")
      text = await decisionStateText(workingDirectory, input.now, input.limitMs);
    else if (call.action === "commit")
      text = await requestDecisionComparisons({
        workingDirectory,
        scope: "working_tree",
        now: input.now,
        askedElsewhere: () => lervoCommitHookInstalled(workingDirectory),
        ...(input.limitMs === undefined ? {} : { limitMs: input.limitMs }),
      });
    if (text !== null) texts.add(text);
  }
  return texts.size === 0 ? null : [...texts].join("\n");
}
