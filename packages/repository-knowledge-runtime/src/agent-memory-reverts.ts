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
const REVERT_LINE = /This reverts (?:commit )?([0-9a-fA-F]{7,40})\b/u;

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

/**
 * The newest commit with a revert line the base branch gained since `scanned`, null when it
 * gained none, or `failed` when Git could not read its history.
 */
async function newestRevert(
  root: string,
  scanned: string | null,
  tip: string,
): Promise<string | null | "failed"> {
  const since =
    scanned !== null && (await git(root, ["merge-base", "--is-ancestor", scanned, tip])).ok
      ? [`${scanned}..${tip}`]
      : [`--max-count=${FIRST_SCAN}`, tip];
  const log = await git(root, ["log", "--format=%H%x00%B%x01", ...since]);
  if (!log.ok) return "failed";
  for (const record of log.out.split("\u0001")) {
    const [sha, body = ""] = record.trim().split("\u0000");
    if (sha !== undefined && /^[a-f0-9]{40}$/u.test(sha) && REVERT_LINE.test(body)) return sha;
  }
  return null;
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
    return recorded.outcome === "recorded";
  } catch (error) {
    if (error instanceof AgentMemoryError) return false;
    throw error;
  }
}

export interface AgentMemoryRevertScan {
  status: "scanned" | "unchanged" | "no_base" | "git_failed";
  dormant: number;
  woken: number;
}

/**
 * Once the base branch gained a revert line since the last scan, checks every result that rests
 * on commits against its tip: puts to rest the ones all of whose changes it undid, and wakes the
 * dormant ones whose changes are all back. Each change is named in the after-the-fact notice.
 */
export async function scanRevertedResults(input: {
  store: KnowledgeStoreStorage;
  root: string;
  now: Date;
}): Promise<AgentMemoryRevertScan> {
  const result: AgentMemoryRevertScan = { status: "unchanged", dormant: 0, woken: 0 };
  const base = await baseRef(input.root);
  if (base === null) return { ...result, status: "no_base" };
  const tipRead = await git(input.root, ["rev-parse", "--verify", "--quiet", base]);
  if (!tipRead.ok) return { ...result, status: "git_failed" };
  const tip = tipRead.out.trim();
  const state = (await readPrivate(resolve(input.root, STATE_ROOT, STATE_FILE))) as {
    scanned?: unknown;
  } | null;
  const scanned = typeof state?.scanned === "string" ? state.scanned : null;
  // A scan that could not finish keeps the last good position and says why, so it runs again.
  const remember = (failure: string | null) =>
    writePrivate(input.root, STATE_ROOT, STATE_FILE, {
      schemaVersion: 1,
      scanned: failure === null ? tip : scanned,
      lastFailure: failure,
      at: input.now.toISOString(),
    });
  const revert = await newestRevert(input.root, scanned, tip);
  if (revert === "failed") {
    await remember("git_log_failed");
    return { ...result, status: "git_failed" };
  }
  if (revert === null) {
    await remember(null);
    return result;
  }
  result.status = "scanned";
  let noticeFailed = false;
  const notice = (value: Parameters<typeof recordEffectNotice>[1]) =>
    recordEffectNotice(input.root, value).catch(() => {
      noticeFailed = true;
    });
  const results = (await readAgentMemory(input.store, null)).entries
    .filter((stored) => stored.entry.kind === "result")
    .sort((left, right) => right.version - left.version)
    .slice(0, RESULTS_PER_SCAN);
  for (const stored of results) {
    const commits = await commitsOf(input.root, stored);
    if (commits === null || commits.length === 0) continue;
    const states = await Promise.all(commits.map((commit) => changeState(input.root, commit, tip)));
    const dormant = stored.entry.dormant ?? null;
    if (dormant === null && states.every((state) => state === "undone")) {
      const at = input.now.toISOString();
      if (
        !(await rewrite(
          input.store,
          stored,
          { reason: "reverted", revertCommit: revert, revertedCommits: commits, at },
          input.now,
        ))
      )
        continue;
      result.dormant += 1;
      await notice({
        noticeId: `agent_memory_dormant:${stored.itemId}:${tip}`,
        occurredAt: at,
        effect: "agent_memory_dormant",
        targets: [stored.itemId, ...commits].slice(0, 16),
        reason: `The result "${stored.entry.subject}" rests on ${commits.map((sha) => sha.slice(0, 12)).join(", ")}, which the base branch no longer holds after ${revert.slice(0, 12)}, so it is no longer delivered`,
        crossCheck: { reviewers: ["git apply against the base branch"], verdict: "agreed" },
        undo: `git revert ${revert}`,
      });
    } else if (dormant?.reason === "reverted" && states.every((state) => state === "present")) {
      if (!(await rewrite(input.store, stored, null, input.now))) continue;
      result.woken += 1;
      await notice({
        noticeId: `agent_memory_awake:${stored.itemId}:${tip}`,
        occurredAt: input.now.toISOString(),
        effect: "agent_memory_awake",
        targets: [stored.itemId, ...commits].slice(0, 16),
        reason: `The base branch holds the changes of "${stored.entry.subject}" again, so it is delivered again`,
        crossCheck: { reviewers: ["git apply against the base branch"], verdict: "agreed" },
        undo: `lervo agent memory retire ${stored.itemId}`,
      });
    }
  }
  await remember(noticeFailed ? "notice_failed" : null);
  return result;
}
