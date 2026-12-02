// Where the resident reads a loop's evidence of progress (Lervo ADE rooms, "Bounds"): each streak
// agent's worktree for a commit or a push, the forge observations for a merge or a published tag,
// the knowledge store for a commitment recorded or kept, and the plan for a change to an item the
// streak named. A source that cannot be read shows nothing and is named, so the loop's summary
// says what was not checked. Reviews and comments count by the calls that made them, not here.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { readAgentMemory } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { forgeObservationsPath, readForgeObservations } from "./forge-observations-file.js";
import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import type { ProgressEvidence, ProgressFound, ProgressQuery } from "./room-progress-evidence.js";
import { worktreeOfRecord } from "./workspace-worktree.js";

const execute = promisify(execFile);
const GIT_TIMEOUT_MS = 2_000;
const PLAN_PAGE = 500;
const PLAN_TYPES = ["plan.item.captured", "plan.item.updated", "plan.item.closed"];
/** What a merge or a published tag counts as; a review or comment does not. */
const FORGE_PROGRESS = new Set(["pr_merged", "tag_published"]);
/** What a recorded commitment or its result is; a lesson or a note is not. */
const MEMORY_PROGRESS = new Set(["commitment", "result"]);

type Latest = Map<string, number>;

function seen(latest: Latest, key: string, atMs: number): void {
  if (atMs > (latest.get(key) ?? -1)) latest.set(key, atMs);
}

/** The working directory a session's agent works in, or null when no record says. */
async function worktreeOf(sessionId: string): Promise<string | null> {
  const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (record === null) return null;
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  }).catch(() => null);
  return repository === null ? null : worktreeOfRecord(repository.repositoryRoot, record);
}

async function git(cwd: string, args: readonly string[]): Promise<string | null> {
  try {
    const { stdout } = await execute("git", ["-C", cwd, ...args], { timeout: GIT_TIMEOUT_MS });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** A HEAD reflog entry this worktree made by committing, not a merge or pull from elsewhere. */
export const OWN_COMMIT = /^commit(?: \((?:amend|initial)\))?: /u;
const REFLOG_ENTRIES = 64;

/** The newest reflog entry since `sinceMs` that `own` accepts, from `git reflog --format=%gd%x09%gs`. */
export function newestEntry(
  lines: string,
  sinceMs: number,
  own: (subject: string) => boolean,
): number | null {
  const times = lines
    .split("\n")
    .map((line) => /@\{(\d+)\}\t(.*)$/u.exec(line))
    .flatMap((match) => (match === null || !own(match[2]!) ? [] : [Number(match[1]) * 1000]))
    .filter((at) => Number.isFinite(at) && at >= sinceMs);
  return times.length === 0 ? null : Math.max(...times);
}

/**
 * The newest commit this worktree made since `sinceMs`, from its HEAD reflog, so merge commits
 * pulled in from main never count, and the newest push of its branch.
 */
async function worktreeProgress(cwd: string, sinceMs: number): Promise<number | null> {
  const reflog = ["reflog", "show", `-${REFLOG_ENTRIES}`, "--date=unix", "--format=%gd%x09%gs"];
  const commits = await git(cwd, [...reflog, "HEAD"]);
  if (commits === null) throw new Error("git");
  // The upstream's reflog moves when this worktree pushes; a branch without one has no push.
  const pushes = (await git(cwd, [...reflog, "@{u}"])) ?? "";
  const times = [
    newestEntry(commits, sinceMs, (subject) => OWN_COMMIT.test(subject)),
    newestEntry(pushes, sinceMs, () => true),
  ].filter((at): at is number => at !== null);
  return times.length === 0 ? null : Math.max(...times);
}

/** Each streak agent's worktrees, read at once so the check's time bound covers them all. */
async function fromWorktrees(query: ProgressQuery, latest: Latest): Promise<boolean> {
  const reads = query.agents.flatMap((agent) =>
    agent.sessions.map(async (sessionId) => {
      const cwd = await worktreeOf(sessionId).catch(() => null);
      if (cwd === null) return true;
      const at = await worktreeProgress(cwd, query.sinceMs).catch(() => undefined);
      if (at === undefined) return false;
      if (at !== null) seen(latest, agent.agentId, at);
      return true;
    }),
  );
  return (await Promise.all(reads)).every(Boolean);
}

async function fromForge(query: ProgressQuery, latest: Latest): Promise<boolean> {
  const log = await readForgeObservations(forgeObservationsPath()).catch(() => null);
  if (log === null) return false;
  const agents = new Set(query.agents.map((agent) => agent.agentId));
  for (const observation of log.observations) {
    if (!FORGE_PROGRESS.has(observation.event) || observation.agentId === null) continue;
    const at = Date.parse(observation.endedAt ?? observation.occurredAt);
    if (agents.has(observation.agentId) && at >= query.sinceMs)
      seen(latest, observation.agentId, at);
  }
  return true;
}

async function fromCommitments(root: string, query: ProgressQuery, latest: Latest) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const { entries } = await readAgentMemory(storage, null);
    const agents = new Set(query.agents.map((agent) => agent.agentId));
    for (const { entry } of entries) {
      const at = Date.parse(entry.recordedAt);
      if (agents.has(entry.agentId) && MEMORY_PROGRESS.has(entry.kind) && at >= query.sinceMs)
        seen(latest, entry.agentId, at);
    }
  } finally {
    await storage.close().catch(() => undefined);
  }
}

async function fromPlan(root: string, query: ProgressQuery, items: Latest): Promise<void> {
  if (query.planItems.length === 0) return;
  const wanted = new Set(query.planItems);
  const storage = await openProjectStorage(root);
  try {
    let afterSeq = 0;
    for (;;) {
      const page = storage.events.list({ afterSeq, limit: PLAN_PAGE, types: PLAN_TYPES });
      for (const event of page) {
        const payload = event.payload as { itemId?: unknown; occurredAt?: unknown };
        const at = Date.parse(String(payload.occurredAt ?? event.occurredAt));
        if (typeof payload.itemId === "string" && wanted.has(payload.itemId) && at >= query.sinceMs)
          seen(items, payload.itemId, at);
      }
      if (page.length < PLAN_PAGE) break;
      afterSeq = page.at(-1)!.seq;
    }
  } finally {
    await storage.close().catch(() => undefined);
  }
}

/** The resident's evidence of progress, from every source it can read. */
export const residentProgressEvidence: ProgressEvidence = async (query) => {
  const agents: Latest = new Map();
  const commitments: Latest = new Map();
  const planItems: Latest = new Map();
  const unread: string[] = [];
  const root = query.repositoryRoot;
  // Every source at once, so the check's time bound is spent on the slowest, not their sum.
  const [worktrees, forge, memory, plan] = await Promise.all([
    fromWorktrees(query, agents),
    fromForge(query, agents),
    root === undefined
      ? Promise.resolve(false)
      : fromCommitments(root, query, commitments).then(
          () => true,
          () => false,
        ),
    root === undefined
      ? Promise.resolve(false)
      : fromPlan(root, query, planItems).then(
          () => true,
          () => false,
        ),
  ]);
  if (!worktrees) unread.push("a worktree's commits and pushes");
  if (!forge) unread.push("the forge observations");
  if (root === undefined) unread.push("the commitments and plan items (no repository)");
  else {
    if (!memory) unread.push("the commitments");
    if (!plan) unread.push("the plan items");
  }
  const found: ProgressFound = { agents, commitments, planItems, unread };
  return found;
};
