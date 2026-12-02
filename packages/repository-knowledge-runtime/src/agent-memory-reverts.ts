import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * ADR-0693 decision 5, a reverted result, decided from the base branch's state, not from what one
 * turn's commits say. A `result` goes dormant when the change of every commit it rests on is no
 * longer in the base branch's tip and would apply again; it wakes when they are all back. So a
 * rebase or a pull onto a branch that holds an old revert, a squash that lists a revert and its
 * own revert, and a chain of reverts of any length all end on what the tip actually holds. A
 * result that rests on no commit, only on a pull request or a tag, never goes dormant this way.
 */
const STATE_ROOT = ".lervo/state/knowledge/agent-memory";
const STATE_FILE = "reverts.json";
/** The newest commits read when no earlier scan of the base branch is an ancestor of its tip. */
const FIRST_SCAN = 200;
/** The most results checked in one scan, newest first. */
const RESULTS_PER_SCAN = 200;
const REVERT_LINES = /This reverts (?:commit )?([0-9a-fA-F]{7,40})\b/gu;
/** How far a chain of reverts is followed back through commit messages. */
const CHAIN_DEPTH = 16;

type ChangeState = "present" | "undone" | "unknown";

function git(
  root: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolveRun) => {
    execFile(
      "git",
      args,
      { cwd: root, env, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 },
      (error, out) => resolveRun({ ok: error === null, out: String(out) }),
    );
  });
}

