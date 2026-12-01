import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import {
  ANCHOR_LIMIT,
  anchorKey,
  type AgentMemoryAnchorView,
  type Anchor,
  type AnchorState,
  type PlanLedger,
} from "@lervo/repository-knowledge";

import type { StoredAgentMemory } from "./agent-memory-store.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * The anchors' states that agent memory delivery marks stale (ADR-0693 decision 3). A file and a
 * plan item are read fresh at delivery, because both are local. A pull request and a tag need the
 * forge or the remote, which no hook waits on: the knowledge resident checks them through the
 * shared anchor check and keeps the answer here, and delivery reads it for 30 minutes. An answer
 * older than that, or none, is `unknown`, never `current`.
 */
const ANCHOR_STATE_ROOT = ".lervo/state/knowledge/agent-memory";
const ANCHOR_STATE_FILE = "anchors.json";
const CACHE_ENTRIES = 256;
const CACHE_MS = 30 * 60_000;

interface CachedView extends AgentMemoryAnchorView {
  checkedAt: string;
}

function short(commit: string | undefined | null): string {
  return commit === undefined || commit === null ? "unknown" : commit.slice(0, 9);
}

/** How delivery shows one checked anchor: what it is now when it moved or closed. */
export function anchorView(state: AnchorState): AgentMemoryAnchorView {
  if (state.verdict === "unverified") return { state: "unknown", note: null };
  if (state.verdict === "current") return { state: "current", note: null };
  const now = state.now;
  switch (now.kind) {
    case "pull_request":
      return {
        state: "stale",
        note:
          now.pullRequest.state === "open"
            ? `head now ${short(now.pullRequest.head)}`
            : now.pullRequest.state,
      };
    case "plan_item":
      return { state: "stale", note: now.state };
    case "tag":
      return { state: "stale", note: now.commit === null ? "deleted" : `now ${short(now.commit)}` };
    case "file":
      return { state: "stale", note: now.sha256 === null ? "deleted" : "changed" };
  }
}

/** The anchors the resident checks: commitments' closes first, then pull requests and tags. */
export function residentAnchors(entries: readonly StoredAgentMemory[]): Anchor[] {
  const ordered = [...entries].sort((left, right) => right.version - left.version);
  const anchors = new Map<string, Anchor>();
  const add = (anchor: Anchor) => {
    if (anchors.size < ANCHOR_LIMIT) anchors.set(anchorKey(anchor), anchor);
  };
  for (const stored of ordered)
    if (stored.entry.kind === "commitment") stored.entry.closesOn.forEach(add);
  for (const stored of ordered)
    for (const anchor of stored.entry.anchors)
      if (anchor.kind === "pull_request" || anchor.kind === "tag") add(anchor);
  return [...anchors.values()];
}

/** Keeps the resident's answers for delivery, newest first and bounded. */
export async function cacheAgentMemoryAnchorStates(
  root: string,
  states: readonly AnchorState[],
  now: Date,
): Promise<void> {
  const earlier = await readCache(root);
  const next: Record<string, CachedView> = {};
  for (const state of states)
    next[anchorKey(state.anchor)] = { ...anchorView(state), checkedAt: now.toISOString() };
  for (const [key, view] of Object.entries(earlier))
    if (!(key in next) && Object.keys(next).length < CACHE_ENTRIES) next[key] = view;
  await writePrivate(root, ANCHOR_STATE_ROOT, ANCHOR_STATE_FILE, {
    schemaVersion: 1,
    states: next,
  });
}

async function readCache(root: string): Promise<Record<string, CachedView>> {
  const value = (await readPrivate(resolve(root, ANCHOR_STATE_ROOT, ANCHOR_STATE_FILE))) as {
    schemaVersion?: unknown;
    states?: unknown;
  } | null;
  return value?.schemaVersion === 1 && value.states !== null && typeof value.states === "object"
    ? (value.states as Record<string, CachedView>)
    : {};
}

async function fileView(root: string, path: string, sha256: string) {
  const absolute = resolve(root, path);
  const inside = relative(root, absolute);
  if (isAbsolute(path) || inside.startsWith("..")) return { state: "unknown", note: null } as const;
  try {
    const digest = `sha256:${createHash("sha256")
      .update(await readFile(absolute))
      .digest("hex")}`;
    return digest === sha256
      ? ({ state: "current", note: null } as const)
      : ({ state: "stale", note: "changed" } as const);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? ({ state: "stale", note: "deleted" } as const)
      : ({ state: "unknown", note: null } as const);
  }
}

function planView(ledger: PlanLedger, itemId: string): AgentMemoryAnchorView {
  const item = ledger.items.get(itemId);
  if (item === undefined) return { state: "unknown", note: null };
  return item.state === "done" || item.state === "cancelled" || item.state === "superseded"
    ? { state: "stale", note: item.state }
    : { state: "current", note: null };
}

/** The states delivery shows for `entries`' anchors, keyed by `anchorKey`. */
export async function agentMemoryAnchorStates(input: {
  root: string;
  entries: readonly StoredAgentMemory[];
  readPlanLedger: () => PlanLedger | null;
  now: Date;
}): Promise<Map<string, AgentMemoryAnchorView>> {
  const cache = await readCache(input.root);
  let ledger: PlanLedger | null | undefined;
  const states = new Map<string, AgentMemoryAnchorView>();
  for (const stored of input.entries)
    for (const anchor of stored.entry.anchors) {
      const key = anchorKey(anchor);
      if (states.has(key)) continue;
      if (anchor.kind === "file")
        states.set(key, await fileView(input.root, anchor.path, anchor.sha256));
      else if (anchor.kind === "plan_item") {
        ledger ??= input.readPlanLedger();
        states.set(
          key,
          ledger === null ? { state: "unknown", note: null } : planView(ledger, anchor.itemId),
        );
      } else {
        const cached = cache[key];
        const fresh =
          cached !== undefined && input.now.getTime() - Date.parse(cached.checkedAt) < CACHE_MS;
        states.set(
          key,
          fresh ? { state: cached.state, note: cached.note } : { state: "unknown", note: null },
        );
      }
    }
  return states;
}
