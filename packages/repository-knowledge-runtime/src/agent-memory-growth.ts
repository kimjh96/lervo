import { resolve } from "node:path";

import { EFFECT_NOTICE_REASON_LENGTH, readEffectNotices, recordEffectNotice } from "@lervo/project";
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
 * after-the-fact notice, with the largest subjects; `growth.json` keeps why none of the three took
 * them. The work Lervo opens for it, and closes once a week does not grow, is moved by the `work`
 * step the caller gives (`agent-memory-growth-work`), and its outcome is kept here too. Nothing is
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

/** An agent's kept weeks, and the most bytes of any earlier week, which have since been dropped. */
export interface WeekHistory {
  readonly weeks: readonly WeekSize[];
  readonly peak: number;
}

interface GrowthState {
  readonly agents: Record<string, readonly WeekSize[]>;
  /** Each agent's most bytes in a week no longer kept, so growth is measured against its peak. */
  readonly peaks: Record<string, number>;
  /** The week each agent's growth was last told, so it is told once a week. */
  readonly told: Record<string, string>;
  /** Each told agent's largest subjects with why each stayed, which the notice only summarizes. */
  readonly reports: Record<string, { readonly week: string; readonly top: SubjectGrowth[] }>;
  /** A week whose notice was not kept: why, so the next anchor step tries again (rule_71ba2fb3). */
  readonly unsent: Record<string, { readonly week: string; readonly code: string }>;
}

/** Who grew this week and who did not, for the step that opens and closes their work. */
export interface GrowthJudged {
  readonly week: string;
  readonly growing: readonly string[];
  readonly level: readonly string[];
}

/** Opens and closes the work of growth; each agent's outcome is kept in `growth.json`. */
export type GrowthWorkStep = (judged: GrowthJudged) => Promise<Record<string, object>>;

/** What kept a subject from each way out, read from its entry and the use counts. */
export interface KeptFacts {
  /** The agent's other live subjects sharing its directories: none leaves nothing to merge with. */
  readonly near: number;
  /** Whether it names paths, which the base branch still holds while it is live. */
  readonly paths: boolean;
  /** The sessions its text reached without use, or `acknowledged` once one named it. */
  readonly use: number | "acknowledged";
}

export interface SubjectGrowth {
  readonly subject: string;
  readonly bytes: number;
  /** Why each way out did not take it, in the words `growth.json` keeps. */
  readonly merged: string;
  readonly superseded: string;
  readonly retired: string;
}

export interface MemoryGrowth {
  readonly agentId: string;
  readonly weeks: readonly WeekSize[];
  readonly top: readonly (SubjectGrowth & { readonly brief: string })[];
}

