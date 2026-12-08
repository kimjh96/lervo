// ADR-0716 section 4: the freshness check at a managed session's `Stop`. The first `Stop` blocks
// once when the turn's own change left living documents suspect, joined to the reconciliation
// block in one message; the second lets the turn end and leaves them `unresolved`. The
// declaration refuses `canonical_sources_current` while the turn has open suspicions.
import { execFile } from "node:child_process";
import { lstat, readFile, readlink } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  checkDocumentFreshnessAtTurnEnd,
  documentFreshnessCheckoutDigest,
  documentFreshnessTurnDelta,
  documentFreshnessSuspicionActionable,
  documentFreshnessUncheckedNotice,
  recordDocumentFreshnessUncheckedChange,
  settleDocumentFreshnessTurnEndUnresolved,
  sha256,
  stopPastDeadline,
  WorkDeadlineExceededError,
  type DocumentFreshnessTurnChange,
  type DocumentFreshnessTurnEnd,
} from "@lervo/repository-knowledge";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import {
  readPreparedRepositorySnapshot,
  type PreparedRepositorySnapshot,
} from "./terminal-prepared-snapshot.js";
import { reflogCreated, turnAuthoredFiles } from "./terminal-turn-authored-files.js";

const run = promisify(execFile);
/** The turn end's own bound inside the `Stop` hook's budget. */
const TURN_END_FRESHNESS_MS = 3_000;

async function git(root: string, args: string[]): Promise<string> {
  return (await run("git", ["-C", root, ...args], { maxBuffer: 32 * 1024 * 1024 })).stdout;
}

const nulList = (output: string) => output.split("\0").filter((path) => path !== "");

/** The hash a repository snapshot records for one path, or null when the path is gone. */
async function currentHash(root: string, path: string): Promise<string | null> {
  try {
    const stats = await lstat(resolve(root, path));
    if (stats.isSymbolicLink()) return sha256(`symlink\0${await readlink(resolve(root, path))}`);
    if (!stats.isFile()) return sha256("unsupported-entry");
    return sha256(await readFile(resolve(root, path)));
  } catch {
    return null;
  }
}

/**
 * The commits the turn created since it started and the paths it wrote, by the rule declarations
 * use (`turnAuthoredFiles`): a path is the turn's only when its bytes differ from the prepared
 * snapshot, so changes an earlier turn or another session left uncommitted are not this turn's,
 * and a merge of other work adds none. The base is the parent of the turn's oldest commit, or HEAD
 * when it made none. Past `deadlineAt` (`performance.now()`), it runs no further Git command or read
 * and throws `WorkDeadlineExceededError`.
 */
export async function freshnessTurnChange(
  executionRoot: string,
  turnStartedAt: Date,
  prepared: Pick<PreparedRepositorySnapshot, "files" | "commits">,
  deadlineAt?: number,
): Promise<DocumentFreshnessTurnChange | null> {
  stopPastDeadline(deadlineAt);
  const head = (await git(executionRoot, ["rev-parse", "--verify", "HEAD"]).catch(() => "")).trim();
  if (head === "") return null;
  stopPastDeadline(deadlineAt);
  const created = await reflogCreated(executionRoot, Math.floor(turnStartedAt.getTime() / 1000));
  stopPastDeadline(deadlineAt);
  // Oldest first, so the base is the first created commit's parent.
  const commits = (
    await git(executionRoot, ["rev-list", "--reverse", "--parents", head, "-n", "512"])
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "))
    .filter(([commit]) => created?.has(commit!) === true);
  const candidates = new Set<string>();
  for (const [commit, ...parents] of commits) {
    if (parents.length !== 1) continue;
    stopPastDeadline(deadlineAt);
    for (const path of nulList(
      await git(executionRoot, ["diff", "-z", "--name-only", "--no-renames", parents[0]!, commit!]),
    ))
      candidates.add(path);
  }
  stopPastDeadline(deadlineAt);
  for (const path of [
    ...nulList(await git(executionRoot, ["diff", "-z", "--name-only", "--no-renames", "HEAD"])),
    ...nulList(await git(executionRoot, ["ls-files", "-z", "--others", "--exclude-standard"])),
  ])
    candidates.add(path);
  const afterFiles: Record<string, string> = { ...prepared.files };
  for (const path of candidates) {
    stopPastDeadline(deadlineAt);
    const hash = await currentHash(executionRoot, path);
    if (hash === null) delete afterFiles[path];
    else afterFiles[path] = hash;
  }
  const turnFiles = await turnAuthoredFiles({
    root: executionRoot,
    preparedHead: Object.values(prepared.commits ?? {})[0] ?? null,
    turnStartedAt,
    beforeFiles: prepared.files,
    afterFiles,
    ...(deadlineAt === undefined ? {} : { deadlineAt }),
  });
  const authored = [...candidates].filter((path) => turnFiles[path] !== prepared.files[path]);
  return {
    baseRevision: commits[0]?.[1] ?? head,
    headRevision: head,
    authoredPaths: authored.sort(),
    createdCommits: commits.map(([commit]) => commit!),
  };
}

/**
 * The recording turn end's own bound, from reading the turn's change to the last write; the hook's
 * deadline above it is the backstop. Each step stops at it, so abandoned work ends within one step.
 */
const TURN_END_CORE_MS = 2_500;

async function checkTurn(input: {
  workingDirectory: string;
  /** The prepared turn whose snapshot says which bytes were there before the turn. */
  observationId: string;
  /** Recorded on the turn-end set; the declaration check records nothing and passes none. */
  sessionDigest: string;
  turnStartedAt: Date;
  now: Date;
  record: boolean;
}): Promise<DocumentFreshnessTurnEnd | null> {
  // The declaration check records nothing and waits for its answer, so only a recording one is bound.
  const deadlineAt = input.record ? performance.now() + TURN_END_CORE_MS : undefined;
  let roots: Awaited<ReturnType<typeof resolveTerminalRoots>>;
  try {
    roots = await resolveTerminalRoots(input.workingDirectory);
  } catch {
    return null;
  }
  const prepared = await readPreparedRepositorySnapshot(
    roots.executionRoot,
    input.observationId,
  ).catch(() => null);
  // Without the prepared bytes, the turn's own paths cannot be told from earlier ones.
  if (prepared === null) return unchecked(roots, input, "store_unavailable");
  let change: DocumentFreshnessTurnChange | null;
  try {
    change = await freshnessTurnChange(
      roots.executionRoot,
      input.turnStartedAt,
      prepared,
      deadlineAt,
    );
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError)
      return unchecked(roots, input, "deadline_exceeded");
    throw error;
  }
  if (change === null || (change.authoredPaths.length === 0 && change.createdCommits.length === 0))
    return null;
  return checkDocumentFreshnessAtTurnEnd({
    root: roots.executionRoot,
    stateRoot: roots.evidenceRoot,
    change,
    turnStartedAt: input.turnStartedAt,
    sessionDigest: input.sessionDigest,
    checkoutDigest: documentFreshnessCheckoutDigest(roots.executionRoot),
    workId: null,
    now: input.now,
    record: input.record,
    ...(deadlineAt === undefined ? {} : { deadlineAt }),
  });
}