/** The base branch: the one `origin/HEAD` names, else a local `main`; null when neither exists. */
async function baseRef(root: string): Promise<string | null> {
  const remote = await git(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (remote.ok && remote.out.trim() !== "") return remote.out.trim();
  return (await git(root, ["rev-parse", "--verify", "--quiet", "refs/heads/main"])).ok
    ? "refs/heads/main"
    : null;
}

/**
 * Whether `commit`'s own change (against its first parent) is still in `tree`: `present` when it
 * applies in reverse, `undone` when it applies forward instead, `unknown` when neither applies
 * cleanly or Git cannot tell. Only `undone` puts a result to rest, and only `present` wakes it.
 */
async function changeState(root: string, commit: string, tree: string): Promise<ChangeState> {
  const patch = await git(root, ["diff", "--binary", `${commit}^1`, commit]);
  if (!patch.ok || patch.out.trim() === "") return "unknown";
  const scratch = await mkdtemp(resolve(tmpdir(), "lervo-revert-check-"));
  try {
    const patchFile = resolve(scratch, "change.patch");
    await writeFile(patchFile, patch.out);
    const env = { ...process.env, GIT_INDEX_FILE: resolve(scratch, "index") };
    if (!(await git(root, ["read-tree", tree], env)).ok) return "unknown";
    if ((await git(root, ["apply", "--cached", "--check", "-R", patchFile], env)).ok)
      return "present";
    return (await git(root, ["apply", "--cached", "--check", patchFile], env)).ok
      ? "undone"
      : "unknown";
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The full IDs of `stored`'s commits, or null when one does not resolve. */
async function commitsOf(root: string, stored: StoredAgentMemory): Promise<string[] | null> {
  const named = stored.entry.source.evidence.flatMap((evidence) =>
    evidence.kind === "commit" ? [evidence.sha.toLowerCase()] : [],
  );
  const full: string[] = [];
  for (const sha of named) {
    const resolved = await git(root, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
    if (!resolved.ok) return null;
    full.push(resolved.out.trim());
  }
  return full;
}

/** The revert lines of `commit`'s message, lowercase, as Git wrote them. */
async function revertsNamedBy(root: string, commit: string): Promise<string[]> {
  const message = await git(root, ["show", "-s", "--format=%B", commit]);
  return message.ok
    ? [...message.out.matchAll(REVERT_LINES)].map((match) => match[1]!.toLowerCase())
    : [];
}

/** Whether two commit IDs, either possibly abbreviated, name the same commit. */
function sameCommit(left: string, right: string): boolean {
  return (
    left.length >= 7 && right.length >= 7 && (left.startsWith(right) || right.startsWith(left))
  );
}

interface RangeReverts {
  /** Revert commits the base branch gained, newest first, with every commit their chain names. */
  reverts: { revert: string; named: string[] }[];
}

/**
 * The reverts the base branch gained since `scanned`, each with every commit it names directly or
 * through the commits those name in turn; `failed` when Git could not read the history.
 */
async function rangeReverts(
  root: string,
  scanned: string | null,
  tip: string,
): Promise<RangeReverts | "failed"> {
  const since =
    scanned !== null && (await git(root, ["merge-base", "--is-ancestor", scanned, tip])).ok
      ? [`${scanned}..${tip}`]
      : [`--max-count=${FIRST_SCAN}`, tip];
  const log = await git(root, ["log", "--format=%H%x00%B%x01", ...since]);
  if (!log.ok) return "failed";
  const reverts: RangeReverts["reverts"] = [];
  for (const record of log.out.split("\u0001")) {
    const [sha, body = ""] = record.trim().split("\u0000");
    if (sha === undefined || !/^[a-f0-9]{40}$/u.test(sha)) continue;
    let frontier = [...body.matchAll(REVERT_LINES)].map((match) => match[1]!.toLowerCase());
    if (frontier.length === 0) continue;
    const named = new Set<string>();
    for (let depth = 0; depth < CHAIN_DEPTH && frontier.length > 0; depth += 1) {
      const next: string[] = [];
      for (const id of frontier) {
        if (named.has(id)) continue;
        named.add(id);
        next.push(...(await revertsNamedBy(root, id)));
      }
      frontier = next;
    }
    reverts.push({ revert: sha, named: [...named] });
  }
  return { reverts };
}

async function rewrite(
  store: KnowledgeStoreStorage,
  stored: StoredAgentMemory,
  dormant: NonNullable<AgentMemoryEntry["dormant"]> | null,
  now: Date,
): Promise<boolean> {
  try {
    const recorded = await recordAgentMemory(store, {
      entry: { ...stored.entry, dormant, recordedAt: now.toISOString() },
      // The result's evidence was checked when it was written; the base branch is the new one.
      checkEvidence: async () => ({ verdict: "verified" }),
      expectedContentHash: stored.contentHash,
    });
    return recorded.outcome === "recorded" || recorded.outcome === "unchanged";
  } catch (error) {
    if (error instanceof AgentMemoryError) return false;
    throw error;
  }
}

export interface AgentMemoryRevertScan {
  status: "scanned" | "unchanged" | "no_base" | "git_failed" | "failed";
  dormant: number;
  woken: number;
}

type Notice = Parameters<typeof recordEffectNotice>[1];

interface ScanState {
  scanned: string | null;
  pendingNotices: Notice[];
}

async function readState(root: string): Promise<ScanState> {
  const state = (await readPrivate(resolve(root, STATE_ROOT, STATE_FILE))) as {
    scanned?: unknown;
    pendingNotices?: unknown;
  } | null;
  return {
    scanned: typeof state?.scanned === "string" ? state.scanned : null,
    pendingNotices: Array.isArray(state?.pendingNotices) ? (state.pendingNotices as Notice[]) : [],
  };
}

/** One result against the tip: what to write, and the notice that names it; null to leave it. */
async function decide(
  root: string,
  stored: StoredAgentMemory,
  tip: string,
  range: RangeReverts,
  now: Date,
): Promise<{ dormant: NonNullable<AgentMemoryEntry["dormant"]> | null; notice: Notice } | null> {
  const commits = await commitsOf(root, stored);
  if (commits === null || commits.length === 0) return null;
  // Only a result already on the base branch can be undone there; unmerged work is left alone.
  for (const commit of commits)
    if (!(await git(root, ["merge-base", "--is-ancestor", commit, tip])).ok) return null;
  // A revert counts only when it names one of the result's commits, directly or in its chain.
  const naming = range.reverts.find(({ named }) =>
    named.some((id) => commits.some((commit) => sameCommit(id, commit))),
  );
  if (naming === undefined) return null;
  const states: ChangeState[] = [];
  for (const commit of commits) states.push(await changeState(root, commit, tip));
  const dormant = stored.entry.dormant ?? null;
  const at = now.toISOString();
  if (dormant === null && states.every((state) => state === "undone"))
    return {
      dormant: { reason: "reverted", revertCommit: naming.revert, revertedCommits: commits, at },
      notice: {
        noticeId: `agent_memory_dormant:${stored.itemId}:${naming.revert}`,
        occurredAt: at,
        effect: "agent_memory_dormant",
        targets: [stored.itemId, naming.revert, ...commits].slice(0, 16),
        reason: `The base branch no longer holds the result "${stored.entry.subject}": ${naming.revert.slice(0, 12)} reverts its commits, so it is no longer delivered`,
        crossCheck: { reviewers: ["git apply against the base branch"], verdict: "agreed" },
        undo: `git revert ${naming.revert}`,
      },
    };
  if (dormant?.reason === "reverted" && states.every((state) => state === "present"))
    return {
      dormant: null,
      notice: {
        noticeId: `agent_memory_awake:${stored.itemId}:${naming.revert}`,
        occurredAt: at,
        effect: "agent_memory_awake",
        targets: [stored.itemId, naming.revert, ...commits].slice(0, 16),
        reason: `${naming.revert.slice(0, 12)} restores the changes of "${stored.entry.subject}" on the base branch, so it is delivered again`,
        crossCheck: { reviewers: ["git apply against the base branch"], verdict: "agreed" },
        undo: `git revert ${naming.revert}`,
      },
    };
  return null;
}

/**
 * Once the base branch gained a revert since the last scan, checks the results its reverts name:
 * puts to rest the ones the tip no longer holds, and wakes the dormant ones it holds again. Every
 * change is named in the after-the-fact notice; a notice that cannot be written is kept and
 * written on the next scan, and a step that fails keeps the scan where it was, so it runs again.
 */
export async function scanRevertedResults(input: {
  store: KnowledgeStoreStorage;
  root: string;
  now: Date;
}): Promise<AgentMemoryRevertScan> {
  const result: AgentMemoryRevertScan = { status: "unchanged", dormant: 0, woken: 0 };
  const state = await readState(input.root);
  const remember = (scanned: string | null, failure: string | null, truncated = 0) =>
    writePrivate(input.root, STATE_ROOT, STATE_FILE, {
      schemaVersion: 1,
      scanned,
      lastFailure: failure,
      truncated,
      pendingNotices: state.pendingNotices,
      at: input.now.toISOString(),
    });
  try {
    // Notices a scan could not write are written first; they stay until one is.
    const pending = [...state.pendingNotices];
    state.pendingNotices = [];
    for (const notice of pending)
      await recordEffectNotice(input.root, notice).catch(() => state.pendingNotices.push(notice));
    const base = await baseRef(input.root);
    if (base === null) {
      await remember(state.scanned, "no_base");
      return { ...result, status: "no_base" };
    }
    const tipRead = await git(input.root, ["rev-parse", "--verify", "--quiet", base]);
    if (!tipRead.ok) {
      await remember(state.scanned, "tip_unreadable");
      return { ...result, status: "git_failed" };
    }
    const tip = tipRead.out.trim();
    const range = await rangeReverts(input.root, state.scanned, tip);
    if (range === "failed") {
      await remember(state.scanned, "git_log_failed");
      return { ...result, status: "git_failed" };
    }
    if (range.reverts.length === 0) {
      await remember(tip, null);
      return result;
    }
    result.status = "scanned";
    const results = (await readAgentMemory(input.store, null)).entries
      .filter((stored) => stored.entry.kind === "result")
      .sort((left, right) => right.version - left.version);
    let failedWrite = false;
    for (const stored of results.slice(0, RESULTS_PER_SCAN)) {
      const decided = await decide(input.root, stored, tip, range, input.now);
      if (decided === null) continue;
      if (!(await rewrite(input.store, stored, decided.dormant, input.now))) {
        failedWrite = true;
        continue;
      }
      if (decided.dormant === null) result.woken += 1;
      else result.dormant += 1;
      await recordEffectNotice(input.root, decided.notice).catch(() =>
        state.pendingNotices.push(decided.notice),
      );
    }
    // A failed write keeps the scan where it was, so the same reverts are read again.
    await remember(
      failedWrite ? state.scanned : tip,
      failedWrite ? "write_failed" : null,
      Math.max(0, results.length - RESULTS_PER_SCAN),
    );
    return result;
  } catch {
    // A scan that throws never blocks the anchor step after it; it says so and runs again.
    await remember(state.scanned, "scan_threw").catch(() => undefined);
    return { ...result, status: "failed" };
  }
}
