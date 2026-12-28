// `lervo knowledge rules breaks` (ADR-1041): the told breaks of committed text in this checkout that
// still await a correction or an answer, with the ID each answer names. It reads and marks nothing.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  openWrittenBreaks,
  readWrittenRecord,
  unansweredWrittenBreaks,
  type OpenWrittenBreaks,
  type WrittenBreak,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { ownerRuleStandings, type OwnerRuleStanding } from "./ended-owner-rules.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";
import { openBreaksText } from "./written-break-words.js";
import { writtenLinesNow } from "./written-checkout.js";

const NONE: OpenWrittenBreaks = { open: [], elsewhere: 0, untold: 0 };

interface Listed {
  found: OpenWrittenBreaks;
  standing: (ruleId: string) => OwnerRuleStanding;
}

async function openBreaksNow(roots: {
  evidenceRoot: string;
  executionRoot: string;
}): Promise<Listed> {
  const record = await readWrittenRecord(roots.evidenceRoot, roots.executionRoot);
  if (record === null) return { found: NONE, standing: () => "unknown" };
  const told = unansweredWrittenBreaks(record);
  const look = await writtenLinesNow(roots.executionRoot, told, record.outside);
  const standing = await ownerRuleStandings(roots.evidenceRoot, [
    ...new Set(told.map(({ ruleId }) => ruleId)),
  ]);
  const ended = (ruleId: string) => standing(ruleId) === "ended";
  return { found: openWrittenBreaks(record, { ...look, ended }), standing };
}

/** One listed break as JSON: what an answer or a correction needs of it. */
const listed = (
  { id, ruleId, rule, path, commit, quote, reason, deliveredAt, leftOut }: WrittenBreak,
  standing: Listed["standing"],
) => ({
  id,
  ruleId,
  rule,
  ruleStanding: standing(ruleId),
  path,
  commit,
  quote,
  reason,
  deliveredAt,
  leftOut: leftOut === true,
});

export async function runKnowledgeRuleBreaks(args: string[], io: CliIo): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: { root: { type: "string" }, json: { type: "boolean" } },
    });
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const { found, standing } = await openBreaksNow(roots);
    const open = found.open.map((item) => listed(item, standing));
    io.stdout(
      json
        ? `${JSON.stringify({ ...found, open }, null, 2)}\n`
        : `${openBreaksText(found, standing)}\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json, usage: knowledgeUsage });
    return 1;
  }
}
