import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_BASELINE_WINDOW,
  agentMemorySaidAt,
  agentMemoryWeekEnds,
  judgeAgentMemoryTargets,
  measureAgentMemoryCorrections,
  type AgentMemoryCorrections,
  type AgentMemoryTargets,
  type CorrectedWorkInput,
  type LessonInput,
  type WorkChange,
} from "@lervo/repository-knowledge";

import {
  countAgentMemoryGrowthNotices,
  readAgentMemoryDeliveryMeasures,
  readAgentMemoryStoreSizes,
} from "./agent-memory-delivery-report.js";
import { readAgentMemory } from "./agent-memory-store.js";
import { measureAgentMemoryUse, type AgentMemoryUse } from "./agent-memory-use.js";

const PAGE = 500;

/** The paths each commit changed; a commit Git cannot read is left out. */
export type ChangedPaths = (commits: readonly string[]) => Promise<ReadonlyMap<string, string[]>>;

export interface AgentMemoryReport {
  readonly since: string;
  readonly until: string;
  readonly corrections: AgentMemoryCorrections;
  /** The baseline window's repeated corrections, which the repeated target halves. */
  readonly baseline: {
    readonly since: string;
    readonly until: string;
    readonly repeated: AgentMemoryCorrections["repeated"];
  };
  readonly use: AgentMemoryUse;
  readonly targets: AgentMemoryTargets;
}

interface WorkSeen {
  agentId: string;
  review: boolean;
  revision: number;
  resultAt: string | null;
  commits: Set<string>;
  correctedAt: string[];
}

/**
 * Every work up to `until` from the work records' changes: who did it, when its first committed
 * result came, its result commits, and when it was corrected. A change from an older copy never
 * applied (`foldWorkLedger`), so it is skipped here too.
 */
function readWorks(storage: Pick<ProjectStorage, "events">, until: string): Map<string, WorkSeen> {
  const works = new Map<string, WorkSeen>();
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: ["plan.work.changed"] });
    for (const { payload } of page) {
      const change = payload as unknown as WorkChange & { occurredAt: string };
      if (change.occurredAt >= until) continue;
      const { record } = change;
      const seen = works.get(record.itemId) ?? {
        agentId: record.worker.agentId,
        review: record.reviews !== null,
        revision: 0,
        resultAt: null,
        commits: new Set<string>(),
        correctedAt: [],
      };
      if (record.revision !== seen.revision + 1) continue;
      seen.revision = record.revision;
      seen.agentId = record.worker.agentId;
      // Only a review is given a verdict, also one that names no reviewed record (`--reviews`).
      seen.review ||= record.verdicts.length > 0;
      const commit = record.result?.commit ?? null;
      if (commit !== null) {
        seen.resultAt ??= change.occurredAt;
        seen.commits.add(commit);
      }
      if (change.cause === "problem" || change.cause === "returned")
        seen.correctedAt.push(change.occurredAt);
      works.set(record.itemId, seen);
    }
    if (page.length < PAGE) return works;
    afterSeq = page.at(-1)!.seq;
  }
}

const textKey = (agentId: string, itemId: string) => `${agentId}\0${itemId}`;

/**
 * When each memory entry's text first reached a session of each agent, keyed by `textKey`, from
 * the delivery events: an entry delivered to another agent first is not yet held by its own.
 */
function firstTexts(storage: KnowledgeStoreStorage, until: string): Map<string, string> {
  const first = new Map<string, string>();
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({
      afterSeq,
      limit: PAGE,
      types: ["knowledge.delivery.recorded"],
    });
    for (const { payload } of page) {
      const { occurredAt, agentId, loadedMemory } = payload as {
        occurredAt?: unknown;
        agentId?: unknown;
        loadedMemory?: unknown;
      };
      if (typeof occurredAt !== "string" || occurredAt >= until) continue;
      if (typeof agentId !== "string" || !Array.isArray(loadedMemory)) continue;
      for (const load of loadedMemory as ({ itemId?: unknown; form?: unknown } | null)[]) {
        if (typeof load?.itemId !== "string" || load.form !== "text") continue;
        const key = textKey(agentId, load.itemId);
        if (!first.has(key)) first.set(key, occurredAt);
      }
    }
    if (page.length < PAGE) return first;
    afterSeq = page.at(-1)!.seq;
  }
}

