// `lervo knowledge rules violations [--agent <agent-id>] [--since <time>]` (ADR-0738, "The audit
// view"): reads what `rule-violations-report.ts` reports from and prints it.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  readSendBackRecords,
  readTurnJudgments,
  readUnrecordedTurnJudgments,
  readWrittenRecords,
  TURN_JUDGMENT_RETENTION_MS,
} from "@lervo/repository-knowledge-runtime";
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { ownerRuleStandings } from "./ended-owner-rules.js";
import { readRuleBreakReach } from "./rule-break-reach.js";
import { sendBackSummary } from "./rule-send-back-report.js";
import { settledReads } from "./settled-reads.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { countedOnlyRuleIds } from "./turn-judgment-rules.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import type { CliIo } from "./types.js";
import { writtenBreakSummary } from "./written-break-report.js";
import { unjudgedCommits } from "./written-unjudged-commits.js";
import { formatRuleViolations, ruleViolationsReport } from "./rule-violations-report.js";

/** An ISO time, or a span back from `now` such as `6h` or `2d`. */
export function violationsSince(value: string | undefined, now: Date): Date {
  if (value === undefined) return new Date(now.getTime() - TURN_JUDGMENT_RETENTION_MS);
  const span = /^(\d+)([hd])$/u.exec(value);
  if (span !== null)
    return new Date(now.getTime() - Number(span[1]) * (span[2] === "h" ? 3_600_000 : 86_400_000));
  const at = Date.parse(value);
  if (!Number.isFinite(at))
    throw new CommandUsageError("--since takes an ISO time or a span such as 6h or 2d.");
  return new Date(at);
}

/** `lervo knowledge rules violations [--agent <agent-id>] [--since <time>] [--root <path>] [--json]`. */
export async function runKnowledgeRuleViolations(args: string[], io: CliIo): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        agent: { type: "string" },
        since: { type: "string" },
        root: { type: "string" },
        json: { type: "boolean" },
      },
    });
    const now = new Date();
    const since = violationsSince(values.since, now);
    // The record is the host's: a linked worktree reads the registered checkout's.
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const agentId = values.agent ?? null;
    const [entries, unrecorded, countedRules, sendBacks, writtenBreaks] = await settledReads([
      readTurnJudgments(roots.evidenceRoot, now),
      readUnrecordedTurnJudgments(roots.evidenceRoot, now, now.getTime() - since.getTime()),
      countedOnlyRuleIds({
        evidenceRoot: roots.evidenceRoot,
        executionRoot: roots.executionRoot,
        now,
      }),
      agentId === null
        ? readSendBackRecords(roots.evidenceRoot, since).then((read) =>
            sendBackSummary(read, since),
          )
        : Promise.resolve(null),
      agentId === null
        ? readWrittenRecords(roots.evidenceRoot, since).then(async (read) =>
            writtenBreakSummary(
              read,
              since,
              await unjudgedCommits(roots.evidenceRoot, read.records, since),
            ),
          )
        : Promise.resolve(null),
    ]);
    const reach = await readRuleBreakReach({
      root: roots.evidenceRoot,
      entries,
      since,
      agentId,
      now,
    });
    const standing = await ownerRuleStandings(
      roots.evidenceRoot,
      entries.flatMap((entry) =>
        [...entry.violations, ...(entry.afterHold?.violations ?? [])].map(({ ruleId }) => ruleId),
      ),
    );
    const report = ruleViolationsReport({
      entries,
      unrecorded: unrecorded.filter((note) => agentId === null || note.agentId === agentId).length,
      since,
      agentId,
      now,
      countedRules,
      sendBacks,
      writtenBreaks,
      reach,
      standing,
    });
    io.stdout(json ? `${JSON.stringify(report, null, 2)}\n` : formatRuleViolations(report));
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json, usage: knowledgeUsage });
    return 1;
  }
}
