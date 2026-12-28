import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_CORRECTION_TARGET,
  AGENT_MEMORY_FLATNESS,
  AGENT_MEMORY_JUDGED_WEEKS,
  AGENT_MEMORY_REPORT_MINIMUM,
  AGENT_MEMORY_SELECTION_P95_MICROSECONDS,
  AGENT_MEMORY_TEXTS_THAT_SHOULD_BE_USED,
  AGENT_MEMORY_USED_TARGET,
  type AgentMemoryTargets,
  type AgentMemoryVerdict,
  type CorrectionRate,
  type RepeatedMistakes,
} from "@lervo/repository-knowledge";
import {
  reportAgentMemory,
  type AgentMemoryReport,
  type ChangedPaths,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { REPEATED_MISTAKE_BASELINE } from "./repeated-mistake-baseline.js";
import type { RepeatedMistakeJudging } from "./repeated-mistake-judging.js";
import { repeatedMistakesOf } from "./repeated-mistake-window.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { openTurnJudgmentAsk, type OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import type { CliIo } from "./types.js";

const execute = promisify(execFile);

export const agentMemoryReportUsage =
  "  lervo agent memory report --since <time> [--until <time>] [--judge] [--root <path>] [--json]";

class AgentMemoryReportUsageError extends CommandUsageError {}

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
// that passed: no event records how long a whole hook ran, so this report cannot compare a window with
// the delivery cost baseline; `lervo terminal hook-times` reports each day from the context server.
const NOT_MEASURED = ["whole hook p95 against its baseline"];

const percent = (share: number | null) =>
  share === null ? "none" : `${(share * 100).toFixed(1)}%`;

const corrected = (rate: CorrectionRate) =>
  `${rate.corrected} of ${rate.works} (${percent(rate.share)})`;

const milliseconds = (microseconds: number | null) =>
  microseconds === null ? "none" : `${(microseconds / 1000).toFixed(1)} ms`;

const signed = (count: number) => (count < 0 ? `${count}` : `+${count}`);

/** Delivery size, selection cost, store size by week, and flatness, one line each. */
function deliveryLines(targets: AgentMemoryTargets): string[] {
  const { size, cost, store, flatness } = targets;
  const minimum = AGENT_MEMORY_REPORT_MINIMUM;
  const weeks = AGENT_MEMORY_JUDGED_WEEKS;
  const triggers = size.triggers
    .map(
      ({ trigger, budget, deliveries, over, max }) =>
        `${trigger} ${deliveries === 0 ? "none" : `at most ${max} of ${budget}`} (${deliveries}${over === 0 ? "" : `, ${over} over`})`,
    )
    .join(", ");
  const weekly = store.weeks
    .map(
      (week, at) =>
        `week ${at + 1} ${week.entries} entries, ${week.bytes} bytes (${signed(week.growthBytes)})`,
    )
    .join("; ");
  const flat = flatness.measures
    .map(
      ({ measure, week1, week4 }) =>
        `${measure} ${week1.p95 ?? "none"} to ${week4.p95 ?? "none"} (${week1.samples} and ${week4.samples} samples)`,
    )
    .join(", ");
  return [
    `Memory characters per delivery: ${triggers}; ${judged(
      "target every delivery within its budget",
      size.verdict,
      `fewer than ${minimum} deliveries with memory`,
    )}.`,
    `Memory selection per hook at p95: ${milliseconds(cost.wallP95)} wall, ${milliseconds(cost.cpuP95)} CPU, over ${cost.hooks} timed hooks; only tool hooks are timed, and CPU counts every thread of the hook process but no Git child process; ${judged(
      `target at most ${milliseconds(AGENT_MEMORY_SELECTION_P95_MICROSECONDS)} each`,
      cost.verdict,
      `fewer than ${minimum} timed hooks`,
    )}.`,
    `Live agent memory by week from --since: ${weekly === "" ? "no full week yet" : weekly}; ${store.notices} growth notices; ${judged(
      `target week ${weeks} growth at most a quarter of week 1's (${store.target ?? "none"} bytes), with no growth notice`,
      store.verdict,
      `fewer than ${weeks} full weeks`,
    )}.`,
    `Week ${weeks} against week 1 at p95: ${flat}; ${judged(
      `target week ${weeks} at most ${percent(AGENT_MEMORY_FLATNESS)} above week 1`,
      flatness.verdict,
      `fewer than ${weeks} full weeks or ${minimum} samples in week 1 or ${weeks} of a measure`,
    )}.`,
  ];
}

/** Each line ends with its target and its verdict; one not judged says why (the performance page). */
function judged(
  goal: string,
  verdict: AgentMemoryVerdict,
  tooFew: string,
  noBaseline = "",
): string {
  if (verdict === "too_few") return `${goal}; ${tooFew}, so not judged`;
  if (verdict === "no_baseline") return `${goal}; ${noBaseline}, so not judged`;
  if (verdict === "undecided")
    return `${goal}; the corrections without an answer could turn it either way, so not judged`;
  return `${goal}: ${verdict}`;
}

/** The repeated mistakes: how many are judged, and what is unknown of the rest. */
function repeatedLine(
  { corrections, judged: answered, repeated, undecided, least, most, outcomes }: RepeatedMistakes,
  target: AgentMemoryTargets["repeated"],
  baseline: AgentMemoryReport["baseline"],
): string {
  const minimum = AGENT_MEMORY_REPORT_MINIMUM;
  return `- Repeated a mistake its agent was corrected for on other work: ${repeated} of ${answered} judged corrections (${percent(target.share)}); of ${corrections} corrections, ${outcomes.first} had none before them and ${undecided} have no answer (${outcomes.no_reason} without kept words, ${outcomes.unjudged} not judged, ${outcomes.unknown + outcomes.unquoted} unclear), so the share lies between ${percent(least)} and ${percent(most)}; ${judged(
    `target at most ${percent(AGENT_MEMORY_CORRECTION_TARGET)} of the baseline's ${percent(target.baselineShare)} (${percent(target.target)}), from ${baseline.repeated.judged} judged corrections in ${baseline.since} to ${baseline.until}`,
    target.verdict,
    `fewer than ${minimum} judged corrections`,
    `fewer than ${minimum} judged corrections in the baseline window`,
  )}.`;
}

/** The report as lines of text; exported so each verdict's wording is tested on its own. */
export function formatAgentMemoryReport(report: AgentMemoryReport): string {
  const { corrections, targets, baseline } = report;
  const minimum = AGENT_MEMORY_REPORT_MINIMUM;
  const { used, unusedAgents } = targets;
  const lines = [
    `Agent memory report, ${report.since} to ${report.until} (ADR-0726).`,
    `Committed work corrected: ${corrected(corrections.all)}${corrections.pathsUnread === 0 ? "" : `; ${corrections.pathsUnread} with a commit Git could not read`}.`,
    `- With a lesson on its paths: ${corrected(corrections.withLesson)}; ${judged(
      `target at most ${percent(AGENT_MEMORY_CORRECTION_TARGET)} of the rate before (${percent(targets.withLesson.target)})`,
      targets.withLesson.verdict,
      `fewer than ${minimum} works with a lesson`,
      `fewer than ${minimum} works on the same paths before the lessons`,
    )}.`,
    `- The same paths before their lessons: ${corrected(corrections.beforeLesson)}.`,
    `- Without a lesson: ${corrected(corrections.withoutLesson)}; reported beside the rate with a lesson, so a fall that is not memory's shows in both.`,
    repeatedLine(report.repeated, targets.repeated, baseline),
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
    ...deliveryLines(targets),
    `Not measured, as no event records how long a whole hook ran: ${NOT_MEASURED.join(", ")}. Its target is on the performance page; lervo terminal hook-times reports each day.`,
  ];
  return `${lines.join("\n")}\n`;
}

