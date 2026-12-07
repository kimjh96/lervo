import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_REPORT_MINIMUM,
  AGENT_MEMORY_TEXTS_THAT_SHOULD_BE_USED,
  AGENT_MEMORY_USED_TARGET,
  type AgentMemoryVerdict,
  type CorrectionRate,
} from "@lervo/repository-knowledge";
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

const percent = (share: number | null) =>
  share === null ? "none" : `${(share * 100).toFixed(1)}%`;

const corrected = (rate: CorrectionRate) =>
  `${rate.corrected} of ${rate.works} (${percent(rate.share)})`;

/** Each line ends with its target and its verdict; one not judged says why (the performance page). */
function judged(
  goal: string,
  verdict: AgentMemoryVerdict,
  tooFew: string,
  noBaseline = "",
): string {
  if (verdict === "too_few") return `${goal}; ${tooFew}, so not judged`;
  if (verdict === "no_baseline") return `${goal}; ${noBaseline}, so not judged`;
  return `${goal}: ${verdict}`;
}

/** The report as lines of text; exported so each verdict's wording is tested on its own. */
export function formatAgentMemoryReport(report: AgentMemoryReport): string {
  const { corrections, targets, baseline } = report;
  const minimum = AGENT_MEMORY_REPORT_MINIMUM;
  const { repeated, used, unusedAgents } = targets;
  const lines = [
    `Agent memory report, ${report.since} to ${report.until} (ADR-0726).`,
    `Committed work corrected: ${corrected(corrections.all)}${corrections.pathsUnread === 0 ? "" : `; ${corrections.pathsUnread} with a commit Git could not read`}.`,
    `- With a lesson on its paths: ${corrected(corrections.withLesson)}; ${judged(
      `target at most half the rate before (${percent(targets.withLesson.target)})`,
      targets.withLesson.verdict,
      `fewer than ${minimum} works with a lesson`,
      `fewer than ${minimum} works on the same paths before the lessons`,
    )}.`,
    `- The same paths before their lessons: ${corrected(corrections.beforeLesson)}.`,
    `- Without a lesson: ${corrected(corrections.withoutLesson)}; reported beside the rate with a lesson, so a fall that is not memory's shows in both.`,
    `- Repeated on a path where the same worker was corrected before: ${corrections.repeated.repeated} of ${corrections.repeated.corrected} corrected works (${percent(repeated.share)}); ${judged(
      `target at most half the baseline's ${percent(repeated.baselineShare)} (${percent(repeated.target)}), from ${baseline.repeated.repeated} of ${baseline.repeated.corrected} in ${baseline.since} to ${baseline.until}`,
      repeated.verdict,
      `fewer than ${minimum} corrected works`,
      `fewer than ${minimum} corrected works in the baseline window`,
    )}.`,
    `Lessons used: ${used.used} of ${used.delivered} texts delivered (${percent(used.share)}); a text in a session that never acknowledged counts as not used; ${judged(
      `target at least ${percent(AGENT_MEMORY_USED_TARGET)}`,
      used.verdict,
      `fewer than ${minimum} texts delivered`,
    )}.`,
    `- Agents given ${AGENT_MEMORY_TEXTS_THAT_SHOULD_BE_USED} or more texts that used none: ${unusedAgents.agents.length === 0 ? "none" : unusedAgents.agents.map(({ agentId, delivered }) => `${agentId} (${delivered})`).join(", ")}, of ${unusedAgents.received}; ${judged(
      "target none",
      unusedAgents.verdict,
      `no agent was given ${AGENT_MEMORY_TEXTS_THAT_SHOULD_BE_USED} texts`,
    )}.`,
    `Not measured yet, as delivery events do not record what they need: ${NOT_MEASURED.join(", ")}. Their targets are on the performance page.`,
  ];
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
            : formatAgentMemoryReport(report),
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
