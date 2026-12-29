import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import {
  agentMemorySaidAt,
  agentMemoryWeekEnds,
  judgeAgentMemoryTargets,
  measureAgentMemoryCorrections,
  type AgentMemoryCorrections,
  type AgentMemoryTargets,
  type CorrectedWorkInput,
  type LessonInput,
  type RepeatedMistakes,
} from "@lervo/repository-knowledge";

import {
  countAgentMemoryGrowthNotices,
  readAgentMemoryDeliveryMeasures,
  readAgentMemoryStoreSizes,
} from "./agent-memory-delivery-report.js";
import { readAgentMemory } from "./agent-memory-store.js";
import { measureAgentMemoryUse, type AgentMemoryUse } from "./agent-memory-use.js";
import { readWorks, type WorkSeen } from "./corrected-works.js";

const PAGE = 500;

/** The paths each commit changed; a commit Git cannot read is left out. */
export type ChangedPaths = (commits: readonly string[]) => Promise<ReadonlyMap<string, string[]>>;

/** A judged window whose share of repeated mistakes the target halves. */
export interface RepeatedMistakesBaseline {
  readonly since: string;
  readonly until: string;
  readonly repeated: RepeatedMistakes;
}

export interface AgentMemoryReport {
  readonly since: string;
  readonly until: string;
  readonly corrections: AgentMemoryCorrections;
  /** The window's corrections that repeat a mistake, as far as they are judged (ADR-1060). */
  readonly repeated: RepeatedMistakes;
  readonly baseline: RepeatedMistakesBaseline;
  readonly use: AgentMemoryUse;
  readonly targets: AgentMemoryTargets;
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
  readonly repeated: RepeatedMistakes;
  readonly baseline: RepeatedMistakesBaseline;
  readonly since: string;
  readonly until: string;
}): Promise<AgentMemoryReport> {
  const { since, until, repeated, baseline } = input;
  const seen = committedWorks(input.project, until);
  const paths = await input.changedPaths([
    ...new Set(seen.flatMap(([, work]) => [...work.commits])),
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
  const use = await measureAgentMemoryUse(input.knowledge, { since, until });
  return {
    since,
    until,
    corrections,
    repeated,
    baseline,
    use,
    targets: judgeAgentMemoryTargets({
      corrections,
      repeated,
      baselineRepeated: baseline.repeated,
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
      correctedAt: work.corrections.map(({ at }) => at),
    };
  });
}
