// ADR-0716 section 4: the freshness check at a managed session's `Stop`. The first `Stop` blocks
// once when the turn's own change left living documents suspect, joined to the reconciliation
// block in one message; the second lets the turn end and leaves them `unresolved`. The
// declaration refuses `canonical_sources_current` while the turn has open suspicions.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  checkDocumentFreshnessAtTurnEnd,
  documentFreshnessCheckoutDigest,
  documentFreshnessSuspicionActionable,
  settleDocumentFreshnessTurnEndUnresolved,
  sha256,
  type DocumentFreshnessTurnChange,
  type DocumentFreshnessTurnEnd,
} from "@lervo/repository-knowledge";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { reflogCreated } from "./terminal-turn-authored-files.js";

const run = promisify(execFile);
/** The turn end's own bound inside the `Stop` hook's budget. */
const TURN_END_FRESHNESS_MS = 3_000;

async function git(root: string, args: string[]): Promise<string> {
  return (await run("git", ["-C", root, ...args], { maxBuffer: 32 * 1024 * 1024 })).stdout;
}

const nulList = (output: string) => output.split("\0").filter((path) => path !== "");

/**
 * The commits the turn created since it started and every path it wrote, committed or not. A
 * merge commit the turn made brings other work and adds no path; that work's own turn checked it.
 * The base is the parent of the turn's oldest commit, or HEAD when it made none.
 */
export async function freshnessTurnChange(
  executionRoot: string,
  turnStartedAt: Date,
): Promise<DocumentFreshnessTurnChange | null> {
  const head = (await git(executionRoot, ["rev-parse", "--verify", "HEAD"]).catch(() => "")).trim();
  if (head === "") return null;
  const created = await reflogCreated(executionRoot, Math.floor(turnStartedAt.getTime() / 1000));
  // Oldest first, so the base is the first created commit's parent.
  const commits = (
    await git(executionRoot, ["rev-list", "--reverse", "--parents", head, "-n", "512"])
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "))
    .filter(([commit]) => created?.has(commit!) === true);
  const authored = new Set<string>();
  for (const [commit, ...parents] of commits) {
    if (parents.length !== 1) continue;
    for (const path of nulList(
      await git(executionRoot, ["diff", "-z", "--name-only", "--no-renames", parents[0]!, commit!]),
    ))
      authored.add(path);
  }
  for (const path of [
    ...nulList(await git(executionRoot, ["diff", "-z", "--name-only", "--no-renames", "HEAD"])),
    ...nulList(await git(executionRoot, ["ls-files", "-z", "--others", "--exclude-standard"])),
  ])
    authored.add(path);
  return {
    baseRevision: commits[0]?.[1] ?? head,
    headRevision: head,
    authoredPaths: [...authored].sort(),
    createdCommits: commits.map(([commit]) => commit!),
  };
}

async function checkTurn(input: {
  workingDirectory: string;
  /** Recorded on the turn-end set; the declaration check records nothing and passes none. */
  sessionDigest: string;
  turnStartedAt: Date;
  now: Date;
  record: boolean;
}): Promise<DocumentFreshnessTurnEnd | null> {
  let roots: Awaited<ReturnType<typeof resolveTerminalRoots>>;
  try {
    roots = await resolveTerminalRoots(input.workingDirectory);
  } catch {
    return null;
  }
  const change = await freshnessTurnChange(roots.executionRoot, input.turnStartedAt);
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
  });
}

/**
 * The first `Stop`'s freshness block, or null to let the turn end. A check that cannot run is
 * recorded as unchecked for the resident and does not block; the turn's commits are then not
 * recorded as checked, so the resident checks them.
 */
export async function freshnessBlockAtStop(input: {
  workingDirectory: string;
  providerSessionId: string;
  turnStartedAt: Date;
  now: Date;
}): Promise<string | null> {
  const checked = await withinTerminalDeadline(performance.now() + TURN_END_FRESHNESS_MS, () =>
    checkTurn({ ...input, sessionDigest: sha256(input.providerSessionId), record: true }),
  ).catch(() => null);
  if (checked === null || checked.status === "unchecked") return null;
  return checked.blockReason;
}

/** The second `Stop`: the session's open suspicions become `unresolved`. */
export async function settleFreshnessAtReenteredStop(input: {
  workingDirectory: string;
  providerSessionId: string;
  now: Date;
}): Promise<void> {
  try {
    const roots = await resolveTerminalRoots(input.workingDirectory);
    await settleDocumentFreshnessTurnEndUnresolved({
      stateRoot: roots.evidenceRoot,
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