/**
 * `lervo agent memory report` (ADR-0726, "Agent memory performance"): the measures over
 * `[since, until)` from the work records, the knowledge store, and Git, so the same command gives
 * the baseline before install and the result after it.
 */
export async function reportAgentMemory(input: {
  readonly project: Pick<ProjectStorage, "events">;
  readonly knowledge: KnowledgeStoreStorage;
  /** The repository root whose effect notice journal holds the growth notices. */
  readonly root: string;
  readonly changedPaths: ChangedPaths;
  readonly since: string;
  readonly until: string;
}): Promise<AgentMemoryReport> {
  const { since, until } = input;
  const baselineWindow = AGENT_MEMORY_BASELINE_WINDOW;
  const seen = committedWorks(input.project, until);
  const baselineSeen = committedWorks(input.project, baselineWindow.until);
  const paths = await input.changedPaths([
    ...new Set([...seen, ...baselineSeen].flatMap(([, work]) => [...work.commits])),
  ]);
  const works = correctedWorks(seen, paths);
  const texts = firstTexts(input.knowledge, until);
  const lessons: LessonInput[] = (await readAgentMemory(input.knowledge, null)).entries.flatMap(
    ({ itemId, entry }) => {
      const firstTextAt = texts.get(textKey(entry.agentId, itemId));
      if (firstTextAt === undefined) return [];
      return [
        {
          memoryId: itemId,
          agentId: entry.agentId,
          paths: entry.scope.paths,
          saidAt: new Date(agentMemorySaidAt(entry)).toISOString(),
          firstTextAt,
        },
      ];
    },
  );
  const corrections = measureAgentMemoryCorrections({ works, lessons, since, until });
  // Repeated corrections need no lesson, so the baseline is measured without any.
  const baselineRepeated = measureAgentMemoryCorrections({
    works: correctedWorks(baselineSeen, paths),
    lessons: [],
    ...baselineWindow,
  }).repeated;
  const use = await measureAgentMemoryUse(input.knowledge, { since, until });
  return {
    since,
    until,
    corrections,
    baseline: { ...baselineWindow, repeated: baselineRepeated },
    use,
    targets: judgeAgentMemoryTargets({
      corrections,
      baselineRepeated,
      byReceiver: use.byReceiver,
      since,
      until,
      deliveries: readAgentMemoryDeliveryMeasures(input.knowledge, { since, until }),
      sizes: await readAgentMemoryStoreSizes(input.knowledge, [
        since,
        ...agentMemoryWeekEnds(since, until),
      ]),
      notices: await countAgentMemoryGrowthNotices(input.root, { since, until }),
    }),
  };
}

/** The committed works, not reviews, up to `until`. */
function committedWorks(
  storage: Pick<ProjectStorage, "events">,
  until: string,
): [string, WorkSeen][] {
  return [...readWorks(storage, until)].filter(
    ([, work]) => !work.review && work.resultAt !== null,
  );
}

/** Each work with its paths: null when Git could not read one of its commits (unread). */
function correctedWorks(
  seen: readonly [string, WorkSeen][],
  paths: ReadonlyMap<string, string[]>,
): CorrectedWorkInput[] {
  return seen.map(([itemId, work]) => {
    const commits = [...work.commits];
    return {
      itemId,
      agentId: work.agentId,
      resultAt: work.resultAt!,
      paths: commits.every((commit) => paths.has(commit))
        ? [...new Set(commits.flatMap((commit) => paths.get(commit)!))]
        : null,
      correctedAt: work.correctedAt,
    };
  });
}
