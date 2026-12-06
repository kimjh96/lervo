import { resolve } from "node:path";

import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import {
  lervoOpensWork,
  partyGone,
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
  type WorkAgent,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import { AGENT_MEMORY_STATE_ROOT } from "./agent-memory-git.js";
import { readAgentMemory, type StoredAgentMemory } from "./agent-memory-store.js";
import { AGENT_MEMORY_UNUSED_SESSIONS } from "./agent-memory-unused.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";
import { moveWork, readWorkLedger, WorkRecordsInactiveError } from "./work-record-store.js";

/**
 * ADR-0726 decision 4, as amended (pli_71aee5ca): memory has no cap, and three ways out (merge by
 * subject, supersede, retire) keep it level. An agent whose live memory grew four weeks in a row
 * has a way out that is not working, so Lervo opens a work record for that agent naming its largest
 * subjects and why none of the three took them. Nothing is refused, evicted, or held back, and
 * nothing here calls an AI. Sizes are kept per agent and week in `growth.json`.
 */
export const GROWING_WEEKS = 4;
const STATE_FILE = "growth.json";
/** Weeks kept per agent: the growing run, and the week before it. */
const WEEKS_KEPT = GROWING_WEEKS + 1;
const TOP_SUBJECTS = 3;
const DAY_MS = 86_400_000;

interface WeekSize {
  /** The Monday the week starts on, UTC, as `YYYY-MM-DD`. */
  readonly week: string;
  readonly entries: number;
  readonly bytes: number;
}

interface GrowthState {
  readonly agents: Record<string, WeekSize[]>;
  /** The record last opened for each agent's growing run; none is opened while it is open. */
  readonly opened: Record<string, string>;
}

export interface SubjectGrowth {
  readonly subject: string;
  readonly bytes: number;
  /** Why each way out did not take it, in words the record and the notice carry. */
  readonly merged: string;
  readonly superseded: string;
  readonly retired: string;
}

export interface MemoryGrowth {
  readonly agentId: string;
  readonly weeks: readonly WeekSize[];
  readonly top: readonly SubjectGrowth[];
}

/** The Monday that starts `at`'s week, UTC. */
export function weekOf(at: Date): string {
  const day = (at.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()) - day * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Whether `weeks`, oldest first, end in `GROWING_WEEKS` weeks that each grew, back to back. */
export function grewEveryWeek(weeks: readonly WeekSize[]): boolean {
  if (weeks.length < WEEKS_KEPT) return false;
  const run = weeks.slice(-WEEKS_KEPT);
  return run.every(
    (week, at) =>
      at === 0 ||
      (Date.parse(week.week) - Date.parse(run[at - 1]!.week) === 7 * DAY_MS &&
        week.bytes > run[at - 1]!.bytes),
  );
}

/** Adds this week's size, replacing an earlier sample of the same week. */
export function withWeek(weeks: readonly WeekSize[], size: WeekSize): WeekSize[] {
  return [...weeks.filter((week) => week.week !== size.week), size]
    .sort((left, right) => left.week.localeCompare(right.week))
    .slice(-WEEKS_KEPT);
}

const live = (entry: AgentMemoryEntry) =>
  (entry.dormant ?? null) === null && entry.level === "agent";

const directoryOf = (path: string) => path.replace(/\/+$/u, "").split("/").slice(0, 2).join("/");

/** Why none of the three ways out took a subject, read from its entry and the use counts. */
export function whyKept(
  stored: StoredAgentMemory,
  others: readonly StoredAgentMemory[],
  use: { readonly sessions: number; readonly acknowledged: boolean } | undefined,
): Omit<SubjectGrowth, "subject" | "bytes"> {
  const { entry } = stored;
  const directories = new Set(entry.scope.paths.map(directoryOf));
  const near = others.filter(
    (other) =>
      other.itemId !== stored.itemId &&
      other.entry.scope.paths.some((path) => directories.has(directoryOf(path))),
  ).length;
  return {
    merged:
      near === 0
        ? "no other live subject of the agent shares its directories"
        : `${near} other live subjects share its directories, so lessons there were kept under other subjects`,
    superseded: "no later entry names it with --supersedes",
    retired:
      entry.scope.paths.length === 0
        ? use?.acknowledged === true
          ? "it names no path, and a session acknowledged its text"
          : `it names no path, and its text reached ${use?.sessions ?? 0} of ${AGENT_MEMORY_UNUSED_SESSIONS} sessions without use`
        : use?.acknowledged === true
          ? "the base branch still holds its paths, and a session acknowledged its text"
          : `the base branch still holds its paths, and its text reached ${use?.sessions ?? 0} of ${AGENT_MEMORY_UNUSED_SESSIONS} sessions without use`,
  };
}

async function readState(root: string): Promise<GrowthState> {
  const state = (await readPrivate(resolve(root, AGENT_MEMORY_STATE_ROOT, STATE_FILE))) as {
    agents?: unknown;
    opened?: unknown;
  } | null;
  const record = (value: unknown) => (typeof value === "object" && value !== null ? value : {});
  return {
    agents: record(state?.agents) as GrowthState["agents"],
    opened: record(state?.opened) as GrowthState["opened"],
  };
}

async function readUse(root: string) {
  const state = (await readPrivate(resolve(root, AGENT_MEMORY_STATE_ROOT, "unused.json"))) as {
    items?: Record<string, { sessions?: unknown[]; acknowledged?: unknown }>;
  } | null;
  return (itemId: string) => {
    const item = state?.items?.[itemId];
    return item === undefined
      ? undefined
      : { sessions: item.sessions?.length ?? 0, acknowledged: item.acknowledged === true };
  };
}

/** The conversation whose agent the record goes to: where its work last changed, else its memory. */
function conversationOf(
  ledger: WorkLedger,
  agentId: string,
  entries: readonly StoredAgentMemory[],
): WorkAgent | null {
  let latest: { order: number; agent: WorkAgent } | null = null;
  for (const record of ledger.records.values()) {
    const worker = record.worker;
    if (worker.kind !== "agent" || worker.agentId !== agentId) continue;
    // A conversation that was removed, or an agent retired there, takes no work (Bora, #1279).
    if (partyGone(ledger, worker)) continue;
    const order = ledger.changedOrder.get(record.itemId) ?? 0;
    if (latest === null || order > latest.order) latest = { order, agent: worker };
  }
  if (latest !== null) return latest.agent;
  for (const { entry } of entries) {
    if (entry.workspaceId === null) continue;
    const agent: WorkAgent = { kind: "agent", agentId, workspaceId: entry.workspaceId };
    if (!partyGone(ledger, agent)) return agent;
  }
  return null;
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

/** The record's title and finished-when, each one line of at most 240 characters. */
export function growthRecordLines(growth: MemoryGrowth): { title: string; doneWhen: string } {
  const last = growth.weeks.at(-1)!;
  const subjects = growth.top.map(({ subject, bytes }) => `${subject} (${kb(bytes)})`).join(", ");
  const title = `Memory of ${growth.agentId} grew ${GROWING_WEEKS} weeks in a row to ${last.entries} entries, ${kb(last.bytes)}; largest: ${subjects}`;
  const first = growth.top[0];
  const doneWhen =
    first === undefined
      ? "The way out that stopped working is found and fixed, and the next week does not grow"
      : `Why ${first.subject} neither merged, was superseded, nor retired is fixed (${first.merged}; ${first.retired}), and the next week does not grow`;
  const line = (text: string) =>
    [...text].length <= 240 ? text : `${[...text].slice(0, 239).join("")}…`;
  return { title: line(title), doneWhen: line(doneWhen) };
}

/** Whether the record opened for an agent's growth is still open; unread records count as open. */
function stillOpen(storage: ProjectStorage, itemId: string | undefined): boolean {
  if (itemId === undefined) return false;
  try {
    return readWorkLedger(storage).records.get(itemId)?.state === "open";
  } catch {
    return true;
  }
}

/**
 * In the resident's anchor step: records each agent's live memory for the week, and opens one work
 * record for an agent whose memory grew four weeks in a row. While that record is open no other is
 * opened; once it ends, growth that goes on opens a new one. A repository before work records, or an
 * agent with no conversation, is named in the after-the-fact notice instead, and checked again.
 */
export async function checkMemoryGrowth(input: {
  readonly root: string;
  readonly store: KnowledgeStoreStorage;
  readonly storage: ProjectStorage;
  readonly now: Date;
}): Promise<{ opened: string[] }> {
  const state = await readState(input.root);
  const week = weekOf(input.now);
  const all = (await readAgentMemory(input.store, null)).entries.filter(({ entry }) => live(entry));
  const byAgent = new Map<string, StoredAgentMemory[]>();
  for (const stored of all)
    byAgent.set(stored.entry.agentId, [...(byAgent.get(stored.entry.agentId) ?? []), stored]);
  const agents: Record<string, WeekSize[]> = {};
  const opened: Record<string, string> = { ...state.opened };
  const use = await readUse(input.root);
  const done: string[] = [];
  for (const [agentId, entries] of byAgent) {
    const bytes = entries.reduce(
      (sum, { entry }) => sum + serializeAgentMemoryEntry(entry).byteLength,
      0,
    );
    const weeks = withWeek(state.agents[agentId] ?? [], { week, entries: entries.length, bytes });
    agents[agentId] = weeks;
    if (!grewEveryWeek(weeks) || stillOpen(input.storage, opened[agentId])) continue;
    const top = [...entries]
      .map((stored) => ({ stored, bytes: serializeAgentMemoryEntry(stored.entry).byteLength }))
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, TOP_SUBJECTS)
      .map(({ stored, bytes }) => ({
        subject: stored.entry.subject,
        bytes,
        ...whyKept(stored, entries, use(stored.itemId)),
      }));
    const itemId = await openGrowthRecord(input, { agentId, weeks, top }, entries);
    if (itemId === null) continue;
    opened[agentId] = itemId;
    done.push(itemId);
  }
  await writePrivate(input.root, AGENT_MEMORY_STATE_ROOT, STATE_FILE, {
    schemaVersion: 1,
    agents,
    opened,
    at: input.now.toISOString(),
  });
  return { opened: done };
}

/** Opens the record for one growing agent; null when it cannot be opened now. */
async function openGrowthRecord(
  input: Parameters<typeof checkMemoryGrowth>[0],
  growth: MemoryGrowth,
  entries: readonly StoredAgentMemory[],
): Promise<string | null> {
  const ledger = (() => {
    try {
      return readWorkLedger(input.storage);
    } catch {
      return null;
    }
  })();
  const worker = ledger === null ? null : conversationOf(ledger, growth.agentId, entries);
  const at = input.now.toISOString();
  const reasons = growth.top
    .map((top) => `${top.subject}: ${top.merged}; ${top.superseded}; ${top.retired}`)
    .join(" | ");
  // Work that cannot be opened is said in the notice and checked again, never passed over silently.
  const unopened = (why: string) =>
    recordEffectNotice(input.root, {
      noticeId: `agent_memory_growing:${growth.agentId}:${growth.weeks.at(-1)!.week}:${why}`,
      occurredAt: at,
      effect: "agent_memory_growing",
      targets: [growth.agentId],
      reason: `Memory of ${growth.agentId} grew ${GROWING_WEEKS} weeks in a row, and no work record could be opened (${why}); ${reasons}`,
      crossCheck: { reviewers: ["weekly sizes of live memory"], verdict: "agreed" },
      undo: "none needed: nothing was changed",
    }).catch(() => undefined);
  if (worker === null) {
    await unopened(ledger === null ? "work_records_unreadable" : "no_live_conversation");
    return null;
  }
  const itemId = `pli_${sha256(`agent_memory_growing\0${growth.agentId}\0${growth.weeks.at(-1)!.week}`).slice(7, 31)}`;
  const lines = growthRecordLines(growth);
  try {
    const move = moveWork(
      input.storage,
      (latest) => lervoOpensWork(latest, { itemId, worker, ...lines, now: at }),
      { now: at },
    );
    if (!move.ok) {
      await unopened(move.code);
      return null;
    }
  } catch (error) {
    if (!(error instanceof WorkRecordsInactiveError)) throw error;
    await unopened("work_inactive");
    return null;
  }
  await recordEffectNotice(input.root, {
    noticeId: `agent_memory_growing:${itemId}`,
    occurredAt: at,
    effect: "agent_memory_growing",
    targets: [growth.agentId, itemId],
    reason: `Memory of ${growth.agentId} grew ${GROWING_WEEKS} weeks in a row; opened ${itemId} for it. ${reasons}`,
    crossCheck: { reviewers: ["weekly sizes of live memory"], verdict: "agreed" },
    undo: `lervo work drop ${itemId}`,
  }).catch(() => undefined);
  return itemId;
}
