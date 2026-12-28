// `lervo knowledge decisions [keep]` (ADR-0930): what the comparison of decision records found, and
// an agent's answer that two records can both be followed as written.
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  checkoutDecisionComparisons,
  decisionComparisonReport,
  decisionRecordAt,
  decisionRestartText,
  decisionTextHash,
  decisionUnlistedText,
  openDecisionComparisonStore,
  reportedDecisionPaths,
  type CheckoutDecisionComparisons,
  type DecisionComparisonReport,
  type DecisionComparisonStore,
  type UndeclaredDecisionDifference,
  type UnknownDecisionComparison,
} from "@lervo/repository-knowledge";
import { readDefaultBranchFiles } from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import {
  checkoutText,
  restoreDecisionRequests,
  type DecisionRequestsState,
} from "./decision-comparison-checkout.js";
import { retriedStatusChecks } from "./decision-status-checkout.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

const usage = `  lervo knowledge decisions [--root <path>] [--json]
  lervo knowledge decisions keep <new-record> <older-record> --reason <text> [--root <path>] [--json]`;

const NOTHING = "Lervo has compared no decision record in this repository.\n";

function differenceText({ recordPath, pair }: UndeclaredDecisionDifference): string {
  return `  ${recordPath} differs from ${pair.older}\n    older: "${pair.olderQuote}"\n    new: "${pair.newQuote}"\n    why: ${pair.why}`;
}

function unknownText({ path, older, reason }: UnknownDecisionComparison): string {
  return `  unknown: ${path} and ${older ?? "older records"}: ${reason}`;
}

/** What this checkout's own records are known to be compared with, and whether that is all. */
type OwnDecisionComparisons = CheckoutDecisionComparisons & { requests: DecisionRequestsState };

function reportText(report: DecisionComparisonReport, own: OwnDecisionComparisons): string {
  const { pairs } = report;
  const lines = [
    `Merged decision records compared: ${report.compared} of ${report.records}; ${report.unanswered} ended with a part unknown, ${report.records - report.compared - report.unanswered} not compared yet.`,
    `Pairs: ${pairs.differs} differ, ${pairs.same} agree, ${pairs.unknown} unknown, ${pairs.picked + pairs.differs_once} waiting for an answer.`,
    `Kept as both followable: ${report.kept}. Older records left out of a full list: ${report.leftOut}.`,
    `Cost: ${report.calls} calls, ${report.tokens} tokens${report.unmeasuredCalls === 0 ? "" : `, without ${report.unmeasuredCalls} calls whose tokens are unknown`}.`,
    ...report.unfinished.map(({ path, reason }) => `Not compared: ${path} [${reason}]`),
    ...(report.restartedAt === null ? [] : [decisionRestartText(report.restartedAt)]),
    `This checkout's new decisions: ${own.differences.length} undeclared differences, ${own.unknown.length} unknown, ${own.waiting.length} not compared yet.`,
    ...own.differences.map(differenceText),
    ...own.unknown.map(unknownText),
    ...own.waiting.map(
      ({ path, reason }) => `  waiting: ${path}${reason === null ? "" : ` [${reason}]`}`,
    ),
    ...(own.requests === "unlisted" ? [decisionUnlistedText()] : []),
    `Merged decisions: ${report.differences.length} undeclared differences, ${report.unknown.length} unknown.`,
    ...report.differences.map(differenceText),
    ...report.unknown.map(unknownText),
  ];
  return `${lines.join("\n")}\n`;
}

/** Records the answer for the pair as both files state it now. */
function keep(
  store: DecisionComparisonStore,
  root: string,
  [recordPath, older]: readonly [string, string],
  reason: string,
  now: Date,
): void {
  const record = decisionRecordAt(recordPath, (path) => checkoutText(root, path));
  if (record === null) throw new Error(`${recordPath} cannot be read.`);
  const pair = store
    .pairs(decisionTextHash(record.content, record.adr))
    .find((entry) => entry.older === older && entry.state === "differs");
  if (pair === undefined)
    throw new Error(
      `[decision_difference_missing] Lervo has found no difference between ${recordPath} as it is now and ${older}.`,
    );
  store.keep({
    older,
    olderQuote: pair.olderQuote,
    newQuote: pair.newQuote,
    recordPath,
    reason,
    keptAt: now.toISOString(),
  });
}

export async function runKnowledgeDecisions(
  args: string[],
  io: CliIo,
  now: Date = new Date(),
): Promise<number> {
  const json = args.includes("--json");
  let store: DecisionComparisonStore | null = null;
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        reason: { type: "string" },
      },
    });
    const [action, ...names] = positionals;
    const reason = values.reason?.trim() ?? "";
    if (action === undefined ? values.reason !== undefined : action !== "keep")
      throw new CommandUsageError("knowledge decisions takes no action, or keep with --reason.");
    if (action === "keep" && (names.length !== 2 || reason === ""))
      throw new CommandUsageError(
        "knowledge decisions keep takes the new record, the older record, and --reason.",
      );
    const root = resolve(io.cwd, values.root ?? ".");
    const { evidenceRoot, executionRoot } = await resolveTerminalRoots(root);
    store = openDecisionComparisonStore(evidenceRoot, "existing", { now });
    if (action === "keep") {
      const [recordPath, older] = names.map((name) =>
        relative(executionRoot, resolve(root, name)).split("\\").join("/"),
      ) as [string, string];
      if (store === null) throw new Error(NOTHING.trim());
      keep(store, executionRoot, [recordPath, older], reason, now);
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, recordPath, older, reason })}\n`
          : `Kept ${recordPath} and ${older} as both followable.\n`,
      );
      return 0;
    }
    // ADR-0995: the branch checks that pushes and merges here went on without, made again now.
    const statusChecks = await retriedStatusChecks(executionRoot);
    if (statusChecks !== null && !json) io.stdout(`${statusChecks}\n`);
    if (store === null) {
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, status: "not_compared", statusChecks })}\n`
          : NOTHING,
      );
      return 0;
    }
    const requests = await restoreDecisionRequests({
      store,
      checkout: executionRoot,
      upTo: "staged",
      now,
    });
    const merged = await readDefaultBranchFiles(evidenceRoot, reportedDecisionPaths(store));
    const report = decisionComparisonReport(store, (path) => merged.get(path) ?? null);
    const checkout: OwnDecisionComparisons = {
      ...checkoutDecisionComparisons({
        store,
        checkout: executionRoot,
        read: (path) => checkoutText(executionRoot, path),
      }),
      requests,
    };
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, status: "compared", ...report, checkout, statusChecks }, null, 2)}\n`
        : reportText(report, checkout),
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json, usage });
    return 1;
  } finally {
    store?.close();
  }
}
