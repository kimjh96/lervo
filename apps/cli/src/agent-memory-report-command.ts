import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { AGENT_MEMORY_REPORT_LESSON_WORKS, type CorrectionRate } from "@lervo/repository-knowledge";
import {
  reportAgentMemory,
  type AgentMemoryReport,
  type ChangedPaths,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

const execute = promisify(execFile);

export const agentMemoryReportUsage =
  "  lervo agent memory report --since <time> [--until <time>] [--root <path>] [--json]";

/** An agent given this many lesson texts should have used one (the performance page). */
const TEXTS_THAT_SHOULD_BE_USED = 5;

class AgentMemoryReportUsageError extends Error {}

/**
 * The paths each commit changed, a merge's against its first parent, in one Git call. A commit
 * this clone does not have is left out, so its work is counted as unread, never as pathless.
 */
export function gitChangedPaths(root: string): ChangedPaths {
  return async (commits) => {
    const found = new Map<string, string[]>();
    if (commits.length === 0) return found;
    const { stdout } = await execute(
      "git",
      [
        "-C",
        root,
        "-c",
        "core.quotePath=false",
        "log",
        "--no-walk=unsorted",
        "--ignore-missing",
        "-m",
        "--first-parent",
        "--name-only",
        "--format=%x00%H",
        ...commits,
      ],
      { maxBuffer: 256 * 1024 * 1024, timeout: 120_000 },
    );
    for (const block of stdout.split("\0").slice(1)) {
      const [commit, ...paths] = block.split("\n").filter((line) => line !== "");
      if (commit === undefined) continue;
      found.set(commit, [...(found.get(commit) ?? []), ...paths]);
    }
    // A result may name a short commit; Git prints it in full.
    for (const commit of commits)
      if (!found.has(commit)) {
        const full = [...found.keys()].find((key) => key.startsWith(commit));
        if (full !== undefined) found.set(commit, found.get(full)!);
      }
    return found;
  };
}

function instant(value: string, option: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed))
    throw new AgentMemoryReportUsageError(`${option} is a date or an ISO 8601 time.`);
  return new Date(parsed).toISOString();
}

// Named in both outputs, so a reader never takes a measure the report does not compute for one
// that passed (pli_e0986999).
const NOT_MEASURED = ["delivery size", "delivery cost", "store size over time", "flatness"];

/** The window whose shares are the baseline before install (the performance page). */
const BASELINE_WINDOW = "--since 2026-12-03 --until 2026-12-05T10:15Z";

/** The share of lesson texts used that the performance page asks for. */
const USED_TARGET = 0.25;

const percent = (share: number | null) =>
  share === null ? "none" : `${(share * 100).toFixed(1)}%`;

const corrected = (rate: CorrectionRate) =>
  `${rate.corrected} of ${rate.works} (${percent(rate.share)})`;

const verdict = (met: boolean) => (met ? "met" : "missed");

/** Each line ends with its target from the performance page, judged only when there is enough. */
function withLessonTarget({ withLesson, beforeLesson }: AgentMemoryReport["corrections"]): string {
  const target = beforeLesson.share === null ? null : beforeLesson.share / 2;
  const goal = `target at most half the rate before (${percent(target)}) over ${AGENT_MEMORY_REPORT_LESSON_WORKS} or more works`;
  if (withLesson.works < AGENT_MEMORY_REPORT_LESSON_WORKS || withLesson.share === null)
    return `${goal}; too few works to judge`;
  if (target === null) return `${goal}; no work before the lessons to judge against`;
  return `${goal}: ${verdict(withLesson.share <= target)}`;
}

function text(report: AgentMemoryReport): string {
  const { corrections, use } = report;
  const lines = [
    `Agent memory report, ${report.since} to ${report.until} (ADR-0726).`,
    `Committed work corrected: ${corrected(corrections.all)}${corrections.pathsUnread === 0 ? "" : `; ${corrections.pathsUnread} with a commit Git could not read`}.`,
    `- With a lesson on its paths: ${corrected(corrections.withLesson)}; ${withLessonTarget(corrections)}.`,
    `- The same paths before their lessons: ${corrected(corrections.beforeLesson)}.`,
    `- Without a lesson: ${corrected(corrections.withoutLesson)}; reported beside the rate with a lesson, so a fall that is not memory's shows in both.`,
    `- Repeated on a path where the same worker was corrected before: ${corrections.repeated.repeated} of ${corrections.repeated.corrected} corrected works; target at most half the share of the baseline window, ${BASELINE_WINDOW}.`,
  ];
  const agents = Object.entries(use.byAgent);
  const loaded = agents.reduce((sum, [, count]) => sum + count.loaded, 0);
  const used = agents.reduce((sum, [, count]) => sum + count.used, 0);
  const unknown = agents.reduce((sum, [, count]) => sum + count.loadedUnacknowledged, 0);
  const share = loaded === 0 ? null : used / loaded;
  lines.push(
    `Lessons used: ${used} of ${loaded} texts loaded in acknowledged sessions (${percent(share)}); ${unknown} more in sessions that never acknowledged; target at least ${percent(USED_TARGET)}${share === null ? "; none loaded to judge" : `: ${verdict(share >= USED_TARGET)}`}.`,
  );
  const unused = agents.filter(
    ([, count]) => count.loaded >= TEXTS_THAT_SHOULD_BE_USED && count.used === 0,
  );
  lines.push(
    `- Agents given ${TEXTS_THAT_SHOULD_BE_USED} or more texts that used none: ${unused.length === 0 ? "none" : unused.map(([agent, count]) => `${agent} (${count.loaded})`).join(", ")}; target none: ${verdict(unused.length === 0)}.`,
  );
  lines.push(
    `Not measured yet, as delivery events do not record what they need: ${NOT_MEASURED.join(", ")}. Their targets are on the performance page.`,
  );
  return `${lines.join("\n")}\n`;
}

/** `lervo agent memory report`: the ADR-0726 measures over a window. */
export async function runAgentMemoryReportCommand(args: string[], io: CliIo): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        since: { type: "string" },
        until: { type: "string" },
        root: { type: "string" },
        json: { type: "boolean" },
      },
    });
    if (positionals.length !== 1 || values.since === undefined)
      throw new AgentMemoryReportUsageError("Specify report --since <time>.");
    const since = instant(values.since, "--since");
    const until =
      values.until === undefined ? new Date().toISOString() : instant(values.until, "--until");
    if (since >= until) throw new AgentMemoryReportUsageError("--since must come before --until.");
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const project = await openProjectStorage(roots.evidenceRoot);
    try {
      const knowledge = await openKnowledgeStoreStorage(roots.evidenceRoot);
      try {
        const report = await reportAgentMemory({
          project,
          knowledge,
          changedPaths: gitChangedPaths(roots.executionRoot),
          since,
          until,
        });
        io.stdout(
          json
            ? `${JSON.stringify({ schemaVersion: 1, ...report, notMeasured: NOT_MEASURED }, null, 2)}\n`
            : text(report),
        );
        return 0;
      } finally {
        await knowledge.close();
      }
    } finally {
      await project.close();
    }
  } catch (error) {
    if (error instanceof AgentMemoryReportUsageError || error instanceof TypeError) {
      io.stderr(`${error.message}\n${agentMemoryReportUsage}\n`);
      return 1;
    }
    writeCommandError(io, error, { json });
    return 1;
  }
}
