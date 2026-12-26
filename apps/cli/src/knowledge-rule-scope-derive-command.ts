// `lervo knowledge rules derive <rule-id> --provider <codex|claude>` (ADR-0729, "Placed where the
// rule is written"): derives a stored rule's scope now, in the foreground, as the resident's next
// cycle would, and publishes the decision. A rule already stored never waits for the resident's
// admitted call to be placed. A rule the resident would not derive now is left as it is, except one
// whose scope Lervo took back, which only this command decides again (ADR-0994).
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { KNOWLEDGE_RULE_UNSURE_RETRY_DAYS } from "@lervo/repository-knowledge";
import {
  deriveKnowledgeRuleScopeNow,
  knowledgeRuleScopePlacementReport,
  type KnowledgeRuleScopePlacement,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import type { AskKnowledgeRuleScope } from "./knowledge-rule-scope-ask.js";
import { SCOPE_TAKEN_BACK } from "./knowledge-rule-scope-taken-back.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

function describe(
  ruleId: string,
  placement: KnowledgeRuleScopePlacement,
  version: number | null,
): string {
  const at =
    version === null ? "the store already held this decision" : `Lervo knowledge v${version}`;
  const undo = `Undo with lervo knowledge rules restore ${ruleId} --scope.\n`;
  switch (placement.status) {
    case "placed": {
      const { derivation } = placement.write;
      if (derivation.outcome !== "derived")
        return `The derivation of owner rule ${ruleId} was unsure (${derivation.reasonIds.join(", ")}); it applies to every action and is not placed in every_reply (${at}). The knowledge resident derives it again on the usual terms.\n${undo}`;
      return derivation.reach === "every_reply"
        ? `Placed owner rule ${ruleId} in every_reply (${at}).\n${undo}`
        : `Narrowed owner rule ${ruleId} to what it governs (${at}); lervo knowledge rules show ${ruleId} prints it.\n${undo}`;
    }
    case "stated":
      return `Owner rule ${ruleId} states its own scope, which no derivation replaces. Nothing changed.\n`;
    case "kept":
      return placement.due === null
        ? `Owner rule ${ruleId} already has a current scope decision. Nothing changed.\n`
        : `Owner rule ${ruleId} was derived before (${placement.due}); it is derived again only ${KNOWLEDGE_RULE_UNSURE_RETRY_DAYS} days after its last attempt, and a judgment only once its inputs change. Nothing changed.\n`;
    case "not_placed":
      if (placement.reason === "scope_taken_back") return SCOPE_TAKEN_BACK.duringDerivation(ruleId);
      if (placement.reason === "search_failed")
        return `Lervo could not search the repository for what the scope of owner rule ${ruleId} leaves out (search_failed). Nothing changed; the knowledge resident derives it.\n`;
      return placement.reason === "rule_changed"
        ? `Owner rule ${ruleId} changed or left the store while it was derived, so its decision was not stored. Nothing changed; the knowledge resident derives its current text.\n`
        : `The derivation of owner rule ${ruleId} gave no answer. Nothing changed; the knowledge resident derives it.\n`;
    default:
      return placement satisfies never;
  }
}

/** `lervo knowledge rules derive <rule-id> --provider <codex|claude> [--root <path>] [--json]`. */
export async function runKnowledgeRuleScopeDerive(
  args: string[],
  io: CliIo,
  ask: AskKnowledgeRuleScope | undefined,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        provider: { type: "string" },
        json: { type: "boolean" },
      },
    });
    const [ruleId] = positionals;
    if (ruleId === undefined || positionals.length !== 1)
      throw new Error("Scope derivation requires one rule ID.");
    if (values.provider !== "codex" && values.provider !== "claude")
      throw new Error("Scope derivation requires --provider codex or --provider claude.");
    if (ask === undefined) throw new Error("The rule scope derivation call is unavailable.");
    // The rule's scope is the project's: a linked worktree derives it from the registered checkout.
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const { placement, version } = await deriveKnowledgeRuleScopeNow({
      repositoryRoot: roots.evidenceRoot,
      ruleId,
      ask: ask(values.provider),
      now: new Date(),
    });
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, ruleId, version, scope: knowledgeRuleScopePlacementReport(placement), ...(placement.status === "kept" ? { due: placement.due } : {}) }, null, 2)}\n`
        : describe(ruleId, placement, version),
    );
    return placement.status === "not_placed" ? 1 : 0;
  } catch (error) {
    writeCommandError(io, error, { json });
    return 1;
  }
}
