import { resolve } from "node:path";

import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { serializeAgentMemoryEntry, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import { AGENT_MEMORY_STATE_ROOT } from "./agent-memory-git.js";
import { readAgentMemory, type StoredAgentMemory } from "./agent-memory-store.js";
import { AGENT_MEMORY_UNUSED_SESSIONS } from "./agent-memory-unused.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * ADR-0726 decision 4, as amended (pli_71aee5ca, pli_f14835b3): memory has no cap, and three ways
 * out (merge by subject, supersede, retire) keep it level. An agent whose live memory grew four
 * weeks in a row has a way out that is not working. This release measures that and says it in the
 * after-the-fact notice, with the largest subjects and why none of the three took them; the next
 * opens work for it with Lervo as requester, once every reader knows that party. Nothing is
 * refused, evicted, or held back, and nothing here calls an AI. Sizes are kept per agent and week
 * in `growth.json`.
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
  /** The week each agent's growth was last told, so it is told once a week. */
  readonly told: Record<string, string>;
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
    told?: unknown;
  } | null;
  const record = (value: unknown) => (typeof value === "object" && value !== null ? value : {});
  return {
    agents: record(state?.agents) as GrowthState["agents"],
    told: record(state?.told) as GrowthState["told"],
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

/**
 * In the resident's anchor step: records each agent's live memory for the week, and names an agent
 * whose memory grew four weeks in a row in the after-the-fact notice, once a week, with its largest
 * subjects and why none of the ways out took them.
 */
export async function checkMemoryGrowth(input: {
  readonly root: string;
  readonly store: KnowledgeStoreStorage;
  readonly now: Date;
}): Promise<{ told: string[] }> {
  const state = await readState(input.root);
  const week = weekOf(input.now);
  const all = (await readAgentMemory(input.store, null)).entries.filter(({ entry }) => live(entry));
  const byAgent = new Map<string, StoredAgentMemory[]>();
  for (const stored of all)
    byAgent.set(stored.entry.agentId, [...(byAgent.get(stored.entry.agentId) ?? []), stored]);
  const agents: Record<string, WeekSize[]> = {};
  const told: Record<string, string> = { ...state.told };
  const use = await readUse(input.root);
  const now: string[] = [];
  for (const [agentId, entries] of byAgent) {
    const bytes = entries.reduce(
      (sum, { entry }) => sum + serializeAgentMemoryEntry(entry).byteLength,
      0,
    );
    const weeks = withWeek(state.agents[agentId] ?? [], { week, entries: entries.length, bytes });
    agents[agentId] = weeks;
    if (!grewEveryWeek(weeks) || told[agentId] === week) continue;
    const top = [...entries]
      .map((stored) => ({ stored, bytes: serializeAgentMemoryEntry(stored.entry).byteLength }))
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, TOP_SUBJECTS)
      .map(({ stored, bytes }) => ({
        subject: stored.entry.subject,
        bytes,
        ...whyKept(stored, entries, use(stored.itemId)),
      }));
    await tellGrowth(input, { agentId, weeks, top });
    told[agentId] = week;
    now.push(agentId);
  }
  await writePrivate(input.root, AGENT_MEMORY_STATE_ROOT, STATE_FILE, {
    schemaVersion: 1,
    agents,
    told,
    at: input.now.toISOString(),
  });
  return { told: now };
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

/** The notice of one growing agent: its size, its largest subjects, and why each stayed. */
async function tellGrowth(
  input: Pick<Parameters<typeof checkMemoryGrowth>[0], "root" | "now">,
  growth: MemoryGrowth,
): Promise<void> {
  const last = growth.weeks.at(-1)!;
  const reasons = growth.top
    .map(
      ({ subject, bytes, merged, superseded, retired }) =>
        `${subject} (${kb(bytes)}): ${merged}; ${superseded}; ${retired}`,
    )
    .join(" | ");
  await recordEffectNotice(input.root, {
    noticeId: `agent_memory_growing:${growth.agentId}:${last.week}`,
    occurredAt: input.now.toISOString(),
    effect: "agent_memory_growing",
    targets: [growth.agentId],
    reason: `Memory of ${growth.agentId} grew ${GROWING_WEEKS} weeks in a row to ${last.entries} entries, ${kb(last.bytes)}; a way out is not working. ${reasons}`,
    crossCheck: { reviewers: ["weekly sizes of live memory"], verdict: "agreed" },
    undo: "none needed: nothing was changed",
  }).catch(() => undefined);
}