/** A turn end that could not run, recorded for the resident when the check records. */
async function unchecked(
  roots: { evidenceRoot: string },
  input: { observationId: string; now: Date; record: boolean },
  reasonCode: "store_unavailable" | "deadline_exceeded",
): Promise<DocumentFreshnessTurnEnd> {
  if (input.record)
    await recordDocumentFreshnessUncheckedChange(roots.evidenceRoot, {
      enforcementPoint: "turn_end",
      changeDigest: sha256(`turn\0${input.observationId}`),
      reasonCode,
      occurredAt: input.now.toISOString(),
    }).catch(() => undefined);
  return {
    status: "unchecked",
    reasonCode,
    notice: documentFreshnessUncheckedNotice("this turn", reasonCode),
  };
}

/**
 * The first `Stop`'s freshness block, or null to let the turn end. A check that cannot run is
 * recorded as unchecked for the resident and does not block; the turn's commits are then not
 * recorded as checked, so the resident checks them.
 */
export async function freshnessBlockAtStop(input: {
  workingDirectory: string;
  providerSessionId: string;
  observationId: string;
  turnStartedAt: Date;
  now: Date;
}): Promise<string | null> {
  const record = { ...input, sessionDigest: sha256(input.providerSessionId), record: true };
  const checked = await withinTerminalDeadline(
    performance.now() + TURN_END_FRESHNESS_MS,
    "turn_freshness",
    () => checkTurn(record),
  ).catch(async () => {
    // The core stops recording at its own bound, so a late result writes nothing.
    const roots = await resolveTerminalRoots(input.workingDirectory).catch(() => null);
    return roots === null ? null : unchecked(roots, record, "deadline_exceeded");
  });
  if (checked === null || checked.status === "unchecked") return null;
  return checked.blockReason;
}

/**
 * The second `Stop`: the session's open suspicions become `unresolved`, except documents the agent
 * changed after the first `Stop`, which become `updated`.
 */
export async function settleFreshnessAtReenteredStop(input: {
  workingDirectory: string;
  providerSessionId: string;
  now: Date;
}): Promise<void> {
  try {
    const roots = await resolveTerminalRoots(input.workingDirectory);
    await settleDocumentFreshnessTurnEndUnresolved({
      stateRoot: roots.evidenceRoot,
      root: roots.executionRoot,
      sessionDigest: sha256(input.providerSessionId),
      workId: null,
      now: input.now,
    });
  } catch {
    // The resident takes suspicions nobody settled once their grace passes.
  }
}

/**
 * The living documents the turn's change leaves open, for the declaration; nothing is recorded.
 * A check that cannot run names none, and the reason says why.
 */
export async function freshnessOpenAtDeclaration(input: {
  workingDirectory: string;
  observationId: string;
  turnStartedAt: Date;
  now: Date;
}): Promise<{ documents: string[]; unchecked: string | null }> {
  const checked = await checkTurn({ ...input, sessionDigest: "", record: false }).catch(() => null);
  if (checked === null) return { documents: [], unchecked: null };
  if (checked.status === "unchecked") return { documents: [], unchecked: checked.notice };
  return {
    documents: checked.suspicions
      .filter(documentFreshnessSuspicionActionable)
      .map((item) => item.documentPath),
    unchecked: null,
  };
}

/**
 * ADR-0716 section 6: the next turn's delta lines for documents the session's earlier turn left
 * suspect and the summary-set change it reported; none when they cannot be read, since the queue
 * takes the suspicions after their grace anyway.
 */
export async function freshnessTurnDeltaLines(input: {
  root: string;
  executionRoot: string;
  providerSessionId: string;
  now: Date;
}): Promise<string[]> {
  return documentFreshnessTurnDelta({
    stateRoot: input.root,
    root: input.executionRoot,
    sessionDigest: sha256(input.providerSessionId),
    now: input.now,
  }).catch(() => []);
}
