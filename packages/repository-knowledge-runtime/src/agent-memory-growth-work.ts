import type { ProjectStorage } from "@lervo/project-storage";
import {
  lervoAsks,
  lervoCloses,
  lervoOpenRecord,
  partyGone,
  planItemId,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";

import { baseRef, git } from "./agent-memory-git.js";
import { GROWING_WEEKS } from "./agent-memory-growth-weeks.js";
import { moveWork, readWorkLedger } from "./work-record-store.js";

/**
 * ADR-0726 decision 4, as amended: memory that grew four weeks in a row means a way out stopped
 * working, so Lervo asks the agent that maintains the ways out to fix it, with Lervo as requester
 * and no product owner or lead in between, and closes that work once a later week ends without
 * growing. The growth check judges; this module only opens and closes the records.
 */

/**
 * The oldest event schema whose every reader knows the Lervo party. Lervo party readers shipped in
 * 0.91.0 and schema 24 readers in 0.93.0, so a repository writing 24 or later can roll back only to
 * a release that reads a record Lervo requested (ADR-0759).
 */
export const LERVO_PARTY_EVENT_SCHEMA_VERSION = 24;

/** The ways out, merge by subject, supersede, and retire, as files of this repository. */
export const AGENT_MEMORY_WAY_OUT_PATHS = [
  "packages/repository-knowledge/src/agent-memory-entry.ts",
  "packages/repository-knowledge/src/agent-memory-unmerged.ts",
  "packages/repository-knowledge-runtime/src/agent-memory-store.ts",
  "packages/repository-knowledge-runtime/src/agent-memory-supersede.ts",
  "packages/repository-knowledge-runtime/src/agent-memory-unused.ts",
  "packages/repository-knowledge-runtime/src/agent-memory-paths-gone.ts",
  "packages/repository-knowledge-runtime/src/agent-memory-reverts.ts",
] as const;

/** How many base-branch commits that changed a way out are searched for finished work. */
const COMMITS_SEARCHED = 200;

/** What happened to one agent's growth work this step, as `growth.json` keeps it. */
export type GrowthWorkOutcome =
  /**
   * `handed`: the open record's worker was gone, so it went to the maintainer named now.
   * `returned`: its worker gave a result before this week, and the memory still grew, so the record
   * went back to that worker.
   */
  | {
      readonly status: "opened" | "open" | "handed" | "returned" | "closed";
      readonly itemId: string;
    }
  /** Readers older than the Lervo party may still read this repository's events. */
  | { readonly status: "readers_behind" }
  /** No finished work on the base branch changed a way out: the notice stays the only record. */
  | { readonly status: "no_maintainer" }
  /** Git could not say which commits changed a way out; the next step asks again. */
  | { readonly status: "maintainer_unknown"; readonly code: string }
  | { readonly status: "failed"; readonly code: string };

/** The record's title, by which the open record of an agent's growth is found again. */
export function growthWorkTitle(agentId: string): string {
  return `Memory of ${agentId} grew ${GROWING_WEEKS} weeks running: a way out (merge, supersede, retire) stopped working`;
}

function growthDoneWhen(agentId: string, week: string): string {
  return `A later week of ${agentId}'s live memory does not grow; Lervo closes this then. Subjects and why each stayed: growth.json, notice agent_memory_growing:${agentId}:${week}`;
}

/**
 * The agent whose finished work last changed a way out on the base branch, in the conversation it
 * finished that work in; `null` when no finished work did. Work is finished once it gave a result:
 * the requester taking it changes nothing. A review names the commit it read, not one it made, so
 * it is passed over, as is work whose agent or conversation is gone. A Git that cannot answer is
 * said, not read as nobody.
 */
export async function wayOutMaintainer(
  root: string,
  ledger: WorkLedger,
): Promise<{ readonly agent: WorkAgent | null } | { readonly failed: string }> {
  const base = await baseRef(root);
  if (base === null) return { failed: "no_base_branch" };
  const log = await git(root, [
    "log",
    "--format=%H",
    `--max-count=${COMMITS_SEARCHED}`,
    base,
    "--",
    ...AGENT_MEMORY_WAY_OUT_PATHS,
  ]);
  if (!log.ok) return { failed: "git_log_failed" };
  const finished = [...ledger.records.values()].filter(
    (record) =>
      record.result?.commit != null && record.reviews === null && !partyGone(ledger, record.worker),
  );
  for (const commit of log.out.split("\n").filter((line) => line !== "")) {
    const record = finished.find(({ result }) => result!.commit === commit);
    if (record !== undefined) return { agent: record.worker };
  }
  return { agent: null };
}

/** Whether a move on a record already open sent it back to its worker or handed it over. */
const changedBy = (move: Extract<WorkMove, { ok: true }>): "returned" | "handed" =>
  move.events.some(
    (event) => event.type === "plan.work.changed" && event.payload.cause === "returned",
  )
    ? "returned"
    : "handed";

const failure = (error: unknown): GrowthWorkOutcome => ({
  status: "failed",
  code: (error instanceof Error ? error.message : String(error)).slice(0, 200),
});

/**
 * Opens a record for each growing agent that has none open, and closes the open record of each
 * agent whose memory the growth check found level. Each agent's outcome is returned; a failure for one
 * leaves the others to go on, and the next step tries it again.
 */
export async function moveGrowthWork(input: {
  readonly storage: ProjectStorage;
  readonly root: string;
  readonly week: string;
  readonly growing: readonly string[];
  readonly level: readonly string[];
  readonly now: Date;
}): Promise<Record<string, GrowthWorkOutcome>> {
  const outcomes: Record<string, GrowthWorkOutcome> = {};
  if (input.growing.length + input.level.length === 0) return outcomes;
  const now = input.now.toISOString();
  if ((input.storage.writableEventSchemaVersion ?? 1) < LERVO_PARTY_EVENT_SCHEMA_VERSION) {
    for (const agentId of input.growing) outcomes[agentId] = { status: "readers_behind" };
    return outcomes;
  }
  for (const agentId of input.level) {
    try {
      const move = moveWork(
        input.storage,
        (ledger) => lervoCloses(ledger, growthWorkTitle(agentId)),
        {
          now,
        },
      );
      if (move.ok && move.events.length > 0)
        outcomes[agentId] = { status: "closed", itemId: move.itemId };
    } catch (error) {
      outcomes[agentId] = failure(error);
    }
  }
  if (input.growing.length === 0) return outcomes;
  const maintainer = await wayOutMaintainer(input.root, readWorkLedger(input.storage));
  for (const agentId of input.growing) {
    if ("failed" in maintainer) {
      outcomes[agentId] = { status: "maintainer_unknown", code: maintainer.failed };
      continue;
    }
    const to = maintainer.agent;
    if (to === null) {
      outcomes[agentId] = { status: "no_maintainer" };
      continue;
    }
    try {
      const title = growthWorkTitle(agentId);
      let held = false;
      const move = moveWork(
        input.storage,
        (ledger) => {
          held = lervoOpenRecord(ledger, title) !== undefined;
          return lervoAsks(ledger, {
            itemId: planItemId(`agent_memory_growing:${agentId}:${input.week}`),
            to,
            title,
            doneWhen: growthDoneWhen(agentId, input.week),
            now,
            since: `${input.week}T00:00:00.000Z`,
          });
        },
        { now },
      );
      outcomes[agentId] = !move.ok
        ? { status: "failed", code: move.code }
        : {
            status: move.events.length === 0 ? "open" : !held ? "opened" : changedBy(move),
            itemId: move.itemId,
          };
    } catch (error) {
      outcomes[agentId] = failure(error);
    }
  }
  return outcomes;
}
