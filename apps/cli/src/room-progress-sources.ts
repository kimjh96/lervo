// Where the resident reads a loop's evidence of progress (Lervo ADE rooms, "Bounds"): each streak
// agent's worktree for a commit or a push, the forge observations for a merge or a published tag,
// the knowledge store for a commitment recorded or kept, and the plan for a change to an item the
// streak named. A source that cannot be read shows nothing and is named, so the loop's summary
// says what was not checked; a review or a comment alone is never progress.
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

/** The newest commit since `sinceMs` on the worktree's branch, and the newest push of it. */
async function worktreeProgress(cwd: string, sinceMs: number): Promise<number | null> {
  const since = `--since=@${Math.floor(sinceMs / 1000)}`;
  const commit = await git(cwd, ["log", "-1", "--format=%ct", since, "HEAD"]);
  if (commit === null) throw new Error("git");
  // The upstream's reflog moves when this worktree pushes; a branch without one has no push.
  const pushed = await git(cwd, ["reflog", "show", "-1", "--date=unix", "--format=%gd", "@{u}"]);
  const pushedAt = Number(/@\{(\d+)\}$/u.exec(pushed ?? "")?.[1] ?? Number.NaN) * 1000;
  const times = [Number(commit) * 1000, pushedAt].filter(
    (at) => Number.isFinite(at) && at >= sinceMs,
  );
  return times.length === 0 ? null : Math.max(...times);
}

async function fromWorktrees(query: ProgressQuery, latest: Latest): Promise<boolean> {
  let failed = false;
  for (const agent of query.agents)
    for (const sessionId of agent.sessions) {
      const cwd = await worktreeOf(sessionId).catch(() => null);
      if (cwd === null) continue;
      const at = await worktreeProgress(cwd, query.sinceMs).catch(() => {
        failed = true;
        return null;
      });
      if (at !== null) seen(latest, agent.agentId, at);
    }
  return !failed;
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
  const planItems: Latest = new Map();
  const unread: string[] = [];
  if (!(await fromWorktrees(query, agents))) unread.push("a worktree's commits and pushes");
  if (!(await fromForge(query, agents))) unread.push("the forge observations");
  const root = query.repositoryRoot;
  if (root === undefined) unread.push("the commitments and plan items (no repository)");
  else {
    await fromCommitments(root, query, agents).catch(() => unread.push("the commitments"));
    await fromPlan(root, query, planItems).catch(() => unread.push("the plan items"));
  }
  const found: ProgressFound = { agents, planItems, unread };
  return found;
};