/** The code of a `--judge` run that left corrections without a verdict. */
const JUDGING_INCOMPLETE = "repeated_mistake_judging_incomplete";

const judgingLine = ({ asked, answered, failed }: RepeatedMistakeJudging) =>
  `${JUDGING_INCOMPLETE}: Judged ${answered} of ${asked} open corrections; ${failed} calls gave no answer that reads and ${asked - answered - failed} were not made. The verdicts so far are kept, so the same command goes on with the rest once the provider answers.\n`;

/** `lervo agent memory report`: the ADR-0726 measures over a window. */
export async function runAgentMemoryReportCommand(
  args: string[],
  io: CliIo,
  openAsk: OpenTurnJudgmentAsk = openTurnJudgmentAsk,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        since: { type: "string" },
        until: { type: "string" },
        judge: { type: "boolean" },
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
        const { repeated, judging } = await repeatedMistakesOf(
          project,
          { since, until },
          values.judge === true ? openAsk : null,
        );
        if (judging !== null && judging.answered < judging.asked) io.stderr(judgingLine(judging));
        const report = await reportAgentMemory({
          project,
          knowledge,
          root: project.paths.repositoryRoot,
          changedPaths: gitChangedPaths(roots.executionRoot),
          repeated,
          baseline: REPEATED_MISTAKE_BASELINE,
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
    writeCommandError(io, error, { json, usage: agentMemoryReportUsage });
    return 1;
  }
}
