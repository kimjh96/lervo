import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import {
  agentMemorySaidAt,
  measureAgentMemoryCorrections,
  type AgentMemoryCorrections,
  type CorrectedWorkInput,
  type LessonInput,
  type WorkChange,
} from "@lervo/repository-knowledge";

import { readAgentMemory } from "./agent-memory-store.js";
import { measureAgentMemoryUse, type AgentMemoryUse } from "./agent-memory-use.js";

const PAGE = 500;

/** The paths each commit changed; a commit Git cannot read is left out. */
export type ChangedPaths = (commits: readonly string[]) => Promise<ReadonlyMap<string, string[]>>;

export interface AgentMemoryReport {
  readonly since: string;
  readonly until: string;
  readonly corrections: AgentMemoryCorrections;
  readonly use: AgentMemoryUse;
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

/** When each memory entry's text first reached a session, from the delivery events. */
function firstTexts(storage: KnowledgeStoreStorage, until: string): Map<string, string> {
  const first = new Map<string, string>();
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({
      afterSeq,
      limit: PAGE,
      types: ["knowledge.delivery.recorded"],
    });
    for (const { payload } of page) {
      const { occurredAt, loadedMemory } = payload as {
        occurredAt?: unknown;
        loadedMemory?: unknown;
      };
      if (typeof occurredAt !== "string" || occurredAt >= until) continue;
      if (!Array.isArray(loadedMemory)) continue;
      for (const load of loadedMemory as ({ itemId?: unknown; form?: unknown } | null)[])
        if (typeof load?.itemId === "string" && load.form === "text" && !first.has(load.itemId))
          first.set(load.itemId, occurredAt);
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
  readonly changedPaths: ChangedPaths;
  readonly since: string;
  readonly until: string;
}): Promise<AgentMemoryReport> {
  const { since, until } = input;
  const seen = [...readWorks(input.project, until)].filter(
    ([, work]) => !work.review && work.resultAt !== null,
  );
  const paths = await input.changedPaths([
    ...new Set(seen.flatMap(([, work]) => [...work.commits])),
  ]);
  const works: CorrectedWorkInput[] = seen.map(([itemId, work]) => {
    const read = [...work.commits].filter((commit) => paths.has(commit));
    return {
      itemId,
      agentId: work.agentId,
      resultAt: work.resultAt!,
      paths: read.length === 0 ? null : [...new Set(read.flatMap((commit) => paths.get(commit)!))],
      correctedAt: work.correctedAt,
    };
  });
  const texts = firstTexts(input.knowledge, until);
  const lessons: LessonInput[] = (await readAgentMemory(input.knowledge, null)).entries.flatMap(
    ({ itemId, entry }) => {
      const firstTextAt = texts.get(itemId);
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
  return {
    since,
    until,
    corrections: measureAgentMemoryCorrections({ works, lessons, since, until }),
    use: await measureAgentMemoryUse(input.knowledge, { since, until }),
  };
}