/** The Monday that starts `at`'s week, UTC. */
export function weekOf(at: Date): string {
  const day = (at.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()) - day * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * Whether the kept weeks, oldest first, end in `GROWING_WEEKS` back-to-back weeks that each held
 * more bytes than every week before it. A level memory goes up and down as texts are rewritten, and
 * by chance rises some weeks running, but stays under its own earlier peak; a way out that stopped
 * working makes every week a new peak. The run is judged only once a week before it has been
 * dropped (a peak above 0, since a kept week holds live entries): an agent's memory starts empty,
 * and the weeks it first fills in rise without being growth.
 */
export function grewEveryWeek({ weeks, peak }: WeekHistory): boolean {
  if (weeks.length < WEEKS_KEPT || peak <= 0) return false;
  const run = weeks.slice(-WEEKS_KEPT);
  if (run[1]!.bytes <= Math.max(peak, run[0]!.bytes)) return false;
  return run.every(
    (week, at) =>
      at === 0 ||
      (Date.parse(week.week) - Date.parse(run[at - 1]!.week) === 7 * DAY_MS &&
        week.bytes > run[at - 1]!.bytes),
  );
}

/**
 * Adds this week's size, replacing an earlier sample of the same week. A week that falls out of the
 * kept run leaves its bytes in the peak.
 */
export function withWeek(history: WeekHistory, size: WeekSize): WeekHistory {
  const all = [...history.weeks.filter((week) => week.week !== size.week), size].sort(
    (left, right) => left.week.localeCompare(right.week),
  );
  return {
    weeks: all.slice(-WEEKS_KEPT),
    peak: Math.max(history.peak, ...all.slice(0, -WEEKS_KEPT).map((week) => week.bytes)),
  };
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

/** An agent's own entry that is not at rest: what growth and the report count as live. */
export const live = (entry: AgentMemoryEntry) =>
  (entry.dormant ?? null) === null && entry.level === "agent";

const directoryOf = (path: string) => path.replace(/\/+$/u, "").split("/").slice(0, 2).join("/");

/** What kept a subject from each way out, read from its entry and the use counts. */
export function keptFacts(
  stored: StoredAgentMemory,
  others: readonly StoredAgentMemory[],
  use: { readonly sessions: number; readonly acknowledged: boolean } | undefined,
): KeptFacts {
  const { entry } = stored;
  const directories = new Set(entry.scope.paths.map(directoryOf));
  return {
    near: others.filter(
      (other) =>
        other.itemId !== stored.itemId &&
        other.entry.scope.paths.some((path) => directories.has(directoryOf(path))),
    ).length,
    paths: entry.scope.paths.length > 0,
    use: use?.acknowledged === true ? "acknowledged" : (use?.sessions ?? 0),
  };
}

/** Why none of the three ways out took a subject, in words. */
export function whyKept(facts: KeptFacts): Omit<SubjectGrowth, "subject" | "bytes"> {
  const held = facts.paths ? "the base branch still holds its paths" : "it names no path";
  return {
    merged:
      facts.near === 0
        ? "no other live subject of the agent shares its directories"
        : `${facts.near} other live subjects share its directories, so lessons there were kept under other subjects`,
    superseded: "no later entry names it with --supersedes",
    retired:
      facts.use === "acknowledged"
        ? `${held}, and a session acknowledged its text`
        : `${held}, and its text reached ${facts.use} of ${AGENT_MEMORY_UNUSED_SESSIONS} sessions without use`,
  };
}

/** The same three reasons, short enough that the notice names whole subjects. */
export function briefly(facts: KeptFacts): string {
  return [
    `${facts.near} near`,
    "unsuperseded",
    facts.paths ? "paths held" : "no paths",
    facts.use === "acknowledged"
      ? "acknowledged"
      : `${facts.use}/${AGENT_MEMORY_UNUSED_SESSIONS} unused`,
  ].join(", ");
}

/**
 * The notice's reason: the agent's size, then as many of its largest subjects, each whole and in
 * brief, as the notice's length allows, then how many more `growth.json` holds. Nothing is cut
 * mid-subject, and the full reasons are always in `growth.json`.
 */
export function growthReason(growth: MemoryGrowth): string {
  const last = growth.weeks.at(-1)!;
  const head = `${growth.agentId} memory grew ${GROWING_WEEKS} weeks running: ${last.entries} entries, ${kb(last.bytes)}. Largest (reasons in growth.json):`;
  const parts = growth.top.map(
    ({ subject, bytes, brief }) => `${subject} (${kb(bytes)}): ${brief}`,
  );
  for (let shown = parts.length; ; shown -= 1) {
    const more = parts.length - shown;
    const reason = `${head} ${parts.slice(0, shown).join(" | ")}${more === 0 ? "" : `${shown === 0 ? "" : " | "}${more} more in growth.json`}`;
    if (reason.length <= EFFECT_NOTICE_REASON_LENGTH || shown === 0) return reason;
  }
}

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isWeekSize = (value: unknown): value is WeekSize =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as WeekSize).week === "string" &&
  /^\d{4}-\d{2}-\d{2}$/u.test((value as WeekSize).week) &&
  count((value as WeekSize).entries) &&
  count((value as WeekSize).bytes);

/**
 * Each agent's kept weeks and peak, read as one history. A part this module would not have written,
 * such as a peak that is not a whole number of bytes, leaves that agent's history unknown, so it is
 * judged as a new agent is: only once a week of its new history has been dropped. A comparison with
 * a value that is not a number would otherwise pass every guard.
 */
function readHistories(
  agents: Record<string, unknown>,
  peaks: Record<string, unknown>,
): Pick<GrowthState, "agents" | "peaks"> {
  const histories = {
    agents: {} as Record<string, WeekSize[]>,
    peaks: {} as Record<string, number>,
  };
  for (const agentId of new Set([...Object.keys(agents), ...Object.keys(peaks)])) {
    const weeks = agents[agentId] ?? [];
    const peak = peaks[agentId] ?? 0;
    if (!Array.isArray(weeks) || !weeks.every(isWeekSize) || !count(peak)) continue;
    // An agent known only by its peak gets an empty list too, so the check carries it on.
    histories.agents[agentId] = weeks;
    if (peak > 0) histories.peaks[agentId] = peak;
  }
  return histories;
}

async function readState(root: string): Promise<GrowthState> {
  const state = (await readPrivate(resolve(root, AGENT_MEMORY_STATE_ROOT, STATE_FILE))) as {
    agents?: unknown;
    peaks?: unknown;
    told?: unknown;
    reports?: unknown;
    unsent?: unknown;
  } | null;
  const record = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return {
    ...readHistories(record(state?.agents), record(state?.peaks)),
    told: record(state?.told) as GrowthState["told"],
    reports: record(state?.reports) as GrowthState["reports"],
    unsent: record(state?.unsent) as GrowthState["unsent"],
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
 * subjects and why none of the ways out took them. A week counts as told only once the journal
 * holds its notice; until then `unsent` says why, and the next step tries again.
 */
export async function checkMemoryGrowth(input: {
  readonly root: string;
  readonly store: KnowledgeStoreStorage;
  readonly now: Date;
  readonly work?: GrowthWorkStep;
}): Promise<{ told: string[]; unsent: string[]; work: Record<string, object> }> {
  const state = await readState(input.root);
  const week = weekOf(input.now);
  const all = (await readAgentMemory(input.store, null)).entries.filter(({ entry }) => live(entry));
  // An agent with no live entry this week still has a week, of 0 bytes: dropping it would drop its
  // earlier weeks and peak too, and its next filling-in would be judged as growth from nothing.
  // `readState` gives every agent it knows, one known only by its peak included, a list of weeks.
  const byAgent = new Map<string, StoredAgentMemory[]>(
    Object.keys(state.agents).map((agentId) => [agentId, []]),
  );
  for (const stored of all)
    byAgent.set(stored.entry.agentId, [...(byAgent.get(stored.entry.agentId) ?? []), stored]);
  const agents: Record<string, readonly WeekSize[]> = {};
  const peaks: Record<string, number> = {};
  const told: Record<string, string> = { ...state.told };
  const reports: Record<string, GrowthState["reports"][string]> = {};
  const unsent: Record<string, GrowthState["unsent"][string]> = {};
  const use = await readUse(input.root);
  const result = { told: [] as string[], unsent: [] as string[], work: {} };
  const judged = { week, growing: [] as string[], level: [] as string[] };
  for (const [agentId, entries] of byAgent) {
    const bytes = entries.reduce(
      (sum, { entry }) => sum + serializeAgentMemoryEntry(entry).byteLength,
      0,
    );
    const history = withWeek(
      { weeks: state.agents[agentId] ?? [], peak: state.peaks[agentId] ?? 0 },
      { week, entries: entries.length, bytes },
    );
    const { weeks } = history;
    // Kept weeks that all held nothing say no more than the peak, so an agent gone from memory
    // leaves one number, and `growth.json` stays within the private file bound.
    if (weeks.some((kept) => kept.bytes > 0)) agents[agentId] = weeks;
    if (history.peak > 0) peaks[agentId] = history.peak;
    if (entries.length > 0 && state.reports[agentId] !== undefined)
      reports[agentId] = state.reports[agentId];
    const grew = grewEveryWeek(history);
    (grew ? judged.growing : judged.level).push(agentId);
    if (!grew || told[agentId] === week) continue;
    const top = [...entries]
      .map((stored) => ({ stored, bytes: serializeAgentMemoryEntry(stored.entry).byteLength }))
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, TOP_SUBJECTS)
      .map(({ stored, bytes }) => {
        const facts = keptFacts(stored, entries, use(stored.itemId));
        return { subject: stored.entry.subject, bytes, ...whyKept(facts), brief: briefly(facts) };
      });
    reports[agentId] = {
      week,
      top: top.map(({ subject, bytes, merged, superseded, retired }) => ({
        subject,
        bytes,
        merged,
        superseded,
        retired,
      })),
    };
    const failure = await tellGrowth(input, { agentId, weeks, top });
    if (failure === null) {
      told[agentId] = week;
      result.told.push(agentId);
    } else {
      unsent[agentId] = { week, code: failure };
      result.unsent.push(agentId);
    }
  }
  // The notice comes first: work is opened only for growth the journal already holds.
  if (input.work !== undefined)
    result.work = await input.work({
      ...judged,
      growing: judged.growing.filter((agentId) => told[agentId] === week),
    });
  await writePrivate(input.root, AGENT_MEMORY_STATE_ROOT, STATE_FILE, {
    schemaVersion: 1,
    agents,
    peaks,
    told,
    reports,
    unsent,
    work: result.work,
    at: input.now.toISOString(),
  });
  return result;
}

/**
 * Records one growing agent's notice and reads it back: `null` once the journal holds it, else why
 * not. A write that throws, or one a concurrent writer replaced, leaves the week untold.
 */
async function tellGrowth(
  input: Pick<Parameters<typeof checkMemoryGrowth>[0], "root" | "now">,
  growth: MemoryGrowth,
): Promise<string | null> {
  const noticeId = `agent_memory_growing:${growth.agentId}:${growth.weeks.at(-1)!.week}`;
  try {
    await recordEffectNotice(input.root, {
      noticeId,
      occurredAt: input.now.toISOString(),
      effect: "agent_memory_growing",
      targets: [growth.agentId],
      reason: growthReason(growth),
      crossCheck: { reviewers: ["weekly sizes of live memory"], verdict: "agreed" },
      undo: "none needed: nothing was changed",
    });
  } catch (error) {
    return `notice_write_failed: ${error instanceof Error ? error.message : String(error)}`.slice(
      0,
      200,
    );
  }
  const kept = (await readEffectNotices(input.root)).some((notice) => notice.noticeId === noticeId);
  return kept ? null : "notice_not_kept";
}
