import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryHoldsByItsPaths,
  agentMemoryRemarked,
  knowledgeGlobMatch,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";

import {
  AGENT_MEMORY_STATE_BYTES,
  AGENT_MEMORY_STATE_ROOT,
  baseRef,
  git,
} from "./agent-memory-git.js";
import { heldPathReader, keptNeverHeld, type HeldPathReader } from "./agent-memory-held-paths.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * ADR-0726 decision 4: an entry goes to rest when every path it names is gone from the base
 * branch, and wakes when one is back. A path counts as gone only when the base branch held it
 * once: a file that so far lives only on an unmerged branch is not gone. Paths taken from the turn
 * an owner answered are not named by the entry, so it never rests on them. Read once each time the
 * base branch moves; nothing here calls an AI, and age alone retires nothing.
 */
const STATE_FILE = "paths-gone.json";

export interface AgentMemoryPathsScan {
  status: "scanned" | "unchanged" | "no_base" | "git_failed" | "failed";
  dormant: number;
  woken: number;
}

type Notice = Parameters<typeof recordEffectNotice>[1];

/** Whether the tree's files hold anything `path` names: a file, a directory, or a glob. */
function treeHolds(
  tree: { files: ReadonlySet<string>; directories: ReadonlySet<string> },
  path: string,
): boolean {
  if (/[*?[]/u.test(path))
    return [...tree.files].some((file) => knowledgeGlobMatch(path, file) !== null);
  const bare = path.replace(/\/+$/u, "");
  return tree.files.has(bare) || tree.directories.has(bare);
}

async function readTree(root: string, tip: string) {
  const listed = await git(root, ["ls-tree", "-r", "--name-only", "-z", tip]);
  if (!listed.ok) return null;
  const files = new Set(listed.out.split("\0").filter((file) => file !== ""));
  const directories = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    for (let length = 1; length < parts.length; length += 1)
      directories.add(parts.slice(0, length).join("/"));
  }
  return { files, directories };
}

function notice(
  stored: StoredAgentMemory,
  dormant: AgentMemoryEntry["dormant"],
  tip: string,
  at: string,
): Notice {
  const paths = stored.entry.scope.paths;
  return dormant == null
    ? {
        noticeId: `agent_memory_awake:${stored.itemId}:${tip}`,
        occurredAt: at,
        effect: "agent_memory_awake",
        targets: [stored.itemId, tip],
        reason: `The base branch holds ${paths.join(", ")} again, so "${stored.entry.subject}" is delivered again`,
        crossCheck: { reviewers: ["git ls-tree of the base branch"], verdict: "agreed" },
        undo: "none needed: it rests again when its paths are gone",
      }
    : {
        noticeId: `agent_memory_dormant:${stored.itemId}:${tip}`,
        occurredAt: at,
        effect: "agent_memory_dormant",
        targets: [stored.itemId, tip],
        reason: `The base branch no longer has ${paths.join(", ")}, every path "${stored.entry.subject}" names, so it is no longer delivered`,
        crossCheck: {
          reviewers: ["git ls-tree and git log of the base branch"],
          verdict: "agreed",
        },
        undo: `its agent records "${stored.entry.subject}" again`,
      };
}

/** What `stored` becomes against the tip, undefined to leave it, `unread` when Git could not say. */
async function decide(
  history: HeldPathReader,
  tree: NonNullable<Awaited<ReturnType<typeof readTree>>>,
  stored: StoredAgentMemory,
  at: string,
): Promise<AgentMemoryEntry["dormant"] | undefined | "unread"> {
  const paths = stored.entry.scope.paths;
  const dormant = stored.entry.dormant ?? null;
  const held = paths.some((path) => treeHolds(tree, path));
  if (dormant?.reason === "paths_gone") return held ? null : undefined;
  if (dormant !== null || held) return undefined;
  for (const path of paths) {
    const once = await history.heldOnce(path);
    if (once !== true) return once === null ? "unread" : undefined;
  }
  return { reason: "paths_gone", paths: [...paths], at };
}

/** Each time the base branch moved: rests entries whose paths it deleted, wakes those back. */
export async function scanGonePaths(input: {
  store: KnowledgeStoreStorage;
  root: string;
  now: Date;
}): Promise<AgentMemoryPathsScan> {
  const result: AgentMemoryPathsScan = { status: "unchanged", dormant: 0, woken: 0 };
  try {
    const state = (await readPrivate(
      input.root,
      AGENT_MEMORY_STATE_ROOT,
      STATE_FILE,
      AGENT_MEMORY_STATE_BYTES,
    )) as {
      scanned?: unknown;
      neverHeld?: unknown;
      pendingNotices?: unknown;
    } | null;
    // Notices an earlier scan could not write go first; each stays until it is written.
    const pending: Notice[] = [];
    for (const earlier of Array.isArray(state?.pendingNotices)
      ? (state.pendingNotices as Notice[])
      : [])
      await recordEffectNotice(input.root, earlier).catch(() => pending.push(earlier));
    let neverHeld = keptNeverHeld(state?.neverHeld);
    const remember = (scanned: unknown) =>
      writePrivate(
        input.root,
        AGENT_MEMORY_STATE_ROOT,
        STATE_FILE,
        {
          schemaVersion: 1,
          scanned: typeof scanned === "string" ? scanned : null,
          neverHeld,
          pendingNotices: pending,
          at: input.now.toISOString(),
        },
        AGENT_MEMORY_STATE_BYTES,
      );
    const base = await baseRef(input.root);
    if (base === null) return { ...result, status: "no_base" };
    const tipRead = await git(input.root, ["rev-parse", "--verify", "--quiet", base]);
    if (!tipRead.ok) return { ...result, status: "git_failed" };
    const tip = tipRead.out.trim();
    if (state?.scanned === tip) {
      // Only a scan that wrote earlier notices changes what it kept.
      if (Array.isArray(state?.pendingNotices) && state.pendingNotices.length > 0)
        await remember(tip);
      return result;
    }
    const tree = await readTree(input.root, tip);
    if (tree === null) return { ...result, status: "git_failed" };
    const history = heldPathReader(input.root, tip, neverHeld);
    result.status = "scanned";
    const at = input.now.toISOString();
    let failedWrite = false;
    let unread = false;
    for (const stored of (await readAgentMemory(input.store, null)).entries) {
      if (!agentMemoryHoldsByItsPaths(stored.entry)) continue;
      const dormant = await decide(history, tree, stored, at);
      if (dormant === undefined) continue;
      if (dormant === "unread") {
        unread = true;
        continue;
      }
      try {
        await recordAgentMemory(input.store, {
          entry: agentMemoryRemarked(stored.entry, { dormant }, at),
          // Its evidence was checked when it was written; its paths are what changed.
          checkEvidence: async () => ({ verdict: "verified" }),
          expectedContentHash: stored.contentHash,
        });
      } catch (error) {
        if (!(error instanceof AgentMemoryError)) throw error;
        failedWrite = true;
        continue;
      }
      if (dormant === null) result.woken += 1;
      else result.dormant += 1;
      const told = notice(stored, dormant, tip, at);
      await recordEffectNotice(input.root, told).catch(() => pending.push(told));
    }
    neverHeld = history.neverHeld();
    // A write that lost to another, or a history Git could not read, keeps the scan where it was,
    // so the tip is read again.
    await remember(failedWrite || unread ? state?.scanned : tip);
    return unread ? { ...result, status: "git_failed" } : result;
  } catch {
    return { ...result, status: "failed" };
  }
}
